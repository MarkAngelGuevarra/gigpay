/**
 * The copy job: reads payments from the escrow contracts and saves what it finds (Sprint 2 SOW D3 (c) and (d)).
 *
 * Two ways in, one way out:
 *  - POST {}            every minute from the schedule: checks every payment that isn't finished. Open to
 *                       anyone, because it takes no input and runs at most once per RUN_EVERY_SECS.
 *  - POST { taskId }    from the app right after a confirmed action: checks one payment now. Needs a signed-in
 *                       user. An optional txHash only says how new Stellar's answer must be.
 * Both save through apply_chain_copy, with values read from Stellar and never values sent by the caller.
 */

import { copyV1, copyV2, decideFunding, isTxHash, isV1Row, isV2Row, missingFinalTx } from './chainCopy.js';

const RUN_EVERY_SECS = 45; // shorter than the one-minute schedule, long enough to stop repeated calls
const V1_EVERY_MINUTES = 10; // v1 is one large ledger entry and can only change by a release
const FUNDING_CHECKS_PER_RUN = 20;
const RPC_CATCH_UP_TRIES = 5;
const RPC_CATCH_UP_WAIT_MS = 1200;
const EXPLORER_TX = 'https://stellar.expert/explorer/testnet/tx/';

const isUuid = (value) =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

const sha256Hex = async (text) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
};

