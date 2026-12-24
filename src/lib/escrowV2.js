/**
 * Pure-ESM Soroban Escrow v2 adapter (contracts/gigpay_escrow_v2).
 *
 * Uses @stellar/stellar-sdk + Web Crypto SHA-256 directly (zero Node `buffer` polyfill so Vite
 * production builds stay lightweight and polyfill-free). Network calls accept { contractId,
 * networkPassphrase, server } overrides for tests and local networks; GigPay runs on Stellar Testnet only.
 */

import * as StellarSdk from '@stellar/stellar-sdk';
import {
  V2_ESCROW_CONTRACT_ID,
  NATIVE_SAC_CONTRACT_ID,
  STELLAR_NETWORK_PASSPHRASE,
  NETWORK_RPC_TIMEOUT_MS,
  sorobanServer,
  parseXlmToStroops,
  requireWalletAfterRemoval,
  ensureEphemeralAccountFunded,
  isSimulatorWallet,
  practiceWalletFundingProblem,
  validateEscrowParties,
  checkBalanceSufficiency,
  checkFreelancerPayoutAccount,
  buildExplorerTxUrl,
  isValidStellarAddress,
  isOfflineMode,
  signAndSubmitSorobanOperation,
  DEMO_FREELANCER_KEY,
  DEMO_FUND_TX_HASH,
  DEMO_RELEASE_TX_HASH,
} from './stellar.js';
import { isOfflineDemoEnabled } from './env.js';

export { V2_ESCROW_CONTRACT_ID };

export const V2_LIMITS = Object.freeze({
  CONTRACT_VERSION: 2,
  MAX_ALLOWED_TOKENS: 16,
  MAX_DISPUTES_PER_PARTY: 3,
  MAX_PROOF_REVISIONS: 5,
  MIN_ACCEPT_WINDOW_SECS: 3_600,
  MAX_ACCEPT_WINDOW_SECS: 2_592_000,
  MIN_DELIVERY_WINDOW_SECS: 3_600,
  MAX_DELIVERY_WINDOW_SECS: 15_552_000,
  MIN_REVIEW_WINDOW_SECS: 259_200,
  MAX_REVIEW_WINDOW_SECS: 2_592_000,
  RESUME_DELIVERY_GRACE_SECS: 259_200,
  RESUME_REVIEW_GRACE_SECS: 259_200,
  DISPUTE_ESCALATION_DELAY_SECS: 259_200,
  MIN_ESCROW_STROOPS: 1_000_000n,
  CLOCK_SKEW_BUFFER_SECS: 300,
});

/** Windows GigPay asks for when it funds a v2 escrow (the rules summary on Fund and Accept quotes them). */
export const V2_DEFAULT_WINDOWS = Object.freeze({
  ACCEPT_SECS: 48 * 3600,
  DELIVERY_SECS: 7 * 86400,
  REVIEW_SECS: V2_LIMITS.MIN_REVIEW_WINDOW_SECS,
});

export const V2_TASK_STATUS = Object.freeze({
  Funded: 0,
  Accepted: 1,
  Submitted: 2,
  Disputed: 3,
  Released: 4,
  Refunded: 5,
  Settled: 6,
});

export const V2_STATUS_NAMES = Object.freeze([
  'Funded',
  'Accepted',
  'Submitted',
  'Disputed',
  'Released',
  'Refunded',
  'Settled',
]);

export const V2_ERROR_MAP = Object.freeze({
  1: { name: 'Unauthorized', message: 'Your connected wallet is not authorized to perform this escrow action.' },
  2: { name: 'FundingPaused', message: 'New escrow funding is temporarily paused on this contract. Existing escrows remain active.' },
  3: { name: 'InvalidAmount', message: 'Escrow amount must be a valid positive number.' },
  4: { name: 'AmountBelowMinimum', message: 'Escrow amount is below the contract minimum (0.1 XLM on Testnet).' },
  5: { name: 'SelfDealingNotAllowed', message: 'Client and freelancer wallet addresses must be different.' },
  6: { name: 'InvalidPartyAddress', message: 'Client or freelancer address cannot be the escrow contract address.' },
  7: { name: 'TokenNotAllowed', message: 'This token is not allowlisted on the escrow contract.' },
  8: { name: 'InvalidToken', message: 'Invalid token contract address.' },
  9: { name: 'EmptyAllowlist', message: 'At least one allowed token must remain configured on the contract.' },
  10: { name: 'TokenAllowlistFull', message: 'Contract token allowlist is full (maximum 16 tokens).' },
  11: { name: 'InvalidAdmin', message: 'Invalid admin address.' },
  12: { name: 'PendingAdminMissing', message: 'No pending admin transfer exists on this contract.' },
  13: { name: 'InvalidArbitrator', message: 'Arbitrator address must be distinct from the client, freelancer, and contract.' },
  14: { name: 'InvalidDeadline', message: 'Escrow acceptance or delivery deadline is outside the allowed contract window.' },
  15: { name: 'InvalidReviewWindow', message: 'Review window must be between 72 hours and 30 days.' },
  16: { name: 'CounterOverflow', message: 'Contract task or proposal counter reached its maximum safe value.' },
  17: { name: 'UnsupportedTokenBehavior', message: 'This token did not transfer the exact escrow amount and is unsupported.' },
  18: { name: 'TaskNotFound', message: 'This escrow ID was not found on the v2 contract.' },
  19: { name: 'InvalidState', message: 'This action is no longer valid for the escrow’s current on-chain status. Refresh to see the latest state.' },
  20: { name: 'TaskDisputed', message: 'This escrow is frozen on-chain because a dispute is open. Resolve or settle the dispute before funds can move.' },
  21: { name: 'DeadlineExpired', message: 'The on-chain deadline for this step has already expired.' },
  22: { name: 'DeadlineNotReached', message: 'The on-chain countdown has not expired yet. Wait until the timer reaches zero.' },
  23: { name: 'MaxRevisionsReached', message: 'Maximum deliverable revisions (5) reached for this escrow.' },
  24: { name: 'ProofHashMismatch', message: 'Deliverables changed on-chain since you loaded this task. Refresh and review the latest submission before approving.' },
  25: { name: 'MaxDisputesReached', message: 'You have reached the maximum number of disputes (3) allowed per party on this escrow.' },
  26: { name: 'InvalidSplit', message: 'Split settlement amounts must be non-negative and add up to the exact escrow amount.' },
  27: { name: 'NoActiveProposal', message: 'There is no active split settlement proposal to accept.' },
  28: { name: 'ProposalMismatch', message: 'The split settlement proposal changed while you were reviewing it. Refresh to see the latest offer.' },
  29: { name: 'ArbitrationNotEnabled', message: 'This escrow was funded without an opt-in arbitrator.' },
  30: { name: 'EscalationDelayNotElapsed', message: 'Arbitration cannot be invoked until 72 hours after the dispute was raised.' },
  31: { name: 'NothingToClaim', message: 'There is no remaining payout left to claim for this wallet.' },
  32: { name: 'EmptyHash', message: 'Proof or dispute reason hash cannot be empty.' },
});

