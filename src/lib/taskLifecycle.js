/**
 * Task lifecycle merge rules shared by every sync path (local optimistic updates, Supabase fetch and
 * realtime, BroadcastChannel / storage events across tabs and devices).
 *
 * Rank decides between different stages: a stale copy can never demote a task (Completed > In Progress
 * > Available). "Disputed" and "In Progress" share a rank because a task moves both ways between them,
 * so rank alone let a stale copy win: a dispute raised on one device could be undone by another device
 * (and release went ahead), and a resolved dispute could stay frozen. The dispute timestamps are the
 * source of truth for that pair: a task is Disputed while its latest dispute is newer than its latest
 * resolution.
 */
// Under Review (proof submitted) ranks above In Progress: a task only moves In Progress -> Under Review,
// and with equal ranks a stale copy hid submitted proof from the client while Release stayed enabled.
// Confirming = funding sent but not yet confirmed on-chain; it resolves to Available (1) or Failed (0.7 > 0.5).
export const STATUS_RANK = {
  Completed: 3,
  Paid: 3,
  Refunded: 3,
  Settled: 3,
  'Under Review': 2.5,
  'In Progress': 2,
  Disputed: 2,
  Available: 1,
  Failed: 0.7,
  Confirming: 0.5,
};

const time = (v) => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : 0;
};
const latest = (a, b) => (time(a) >= time(b) ? a ?? b ?? null : b ?? a ?? null);

const latestRecordTime = (task) => {
  if (!task) return 0;
  return Math.max(
    time(task.completed_at),
    time(task.submitted_at),
    time(task.updated_at),
    time(task.dispute_resolved_at),
    time(task.disputed_at),
    time(task.created_at)
  );
};

/** Returns canonical https:// URL string when valid without embedded credentials, else null. */
export const safeHttpsUrl = (url) => {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!/^https:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
};

/**
 * Payments that still need this wallet's signature or still owe it money: everything not finished, plus a settlement
 * whose share this wallet hasn't claimed. Without the wallet's key these can't be released, refunded or claimed by it.
 * A row without its transaction hash still counts: it is safer to ask for one backup too many than one too few.
 */
export const openPaymentsForWallet = (tasks, address) => {
  if (!address) return [];
  return (tasks || []).filter((task) => {
    if (!task || task.status === 'Failed') return false;
    const isClient = task.client_wallet === address;
    const isFreelancer = task.freelancer_wallet === address;
    if (!isClient && !isFreelancer) return false;
    if ((STATUS_RANK[task.status] || 0) < 3) return true;
    if (task.status !== 'Settled') return false;
    return (isClient && Number(task.client_payout_stroops) > 0) || (isFreelancer && Number(task.freelancer_payout_stroops) > 0);
  });
};

const WRITE_ONCE_FIELDS = [
  'on_chain_task_id',
  'contract_id',
  'client_wallet',
  'freelancer_wallet',
  'tx_hash',
  'release_tx_hash',
  'refund_tx_hash',
  'settlement_tx_hash',
  'accept_deadline',
  'review_window_secs',
  'arbitrator_wallet',
  'explorer_url',
  'freelancer_id',
  'completed_at',
];

const hasDeliverableProof = (task) => Boolean(
  task?.proof_attached ||
  task?.submitted_at ||
  task?.github_pr_url ||
  task?.doc_url ||
  task?.loom_url
);

/** True while the task has an open dispute: raised, and not resolved since. */
export const isDisputeActive = (task) => {
  if (!task) return false;
  const disputed = time(task.disputed_at);
  if (disputed) return disputed > time(task.dispute_resolved_at);
  return task.status === 'Disputed';
};

/**
 * The stage an Escrow v1 task is in. The v1 contract only knows "released or not", so accepting, submitting work
 * and pausing were always notes saved by the app; the stage is worked out from those notes. Finished, failed and
 * confirming tasks keep their saved status, because only Stellar decides those.
 */
export const v1Stage = (task) => {
  const rank = STATUS_RANK[task?.status] || 0;
  if (rank < 1 || rank >= 3) return task?.status;
  if (isDisputeActive(task)) return 'Disputed';
  if (hasDeliverableProof(task) || task.status === 'Under Review') return 'Under Review';
  return task.freelancer_id || rank > 1 ? 'In Progress' : 'Available';
};

const chainLedger = (task) => Number(task?.chain_ledger) || 0;

/** Merges two copies of the same task (current = what this device has, incoming = the update). */
export const mergeTaskRecords = (current, incoming) => {
  // Both were copied from Stellar, at different ledgers: the later one is the truth, whatever the stages are.
  if (chainLedger(current) !== chainLedger(incoming)) {
    const [older, newer] = chainLedger(current) < chainLedger(incoming) ? [current, incoming] : [incoming, current];
    const winner = { ...older, ...newer };
    for (const field of WRITE_ONCE_FIELDS) winner[field] = winner[field] || older?.[field] || null;
    return winner;
  }

  const currentRank = STATUS_RANK[current?.status] || 0;
  const incomingRank = STATUS_RANK[incoming?.status] || 0;

  let base;
  let fallback;
  if (currentRank > incomingRank) {
    base = current;
    fallback = incoming;
  } else if (incomingRank > currentRank) {
    base = incoming;
    fallback = current;
  } else if (latestRecordTime(incoming) < latestRecordTime(current)) {
    base = current;
    fallback = incoming;
  } else {
    base = incoming;
    fallback = current;
  }

  const winner = { ...fallback, ...base };
  for (const field of WRITE_ONCE_FIELDS) {
    const baseVal = winner[field];
    const fallbackVal = fallback?.[field];
    if ((baseVal === null || baseVal === undefined || baseVal === '') && fallbackVal !== null && fallbackVal !== undefined && fallbackVal !== '') {
      winner[field] = fallbackVal;
    }
  }

  // Keep the most recent dispute and resolution from either copy, then derive the status and reason from them.
  const currentDisputed = time(current?.disputed_at);
  const incomingDisputed = time(incoming?.disputed_at);
  winner.disputed_at = latest(current?.disputed_at, incoming?.disputed_at);
  winner.dispute_resolved_at = latest(current?.dispute_resolved_at, incoming?.dispute_resolved_at);
  if (winner.disputed_at) {
    if (incomingDisputed > currentDisputed && incoming?.dispute_reason) {
      winner.dispute_reason = incoming.dispute_reason;
    } else if (currentDisputed > incomingDisputed && current?.dispute_reason) {
      winner.dispute_reason = current.dispute_reason;
    } else if (incomingDisputed === currentDisputed && incoming?.dispute_reason) {
      winner.dispute_reason = incoming.dispute_reason;
    } else if (current?.dispute_reason) {
      winner.dispute_reason = current.dispute_reason;
    }
  }

  if ((STATUS_RANK[winner.status] || 0) < 3) {
    if (isDisputeActive(winner)) {
      winner.status = 'Disputed';
    } else if (winner.status === 'Disputed') {
      winner.status = hasDeliverableProof(winner) ? 'Under Review' : 'In Progress';
    }
  }
  return winner;
};