export const createCopyJob = ({
  stellar,
  db,
  now = () => Date.now(),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = console,
}) => {
  /** Works out one payment's changes from an escrow that was already read, and saves them. */
  const saveCopy = async (row, escrow, ledger, { callerId = null, releaseTx = null, linkPatch = {} } = {}) => {
    const nowSecs = Math.floor(now() / 1000);
    const reason = typeof row.dispute_reason === 'string' ? row.dispute_reason.trim() : '';
    const { patch, problem } = isV2Row(row)
      ? copyV2(row, escrow, { nowSecs, callerId, savedReasonHash: reason ? await sha256Hex(reason) : null })
      : copyV1(row, escrow, { nowSecs, releasedAt: releaseTx?.closedAt ?? null });
    if (problem) return { row, changed: false, problem };

    const status = patch.status ?? row.status;
    const final = missingFinalTx(row, status);
    if (final) {
      const hash = isV2Row(row)
        ? await stellar.findFinalTx(row.on_chain_task_id ?? linkPatch.on_chain_task_id, final.event, escrow.settled_at)
        : releaseTx?.hash;
      if (hash) patch[final.column] = hash;
    }

    const fields = { ...linkPatch, ...patch };
    if (Object.keys(fields).length === 0) return { row, changed: false, problem: null };
    return { row: await db.applyCopy(row.id, ledger, fields), changed: true, problem: null };
  };

  /** A transaction the app has just seen confirmed can still be new to the RPC server that answers here. */
  const readConfirmedTx = async (hash) => {
    let tx = await stellar.readTransaction(hash);
    for (let i = 1; i < RPC_CATCH_UP_TRIES && tx.status === 'NOT_FOUND'; i++) {
      await wait(RPC_CATCH_UP_WAIT_MS);
      tx = await stellar.readTransaction(hash);
    }
    return tx;
  };

  const copyFunding = async (row, { callerId = null, justConfirmed = false } = {}) => {
    if (!isTxHash(row.tx_hash)) return { row, changed: false, problem: 'no funding transaction saved' };
    const tx = await (justConfirmed ? readConfirmedTx : stellar.readTransaction)(row.tx_hash);
    const isFunding = tx.invocation?.method === 'fund_task';
    const { link, patch, problem } = decideFunding(row, {
      status: tx.status,
      taskId: isFunding ? Number(tx.returnValue) : null,
      contractId: tx.invocation?.contractId ?? null,
      oldestSecs: tx.oldestSecs,
      latestSecs: tx.latestSecs,
    });
    if (problem) return { row, changed: false, problem };
    if (link) {
      const { tasks, ledger } = await readEscrows(row, [link], tx.ledger);
      const escrow = tasks.get(link);
      if (!escrow) return { row, changed: false, problem: null }; // Stellar's answer is behind; the next run gets it
      const linkPatch = { on_chain_task_id: link, explorer_url: `${EXPLORER_TX}${row.tx_hash}` };
      // A v1 escrow that is only funded has no other field to copy, so say it is open here.
      if (isV1Row(row)) linkPatch.status = 'Available';
      return saveCopy(row, escrow, ledger, { callerId, linkPatch });
    }
    if (!patch.status) return { row, changed: false, problem: null };
    return { row: await db.applyCopy(row.id, null, patch), changed: true, problem: null };
  };

  /** Reads escrows, waiting a moment when this RPC server hasn't reached the caller's transaction yet. */
  const readEscrows = async (row, ids, minLedger = 0) => {
    const read = () => (isV2Row(row) ? stellar.readV2Tasks(ids) : stellar.readV1Tasks());
    let result = await read();
    for (let i = 1; i < RPC_CATCH_UP_TRIES && result.ledger < minLedger; i++) {
      await wait(RPC_CATCH_UP_WAIT_MS);
      result = await read();
    }
    return result;
  };

  /** One payment, for a signed-in user. */
  const copyOne = async (row, { callerId, txHash }) => {
    if (!isV1Row(row) && !isV2Row(row)) return { row, changed: false, problem: 'unsupported contract' };
    if (row.status === 'Failed') return { row, changed: false, problem: null };
    if (row.status === 'Confirming') return copyFunding(row, { callerId, justConfirmed: txHash === row.tx_hash });
    if (!row.on_chain_task_id) return { row, changed: false, problem: 'no escrow number saved' };

    const id = Number(row.on_chain_task_id);
    const tx = isTxHash(txHash) ? await readConfirmedTx(txHash) : null;
    const { tasks, ledger } = await readEscrows(row, [id], tx?.ledger ?? 0);
    const escrow = tasks.get(id);
    if (!escrow) return { row, changed: false, problem: 'escrow not readable on Stellar' };

    // v1 emits no events, so its release link is saved only when the transaction really is that release.
    const call = tx?.status === 'SUCCESS' ? tx.invocation : null;
    const isThisRelease = isV1Row(row) && call?.method === 'approve_task' &&
      (row.contract_id == null || call.contractId === row.contract_id) && Number(call.args[0]) === id;
    return saveCopy(row, escrow, ledger, {
      callerId,
      releaseTx: isThisRelease ? { hash: txHash, closedAt: tx.closedAt } : null,
    });
  };

  /** Every unfinished payment. One payment that can't be copied never stops the others. */
  const copyAll = async () => {
    if (!(await db.startRun(RUN_EVERY_SECS))) return { skipped: true };
    const summary = { checked: 0, changed: 0, problems: 0, ledger: null, error: null };
    const attempt = async (row, work) => {
      summary.checked += 1;
      try {
        const { changed, problem } = await work();
        if (changed) summary.changed += 1;
        if (problem) {
          summary.problems += 1;
          log.warn(`[copy-escrow-status] ${row.id}: ${problem}`);
        }
      } catch (err) {
        summary.problems += 1;
        summary.error = err.message;
        log.error(`[copy-escrow-status] ${row.id}: ${err.message}`);
      }
    };

    try {
      const withV1 = new Date(now()).getUTCMinutes() % V1_EVERY_MINUTES === 0;
      const rows = await db.unfinishedRows(withV1);
      const funding = rows.filter((row) => row.status === 'Confirming').slice(0, FUNDING_CHECKS_PER_RUN);
      for (const row of funding) await attempt(row, () => copyFunding(row));

      const linked = rows.filter((row) => row.status !== 'Confirming' && row.on_chain_task_id);
      const groups = [linked.filter(isV2Row), linked.filter(isV1Row)].filter((group) => group.length > 0);
      for (const group of groups) {
        const { tasks, ledger } = await readEscrows(group[0], group.map((row) => Number(row.on_chain_task_id)));
        summary.ledger = ledger;
        for (const row of group) {
          const escrow = tasks.get(Number(row.on_chain_task_id));
          await attempt(row, () => (escrow
            ? saveCopy(row, escrow, ledger)
            : { changed: false, problem: 'escrow not readable on Stellar' }));
        }
      }
    } catch (err) {
      summary.error = err.message;
      log.error(`[copy-escrow-status] ${err.message}`);
    }
    await db.finishRun(summary);
    return summary;
  };

  return { copyOne, copyAll };
};

export const createHandler = ({ job, db, getUserId, corsHeaders = {}, log = console }) => {
  const reply = (status, body) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  return async (request) => {
    if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    if (request.method !== 'POST') return reply(405, { error: 'Use POST.' });

    const body = await request.json().catch(() => null);
    try {
      if (!body || body.taskId === undefined) {
        const { skipped = false, checked = 0, changed = 0, error = null } = await job.copyAll();
        return reply(error ? 502 : 200, { skipped, checked, changed });
      }

      const callerId = await getUserId(request);
      if (!callerId) return reply(401, { error: 'Sign in first.' });
      if (!isUuid(body.taskId)) return reply(400, { error: 'Unknown payment.' });
      const row = await db.rowById(body.taskId);
      if (!row) return reply(404, { error: 'Unknown payment.' });

      const { row: task, problem } = await job.copyOne(row, { callerId, txHash: body.txHash });
      if (problem) log.warn(`[copy-escrow-status] ${row.id}: ${problem}`);
      return reply(200, { task, problem });
    } catch (err) {
      log.error(`[copy-escrow-status] ${err.message}`);
      return reply(502, { error: "GigPay couldn't read this payment from Stellar. It will try again by itself." });
    }
  };
};
