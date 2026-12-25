/**
 * What GigPay's database may say about a payment, worked out only from what the escrow contract says
 * (Sprint 2 SOW D3 (c) and (d)).
 *
 * Pure functions: no network, no database, no clock. index.ts wires them to Stellar RPC and Supabase, and
 * src/__tests__/chainCopy.test.js runs them as they are.
 *
 * Rules:
 *  - A status is copied, never guessed. An unknown contract status, a missing escrow or a wallet or amount
 *    that doesn't match changes nothing.
 *  - Nothing here depends on what the caller of the job claims. The caller only says which payment to look at.
 *  - A missed event can only delay a transaction link. It can never cause a wrong status.
 */

export const V1_CONTRACT_ID = 'CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3';
export const V2_CONTRACT_ID = 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB';
/** Testnet XLM. GigPay amounts are always XLM, so an escrow in another token is never the same payment. */
export const XLM_TOKEN_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

/** A funding transaction can't land after its signing window (under 5 minutes), so after this it never will. */
export const FUNDING_EXPIRY_SECS = 5 * 60;

// Position = the contract's TaskStatus number (contracts/gigpay_escrow_v2/src/types.rs).
const APP_STATUS = ['Available', 'In Progress', 'Under Review', 'Disputed', 'Completed', 'Refunded', 'Settled'];

/** How each way a payment can end is recorded: the contract event that proves it and the column for its link. */
export const FINAL_TX = {
  Completed: { event: 'released', column: 'release_tx_hash' },
  Refunded: { event: 'refunded', column: 'refund_tx_hash' },
  Settled: { event: 'settled', column: 'settlement_tx_hash' },
};

export const isTxHash = (hash) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash);

export const isV2Row = (row) => row?.contract_id === V2_CONTRACT_ID;
/** Rows from before contract_id existed were all funded on v1. */
export const isV1Row = (row) => Boolean(row) && (row.contract_id == null || row.contract_id === V1_CONTRACT_ID);

/** The app's name for a contract status, or null when the contract returns one this code doesn't know. */
export const appStatusOf = (contractStatus) => {
  const n = Number(contractStatus);
  return Number.isInteger(n) && n >= 0 ? APP_STATUS[n] ?? null : null;
};

const toStroops = (amount) => {
  const n = Number(amount);
  return amount == null || amount === '' || !Number.isFinite(n) ? null : BigInt(n.toFixed(7).replace('.', ''));
};

const iso = (secs) => (secs == null ? null : new Date(Number(secs) * 1000).toISOString());
const secsOf = (timestamp) => {
  const ms = timestamp ? Date.parse(timestamp) : NaN;
  return Number.isFinite(ms) ? ms / 1000 : null;
};

const sameValue = (a, b) => {
  if (a == null || b == null) return a == null && b == null;
  if (String(a) === String(b)) return true;
  const looksLikeTime = /^\d{4}-\d{2}-\d{2}[T ]/;
  return looksLikeTime.test(String(a)) && looksLikeTime.test(String(b)) && Date.parse(a) === Date.parse(b);
};

/** Keeps only the fields that differ from the saved row, so an unchanged payment is never written again. */
const changesOnly = (row, patch) =>
  Object.fromEntries(Object.entries(patch).filter(([column, value]) => !sameValue(row[column], value)));

/** Why this row and this escrow are not the same payment, or null when they are. */
export const mismatch = (row, escrow) => {
  if (row.client_wallet !== escrow.client) return 'client wallet';
  if (row.freelancer_wallet !== escrow.freelancer) return 'freelancer wallet';
  if (escrow.token !== XLM_TOKEN_ID || toStroops(row.amount) !== BigInt(escrow.amount)) return 'amount';
  return null;
};

const disputeIsOpen = (row) => {
  const raised = secsOf(row.disputed_at);
  if (raised === null) return row.status === 'Disputed';
  const resolved = secsOf(row.dispute_resolved_at);
  return resolved === null || resolved <= raised;
};

/**
 * The fields to change so a v2 row says what its escrow says.
 * @param {object} row saved row from public.tasks
 * @param {object} escrow decoded contract Task (snake_case fields; hashes as hex)
 * @param {object} ctx
 * @param {number} ctx.nowSecs time of this read, used only for when a pause was seen to end
 * @param {string|null} [ctx.savedReasonHash] SHA-256 of the row's dispute_reason text, if it has one
 * @param {string|null} [ctx.callerId] signed-in account asking for the copy, if any
 */
