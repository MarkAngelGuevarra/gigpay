import { describe, it, expect, vi } from 'vitest';
import * as StellarSdk from '@stellar/stellar-sdk';
import { createClient } from '@supabase/supabase-js';
import {
  V1_CONTRACT_ID,
  V2_CONTRACT_ID,
  XLM_TOKEN_ID,
  appStatusOf,
  copyV1,
  copyV2,
  decideFunding,
} from '../../supabase/functions/copy-escrow-status/chainCopy.js';
import { createDb } from '../../supabase/functions/copy-escrow-status/db.js';
import { createCopyJob, createHandler } from '../../supabase/functions/copy-escrow-status/handler.js';
import { createStellarReader, readSignedAccept } from '../../supabase/functions/copy-escrow-status/stellarReader.js';
import { getDisputeMetadata } from '../lib/disputeMetadata.js';
import { V2_STATUS_NAMES, hashPayloadToBytes32, mapV2StatusToAppStatus } from '../lib/escrowV2.js';
import { NATIVE_SAC_CONTRACT_ID, V1_FLOW_CONTRACT_ID, V2_ESCROW_CONTRACT_ID } from '../lib/stellar.js';
import { mergeTaskRecords, v1Stage } from '../lib/taskLifecycle.js';
import { buildTx, contractCall, freelancer as freelancerKey, client as clientKey, u64 } from './helpers/signingFixtures';

// Sprint 2 SOW D3 (c) and (d): the database only repeats what the escrow contract says.

const CLIENT = clientKey.publicKey();
const FREELANCER = freelancerKey.publicKey();
const CLIENT_ID = '11111111-1111-4111-8111-111111111111';
const FREELANCER_ID = '33333333-3333-4333-8333-333333333333';
const TASK_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FUND_TX = 'a'.repeat(64);
const END_TX = 'b'.repeat(64);
const PROOF = 'c'.repeat(64);
const T0 = 1_798_000_000; // seconds
const at = (secs) => new Date(secs * 1000).toISOString();

const row = (overrides = {}) => ({
  id: TASK_ID,
  title: 'Logo',
  amount: 10,
  status: 'Available',
  contract_id: V2_CONTRACT_ID,
  client_id: CLIENT_ID,
  freelancer_id: null,
  client_wallet: CLIENT,
  freelancer_wallet: FREELANCER,
  on_chain_task_id: 7,
  tx_hash: FUND_TX,
  accept_deadline: at(T0 + 172_800),
  delivery_deadline: at(T0 + 777_600),
  review_window_secs: 259_200,
  review_deadline: null,
  proof_hash: null,
  created_at: at(T0),
  ...overrides,
});

const escrow = (overrides = {}) => ({
  id: 7n,
  client: CLIENT,
  freelancer: FREELANCER,
  token: XLM_TOKEN_ID,
  amount: 100_000_000n,
  status: 0,
  accept_deadline: BigInt(T0 + 172_800),
  delivery_deadline: BigInt(T0 + 777_600),
  review_window_secs: 259_200n,
  accepted_at: null,
  submitted_at: null,
  review_deadline: null,
  proof_hash: null,
  disputed_by: null,
  disputed_at: null,
  dispute_reason_hash: null,
  client_payout: 0n,
  freelancer_payout: 0n,
  settled_at: null,
  ...overrides,
});

const accepted = { status: 1, accepted_at: BigInt(T0 + 60) };
const submitted = {
  ...accepted, status: 2, submitted_at: BigInt(T0 + 120), proof_hash: PROOF, review_deadline: BigInt(T0 + 259_320),
};

