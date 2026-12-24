import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveTaskContractId, resolveTaskContractVersion, isOfflineMode } from '../lib/stellar.js';
import { getV2Task, deriveV2ActionState, checkV2TaskBinding } from '../lib/escrowV2.js';

export const V2_POLL_INTERVAL_MS = 20_000;
export const V2_REFRESH_EVENT = 'gigpay:v2-task-refresh';

// Module-level in-flight deduplication per (contractId, taskId) so multiple cards/tabs don't double-hit RPC.
const inflightReads = new Map();

export const emitEscrowV2Refresh = (taskId = null) => {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent(V2_REFRESH_EVENT, { detail: { taskId } }));
  }
};

const isTerminalAndDrained = (onChainTask) => {
  if (!onChainTask) return false;
  if (onChainTask.statusName === 'Released' || onChainTask.statusName === 'Refunded') return true;
  if (onChainTask.statusName === 'Settled') {
    return onChainTask.clientPayoutStroops === 0n && onChainTask.freelancerPayoutStroops === 0n;
  }
  return false;
};

/**
 * Queries live Soroban Escrow v2 state (`get_task`) for a single task card.
 * No-op for legacy v1 tasks and offline demo sessions.
 * Keeps `verifying` / `actionsDisabled` true until the first live on-chain read succeeds.
 */
export const useEscrowV2State = (
  task,
  viewerWallet,
  {
    enabled = true,
    pollIntervalMs = V2_POLL_INTERVAL_MS,
    readTask = getV2Task,
    nowSecs = null,
  } = {}
) => {
  const contractVersion = task ? resolveTaskContractVersion(task) : null;
  const isUnsupportedContract = contractVersion === 'unsupported';
  const isV2 = contractVersion === 'v2';
  const contractId = isV2 ? resolveTaskContractId(task) : null;
  const onChainTaskId = isV2 && task?.on_chain_task_id != null ? Number(task.on_chain_task_id) : null;
  const active = Boolean(enabled && isV2 && onChainTaskId && !isOfflineMode());

  const [onChainTask, setOnChainTask] = useState(null);
  const [loading, setLoading] = useState(active);
  const [error, setError] = useState(null);
  const [tickNow, setTickNow] = useState(() => Math.floor(Date.now() / 1000));
  const mountedRef = useRef(true);
  const onChainTaskRef = useRef(onChainTask);
  onChainTaskRef.current = onChainTask;

  const fetchLive = useCallback(async ({ silent = false } = {}) => {
    if (!active || !contractId || !onChainTaskId) return null;
    if (!silent) setLoading(true);
    const key = `${contractId}:${onChainTaskId}`;
    let promise = inflightReads.get(key);
    if (!promise) {
      promise = Promise.resolve()
        .then(() => readTask(onChainTaskId, { contractId }))
        .finally(() => {
          inflightReads.delete(key);
        });
      inflightReads.set(key, promise);
    }
    try {
      const data = await promise;
      if (!mountedRef.current) return data;
      setOnChainTask(data);
      setError(null);
      setLoading(false);
      setTickNow(Math.floor(Date.now() / 1000));
      return data;
    } catch (err) {
      if (!mountedRef.current) return null;
      setError(err?.message || 'Unable to verify live v2 escrow state.');
      setLoading(false);
      return null;
    }
  }, [active, contractId, onChainTaskId, readTask]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!active) {
      setOnChainTask(null);
      setLoading(false);
      setError(null);
      return undefined;
    }

    fetchLive({ silent: false });

    const handleRefreshEvent = (event) => {
      const targetId = event?.detail?.taskId;
      if (targetId == null || Number(targetId) === onChainTaskId) {
        fetchLive({ silent: true });
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(V2_REFRESH_EVENT, handleRefreshEvent);
    }

    const timer = pollIntervalMs > 0
      ? setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          if (isTerminalAndDrained(onChainTaskRef.current)) return;
          fetchLive({ silent: true });
        }, pollIntervalMs)
      : null;

    return () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener(V2_REFRESH_EVENT, handleRefreshEvent);
      }
      if (timer) clearInterval(timer);
    };
  }, [active, onChainTaskId, pollIntervalMs, fetchLive]);

  const effectiveNow = nowSecs != null ? nowSecs : tickNow;

  const mismatchError = useMemo(() => {
    // Rows bound to a contract outside SUPPORTED_ESCROW_CONTRACT_IDS are never read or acted on.
    if (isUnsupportedContract) {
      return 'This task points to an escrow contract GigPay does not support. Actions are disabled.';
    }
    if (!active || !onChainTask) return null;
    return checkV2TaskBinding(task, onChainTask);
  }, [isUnsupportedContract, active, onChainTask, task]);

  const actions = useMemo(() => {
    if (!active || !onChainTask || mismatchError) return null;
    return deriveV2ActionState(onChainTask, viewerWallet, effectiveNow);
  }, [active, onChainTask, mismatchError, viewerWallet, effectiveNow]);

  const actionsDisabled =
    isUnsupportedContract ||
    Boolean(mismatchError) ||
    (active && (loading || Boolean(error) || !onChainTask));

  return {
    isV2,
    isUnsupportedContract,
    mismatchError,
    contractId,
    onChainTaskId,
    onChainTask,
    actions,
    loading,
    error,
    actionsDisabled,
    refresh: () => fetchLive({ silent: false }),
  };
};

export default useEscrowV2State;