/** Extracts an EscrowError (#1..#32) from a Soroban simulation/host error, or returns null. */
export const parseV2ContractError = (error) => {
  if (!error) return null;
  const raw = typeof error === 'string' ? error : (error.message || JSON.stringify(error));
  const match = /Error\(Contract,\s*#(\d+)\)/i.exec(raw);
  if (!match) return null;
  const code = Number(match[1]);
  const entry = V2_ERROR_MAP[code];
  if (!entry) return null;
  return { code, name: entry.name, message: entry.message };
};

export const normalizeV2StatusName = (raw) => {
  if (typeof raw === 'string' && V2_STATUS_NAMES.includes(raw)) return raw;
  if (Array.isArray(raw) && raw.length > 0 && V2_STATUS_NAMES.includes(String(raw[0]))) {
    return String(raw[0]);
  }
  const num = Number(raw);
  if (Number.isInteger(num) && num >= 0 && num < V2_STATUS_NAMES.length) {
    return V2_STATUS_NAMES[num];
  }
  return 'Funded';
};

export const mapV2StatusToAppStatus = (status) => {
  switch (normalizeV2StatusName(status)) {
    case 'Funded': return 'Available';
    case 'Accepted': return 'In Progress';
    case 'Submitted': return 'Under Review';
    case 'Disputed': return 'Disputed';
    case 'Released': return 'Completed';
    case 'Refunded': return 'Refunded';
    case 'Settled': return 'Settled';
    default: return 'Available';
  }
};

export const bytesToHex = (bytes) => {
  if (!bytes) return null;
  if (typeof bytes === 'string') {
    const clean = bytes.trim().toLowerCase().replace(/^0x/, '');
    return /^[0-9a-f]{64}$/.test(clean) ? clean : null;
  }
  const view = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  if (view.length !== 32) return null;
  return Array.from(view, (b) => b.toString(16).padStart(2, '0')).join('');
};

export const hexToBytes32 = (hex) => {
  const clean = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new Error('Hash must be a 64-character hex string (32 bytes).');
  }
  const out = new Uint8Array(32);
  let nonZero = false;
  for (let i = 0; i < 32; i++) {
    const byte = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    out[i] = byte;
    if (byte !== 0) nonZero = true;
  }
  if (!nonZero) {
    throw new Error(V2_ERROR_MAP[32].message);
  }
  return out;
};