describe('what the copy says about a v2 payment', () => {
  it('uses the same contracts, token and status names as the app, for all seven contract statuses', () => {
    expect(V1_CONTRACT_ID).toBe(V1_FLOW_CONTRACT_ID);
    expect(V2_CONTRACT_ID).toBe(V2_ESCROW_CONTRACT_ID);
    expect(XLM_TOKEN_ID).toBe(NATIVE_SAC_CONTRACT_ID);
    expect(V2_STATUS_NAMES).toHaveLength(7);
    V2_STATUS_NAMES.forEach((name, number) => expect(appStatusOf(number)).toBe(mapV2StatusToAppStatus(name)));
  });

  it('changes nothing for a status it does not know, and never falls back to a default', () => {
    for (const status of [7, 99, -1, null, undefined, 'Released']) {
      const result = copyV2(row(), escrow({ status: status === null ? NaN : status }), { nowSecs: T0 });
      expect(result.patch).toEqual({});
      expect(result.problem).toMatch(/unknown contract status/);
    }
  });

  it('writes nothing when the row already matches', () => {
    expect(copyV2(row(), escrow(), { nowSecs: T0 + 5 })).toEqual({ patch: {}, problem: null });
    // Postgres returns times with an offset instead of "Z", and amounts as numbers.
    const saved = row({ accept_deadline: at(T0 + 172_800).replace('.000Z', '+00:00') });
    expect(copyV2(saved, escrow(), { nowSecs: T0 + 5 }).patch).toEqual({});
  });

  it.each([
    ['client wallet', { client: FREELANCER }],
    ['freelancer wallet', { freelancer: CLIENT }],
    ['amount', { amount: 100_000_001n }],
    ['amount', { token: V1_CONTRACT_ID }],
  ])('changes nothing when the %s is different', (field, difference) => {
    const result = copyV2(row(), escrow({ status: 4, settled_at: BigInt(T0 + 9), ...difference }), { nowSecs: T0 });
    expect(result.patch).toEqual({});
    expect(result.problem).toContain(field);
  });

  it('copies an accept as a status only: the contract knows a wallet, never a GigPay account', () => {
    expect(copyV2(row(), escrow(accepted), { nowSecs: T0 + 61 }).patch).toEqual({ status: 'In Progress' });
  });

  it('copies submitted work with its proof fingerprint and review deadline', () => {
    expect(copyV2(row({ status: 'In Progress' }), escrow(submitted), { nowSecs: T0 + 130 }).patch).toEqual({
      status: 'Under Review',
      proof_hash: PROOF,
      proof_attached: true,
      submitted_at: at(T0 + 120),
      review_deadline: at(T0 + 259_320),
    });
  });

  it('shows a disagreement raised outside the app, with who raised it and when', () => {
    const paused = escrow({
      ...accepted, status: 3, disputed_by: FREELANCER, disputed_at: BigInt(T0 + 300), dispute_reason_hash: 'd'.repeat(64),
    });
    expect(copyV2(row({ status: 'In Progress', freelancer_id: FREELANCER_ID }), paused, { nowSecs: T0 + 330 }).patch).toEqual({
      status: 'Disputed',
      disputed_at: at(T0 + 300),
      disputed_by_wallet: FREELANCER,
      disputed_by: FREELANCER_ID,
      dispute_reason_hash: 'd'.repeat(64),
    });
    // No GigPay account accepted it: the wallet is still recorded.
    const noAccount = copyV2(row({ status: 'In Progress' }), paused, { nowSecs: T0 + 330 }).patch;
    expect(noAccount.disputed_by_wallet).toBe(FREELANCER);
    expect(noAccount).not.toHaveProperty('disputed_by');
  });

  it('keeps a reason only while it is the text whose fingerprint is on Stellar', () => {
    const paused = escrow({
      ...accepted, status: 3, disputed_by: CLIENT, disputed_at: BigInt(T0 + 900), dispute_reason_hash: 'd'.repeat(64),
    });
    const saved = row({ status: 'In Progress', dispute_reason: 'First pause' });
    expect(copyV2(saved, paused, { nowSecs: T0 + 901, savedReasonHash: 'd'.repeat(64) }).patch).not.toHaveProperty('dispute_reason');
    expect(copyV2(saved, paused, { nowSecs: T0 + 901, savedReasonHash: 'e'.repeat(64) }).patch.dispute_reason).toBeNull();
  });

  it('ends a pause when the contract does, and always after it began', () => {
    const saved = row({
      status: 'Disputed', disputed_at: at(T0 + 300), disputed_by_wallet: CLIENT, dispute_reason: 'Wrong file',
      dispute_reason_hash: 'd'.repeat(64),
    });
    expect(copyV2(saved, escrow(accepted), { nowSecs: T0 + 400 }).patch).toEqual({
      status: 'In Progress',
      dispute_resolved_at: at(T0 + 400),
    });
    // An older app version saved the phone's clock, which can be ahead of Stellar.
    const ahead = { ...saved, disputed_at: at(T0 + 1000) };
    expect(copyV2(ahead, escrow(accepted), { nowSecs: T0 + 400 }).patch.dispute_resolved_at).toBe(at(T0 + 1001));
    // A pause that already ended stays as it was.
    const ended = { ...saved, status: 'In Progress', dispute_resolved_at: at(T0 + 350) };
    expect(copyV2(ended, escrow(accepted), { nowSecs: T0 + 400 }).patch).toEqual({});
  });

  it('copies every way a payment can end', () => {
    const end = { settled_at: BigInt(T0 + 500) };
    const underReview = row({
      status: 'Under Review', proof_hash: PROOF, proof_attached: true, submitted_at: at(T0 + 120), review_deadline: at(T0 + 259_320),
    });
    expect(copyV2(underReview, escrow({ ...submitted, ...end, status: 4 }), { nowSecs: T0 + 501 }).patch)
      .toEqual({ status: 'Completed', completed_at: at(T0 + 500) });
    expect(copyV2(row(), escrow({ ...end, status: 5 }), { nowSecs: T0 + 501 }).patch).toEqual({ status: 'Refunded' });

    const paused = row({ status: 'Disputed', disputed_at: at(T0 + 300) });
    const split = escrow({ ...accepted, ...end, status: 6, client_payout: 40_000_000n, freelancer_payout: 60_000_000n });
    expect(copyV2(paused, split, { nowSecs: T0 + 501 }).patch).toEqual({
      status: 'Settled',
      client_payout_stroops: '40000000',
      freelancer_payout_stroops: '60000000',
      dispute_resolved_at: at(T0 + 500),
    });
    const settled = row({ status: 'Settled', client_payout_stroops: 40_000_000, freelancer_payout_stroops: 60_000_000 });
    expect(copyV2(settled, { ...split, client_payout: 0n }, { nowSecs: T0 + 502 }).patch).toEqual({ client_payout_stroops: '0' });
  });

  it('corrects a row that claims more than the contract does', () => {
    const faked = row({ status: 'Completed', completed_at: at(T0 + 5), release_tx_hash: 'f'.repeat(64) });
    expect(copyV2(faked, escrow(accepted), { nowSecs: T0 + 90 }).patch).toEqual({ status: 'In Progress' });
  });
});

