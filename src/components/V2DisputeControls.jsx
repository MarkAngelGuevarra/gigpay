import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle, RotateCcw, X } from 'lucide-react';
import { V2_LIMITS } from '../lib/escrowV2';
import { parseXlmToStroops } from '../lib/stellar';

// Escrow v2 dispute, revision and refund controls shared by the client and freelancer dashboards
// (Sprint 2 D3.4, PR #15). Copy rules: raise_dispute is called "Pause & Dispute", never "request changes";
// normal edits go through submit_work (up to 5 submissions, each restarting the 72-hour review).

const MAX_SUBMISSIONS = V2_LIMITS.MAX_PROOF_REVISIONS;
const MAX_PAUSES = V2_LIMITS.MAX_DISPUTES_PER_PARTY;
const REVIEW_HOURS = Math.round(V2_LIMITS.MIN_REVIEW_WINDOW_SECS / 3600);
const RESUME_HOURS = Math.round(V2_LIMITS.RESUME_REVIEW_GRACE_SECS / 3600);

/** Stroops (bigint, number or numeric string) to an XLM string without trailing zeros. */
export const stroopsToXlm = (stroops) => {
  let value;
  try {
    value = BigInt(stroops ?? 0);
  } catch {
    return '0';
  }
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 10_000_000n;
  const fraction = (abs % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
};

/** The live split offer as the panel shows it, or null when there is none. */
export const liveProposal = (onChainTask, viewerWallet) => {
  if (
    !onChainTask ||
    onChainTask.statusName !== 'Disputed' ||
    !onChainTask.proposalProposer ||
    onChainTask.proposalClientStroops == null ||
    onChainTask.proposalFreelancerStroops == null
  ) {
    return null;
  }
  return {
    clientStroops: onChainTask.proposalClientStroops,
    freelancerStroops: onChainTask.proposalFreelancerStroops,
    byMe: Boolean(viewerWallet && onChainTask.proposalProposer === viewerWallet),
  };
};

/**
 * Whether the viewer paused the escrow: from the live read for a real escrow, from the database row for a
 * simulated one (simulated === true), otherwise unknown (null).
 */
export const pausedByViewer = ({ onChainTask, viewerWallet, task, userId, simulated }) => {
  if (onChainTask?.disputedBy) return Boolean(viewerWallet && onChainTask.disputedBy === viewerWallet);
  if (simulated) return Boolean(userId && task?.disputed_by === userId);
  return null;
};

/**
 * Plain-English note about submissions, from the live on-chain submission count.
 * role: 'client' | 'freelancer'. Returns null when there is nothing useful to say.
 */
export const revisionsCopy = ({ role, statusName, revisionCount }) => {
  const used = Math.max(0, Number(revisionCount) || 0);
  const left = Math.max(0, MAX_SUBMISSIONS - used);
  if (role === 'freelancer') {
    if (statusName !== 'Accepted' && statusName !== 'Submitted') return null;
    if (used === 0) {
      return `You can send up to ${MAX_SUBMISSIONS} versions of your work in total. Each new version restarts the client's ${REVIEW_HOURS}-hour review.`;
    }
    if (left > 0) {
      return `Submission ${used} of ${MAX_SUBMISSIONS} sent. You can send ${left} more if the client asks for changes; each one restarts their ${REVIEW_HOURS}-hour review.`;
    }
    return `Submission ${used} of ${MAX_SUBMISSIONS} sent, which was the last one. The client can now approve, or either of you can use Pause & Dispute.`;
  }
  if (role === 'client') {
    if (statusName !== 'Submitted') return null;
    if (left > 0) {
      return `Submission ${used} of ${MAX_SUBMISSIONS}. Need changes? Message the freelancer: they can send a new version (${left} left) and your ${REVIEW_HOURS}-hour review restarts. You don't need to pause the escrow for that.`;
    }
    return `Submission ${used} of ${MAX_SUBMISSIONS}, the freelancer's last one. Approve it, or use Pause & Dispute if you can't accept it.`;
  }
  return null;
};

/**
 * Confirmation shown before raise_dispute is signed. It states, in plain words, (a) which timers stop (a
 * freelancer's pause before submitting doesn't move the delivery deadline, per resolve_dispute),
 * (b) new submissions are blocked until resume / agreed split / freelancer refund, (c) it uses 1 of 3
 * pauses, and (d) there is no automatic timeout and no arbitrator in the Testnet pilot.
 */
export const PauseDisputeDialog = ({
  open,
  role,
  taskTitle,
  remainingDisputes = null,
  reason,
  onReasonChange,
  onConfirm,
  onCancel,
  busy = false,
  simulated = false,
}) => {
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) onCancel?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open || typeof document === 'undefined') return null;

  const hasCount = Number.isFinite(remainingDisputes);
  const pausesLine = hasCount
    ? `This uses 1 of your ${MAX_PAUSES} pauses for this task. You have ${remainingDisputes} left, so ${Math.max(0, remainingDisputes - 1)} after this one.`
    : `This uses 1 of your ${MAX_PAUSES} pauses for this task.`;
  const canConfirm = !busy && Boolean(String(reason || '').trim());

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pause & Dispute"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel?.();
      }}
      className="gp-modal-backdrop"
      style={{ position: 'fixed', padding: '1rem' }}
    >
      <div
        className="gp-modal border-[var(--signal-danger-border)]"
        style={{ width: '100%', maxWidth: 'min(480px, calc(100vw - 2rem))', boxSizing: 'border-box', maxHeight: 'calc(100vh - 2rem)', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => { if (!busy) onCancel?.(); }}
          aria-label="Close Pause & Dispute dialog"
          className="gp-modal-close"
        >
          <X size={18} />
        </button>

        <h3 className="m-0 flex items-center gap-2 pr-8 text-lg font-semibold text-[var(--signal-danger)]">
          <AlertTriangle size={19} />
          Pause &amp; Dispute
        </h3>
        {taskTitle && <div className="mt-1 text-[13px] text-[var(--text-muted)]">{taskTitle}</div>}
        <p className="mt-3 mb-2 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
          Pausing freezes this escrow on Stellar. Before you sign, here is what that means:
        </p>
        <ul data-testid="pause-dispute-terms" className="m-0 mb-3 flex list-disc flex-col gap-1.5 pl-5 text-[13px] leading-relaxed text-[var(--text-primary)]">
          {role === 'freelancer' ? (
            <li>
              If your work is submitted, the client&apos;s {REVIEW_HOURS}-hour review stops while paused; on resume it gets the time it had left, and at least {RESUME_HOURS} hours. If you pause before submitting, your delivery deadline does not move: the paused time still counts against it.
            </li>
          ) : (
            <li>
              The automatic timers stop. The delivery deadline and the {REVIEW_HOURS}-hour review auto-release don&apos;t run while the escrow is paused; when you resume, whichever was running gets the time it had left, and at least {RESUME_HOURS} hours.
            </li>
          )}
          <li>New submissions are blocked until one of three things happens: whoever paused resumes the escrow, you both agree on a split, or the freelancer refunds the client.</li>
          <li>{pausesLine}</li>
          <li>There is no automatic timeout and no arbitrator in the Testnet pilot. If nobody acts, the funds stay locked in the escrow.</li>
        </ul>

        {role === 'client' && (
          <p className="mt-0 mb-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
            Only want changes? You don&apos;t need to pause. Message the freelancer: they can send a new version (up to {MAX_SUBMISSIONS} submissions in total), and each one restarts your {REVIEW_HOURS}-hour review.
          </p>
        )}
        {role === 'freelancer' && (
          <p className="mt-0 mb-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
            Waiting on the client? Once your work is submitted, the {REVIEW_HOURS}-hour review runs out on its own and you can then claim payment. Pausing stops that clock.
          </p>
        )}

        <div className="gp-field">
          <label htmlFor="v2-pause-reason" className="gp-label">
            Reason for pausing (the other side will see it)
          </label>
          <textarea
            id="v2-pause-reason"
            rows={3}
            value={reason}
            onChange={(e) => onReasonChange?.(e.target.value)}
            disabled={busy}
            className="gp-textarea"
          />
          <div className="mt-1 text-[12px] text-[var(--text-muted)]">
            Only a SHA-256 fingerprint of this text goes on Stellar. The text itself is saved in GigPay.
            {simulated ? ' Simulation: nothing is sent to Stellar.' : ''}
          </div>
        </div>

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="gp-btn gp-btn-secondary" onClick={() => { if (!busy) onCancel?.(); }} disabled={busy}>
            Keep it running
          </button>
          <button type="button" className="gp-btn gp-btn-danger" onClick={onConfirm} disabled={!canConfirm}>
            {busy ? 'Pausing…' : 'Pause escrow on Stellar'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

/** Freelancer gives the whole amount back. Two steps, because it can't be undone. */
export const RefundClientControl = ({ amount, busy = false, onConfirm }) => {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <button type="button" className="gp-btn gp-btn-secondary" disabled={busy} onClick={() => setConfirming(true)}>
        <RotateCcw size={13} />
        Refund the client…
      </button>
    );
  }
  return (
    <div role="group" aria-label="Confirm refund" data-testid="refund-confirm" className="flex w-full flex-col gap-2 rounded-xl border border-[var(--signal-danger-border)] bg-[var(--signal-danger-bg)] p-3 text-[12.5px]">
      <span className="text-[var(--text-primary)]">
        You give up the full {amount} XLM. The escrow settles on Stellar and the client collects the money with Claim Payout. This can&apos;t be undone.
      </span>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="gp-btn gp-btn-secondary" disabled={busy} onClick={() => setConfirming(false)}>
          Keep the escrow
        </button>
        <button
          type="button"
          className="gp-btn gp-btn-danger"
          disabled={busy}
          onClick={async () => {
            // Handlers return false when the action failed (they show the error); stay open then.
            if ((await onConfirm?.()) !== false) setConfirming(false);
          }}
        >
          {busy ? 'Refunding…' : 'Yes, refund the client'}
        </button>
      </div>
    </div>
  );
};