export const copyV2 = (row, escrow, { nowSecs, savedReasonHash = null, callerId = null }) => {
  const status = appStatusOf(escrow.status);
  if (!status) return { patch: {}, problem: `unknown contract status ${escrow.status}` };
  const problem = mismatch(row, escrow);
  if (problem) return { patch: {}, problem: `${problem} differs from the contract` };

  const patch = {
    status,
    accept_deadline: iso(escrow.accept_deadline),
    delivery_deadline: iso(escrow.delivery_deadline),
    review_window_secs: Number(escrow.review_window_secs),
    review_deadline: iso(escrow.review_deadline),
    proof_hash: escrow.proof_hash,
  };

  if (escrow.proof_hash) {
    patch.proof_attached = true;
    patch.submitted_at = iso(escrow.submitted_at);
  }

  if (status === 'Disputed') {
    patch.disputed_at = iso(escrow.disputed_at);
    patch.disputed_by_wallet = escrow.disputed_by;
    patch.disputed_by = escrow.disputed_by === escrow.client ? row.client_id : row.freelancer_id;
    patch.dispute_reason_hash = escrow.dispute_reason_hash;
    // The text belongs to an earlier pause, or was never the text whose fingerprint is on Stellar.
    if (row.dispute_reason && savedReasonHash !== escrow.dispute_reason_hash) patch.dispute_reason = null;
  } else if (disputeIsOpen(row)) {
    // The contract forgets a pause once it ends, so the row keeps who, when and why, and gains the end time.
    const endedAt = Number(escrow.settled_at ?? nowSecs);
    patch.dispute_resolved_at = iso(Math.max(endedAt, Math.floor(secsOf(row.disputed_at) ?? 0) + 1));
  }

  if (status === 'Completed' && !row.completed_at) patch.completed_at = iso(escrow.settled_at);
  if (status === 'Settled') {
    patch.client_payout_stroops = String(escrow.client_payout);
    patch.freelancer_payout_stroops = String(escrow.freelancer_payout);
  }

  // The freelancer who accepted: their account asks for the copy right after accept_task is confirmed. The
  // database function checks that it is a freelancer account and that no one is attached yet.
  if (callerId && !row.freelancer_id && callerId !== row.client_id && escrow.accepted_at != null) {
    patch.freelancer_id = callerId;
  }

  return { patch: changesOnly(row, patch), problem: null };
};

/**
 * v1 stores only "released or not". Accepting, submitting and pausing on v1 were always notes in the app,
 * so the only status this can ever copy is Completed.
 */
export const copyV1 = (row, escrow, { nowSecs, releasedAt = null }) => {
  const problem = mismatch(row, escrow);
  if (problem) return { patch: {}, problem: `${problem} differs from the contract` };
  if (!escrow.is_approved) return { patch: {}, problem: null };
  const patch = { status: 'Completed' };
  if (!row.completed_at) patch.completed_at = iso(releasedAt ?? nowSecs);
  return { patch: changesOnly(row, patch), problem: null };
};

/**
 * What a "Confirming" row becomes.
 * @param {object} row saved row, with the funding transaction's hash
 * @param {object} funding { status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND', taskId, contractId, oldestSecs, latestSecs }
 * @returns {{ link: number|null, patch: object, problem: string|null }} link = escrow number to read and copy
 */
export const decideFunding = (row, funding) => {
  if (funding.status === 'FAILED') return { link: null, patch: { status: 'Failed' }, problem: null };

  if (funding.status === 'SUCCESS') {
    const expected = isV2Row(row) ? V2_CONTRACT_ID : V1_CONTRACT_ID;
    if (!funding.taskId || funding.contractId !== expected) {
      return { link: null, patch: {}, problem: 'the saved transaction did not fund an escrow on this contract' };
    }
    return { link: funding.taskId, patch: {}, problem: null };
  }

  // Not on Stellar. It is only certain to have failed when its signing window is over and Stellar's history
  // still reaches back to before it was saved. Otherwise the row is left for a person to look at.
  const savedAt = secsOf(row.created_at);
  if (savedAt === null || funding.latestSecs < savedAt + FUNDING_EXPIRY_SECS) {
    return { link: null, patch: {}, problem: null };
  }
  if (funding.oldestSecs > savedAt) {
    return { link: null, patch: {}, problem: 'the funding transaction is older than the history Stellar keeps' };
  }
  return { link: null, patch: { status: 'Failed' }, problem: null };
};

/** The transaction link this row still needs once its payment has ended, or null. */
export const missingFinalTx = (row, status) => {
  const final = FINAL_TX[status];
  return final && !row[final.column] ? final : null;
};