describe('what the copy says about a v1 payment', () => {
  const v1Row = (overrides = {}) => row({ contract_id: V1_CONTRACT_ID, status: 'Under Review', ...overrides });
  const v1Escrow = (is_approved) => ({ client: CLIENT, freelancer: FREELANCER, token: XLM_TOKEN_ID, amount: 100_000_000n, is_funded: true, is_approved });

  it('only ever copies a release', () => {
    expect(copyV1(v1Row(), v1Escrow(false), { nowSecs: T0 }).patch).toEqual({});
    expect(copyV1(v1Row({ status: 'Disputed' }), v1Escrow(false), { nowSecs: T0 }).patch).toEqual({});
    expect(copyV1(v1Row(), v1Escrow(true), { nowSecs: T0 + 9, releasedAt: T0 + 5 }).patch)
      .toEqual({ status: 'Completed', completed_at: at(T0 + 5) });
    expect(copyV1(v1Row({ amount: 11 }), v1Escrow(true), { nowSecs: T0 }).patch).toEqual({});
  });
});

describe('what a payment that is still confirming becomes', () => {
  const confirming = row({ status: 'Confirming', on_chain_task_id: null });
  const history = { oldestSecs: T0 - 600_000, latestSecs: T0 + 30 };

  it('links the escrow its own funding transaction created', () => {
    expect(decideFunding(confirming, { ...history, status: 'SUCCESS', taskId: 7, contractId: V2_CONTRACT_ID }))
      .toEqual({ link: 7, patch: {}, problem: null });
  });

  it('never links a transaction that did not fund an escrow on this contract', () => {
    for (const other of [{ taskId: 7, contractId: V1_CONTRACT_ID }, { taskId: null, contractId: V2_CONTRACT_ID }]) {
      const result = decideFunding(confirming, { ...history, status: 'SUCCESS', ...other });
      expect(result).toMatchObject({ link: null, patch: {} });
      expect(result.problem).toBeTruthy();
    }
  });

  it('marks it Failed only when it certainly failed', () => {
    const failed = { link: null, patch: { status: 'Failed' }, problem: null };
    const missing = { ...history, status: 'NOT_FOUND' };
    expect(decideFunding(confirming, { ...history, status: 'FAILED' })).toEqual(failed);
    expect(decideFunding(confirming, missing)).toEqual({ link: null, patch: {}, problem: null });
    expect(decideFunding(confirming, { ...missing, latestSecs: T0 + 301 })).toEqual(failed);
    // Stellar no longer keeps the history from that time, so "not found" proves nothing.
    const late = decideFunding(confirming, { ...missing, oldestSecs: T0 + 1, latestSecs: T0 + 900_000 });
    expect(late.patch).toEqual({});
    expect(late.problem).toMatch(/older than the history/);
  });
});