/**
 * Panel on a paused (Disputed) v2 card: who paused, how it can end, and the actions the chain allows.
 * can: { resume, propose, accept, refund } (already gated by the caller).
 * proposal: { clientStroops, freelancerStroops, byMe } | null, read live from Stellar.
 */
export const V2DisputePanel = ({
  amount,
  pausedByMe = null,
  otherParty,
  can = {},
  proposal = null,
  busy = false,
  onResume,
  onProposeSplit,
  onAcceptSplit,
  onRefund,
}) => {
  const [splitOpen, setSplitOpen] = useState(false);
  const [freelancerShare, setFreelancerShare] = useState('');
  const [confirmAccept, setConfirmAccept] = useState(false);

  let totalStroops = null;
  try {
    totalStroops = parseXlmToStroops(amount);
  } catch {
    totalStroops = null;
  }

  // The offer is computed in stroops so the two shares always add up to the escrowed amount exactly.
  let splitError = '';
  let split = null; // { clientAmount, freelancerAmount } as XLM strings, when valid
  const trimmed = freelancerShare.trim();
  if (trimmed && totalStroops !== null) {
    let fl = null;
    try {
      fl = /^0(?:\.0+)?$/.test(trimmed) ? 0n : parseXlmToStroops(trimmed);
    } catch {
      fl = null;
    }
    if (fl === null || fl < 0n) splitError = 'Enter an amount in XLM, up to 7 decimal places.';
    else if (fl > totalStroops) splitError = `The freelancer can get at most ${amount} XLM.`;
    else split = { clientAmount: stroopsToXlm(totalStroops - fl), freelancerAmount: stroopsToXlm(fl) };
  }

  const pausedLine =
    pausedByMe === true
      ? 'You paused this escrow.'
      : pausedByMe === false
        ? `The ${otherParty} paused this escrow.`
        : 'This escrow is paused.';

  return (
    <div data-testid="v2-dispute-panel" className="flex flex-col gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 text-[12.5px] text-[var(--text-secondary)]">
      <div>
        <strong className="text-[var(--text-primary)]">{pausedLine}</strong>{' '}
        The funds stay locked until whoever paused resumes it, you both agree on a split, or the freelancer refunds the client. There is no automatic timeout.
      </div>

      {proposal && (
        <div data-testid="v2-split-offer" className="rounded-lg border border-[var(--border-subtle)] p-2.5 text-[var(--text-primary)]">
          Split offer on Stellar ({proposal.byMe ? 'sent by you' : `from the ${otherParty}`}): client gets{' '}
          <strong>{stroopsToXlm(proposal.clientStroops)} XLM</strong>, freelancer gets{' '}
          <strong>{stroopsToXlm(proposal.freelancerStroops)} XLM</strong>.
        </div>
      )}

      {can.accept && proposal && (
        confirmAccept ? (
          <div role="group" aria-label="Confirm split" className="flex flex-col gap-2">
            <span>Accepting is final. The escrow settles and each side claims their own share with Claim Payout.</span>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="gp-btn gp-btn-secondary" disabled={busy} onClick={() => setConfirmAccept(false)}>
                Back
              </button>
              <button
                type="button"
                className="gp-btn gp-btn-money"
                disabled={busy}
                onClick={async () => {
                  if ((await onAcceptSplit?.()) !== false) setConfirmAccept(false);
                }}
              >
                <CheckCircle size={14} />
                {busy ? 'Accepting…' : 'Yes, accept this split'}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex justify-end">
            <button type="button" className="gp-btn gp-btn-money" disabled={busy} onClick={() => setConfirmAccept(true)}>
              <CheckCircle size={14} />
              Accept this split…
            </button>
          </div>
        )
      )}

      {can.propose && (
        splitOpen ? (
          <div className="flex flex-col gap-2">
            <label htmlFor="v2-split-freelancer" className="gp-label !mb-0">
              Freelancer gets (XLM), out of {amount} XLM
            </label>
            <input
              id="v2-split-freelancer"
              type="text"
              inputMode="decimal"
              className="gp-input"
              value={freelancerShare}
              onChange={(e) => setFreelancerShare(e.target.value)}
              disabled={busy}
              placeholder="e.g. 2.5"
            />
            <span aria-live="polite" className={splitError ? 'text-[var(--signal-danger)]' : 'text-[var(--text-muted)]'}>
              {splitError || (split ? `Client gets ${split.clientAmount} XLM.` : 'The client gets the rest.')}
              {!splitError && proposal ? ' Sending a new offer replaces the current one.' : ''}
            </span>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="gp-btn gp-btn-secondary" disabled={busy} onClick={() => setSplitOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="gp-btn gp-btn-primary"
                disabled={busy || !split}
                onClick={async () => {
                  if ((await onProposeSplit?.(split)) === false) return;
                  setSplitOpen(false);
                  setFreelancerShare('');
                }}
              >
                {busy ? 'Sending…' : 'Send split offer'}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex justify-end">
            <button type="button" className="gp-btn gp-btn-secondary" disabled={busy} onClick={() => setSplitOpen(true)}>
              Offer a split…
            </button>
          </div>
        )
      )}

      {(can.resume || can.refund) && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {can.refund && <RefundClientControl amount={amount} busy={busy} onConfirm={onRefund} />}
          {can.resume && (
            <button
              type="button"
              className="gp-btn gp-btn-primary"
              disabled={busy}
              onClick={onResume}
              title={`Timers restart with their remaining time, and at least ${RESUME_HOURS} hours`}
            >
              <RotateCcw size={13} />
              {busy ? 'Resuming…' : 'Resume escrow'}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
