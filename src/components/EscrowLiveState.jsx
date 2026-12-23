import { RefreshCw, ShieldAlert } from 'lucide-react';
import EscrowCountdown from './EscrowCountdown';
import useEscrowV2State from '../hooks/useEscrowV2State';
import { isOfflineMode, STELLAR_NETWORK_NAME } from '../lib/stellar';
import { isNonEvidenceHash } from '../lib/ledgerIntegrity';

// Networks where a simulated (practice/demo) task may use the database-status rule for its buttons.
// An allowlist, so Mainnet ('PUBLIC', 'MAINNET' or anything else) never qualifies.
const SIMULATION_NETWORKS = new Set(['TESTNET', 'STANDALONE']);

/**
 * True only for a practice/demo task that never touched Stellar: flagged simulated, no real funding
 * transaction hash, and on Testnet or a local network. A row with a real funding hash is never treated
 * as simulated, whatever its flag says, so an RPC failure can't unlock buttons on a real escrow.
 */
export const isSimulatedV2Task = (task, network = STELLAR_NETWORK_NAME) =>
  Boolean(
    task &&
    task.is_simulated === true &&
    isNonEvidenceHash(task.tx_hash) &&
    SIMULATION_NETWORKS.has(String(network || '').trim().toUpperCase())
  );

/**
 * Whether a task is in statusName ('Disputed' or 'Settled', the two names Stellar and the database share).
 * A real v2 escrow with a live read follows Stellar: if a database write failed after a confirmed pause,
 * resume or settlement, the card still shows the controls the chain allows (Resume, split, refund) instead
 * of hiding them behind a stale row. v1 tasks, simulated tasks and escrows not read yet use the row.
 */
export const isV2StatusNow = (live, task, statusName, network = STELLAR_NETWORK_NAME) => {
  if (live?.isV2 && live.onChainTask && !isSimulatedV2Task(task, network)) {
    return live.onChainTask.statusName === statusName;
  }
  return task?.status === statusName;
};

/**
 * Reads one task's live Escrow v2 state from Stellar and hands it to the card that renders it
 * (Sprint 2 D3.4). Dashboards render task cards inside a list, where a hook can't be called per card,
 * so each card is wrapped: <EscrowLiveState task={t} viewerWallet={w}>{(live) => <article/>}</EscrowLiveState>.
 * For v1 tasks the hook does nothing and the card renders exactly as before. Simulated tasks have no
 * escrow on Stellar, so they are never read.
 */
export const EscrowLiveState = ({ task, viewerWallet, children }) => {
  const live = useEscrowV2State(task, viewerWallet, { enabled: !isSimulatedV2Task(task) });
  return children(live);
};

/**
 * Whether a button for a v2 action should be enabled.
 * - v1 tasks keep the card's existing database-status rule (fallback).
 * - Simulated v2 tasks on Testnet/local (isSimulatedV2Task) use the same fallback; their actions run in
 *   simulation and send nothing to Stellar.
 * - Every other v2 escrow is enabled only when the live on-chain read allows that action for the
 *   connected wallet. While the read is loading, failed, offline or doesn't match the database row,
 *   every v2 action stays disabled.
 */
export const v2ActionAllowed = (live, task, actionKey, fallback, network = STELLAR_NETWORK_NAME) => {
  if (!live?.isV2 && !live?.isUnsupportedContract) return Boolean(fallback);
  if (live.isUnsupportedContract) return false;
  if (isSimulatedV2Task(task, network)) return Boolean(fallback);
  if (live.actionsDisabled || !live.actions) return false;
  return Boolean(live.actions[actionKey]);
};

const LIVE_STATUS_TEXT = {
  Funded: 'Funded, waiting for the freelancer to accept',
  Accepted: 'Accepted, work in progress',
  Submitted: 'Work submitted, client is reviewing',
  Disputed: 'Paused by a dispute',
  Released: 'Paid to the freelancer',
  Refunded: 'Refunded to the client',
};

export const describeLiveStatus = (onChainTask) => {
  if (!onChainTask) return null;
  if (onChainTask.statusName === 'Settled') {
    const open = onChainTask.clientPayoutStroops > 0n || onChainTask.freelancerPayoutStroops > 0n;
    return open ? 'Settled, payouts waiting to be claimed' : 'Settled, all payouts claimed';
  }
  return LIVE_STATUS_TEXT[onChainTask.statusName] || onChainTask.statusName;
};