const canonicalStringify = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`;
};

/** Hashes any string or structured payload into a non-zero 32-byte SHA-256 Uint8Array + hex string. */
export const hashPayloadToBytes32 = async (payload) => {
  const text = typeof payload === 'string' ? payload.trim() : canonicalStringify(payload ?? {});
  if (!text) {
    throw new Error(V2_ERROR_MAP[32].message);
  }
  const encoded = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  const bytes = new Uint8Array(digest);
  const hex = bytesToHex(bytes);
  return { bytes, hex };
};

const toOptionAddressScVal = (address) =>
  address ? StellarSdk.nativeToScVal(address, { type: 'address' }) : StellarSdk.xdr.ScVal.scvVoid();

const toOptionBytes32ScVal = (bytesOrHex) => {
  if (!bytesOrHex) return StellarSdk.xdr.ScVal.scvVoid();
  const bytes = bytesOrHex instanceof Uint8Array ? bytesOrHex : hexToBytes32(bytesOrHex);
  return StellarSdk.xdr.ScVal.scvBytes(bytes);
};

const toU64TaskId = (value) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'bigint') return value > 0n ? value : null;
  const str = String(value).trim();
  if (!/^\d+$/.test(str)) return null;
  const bi = BigInt(str);
  return bi > 0n ? bi : null;
};

const toOptionalNumber = (v) => (v === null || v === undefined ? null : Number(v));
const toOptionalBigInt = (v) => (v === null || v === undefined ? null : BigInt(v));

export const normalizeV2Task = (raw) => {
  if (!raw) return null;
  const statusName = normalizeV2StatusName(raw.status);
  return {
    id: Number(raw.id),
    idBigInt: BigInt(raw.id),
    client: String(raw.client),
    freelancer: String(raw.freelancer),
    arbitrator: raw.arbitrator ? String(raw.arbitrator) : null,
    token: String(raw.token),
    amountStroops: BigInt(raw.amount),
    amount: Number(BigInt(raw.amount)) / 1e7,
    status: V2_TASK_STATUS[statusName],
    statusName,
    appStatus: mapV2StatusToAppStatus(statusName),
    fundedAt: Number(raw.funded_at),
    acceptDeadline: Number(raw.accept_deadline),
    deliveryDeadline: Number(raw.delivery_deadline),
    reviewWindowSecs: Number(raw.review_window_secs),
    acceptedAt: toOptionalNumber(raw.accepted_at),
    submittedAt: toOptionalNumber(raw.submitted_at),
    reviewDeadline: toOptionalNumber(raw.review_deadline),
    remainingReviewSecs: toOptionalNumber(raw.remaining_review_secs),
    proofHashHex: bytesToHex(raw.proof_hash),
    revisionCount: Number(raw.revision_count ?? 0),
    disputedBy: raw.disputed_by ? String(raw.disputed_by) : null,
    disputedAt: toOptionalNumber(raw.disputed_at),
    disputeReasonHashHex: bytesToHex(raw.dispute_reason_hash),
    clientDisputeCount: Number(raw.client_dispute_count ?? 0),
    freelancerDisputeCount: Number(raw.freelancer_dispute_count ?? 0),
    proposalNonce: Number(raw.proposal_nonce ?? 0),
    proposalProposer: raw.proposal_proposer ? String(raw.proposal_proposer) : null,
    proposalClientStroops: toOptionalBigInt(raw.proposal_client_amt),
    proposalFreelancerStroops: toOptionalBigInt(raw.proposal_fl_amt),
    rulingHashHex: bytesToHex(raw.ruling_hash),
    clientPayoutStroops: BigInt(raw.client_payout ?? 0),
    freelancerPayoutStroops: BigInt(raw.freelancer_payout ?? 0),
    settledAt: toOptionalNumber(raw.settled_at),
  };
};

/**
 * Pure deterministic UI action & countdown state machine derived strictly from live on-chain v2 task state.
 * Never makes network calls so dashboards and tests share identical eligibility rules.
 */
export const deriveV2ActionState = (onChainTask, viewerWallet, nowSecs = Math.floor(Date.now() / 1000)) => {
  const empty = {
    role: 'observer',
    statusName: null,
    canCancel: false,
    canAccept: false,
    arbitratorBlocked: false,
    canSubmitWork: false,
    canApprove: false,
    canClaimDeliveryTimeout: false,
    canClaimReviewTimeout: false,
    canRaiseDispute: false,
    canResolveDispute: false,
    canRefundByFreelancer: false,
    canProposeSettlement: false,
    canAcceptSettlement: false,
    canClaimPayout: false,
    claimableStroops: 0n,
    remainingRevisions: 0,
    remainingDisputes: 0,
    countdown: null,
  };
  if (!onChainTask) return empty;

  const isClient = Boolean(viewerWallet && viewerWallet === onChainTask.client);
  const isFreelancer = Boolean(viewerWallet && viewerWallet === onChainTask.freelancer);
  const isArbitrator = Boolean(viewerWallet && onChainTask.arbitrator && viewerWallet === onChainTask.arbitrator);
  const role = isClient ? 'client' : (isFreelancer ? 'freelancer' : (isArbitrator ? 'arbitrator' : 'observer'));

  const statusName = onChainTask.statusName;
  const now = Number(nowSecs);
  const remainingRevisions = Math.max(0, V2_LIMITS.MAX_PROOF_REVISIONS - (onChainTask.revisionCount || 0));
  const usedDisputes = isClient
    ? (onChainTask.clientDisputeCount || 0)
    : (isFreelancer ? (onChainTask.freelancerDisputeCount || 0) : V2_LIMITS.MAX_DISPUTES_PER_PARTY);
  const remainingDisputes = Math.max(0, V2_LIMITS.MAX_DISPUTES_PER_PARTY - usedDisputes);

  const claimableStroops = statusName === 'Settled'
    ? (isClient ? onChainTask.clientPayoutStroops : (isFreelancer ? onChainTask.freelancerPayoutStroops : 0n))
    : 0n;

  const hasActiveProposal = statusName === 'Disputed' &&
    Boolean(onChainTask.proposalProposer) &&
    onChainTask.proposalClientStroops !== null &&
    onChainTask.proposalFreelancerStroops !== null;

  // Testnet pilot runs in non-custodial two-party mode (docs/CONTRACT_V2_SPEC.md). An escrow funded with an
  // arbitrator lets a third address rule on the split after a dispute, so GigPay never offers to accept one.
  const arbitratorBlocked = Boolean(onChainTask.arbitrator);

  let countdown = null;
  if (statusName === 'Funded') {
    const rem = onChainTask.acceptDeadline - now;
    countdown = {
      kind: 'accept',
      deadlineUnix: onChainTask.acceptDeadline,
      remainingSecs: Math.max(0, rem),
      expired: rem <= 0,
      paused: false,
      label: rem > 0 ? 'Accept closes in' : 'Accept window expired',
    };
  } else if (statusName === 'Accepted') {
    const rem = onChainTask.deliveryDeadline - now;
    countdown = {
      kind: 'delivery',
      deadlineUnix: onChainTask.deliveryDeadline,
      remainingSecs: Math.max(0, rem),
      expired: rem < 0,
      paused: false,
      label: rem >= 0 ? 'Delivery due in' : 'Delivery overdue — refund claimable',
    };
  } else if (statusName === 'Submitted' && onChainTask.reviewDeadline) {
    const rem = onChainTask.reviewDeadline - now;
    countdown = {
      kind: 'review',
      deadlineUnix: onChainTask.reviewDeadline,
      remainingSecs: Math.max(0, rem),
      expired: rem < 0,
      paused: false,
      label: rem >= 0 ? 'Review window ends in' : 'Review window ended — payout claimable',
    };
  } else if (statusName === 'Disputed') {
    countdown = {
      kind: 'disputed',
      deadlineUnix: null,
      remainingSecs: 0,
      expired: false,
      paused: true,
      label: 'Paused on-chain (disputed)',
    };
  }

  return {
    role,
    statusName,
    canCancel: isClient && statusName === 'Funded',
    canAccept: isFreelancer && !arbitratorBlocked && statusName === 'Funded' && now <= onChainTask.acceptDeadline,
    arbitratorBlocked,
    canSubmitWork: isFreelancer && (
      (statusName === 'Accepted' && now <= onChainTask.deliveryDeadline) ||
      (statusName === 'Submitted' && onChainTask.reviewDeadline != null && now <= onChainTask.reviewDeadline && remainingRevisions > 0)
    ),
    canApprove: isClient && (statusName === 'Accepted' || statusName === 'Submitted'),
    canClaimDeliveryTimeout: isClient && statusName === 'Accepted' && now > onChainTask.deliveryDeadline,
    canClaimReviewTimeout: isFreelancer && statusName === 'Submitted' && onChainTask.reviewDeadline != null && now > onChainTask.reviewDeadline,
    canRaiseDispute: (isClient || isFreelancer) && remainingDisputes > 0 && (
      (statusName === 'Accepted' && now <= onChainTask.deliveryDeadline) ||
      (statusName === 'Submitted' && onChainTask.reviewDeadline != null && now <= onChainTask.reviewDeadline)
    ),
    canResolveDispute: statusName === 'Disputed' && Boolean(viewerWallet && onChainTask.disputedBy === viewerWallet),
    canRefundByFreelancer: isFreelancer && (statusName === 'Accepted' || statusName === 'Submitted' || statusName === 'Disputed'),
    canProposeSettlement: (isClient || isFreelancer) && statusName === 'Disputed',
    canAcceptSettlement: (isClient || isFreelancer) && hasActiveProposal && onChainTask.proposalProposer !== viewerWallet,
    canClaimPayout: statusName === 'Settled' && claimableStroops > 0n,
    claimableStroops,
    remainingRevisions,
    remainingDisputes,
    countdown,
  };
};

/**
 * Fail-closed check that a Supabase task row describes the same escrow as the live v2 task it points to.
 * v2 fund_task fixes amount, client and freelancer at funding time, so any difference (or a missing DB
 * value) means the row cannot be trusted and every action must stay disabled.
 * Returns null when they match, or a plain-language message naming the first mismatched field.
 */
export const checkV2TaskBinding = (task, onChainTask) => {
  if (!task || !onChainTask) return 'Live escrow details are not available yet.';

  let dbStroops = null;
  try {
    dbStroops = parseXlmToStroops(task.amount);
  } catch {
    dbStroops = null;
  }
  if (dbStroops === null || dbStroops !== onChainTask.amountStroops) {
    return 'The task amount in GigPay does not match the amount locked on-chain. Actions are disabled.';
  }

  const dbClient = typeof task.client_wallet === 'string' ? task.client_wallet.trim() : '';
  if (!dbClient || dbClient !== onChainTask.client) {
    return 'The client wallet in GigPay does not match the wallet that funded this escrow on-chain. Actions are disabled.';
  }

  const dbFreelancer = typeof task.freelancer_wallet === 'string' ? task.freelancer_wallet.trim() : '';
  if (!dbFreelancer || dbFreelancer !== onChainTask.freelancer) {
    return 'The freelancer wallet in GigPay does not match the payout wallet fixed on-chain. Actions are disabled.';
  }

  return null;
};

// Default read-only simulation account (never signs or spends gas).
const DEFAULT_READ_SOURCE = 'GAXX2PXI2HLKSOULUQGADC5II24UW3IRKSL65UWROLIWIBQSHMZVBAYG';

const simulateV2Read = async (
  method,
  scArgs = [],
  {
    contractId = V2_ESCROW_CONTRACT_ID,
    networkPassphrase = STELLAR_NETWORK_PASSPHRASE,
    server = sorobanServer,
    readSource = DEFAULT_READ_SOURCE,
  } = {}
) => {
  if (isOfflineMode() && server === sorobanServer) return null;
  const tx = new StellarSdk.TransactionBuilder(new StellarSdk.Account(readSource, '0'), {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase,
  })
    .addOperation(new StellarSdk.Contract(contractId).call(method, ...scArgs))
    .setTimeout(60)
    .build();

  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => reject(new Error('TIMEOUT')), NETWORK_RPC_TIMEOUT_MS);
  });
  const sim = await Promise.race([server.simulateTransaction(tx), timeoutPromise]).finally(() => {
    clearTimeout(timerId);
  });

  if (StellarSdk.rpc.Api.isSimulationError(sim)) {
    const parsed = parseV2ContractError(sim.error);
    if (parsed?.code === 18) return null; // TaskNotFound
    throw new Error(parsed ? parsed.message : `Soroban v2 read ${method} failed: ${sim.error}`);
  }
  if (!sim?.result?.retval) throw new Error(`Soroban v2 read ${method} returned no value`);
  return { retval: StellarSdk.scValToNative(sim.result.retval), sim };
};

export const getV2Config = async (opts = {}) => {
  const res = await simulateV2Read('get_config', [], opts);
  if (!res) return null;
  const c = res.retval;
  return {
    version: Number(c.version),
    admin: c.admin ? String(c.admin) : null,
    pendingAdmin: c.pending_admin ? String(c.pending_admin) : null,
    fundingPaused: Boolean(c.funding_paused),
    minEscrowAmountStroops: BigInt(c.min_escrow_amount),
    allowedTokens: Array.isArray(c.allowed_tokens) ? c.allowed_tokens.map(String) : [],
  };
};

export const getV2TaskCounter = async (opts = {}) => {
  const res = await simulateV2Read('get_task_counter', [], opts);
  return res ? Number(res.retval) : 0;
};

export const getV2TotalLocked = async (tokenAddress = NATIVE_SAC_CONTRACT_ID, opts = {}) => {
  const res = await simulateV2Read(
    'get_total_locked',
    [StellarSdk.nativeToScVal(tokenAddress, { type: 'address' })],
    opts
  );
  return res ? BigInt(res.retval) : 0n;
};

export const getV2Task = async (onChainTaskId, opts = {}) => {
  const id = toU64TaskId(onChainTaskId);
  if (id === null) return null;
  const res = await simulateV2Read(
    'get_task',
    [StellarSdk.nativeToScVal(id, { type: 'u64' })],
    opts
  );
  return res ? normalizeV2Task(res.retval) : null;
};

export const V2_RECOVERY_SCAN_LIMIT = 100;
export const V2_RECOVERY_SCAN_BATCH = 10;

/**
 * Reverse-scans from get_task_counter() down at most maxScan (default 100) for Confirming recovery,
 * reading batchSize tasks at a time. Returns an ID only when exactly one Funded escrow matches.
 */
export const findFundedV2EscrowId = async (
  { clientWallet, freelancerWallet, amount, tokenAddress = NATIVE_SAC_CONTRACT_ID },
  {
    readCounter = getV2TaskCounter,
    readTask = getV2Task,
    maxScan = V2_RECOVERY_SCAN_LIMIT,
    batchSize = V2_RECOVERY_SCAN_BATCH,
  } = {}
) => {
  let stroops = null;
  try {
    stroops = parseXlmToStroops(amount);
  } catch {
    stroops = null;
  }
  if (!clientWallet || !freelancerWallet || stroops === null) return null;
  const counter = Number(await readCounter());
  if (!Number.isInteger(counter) || counter <= 0) return null;
  const floor = Math.max(1, counter - Math.max(1, Math.floor(maxScan)) + 1);
  const step = Math.max(1, Math.floor(batchSize));
  const matches = [];
  for (let top = counter; top >= floor; top -= step) {
    const ids = [];
    for (let id = top; id >= Math.max(floor, top - step + 1); id--) ids.push(id);
    const tasks = await Promise.all(ids.map((id) => readTask(id)));
    tasks.forEach((t, i) => {
      if (
        t &&
        t.client === clientWallet &&
        t.freelancer === freelancerWallet &&
        t.amountStroops === stroops &&
        t.token === tokenAddress &&
        t.statusName === 'Funded'
      ) {
        matches.push(ids[i]);
      }
    });
    if (matches.length > 1) return null;
  }
  return matches.length === 1 ? matches[0] : null;
};

/** Computes clock-skew-safe v2 deadline parameters from user preset windows. */
export const buildV2Deadlines = ({
  acceptWindowSecs = V2_DEFAULT_WINDOWS.ACCEPT_SECS,
  deliveryWindowSecs = V2_DEFAULT_WINDOWS.DELIVERY_SECS,
  reviewWindowSecs = V2_DEFAULT_WINDOWS.REVIEW_SECS,
  nowSecs = Math.floor(Date.now() / 1000),
} = {}) => {
  const buf = V2_LIMITS.CLOCK_SKEW_BUFFER_SECS;
  const clampedAccept = Math.min(
    V2_LIMITS.MAX_ACCEPT_WINDOW_SECS - buf,
    Math.max(V2_LIMITS.MIN_ACCEPT_WINDOW_SECS + buf, Math.floor(Number(acceptWindowSecs) || 0))
  );
  const acceptDeadline = nowSecs + clampedAccept;
  const minDeliverySpan = V2_LIMITS.MIN_DELIVERY_WINDOW_SECS + buf;
  const maxDeliverySpan = Math.max(minDeliverySpan, V2_LIMITS.MAX_DELIVERY_WINDOW_SECS - clampedAccept - buf);
  const clampedDelivery = Math.min(
    maxDeliverySpan,
    Math.max(minDeliverySpan, Math.floor(Number(deliveryWindowSecs) || 0))
  );
  const deliveryDeadline = acceptDeadline + clampedDelivery;
  const clampedReview = Math.min(
    V2_LIMITS.MAX_REVIEW_WINDOW_SECS,
    Math.max(V2_LIMITS.MIN_REVIEW_WINDOW_SECS, Math.floor(Number(reviewWindowSecs) || 0))
  );
  return {
    acceptDeadline,
    deliveryDeadline,
    reviewWindowSecs: clampedReview,
  };
};

// ---------------------------------------------------------------------------
// Write Entrypoint Submitters (reusing the shared confirmation screen and signer)
// ---------------------------------------------------------------------------

export const submitV2FundTask = async (
  {
    clientAddress,
    freelancerAddress,
    amount,
    tokenAddress = NATIVE_SAC_CONTRACT_ID,
    acceptDeadline,
    deliveryDeadline,
    reviewWindowSecs = V2_LIMITS.MIN_REVIEW_WINDOW_SECS,
    arbitrator = null,
    contractId = V2_ESCROW_CONTRACT_ID,
    offlineDemo = false,
  },
  {
    checkPayout = checkFreelancerPayoutAccount,
    checkBalance = checkBalanceSufficiency,
    onSigned = null,
    execute = signAndSubmitSorobanOperation,
  } = {}
) => {
  const stroops = parseXlmToStroops(amount);
  if (stroops < V2_LIMITS.MIN_ESCROW_STROOPS) {
    throw new Error(V2_ERROR_MAP[4].message);
  }
  // Offline demo / Dual-Role Sandbox (the same test signAndSubmitSorobanOperation uses): nothing reaches
  // Stellar, so there are no network checks and a blank payout uses the demo freelancer key, as on v1.
  // A real escrow never falls back to it: it needs the freelancer's own address.
  const simulationOnly = isV2SimulationOnly(offlineDemo);
  if (!simulationOnly) requireWalletAfterRemoval(clientAddress);
  const requestedPayout = typeof freelancerAddress === 'string' ? freelancerAddress.trim() : '';
  const payoutAddress = requestedPayout || (simulationOnly ? DEMO_FREELANCER_KEY : '');
  if (!simulationOnly || requestedPayout) {
    const parties = validateEscrowParties(clientAddress, payoutAddress);
    if (!parties.valid) throw new Error(parties.error);
  }
  if (arbitrator && !isValidStellarAddress(arbitrator)) {
    throw new Error(V2_ERROR_MAP[13].message);
  }

  const defaults = buildV2Deadlines({ reviewWindowSecs });
  const finalAccept = Number(acceptDeadline || defaults.acceptDeadline);
  const finalDelivery = Number(deliveryDeadline || defaults.deliveryDeadline);
  const finalReview = Number(reviewWindowSecs || defaults.reviewWindowSecs);

  let payoutWarning = null;
  if (!simulationOnly) {
    const payoutCheck = await checkPayout(payoutAddress);
    if (!payoutCheck.ok) throw new Error(payoutCheck.error);
    payoutWarning = payoutCheck.warning || null;
    let balanceCheck = await checkBalance(clientAddress, amount);
    if (!balanceCheck.sufficient && isSimulatorWallet(clientAddress)) {
      // The free faucet may not have funded this practice wallet yet: ask it again, and say so if it is still busy.
      if (!(await ensureEphemeralAccountFunded(clientAddress))) throw new Error(practiceWalletFundingProblem(clientAddress));
      balanceCheck = await checkBalance(clientAddress, amount);
    }
    if (!balanceCheck.sufficient) throw new Error(balanceCheck.error);
  }

  // In simulation the signer returns before using the operation, and demo keys (GBDEMO_…) aren't real
  // addresses, so the contract call is only built for a real escrow.
  const contract = new StellarSdk.Contract(contractId);
  const operation = simulationOnly ? null : contract.call(
    'fund_task',
    StellarSdk.nativeToScVal(clientAddress, { type: 'address' }),
    StellarSdk.nativeToScVal(payoutAddress, { type: 'address' }),
    StellarSdk.nativeToScVal(tokenAddress, { type: 'address' }),
    StellarSdk.nativeToScVal(stroops, { type: 'i128' }),
    StellarSdk.nativeToScVal(BigInt(finalAccept), { type: 'u64' }),
    StellarSdk.nativeToScVal(BigInt(finalDelivery), { type: 'u64' }),
    StellarSdk.nativeToScVal(BigInt(finalReview), { type: 'u64' }),
    toOptionAddressScVal(arbitrator)
  );

  const res = await execute({
    signerAddress: clientAddress,
    operation,
    offlineDemo: simulationOnly,
    onSigned: typeof onSigned === 'function'
      ? (info) => onSigned({
          ...info,
          clientAddress,
          freelancerAddress: payoutAddress,
          contractId,
          acceptDeadline: finalAccept,
          deliveryDeadline: finalDelivery,
          reviewWindowSecs: finalReview,
          arbitrator,
        })
      : null,
  });

  return {
    ...res,
    contractId,
    onChainTaskId: res.returnValue ? Number(res.returnValue) : null,
    clientAddress,
    freelancerAddress: payoutAddress,
    acceptDeadline: finalAccept,
    deliveryDeadline: finalDelivery,
    reviewWindowSecs: finalReview,
    arbitrator,
    payoutWarning,
    explorerUrl: res.explorerUrl ?? buildExplorerTxUrl(res.hash),
  };
};

// Offline demo / Dual-Role Sandbox (the signer's own test): nothing reaches Stellar. A demo-funded v2 task
// has no on-chain ID, so a placeholder lets the demo flow run; it is never sent. A real escrow without an
// ID still fails closed.
const isV2SimulationOnly = (offlineDemo) => Boolean(offlineDemo) || isOfflineDemoEnabled();
const resolveV2TaskId = (taskId, offlineDemo) => {
  const id = toU64TaskId(taskId);
  if (id !== null) return id;
  if (isV2SimulationOnly(offlineDemo)) return 0n;
  throw new Error(V2_ERROR_MAP[18].message);
};

const invokeTaskAction = async ({
  method,
  signerAddress,
  scArgs,
  contractId = V2_ESCROW_CONTRACT_ID,
  offlineDemo = false,
  execute = signAndSubmitSorobanOperation,
}) => {
  const operation = isV2SimulationOnly(offlineDemo) ? null : new StellarSdk.Contract(contractId).call(method, ...scArgs);
  return execute({ signerAddress, operation, offlineDemo });
};

export const submitV2CancelTask = async ({ clientAddress, taskId, contractId = V2_ESCROW_CONTRACT_ID, offlineDemo = false }, deps = {}) => {
  const id = resolveV2TaskId(taskId, offlineDemo);
  return invokeTaskAction({
    method: 'cancel_task',
    signerAddress: clientAddress,
    scArgs: [StellarSdk.nativeToScVal(id, { type: 'u64' })],
    contractId,
    offlineDemo,
    ...deps,
  });
};

export const submitV2AcceptTask = async ({ freelancerAddress, taskId, contractId = V2_ESCROW_CONTRACT_ID, offlineDemo = false }, deps = {}) => {
  const id = resolveV2TaskId(taskId, offlineDemo);
  return invokeTaskAction({
    method: 'accept_task',
    signerAddress: freelancerAddress,
    scArgs: [StellarSdk.nativeToScVal(id, { type: 'u64' })],
    contractId,
    offlineDemo,
    ...deps,
  });
};

export const submitV2SubmitWork = async ({ freelancerAddress, taskId, proofHash, contractId = V2_ESCROW_CONTRACT_ID, offlineDemo = false }, deps = {}) => {
  const id = resolveV2TaskId(taskId, offlineDemo);
  const bytes = proofHash instanceof Uint8Array ? proofHash : hexToBytes32(proofHash);
  return invokeTaskAction({
    method: 'submit_work',
    signerAddress: freelancerAddress,
    scArgs: [StellarSdk.nativeToScVal(id, { type: 'u64' }), StellarSdk.xdr.ScVal.scvBytes(bytes)],
    contractId,
    offlineDemo,
    ...deps,
  });
};

export const APPROVE_PROOF_REQUIRED_MESSAGE =
  'Review the latest submitted work before approving. GigPay could not confirm which deliverable you are approving, so nothing was sent.';
export const APPROVE_LIVE_READ_FAILED_MESSAGE =
  "GigPay couldn't confirm this escrow's live on-chain state, so nothing was sent and no money moved. Refresh and try again.";

/**
 * Releases a v2 escrow. Before signing, reads the live task: when it is Submitted, expectedProofHash is
 * required and must equal the on-chain proof, so a revision landing between review and approval can never
 * be paid by mistake (the contract skips its own check when None is passed). Fails closed if the read fails.
 */
export const submitV2ApproveTask = async (
  { clientAddress, taskId, expectedProofHash = null, contractId = V2_ESCROW_CONTRACT_ID, offlineDemo = false },
  { readTask = getV2Task, ...deps } = {}
) => {
  const id = resolveV2TaskId(taskId, offlineDemo);

  const expectedHex = expectedProofHash
    ? (expectedProofHash instanceof Uint8Array ? bytesToHex(expectedProofHash) : bytesToHex(String(expectedProofHash)))
    : null;
  if (expectedProofHash && !expectedHex) throw new Error('Hash must be a 64-character hex string (32 bytes).');

  // Skipped only when nothing can reach Stellar (the signer's own test), never for a real send.
  if (!isV2SimulationOnly(offlineDemo)) {
    let live = null;
    try {
      live = await readTask(id, { contractId });
    } catch {
      throw new Error(APPROVE_LIVE_READ_FAILED_MESSAGE);
    }
    if (!live) throw new Error(APPROVE_LIVE_READ_FAILED_MESSAGE);
    if (live.statusName === 'Submitted') {
      if (!expectedHex) throw new Error(APPROVE_PROOF_REQUIRED_MESSAGE);
      if (live.proofHashHex !== expectedHex) throw new Error(V2_ERROR_MAP[24].message);
    }
  }

  const res = await invokeTaskAction({
    method: 'approve_task',
    signerAddress: clientAddress,
    scArgs: [StellarSdk.nativeToScVal(id, { type: 'u64' }), toOptionBytes32ScVal(expectedProofHash)],
    contractId,
    offlineDemo,
    ...deps,
  });
  // A demo release is recorded with the release placeholder, as on v1, never the fund placeholder.
  return res?.isDemo && res.hash === DEMO_FUND_TX_HASH ? { ...res, hash: DEMO_RELEASE_TX_HASH } : res;
};

export const submitV2ClaimDeliveryTimeout = async ({ clientAddress, taskId, contractId = V2_ESCROW_CONTRACT_ID, offlineDemo = false }, deps = {}) => {
  const id = resolveV2TaskId(taskId, offlineDemo);
  return invokeTaskAction({
    method: 'claim_delivery_timeout',
    signerAddress: clientAddress,
    scArgs: [StellarSdk.nativeToScVal(id, { type: 'u64' })],
    contractId,
    offlineDemo,
    ...deps,
  });
};

export const submitV2ClaimReviewTimeout = async ({ freelancerAddress, taskId, contractId = V2_ESCROW_CONTRACT_ID, offlineDemo = false }, deps = {}) => {
  const id = resolveV2TaskId(taskId, offlineDemo);
  return invokeTaskAction({
    method: 'claim_review_timeout',
    signerAddress: freelancerAddress,
    scArgs: [StellarSdk.nativeToScVal(id, { type: 'u64' })],
    contractId,
    offlineDemo,
    ...deps,
  });
};

export const submitV2RaiseDispute = async ({ callerAddress, taskId, reasonHash, contractId = V2_ESCROW_CONTRACT_ID, offlineDemo = false }, deps = {}) => {
  const id = resolveV2TaskId(taskId, offlineDemo);
  const bytes = reasonHash instanceof Uint8Array ? reasonHash : hexToBytes32(reasonHash);
  return invokeTaskAction({
    method: 'raise_dispute',
    signerAddress: callerAddress,
    scArgs: [
      StellarSdk.nativeToScVal(id, { type: 'u64' }),
      StellarSdk.nativeToScVal(callerAddress, { type: 'address' }),
      StellarSdk.xdr.ScVal.scvBytes(bytes),
    ],
    contractId,
    offlineDemo,
    ...deps,
  });
};

export const submitV2ResolveDispute = async ({ disputerAddress, taskId, contractId = V2_ESCROW_CONTRACT_ID, offlineDemo = false }, deps = {}) => {
  const id = resolveV2TaskId(taskId, offlineDemo);
  return invokeTaskAction({
    method: 'resolve_dispute',
    signerAddress: disputerAddress,
    scArgs: [StellarSdk.nativeToScVal(id, { type: 'u64' })],
    contractId,
    offlineDemo,
    ...deps,
  });
};

export const submitV2RefundByFreelancer = async ({ freelancerAddress, taskId, contractId = V2_ESCROW_CONTRACT_ID, offlineDemo = false }, deps = {}) => {
  const id = resolveV2TaskId(taskId, offlineDemo);
  return invokeTaskAction({
    method: 'refund_by_freelancer',
    signerAddress: freelancerAddress,
    scArgs: [StellarSdk.nativeToScVal(id, { type: 'u64' })],
    contractId,
    offlineDemo,
    ...deps,
  });
};

const parseNonNegativeXlmToStroops = (value) => {
  if (value === 0 || value === 0n) return 0n;
  const trimmed = String(value ?? '').trim();
  if (/^0(?:\.0{1,7})?$/.test(trimmed)) return 0n;
  return parseXlmToStroops(value);
};

export const submitV2ProposeSettlement = async (
  { proposerAddress, taskId, clientAmount, freelancerAmount, contractId = V2_ESCROW_CONTRACT_ID, offlineDemo = false },
  deps = {}
) => {
  const id = resolveV2TaskId(taskId, offlineDemo);
  const clientStroops = parseNonNegativeXlmToStroops(clientAmount);
  const flStroops = parseNonNegativeXlmToStroops(freelancerAmount);
  return invokeTaskAction({
    method: 'propose_settlement',
    signerAddress: proposerAddress,
    scArgs: [
      StellarSdk.nativeToScVal(id, { type: 'u64' }),
      StellarSdk.nativeToScVal(proposerAddress, { type: 'address' }),
      StellarSdk.nativeToScVal(clientStroops, { type: 'i128' }),
      StellarSdk.nativeToScVal(flStroops, { type: 'i128' }),
    ],
    contractId,
    offlineDemo,
    ...deps,
  });
};

export const submitV2AcceptSettlement = async (
  {
    acceptorAddress,
    taskId,
    expectedNonce,
    expectedClientStroops,
    expectedFreelancerStroops,
    contractId = V2_ESCROW_CONTRACT_ID,
    offlineDemo = false,
  },
  deps = {}
) => {
  const id = resolveV2TaskId(taskId, offlineDemo);
  return invokeTaskAction({
    method: 'accept_settlement',
    signerAddress: acceptorAddress,
    scArgs: [
      StellarSdk.nativeToScVal(id, { type: 'u64' }),
      StellarSdk.nativeToScVal(acceptorAddress, { type: 'address' }),
      StellarSdk.nativeToScVal(Number(expectedNonce), { type: 'u32' }),
      StellarSdk.nativeToScVal(BigInt(expectedClientStroops), { type: 'i128' }),
      StellarSdk.nativeToScVal(BigInt(expectedFreelancerStroops), { type: 'i128' }),
    ],
    contractId,
    offlineDemo,
    ...deps,
  });
};

export const submitV2ClaimPayout = async (
  { signerAddress, recipientAddress = signerAddress, taskId, contractId = V2_ESCROW_CONTRACT_ID, offlineDemo = false },
  deps = {}
) => {
  const id = resolveV2TaskId(taskId, offlineDemo);
  return invokeTaskAction({
    method: 'claim_payout',
    signerAddress,
    scArgs: [
      StellarSdk.nativeToScVal(id, { type: 'u64' }),
      StellarSdk.nativeToScVal(recipientAddress, { type: 'address' }),
    ],
    contractId,
    offlineDemo,
    ...deps,
  });
};