describe('the copy job', () => {
  const setup = ({ rows = [row()], escrows = {}, v1Escrows = {}, transactions = {}, accepts = [], ledger = 500, startRun = true, minute = 0 } = {}) => {
    const saved = [];
    const db = {
      rowById: vi.fn(async (id) => rows.find((r) => r.id === id) ?? null),
      unfinishedRows: vi.fn(async () => rows),
      applyCopy: vi.fn(async (id, atLedger, fields) => {
        saved.push({ id, ledger: atLedger, fields });
        return { ...rows.find((r) => r.id === id), ...fields };
      }),
      registerAccept: vi.fn(async () => true),
      registeredAccepts: vi.fn(async () => accepts),
      linkFreelancer: vi.fn(async (id, hash) => ({
        ...rows.find((r) => r.id === id),
        freelancer_id: accepts.find((accept) => accept.tx_hash === hash).freelancer_id,
      })),
      startRun: vi.fn(async () => startRun),
      finishRun: vi.fn(async () => {}),
    };
    const toMap = (list) => new Map(Object.entries(list).map(([id, task]) => [Number(id), task]));
    const stellar = {
      readV2Tasks: vi.fn(async () => ({ tasks: toMap(escrows), ledger })),
      readV1Tasks: vi.fn(async () => ({ tasks: toMap(v1Escrows), ledger })),
      readTransaction: vi.fn(async (hash) => transactions[hash] ?? { status: 'NOT_FOUND', oldestSecs: T0 - 600_000, latestSecs: T0 + 30 }),
      findFinalTx: vi.fn(async () => END_TX),
      readSignedAccept,
    };
    const log = { warn: vi.fn(), error: vi.fn() };
    const wait = vi.fn(async () => {});
    const job = createCopyJob({ stellar, db, log, wait, now: () => Date.UTC(2026, 11, 26, 0, minute, 0) });
    return { job, db, stellar, saved, log, wait };
  };

  const fundTx = (overrides = {}) => ({
    status: 'SUCCESS', ledger: 490, closedAt: T0 + 5, returnValue: 7n, oldestSecs: T0 - 600_000, latestSecs: T0 + 30,
    invocation: { contractId: V2_CONTRACT_ID, method: 'fund_task', args: [] }, ...overrides,
  });

  it('opens a confirmed payment with its escrow number', async () => {
    const confirming = row({ status: 'Confirming', on_chain_task_id: null });
    const { job, saved } = setup({ rows: [confirming], escrows: { 7: escrow() }, transactions: { [FUND_TX]: fundTx() } });
    await job.copyOne(confirming, {});
    expect(saved).toEqual([{
      id: TASK_ID,
      ledger: 500,
      fields: { on_chain_task_id: 7, status: 'Available', explorer_url: `https://stellar.expert/explorer/testnet/tx/${FUND_TX}` },
    }]);
  });

  it('does not open a payment with a transaction that did something else', async () => {
    const confirming = row({ status: 'Confirming', on_chain_task_id: null });
    const release = fundTx({ invocation: { contractId: V2_CONTRACT_ID, method: 'approve_task', args: [7n] } });
    const { job, saved } = setup({ rows: [confirming], escrows: { 7: escrow() }, transactions: { [FUND_TX]: release } });
    expect((await job.copyOne(confirming, {})).problem).toBeTruthy();
    expect(saved).toEqual([]);
  });

  it('saves the release with the transaction that Stellar says ended it, not the one it was sent', async () => {
    const task = row({ status: 'In Progress', freelancer_id: FREELANCER_ID });
    const released = escrow({ ...accepted, status: 4, settled_at: BigInt(T0 + 500) });
    const { job, saved, stellar } = setup({ rows: [task], escrows: { 7: released } });
    await job.copyOne(task, { txHash: 'f'.repeat(64) });
    expect(stellar.findFinalTx).toHaveBeenCalledWith(7, 'released', BigInt(T0 + 500));
    expect(saved[0].fields).toEqual({ status: 'Completed', completed_at: at(T0 + 500), release_tx_hash: END_TX });
  });

  it('saves the status even when the transaction link cannot be found yet', async () => {
    const task = row();
    const { job, saved, stellar } = setup({ rows: [task], escrows: { 7: escrow({ status: 5, settled_at: BigInt(T0 + 50) }) } });
    stellar.findFinalTx.mockResolvedValue(null);
    await job.copyOne(task, {});
    expect(saved[0].fields).toEqual({ status: 'Refunded' });
  });

  it('waits for the Stellar server to reach the transaction it was told about', async () => {
    const task = row();
    const { job, stellar, wait, saved } = setup({ rows: [task], transactions: { [END_TX]: fundTx({ ledger: 505 }) } });
    stellar.readV2Tasks
      .mockResolvedValueOnce({ tasks: new Map([[7, escrow()]]), ledger: 504 })
      .mockResolvedValueOnce({ tasks: new Map([[7, escrow(accepted)]]), ledger: 505 });
    stellar.readTransaction.mockResolvedValueOnce({ status: 'NOT_FOUND', oldestSecs: T0 - 600_000, latestSecs: T0 + 30 });
    await job.copyOne(task, { txHash: END_TX });
    expect(wait).toHaveBeenCalledTimes(2); // once for the transaction, once for the escrow
    expect(saved).toEqual([{ id: TASK_ID, ledger: 505, fields: { status: 'In Progress' } }]);
  });

  it('saves a v1 release link only when that transaction released this very escrow', async () => {
    const task = row({ contract_id: V1_CONTRACT_ID, status: 'Under Review' });
    const v1Escrows = { 7: { client: CLIENT, freelancer: FREELANCER, token: XLM_TOKEN_ID, amount: 100_000_000n, is_approved: true } };
    const release = (args) => fundTx({ closedAt: T0 + 70, invocation: { contractId: V1_CONTRACT_ID, method: 'approve_task', args } });

    const right = setup({ rows: [task], v1Escrows, transactions: { [END_TX]: release([7]) } });
    await right.job.copyOne(task, { txHash: END_TX });
    expect(right.saved[0].fields).toEqual({ status: 'Completed', completed_at: at(T0 + 70), release_tx_hash: END_TX });

    const other = setup({ rows: [task], v1Escrows, transactions: { [END_TX]: release([8]) } });
    await other.job.copyOne(task, { txHash: END_TX });
    expect(other.saved[0].fields.status).toBe('Completed');
    expect(other.saved[0].fields).not.toHaveProperty('release_tx_hash');

    // A row from before contract_id existed: a call to someone else's contract is not this release.
    const legacy = { ...task, contract_id: null };
    const elsewhere = { ...release([7]), invocation: { contractId: V2_CONTRACT_ID, method: 'approve_task', args: [7] } };
    const fake = setup({ rows: [legacy], v1Escrows, transactions: { [END_TX]: elsewhere } });
    await fake.job.copyOne(legacy, { txHash: END_TX });
    expect(fake.saved[0].fields.status).toBe('Completed');
    expect(fake.saved[0].fields).not.toHaveProperty('release_tx_hash');
  });

  it('checks every unfinished payment, and one bad payment never stops the others', async () => {
    const second = row({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', on_chain_task_id: 8 });
    const { job, db, saved } = setup({
      rows: [row({ amount: 99 }), second],
      escrows: { 7: escrow(accepted), 8: escrow({ ...accepted, id: 8n }) },
    });
    const summary = await job.copyAll();
    expect(saved.map((s) => s.id)).toEqual([second.id]);
    expect(summary).toMatchObject({ checked: 2, changed: 1, problems: 1, error: null });
    expect(db.finishRun).toHaveBeenCalledWith(summary);
  });

  it('reads v1 every ten minutes only, and stops when a run just started', async () => {
    const onTen = setup({ minute: 20 });
    await onTen.job.copyAll();
    expect(onTen.db.unfinishedRows).toHaveBeenCalledWith(true);
    const between = setup({ minute: 21 });
    await between.job.copyAll();
    expect(between.db.unfinishedRows).toHaveBeenCalledWith(false);
    const busy = setup({ startRun: false });
    expect(await busy.job.copyAll()).toEqual({ skipped: true });
    expect(busy.stellar.readV2Tasks).not.toHaveBeenCalled();
  });

  it('changes nothing when Stellar is offline', async () => {
    const { job, stellar, saved, db } = setup();
    stellar.readV2Tasks.mockRejectedValue(new Error('fetch failed'));
    expect((await job.copyAll()).error).toBe('fetch failed');
    expect(saved).toEqual([]);
    expect(db.finishRun).toHaveBeenCalled();
  });

  describe('requests', () => {
    const ask = (body, method = 'POST') => new Request('https://x.test/copy', { method, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
    const handlerFor = (parts, userId) => createHandler({ ...parts, log: parts.log, getUserId: async () => userId });

    it('ignores any status the caller sends', async () => {
      const parts = setup({ escrows: { 7: escrow(accepted) } });
      const response = await handlerFor(parts, CLIENT_ID)(ask({ taskId: TASK_ID, status: 'Completed', fields: { status: 'Completed' } }));
      expect(response.status).toBe(200);
      expect((await response.json()).task.status).toBe('In Progress');
      expect(parts.saved[0].fields).toEqual({ status: 'In Progress' });
    });

    it('checks one payment only for a signed-in user', async () => {
      const parts = setup();
      expect((await handlerFor(parts, null)(ask({ taskId: TASK_ID }))).status).toBe(401);
      expect((await handlerFor(parts, CLIENT_ID)(ask({ taskId: 'x' }))).status).toBe(400);
      expect((await handlerFor(parts, CLIENT_ID)(ask({ taskId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }))).status).toBe(404);
      expect(parts.saved).toEqual([]);
    });

    it('lets the schedule run without an account and gives no payment details back', async () => {
      const parts = setup({ escrows: { 7: escrow(accepted) } });
      const response = await handlerFor(parts, null)(ask({}));
      expect(await response.json()).toEqual({ skipped: false, checked: 1, changed: 1 });
      expect((await handlerFor(parts, null)(ask(null, 'GET'))).status).toBe(405);
    });

    it('says so when Stellar cannot be read', async () => {
      const parts = setup();
      parts.stellar.readV2Tasks.mockRejectedValue(new Error('fetch failed'));
      const response = await handlerFor(parts, CLIENT_ID)(ask({ taskId: TASK_ID }));
      expect(response.status).toBe(502);
      expect(parts.saved).toEqual([]);
    });
  });

  describe('whose account accepted a payment', () => {
    const OTHER_ID = '44444444-4444-4444-8444-444444444444';
    const signedAccept = ({ contract = V2_CONTRACT_ID, method = 'accept_task', id = 7, signer = freelancerKey, passphrase } = {}) => {
      const tx = contractCall(contract, method, [u64(id)], { signer: FREELANCER, passphrase });
      if (signer) tx.sign(signer);
      return tx;
    };
    const hashOf = (tx) => tx.hash().toString('hex');
    const onStellar = (tx, overrides = {}) => ({
      [hashOf(tx)]: fundTx({ invocation: { contractId: V2_CONTRACT_ID, method: 'accept_task', args: [7n] }, returnValue: null, ...overrides }),
    });
    const register = (parts, tx, callerId = FREELANCER_ID) =>
      parts.job.registerAccept(row(), { callerId, signedAccept: typeof tx === 'string' ? tx : tx.toXDR() });

    it('registers an accept that the freelancer wallet signed and that is not on Stellar yet', async () => {
      const parts = setup({ escrows: { 7: escrow() } });
      const tx = signedAccept();
      expect(await register(parts, tx)).toBeNull();
      expect(parts.db.registerAccept).toHaveBeenCalledWith(TASK_ID, hashOf(tx), FREELANCER_ID);
      expect(parts.saved).toEqual([]); // no payment changes before Stellar confirms it
      expect(parts.db.linkFreelancer).not.toHaveBeenCalled();
    });

    const copiedSignature = () => {
      const tx = signedAccept({ signer: null });
      tx.signatures.push(signedAccept({ id: 8 }).signatures[0]); // real, but over another transaction
      return tx;
    };
    const feeBump = () => StellarSdk.TransactionBuilder.buildFeeBumpTransaction(
      freelancerKey, '1000000', signedAccept(), StellarSdk.Networks.TESTNET
    );
    it.each([
      ['a transaction nobody signed, which anyone can work out', () => signedAccept({ signer: null })],
      ['another wallet\'s signature', () => signedAccept({ signer: clientKey })],
      ['a signature copied from another transaction', copiedSignature],
      ['an accept of another escrow', () => signedAccept({ id: 8 })],
      ['another action on this escrow', () => signedAccept({ method: 'refund_by_freelancer' })],
      ['another contract', () => signedAccept({ contract: V1_CONTRACT_ID })],
      ['another network', () => signedAccept({ passphrase: StellarSdk.Networks.PUBLIC })],
      ['a payment instead of a contract call', () => {
        const tx = buildTx(StellarSdk.Operation.payment({ destination: CLIENT, asset: StellarSdk.Asset.native(), amount: '1' }), { signer: FREELANCER });
        tx.sign(freelancerKey);
        return tx;
      }],
      ['a fee-bump wrapper', feeBump],
      ['only the hash', () => hashOf(signedAccept())],
      ['something unreadable', () => 'not a transaction'],
    ])('refuses %s', async (_name, build) => {
      const parts = setup({ escrows: { 7: escrow() } });
      expect(await register(parts, build())).toMatch(/signed by its freelancer wallet/);
      expect(parts.db.registerAccept).not.toHaveBeenCalled();
    });

    it('refuses an accept that is already public on Stellar', async () => {
      const tx = signedAccept();
      for (const parts of [
        setup({ escrows: { 7: escrow(accepted) }, transactions: onStellar(tx) }),
        setup({ escrows: { 7: escrow() }, transactions: onStellar(tx) }), // the escrow answer is a moment behind
        setup({ escrows: { 7: escrow() }, transactions: onStellar(tx, { status: 'FAILED' }) }),
        setup({ escrows: { 7: escrow(accepted) } }), // older than the week of history Stellar keeps
      ]) {
        expect(await register(parts, tx, OTHER_ID)).toMatch(/already accepted/);
        expect(parts.db.registerAccept).not.toHaveBeenCalled();
      }
    });

    it('refuses a payment that is not the escrow it names, a v1 payment, and an account the database refuses', async () => {
      const wrongAmount = setup({ escrows: { 7: escrow({ amount: 1n }) } });
      expect(await register(wrongAmount, signedAccept())).toMatch(/does not match/);
      expect(await register(setup(), signedAccept())).toMatch(/does not match/);

      const parts = setup({ escrows: { 7: escrow() } });
      const v1 = row({ contract_id: V1_CONTRACT_ID });
      expect(await parts.job.registerAccept(v1, { callerId: FREELANCER_ID, signedAccept: signedAccept().toXDR() })).toBeTruthy();
      expect(parts.db.registerAccept).not.toHaveBeenCalled();
      parts.db.registerAccept.mockResolvedValue(false);
      expect(await register(parts, signedAccept(), CLIENT_ID)).toMatch(/this account/);
    });

    it('attaches the registered account once Stellar confirms that transaction, whoever asks', async () => {
      const tx = signedAccept();
      const accepts = [{ tx_hash: hashOf(tx), freelancer_id: FREELANCER_ID }];
      const world = { escrows: { 7: escrow(accepted) }, transactions: onStellar(tx, { closedAt: T0 + 60 }), accepts };

      const asked = setup(world);
      const { row: task } = await asked.job.copyOne(row(), { txHash: hashOf(tx) });
      expect(task.freelancer_id).toBe(FREELANCER_ID);
      expect(asked.db.linkFreelancer).toHaveBeenCalledWith(TASK_ID, hashOf(tx), at(T0 + 60));
      expect(asked.stellar.readTransaction).toHaveBeenCalledTimes(1);

      const scheduled = setup(world);
      expect(await scheduled.job.copyAll()).toMatchObject({ checked: 1, changed: 1, problems: 0 });
      expect(scheduled.db.linkFreelancer).toHaveBeenCalledWith(TASK_ID, hashOf(tx), at(T0 + 60));
    });

    it('replaces an account that was attached without this proof, and leaves the right one alone', async () => {
      const tx = signedAccept();
      const accepts = [{ tx_hash: hashOf(tx), freelancer_id: FREELANCER_ID }];
      const world = { escrows: { 7: escrow(accepted) }, transactions: onStellar(tx), accepts };
      const wrong = setup({ ...world, rows: [row({ status: 'In Progress', freelancer_id: OTHER_ID })] });
      expect(await wrong.job.copyAll()).toMatchObject({ changed: 1 });
      expect(wrong.db.linkFreelancer).toHaveBeenCalled();

      const right = setup({ ...world, rows: [row({ status: 'In Progress', freelancer_id: FREELANCER_ID })] });
      expect(await right.job.copyAll()).toMatchObject({ changed: 0 });
      expect(right.stellar.readTransaction).not.toHaveBeenCalled();
    });

    it('attaches nobody without a confirmed, registered accept of this very escrow', async () => {
      const tx = signedAccept();
      const accepts = [{ tx_hash: hashOf(tx), freelancer_id: FREELANCER_ID }];
      const call = (invocation) => onStellar(tx, { invocation: { contractId: V2_CONTRACT_ID, method: 'accept_task', args: [7n], ...invocation } });
      for (const world of [
        { accepts: [], transactions: onStellar(tx) }, // accepted outside GigPay: nobody registered it
        { accepts }, // registered, but never confirmed
        { accepts, transactions: onStellar(tx, { status: 'FAILED' }) },
        { accepts, transactions: call({ args: [8n] }) },
        { accepts, transactions: call({ method: 'submit_work' }) },
        { accepts, transactions: call({ contractId: V1_CONTRACT_ID }) },
      ]) {
        const parts = setup({ escrows: { 7: escrow(accepted) }, ...world });
        const { row: task } = await parts.job.copyOne(row(), { txHash: hashOf(tx) });
        expect(task).toMatchObject({ status: 'In Progress', freelancer_id: null });
        expect(parts.db.linkFreelancer).not.toHaveBeenCalled();
      }
      const notAccepted = setup({ escrows: { 7: escrow() }, accepts, transactions: onStellar(tx) });
      await notAccepted.job.copyAll();
      expect(notAccepted.db.linkFreelancer).not.toHaveBeenCalled();
    });

    it('reads only the newest registrations, so one payment cannot hold up the run for the others', async () => {
      const urls = [];
      const fetch = async (url) => { urls.push(new URL(url)); return new Response('[]', { headers: { 'Content-Type': 'application/json' } }); };
      const db = createDb(createClient('https://db.test', 'key', { auth: { persistSession: false }, global: { fetch } }));
      expect(await db.registeredAccepts(TASK_ID)).toEqual([]);
      expect(urls[0].pathname).toBe('/rest/v1/accept_registrations');
      expect(Object.fromEntries(urls[0].searchParams)).toEqual({
        select: 'tx_hash,freelancer_id', task_id: `eq.${TASK_ID}`, order: 'registered_at.desc', limit: '10',
      });
    });

    it('answers the app: registered, refused, signed out, or Stellar offline', async () => {
      const ask = (parts, userId, tx = signedAccept()) =>
        createHandler({ ...parts, getUserId: async () => userId })(new Request('https://x.test/copy', {
          method: 'POST', body: JSON.stringify({ taskId: TASK_ID, signedAccept: tx?.toXDR() ?? null }),
        }));
      const parts = setup({ escrows: { 7: escrow() } });
      expect(await (await ask(parts, FREELANCER_ID)).json()).toEqual({ registered: true, problem: null });
      expect(await (await ask(parts, OTHER_ID, null)).json()).toMatchObject({ registered: false });
      expect((await ask(parts, null)).status).toBe(401);
      parts.stellar.readTransaction.mockRejectedValue(new Error('fetch failed'));
      expect((await ask(parts, FREELANCER_ID)).status).toBe(502);
      expect(parts.db.registerAccept).toHaveBeenCalledTimes(1);
      expect(parts.saved).toEqual([]);
    });
  });

  it('fingerprints a reason exactly as the app does before it signs', async () => {
    const reason = '  Wrong file po, pakiayos ñ  ';
    const { hex } = await hashPayloadToBytes32(reason);
    const paused = escrow({ ...accepted, status: 3, disputed_by: CLIENT, disputed_at: BigInt(T0 + 9), dispute_reason_hash: hex });
    const task = row({ status: 'In Progress', dispute_reason: reason });
    const { job, saved } = setup({ rows: [task], escrows: { 7: paused } });
    await job.copyOne(task, {});
    expect(saved[0].fields.status).toBe('Disputed');
    expect(saved[0].fields).not.toHaveProperty('dispute_reason');
  });
});

describe('reading Stellar', () => {
  const health = { latestLedger: 100_000, latestLedgerCloseTime: String(T0), oldestLedger: 20_000, oldestLedgerCloseTime: String(T0 - 400_000) };
  const readerWith = (answers) => {
    const calls = [];
    const fetchImpl = async (_url, { body }) => {
      const { method, params } = JSON.parse(body);
      calls.push({ method, params });
      const answer = answers[method];
      return new Response(JSON.stringify(answer instanceof Error ? { error: { message: answer.message } } : { result: answer }));
    };
    return { reader: createStellarReader({ rpcUrl: 'https://rpc.test', fetchImpl }), calls };
  };

  it('finds the transaction that ended a payment at the exact time the contract stored', async () => {
    const event = (secs, txHash) => ({ txHash, ledgerClosedAt: at(secs).replace('.000Z', 'Z'), inSuccessfulContractCall: true });
    const { reader, calls } = readerWith({ getHealth: health, getEvents: { events: [event(T0 - 5005, 'x'), event(T0 - 5000, END_TX)] } });
    expect(await reader.findFinalTx(7, 'released', BigInt(T0 - 5000))).toBe(END_TX);
    expect(calls[1].params.startLedger).toBe(100_000 - 1000 - 4000);
    expect(await reader.findFinalTx(7, 'released', BigInt(T0 - 5010))).toBeNull();
    expect(await reader.findFinalTx(7, 'released', BigInt(T0 - 500_000))).toBeNull();
  });

  it('reports an RPC error instead of an empty answer', async () => {
    const { reader } = readerWith({ getLedgerEntries: new Error('busy') });
    await expect(reader.readV2Tasks([1])).rejects.toThrow(/busy/);
    const empty = readerWith({ getLedgerEntries: { entries: [], latestLedger: 5 } });
    await expect(empty.reader.readV1Tasks()).rejects.toThrow(/no Escrow v1 data/);
    expect(await empty.reader.readV2Tasks([1])).toEqual({ tasks: new Map(), ledger: 5 });
  });
});

describe('what the app shows from a copied record', () => {
  it('takes the copy read at the later ledger, even when its stage is an earlier one', () => {
    const paused = { id: 't', status: 'Disputed', chain_ledger: 200, disputed_at: '2026-12-26T02:00:00Z', tx_hash: 'a'.repeat(64) };
    const before = { id: 't', status: 'Under Review', chain_ledger: 150, title: 'Logo' };
    expect(mergeTaskRecords(before, paused)).toMatchObject({ status: 'Disputed', chain_ledger: 200, title: 'Logo' });
    expect(mergeTaskRecords(paused, before)).toMatchObject({ status: 'Disputed', chain_ledger: 200, tx_hash: 'a'.repeat(64) });

    const resumed = { id: 't', status: 'In Progress', chain_ledger: 210 };
    expect(mergeTaskRecords(paused, resumed)).toMatchObject({ status: 'In Progress', tx_hash: 'a'.repeat(64) });
  });

  it('keeps what this device just did while the saved copy is still from the same ledger', () => {
    const local = { id: 't', status: 'Under Review', chain_ledger: 150, submitted_at: '2026-12-26T02:00:00Z' };
    expect(mergeTaskRecords(local, { id: 't', status: 'In Progress', chain_ledger: 150 }).status).toBe('Under Review');
  });

  it('works out the stage of an old payment from its saved notes, and never its end', () => {
    const v1 = (fields) => v1Stage({ status: 'Available', ...fields });
    expect(v1({})).toBe('Available');
    expect(v1({ freelancer_id: 'f' })).toBe('In Progress');
    expect(v1({ status: 'In Progress', freelancer_id: 'f', github_pr_url: 'https://github.com/x/y/pull/1' })).toBe('Under Review');
    expect(v1({ freelancer_id: 'f', disputed_at: '2026-12-26T02:00:00Z' })).toBe('Disputed');
    expect(v1({ freelancer_id: 'f', disputed_at: '2026-12-26T02:00:00Z', dispute_resolved_at: '2026-12-26T03:00:00Z' })).toBe('In Progress');
    for (const status of ['Confirming', 'Failed', 'Completed']) {
      expect(v1({ status, freelancer_id: 'f', disputed_at: '2026-12-26T02:00:00Z' })).toBe(status);
    }
  });

  it('says who paused and why, or that the reason was not written in GigPay', () => {
    const outside = { client_wallet: 'GC', freelancer_wallet: 'GF', disputed_by_wallet: 'GF', disputed_at: '2026-12-26T02:00:00Z' };
    expect(getDisputeMetadata(outside, 'me')).toMatchObject({ raisedBy: 'the freelancer', reasonText: "the reason wasn't written in GigPay" });
    expect(getDisputeMetadata({ ...outside, disputed_by: 'me' }, 'me').raisedBy).toBe('the freelancer (you)');
    expect(getDisputeMetadata({ ...outside, dispute_reason: 'Wrong file' }, 'me').reasonText).toBe('Wrong file');
    expect(getDisputeMetadata({ disputed_at: '2026-12-26T02:00:00Z' }, 'me').reasonText).toBe('reason not recorded');
  });

  it('reports a payment the job refused to copy, and an answer without a payment', async () => {
    vi.resetModules();
    const invoke = vi.fn();
    vi.doMock('../lib/supabase.js', () => ({ supabase: { functions: { invoke } } }));
    const { registerSignedAccept, requestChainCopy } = await import('../lib/chainCopy.js');
    invoke.mockResolvedValueOnce({ data: { task: { id: TASK_ID }, problem: 'amount differs from the contract' }, error: null });
    const refused = await requestChainCopy(TASK_ID, 'not-a-hash');
    expect(refused.task).toEqual({ id: TASK_ID });
    expect(refused.error.message).toMatch(/amount differs/);
    expect(invoke.mock.calls[0][1].body).toEqual({ taskId: TASK_ID });
    invoke.mockResolvedValueOnce({ data: {}, error: null });
    expect((await requestChainCopy(TASK_ID)).error).toBeInstanceOf(Error);

    invoke.mockResolvedValueOnce({ data: { registered: true, problem: null }, error: null });
    await registerSignedAccept(TASK_ID, 'AAAA');
    expect(invoke.mock.lastCall[1].body).toEqual({ taskId: TASK_ID, signedAccept: 'AAAA' });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    invoke.mockResolvedValueOnce({ data: { registered: false, problem: 'no' }, error: null });
    await expect(registerSignedAccept(TASK_ID, 'AAAA')).rejects.toThrow(/nothing was sent/);
    invoke.mockResolvedValueOnce({ data: null, error: new Error('timeout') });
    await expect(registerSignedAccept(TASK_ID, 'AAAA')).rejects.toThrow(/nothing was sent/);
    invoke.mockRejectedValueOnce(new Error('offline'));
    await expect(registerSignedAccept(TASK_ID, 'AAAA')).rejects.toThrow(/nothing was sent/);
    vi.doUnmock('../lib/supabase.js');
  });
});