const formatStroops = (stroops) => {
  const value = Number(stroops) / 1e7;
  return Number.isFinite(value) ? String(Number(value.toFixed(7))) : '0';
};

/** One line under the card title: what Stellar says right now, plus the active deadline. */
export const V2LiveStatusRow = ({ live, task }) => {
  if (!live) return null;

  if (live.isUnsupportedContract) {
    return (
      <div role="alert" data-testid="v2-live-status" className="flex items-start gap-2 rounded-xl border border-[var(--signal-danger-border)] bg-[var(--signal-danger-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--signal-danger)]">
        <ShieldAlert size={14} className="mt-0.5 shrink-0" />
        <span>{live.mismatchError || 'This task points to an escrow contract GigPay does not support. Actions are disabled.'}</span>
      </div>
    );
  }
  if (!live.isV2) return null;

  if (isSimulatedV2Task(task)) {
    return (
      <div data-testid="v2-live-status" className="text-[12.5px] text-[var(--text-muted)]">
        Escrow v2 (simulation only, nothing is locked on Stellar)
      </div>
    );
  }

  if (isOfflineMode()) {
    return (
      <div data-testid="v2-live-status" className="text-[12.5px] text-[var(--text-muted)]">
        Offline demo: GigPay isn&apos;t reading this escrow from Stellar, so its actions are off.
      </div>
    );
  }

  if (!live.onChainTaskId) {
    return (
      <div data-testid="v2-live-status" className="text-[12.5px] text-[var(--text-muted)]">
        Escrow v2: waiting for Stellar to confirm the escrow number. Actions unlock once it is confirmed.
      </div>
    );
  }

  if (live.mismatchError) {
    return (
      <div role="alert" data-testid="v2-live-status" className="flex items-start gap-2 rounded-xl border border-[var(--signal-danger-border)] bg-[var(--signal-danger-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--signal-danger)]">
        <ShieldAlert size={14} className="mt-0.5 shrink-0" />
        <span>{live.mismatchError} Actions are disabled until this is fixed.</span>
      </div>
    );
  }

  if (live.error && !live.onChainTask) {
    return (
      <div role="status" data-testid="v2-live-status" className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--signal-warn-fg,#f59e0b)]">
        <span>GigPay couldn&apos;t read this escrow from Stellar, so actions are paused.</span>
        <button type="button" className="gp-btn gp-btn-ghost !min-h-[28px] !px-2 !text-[12px]" onClick={live.refresh}>
          <RefreshCw size={12} />
          Retry
        </button>
      </div>
    );
  }

  if (!live.onChainTask) {
    return (
      <div role="status" data-testid="v2-live-status" className="text-[12.5px] text-[var(--text-muted)]">
        Checking this escrow on Stellar…
      </div>
    );
  }

  const claimable = live.actions?.claimableStroops ?? 0n;
  return (
    <div data-testid="v2-live-status" className="flex flex-col gap-1.5 text-[12.5px] text-[var(--text-secondary)]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span>
          <strong>{live.error ? 'Last read from Stellar:' : 'Live on Stellar:'}</strong> {describeLiveStatus(live.onChainTask)}
        </span>
        <EscrowCountdown countdown={live.actions?.countdown || null} />
        {claimable > 0n && !live.error && (
          <span className="font-semibold text-[var(--signal-money-fg)]">You can claim {formatStroops(claimable)} XLM</span>
        )}
      </div>
      {live.error && (
        // A refresh failed after an earlier good read. The hook keeps every action off until a read
        // succeeds again, so say why instead of leaving the buttons looking broken.
        <div role="status" data-testid="v2-refresh-failed" className="flex flex-wrap items-center gap-2 text-[var(--signal-warn-fg,#f59e0b)]">
          <span>Couldn&apos;t refresh from Stellar, so actions are paused.</span>
          <button type="button" className="gp-btn gp-btn-ghost !min-h-[28px] !px-2 !text-[12px]" onClick={live.refresh}>
            <RefreshCw size={12} />
            Retry
          </button>
        </div>
      )}
    </div>
  );
};

export default EscrowLiveState;
