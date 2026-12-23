/**
 * Pure helpers that route a task to the escrow contract it was funded on (Sprint 2 D3.4).
 *
 * A task keeps the contract it was funded on for its whole life: legacy rows (no contract_id, or the v1
 * contract) keep the v1 flow, and rows bound to Escrow v2 use the v2 entry points. Rows bound to any
 * other contract are never signed for.
 */

import {
  GIGPAY_ESCROW_CONTRACT_ID,
  resolveTaskContractId,
  resolveTaskContractVersion,
  isValidStellarAddress,
} from './stellar.js';
import { parseV2ContractError } from './escrowV2.js';
import { isNonEvidenceHash } from './ledgerIntegrity.js';

/**
 * Whether a task belongs in this app's task list. Tasks on any supported escrow contract (v1 or v2) stay
 * visible, so switching the default contract never hides older escrows. A task on the contract this build
 * is configured for also stays visible (local networks and tests); actions on an unsupported contract
 * still fail closed through resolveTaskContractVersion.
 */
export const isTaskContractInScope = (task, configuredContractId = GIGPAY_ESCROW_CONTRACT_ID) => {
  if (!task || typeof task !== 'object') return false;
  if (resolveTaskContractId(task) !== null) return true;
  const raw = typeof task.contract_id === 'string' ? task.contract_id.trim() : '';
  return Boolean(raw) && raw === configuredContractId;
};

export const isV2Task = (task) => Boolean(task) && resolveTaskContractVersion(task) === 'v2';

export const isV2ContractId = (contractId) =>
  typeof contractId === 'string' && contractId.trim() !== '' && resolveTaskContractVersion({ contract_id: contractId }) === 'v2';

/** Seconds since epoch to the ISO timestamp the tasks table stores. */
export const secsToIso = (secs) => {
  const n = Number(secs);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
};

/** The v2 deadline columns written when a v2 task row is created. */
export const v2DeadlineColumns = (terms) => {
  if (!terms) return {};
  const columns = {};
  const accept = secsToIso(terms.acceptDeadline);
  const delivery = secsToIso(terms.deliveryDeadline);
  if (accept) columns.accept_deadline = accept;
  if (delivery) columns.delivery_deadline = delivery;
  const review = Number(terms.reviewWindowSecs);
  if (Number.isFinite(review) && review > 0) columns.review_window_secs = review;
  return columns;
};

export const PROOF_REQUIRED_MESSAGE = 'Add at least one work link or a short note before submitting.';

/**
 * The deliverable record whose SHA-256 goes on-chain with submit_work. Field order does not matter
 * (hashPayloadToBytes32 sorts keys); empty fields are stored as null so the same deliverables always
 * produce the same hash.
 */
export const buildV2ProofPayload = ({ githubPrUrl = null, docUrl = null, loomUrl = null, notes = '' } = {}) => {
  const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const payload = {
    v: 1,
    github_pr_url: clean(githubPrUrl),
    doc_url: clean(docUrl),
    loom_url: clean(loomUrl),
    submission_notes: clean(notes),
  };
  if (!payload.github_pr_url && !payload.doc_url && !payload.loom_url && !payload.submission_notes) {
    throw new Error(PROOF_REQUIRED_MESSAGE);
  }
  return payload;
};

const shortAddress = (addr) => `${addr.slice(0, 4)}…${addr.slice(-4)}`;

/**
 * The wallet that must sign a v2 action for this task. The contract fixes the client and freelancer at
 * funding time, so the connected wallet has to be that exact party; anything else fails before signing.
 * role: 'client' | 'freelancer' | 'party' (either one, e.g. raising a dispute).
 */
export const requireV2PartyWallet = (task, viewerWallet, role, { offlineDemo = false } = {}) => {
  const client = isValidStellarAddress(task?.client_wallet) ? task.client_wallet : null;
  const freelancer = isValidStellarAddress(task?.freelancer_wallet) ? task.freelancer_wallet : null;

  if (offlineDemo) {
    if (role === 'client') return client || viewerWallet;
    if (role === 'freelancer') return freelancer || viewerWallet;
    return viewerWallet || client || freelancer;
  }

  if (role === 'party') {
    if (viewerWallet && (viewerWallet === client || viewerWallet === freelancer)) return viewerWallet;
    throw new Error("Connect the client or freelancer wallet for this task to continue. Nothing was sent.");
  }

  const expected = role === 'client' ? client : freelancer;
  if (!expected) {
    throw new Error(`GigPay doesn't have this task's ${role} wallet on record, so nothing was sent. Refresh and try again.`);
  }
  if (viewerWallet !== expected) {
    throw new Error(`Connect the ${role} wallet for this task (${shortAddress(expected)}) to continue. Nothing was sent.`);
  }
  return expected;
};

export const SIMULATION_ON_REAL_ESCROW_MESSAGE =
  'This escrow is real on Stellar, but this is a simulation session, so nothing was sent. Sign in with your own account and wallet to act on it.';

/**
 * Whether a v2 action on this task runs in simulation. A simulation session (offline demo, Dual-Role
 * Sandbox) never reaches Stellar, so it may only act on tasks that were never funded for real: on a real
 * escrow it could only report a result that didn't happen. Fails closed for a task with a real funding hash.
 */
export const v2SimulationModeFor = (task, simulationSession) => {
  if (!simulationSession) return false;
  if (!isNonEvidenceHash(task?.tx_hash)) throw new Error(SIMULATION_ON_REAL_ESCROW_MESSAGE);
  return true;
};

/** Which side of the escrow the connected wallet is on, or null. */
export const v2PartyRole = (task, viewerWallet) => {
  if (!viewerWallet) return null;
  if (viewerWallet === task?.client_wallet) return 'client';
  if (viewerWallet === task?.freelancer_wallet) return 'freelancer';
  return null;
};

/** Replaces a raw Soroban contract error with its plain-English message; other errors pass through. */
export const toFriendlyV2Error = (err) => {
  const parsed = parseV2ContractError(err);
  if (!parsed) return err instanceof Error ? err : new Error(String(err?.message || err));
  const friendly = new Error(parsed.message);
  friendly.v2Code = parsed.code;
  friendly.cause = err;
  return friendly;
};

/** True when a transaction hash is a confirmed on-chain hash the database will accept as proof. */
export const isConfirmedTxHash = (hash) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash);
