import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ShieldCheck, X } from 'lucide-react';
import { registerSigningScreen } from '../lib/signing/signingGate';

const Row = ({ label, children, mono = false }) => (
  <div className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
    <dt className="shrink-0 text-[12.5px] text-[var(--text-muted)]">{label}</dt>
    <dd
      className={`m-0 min-w-0 text-[13px] font-medium break-words text-[var(--text-primary)] sm:text-right ${mono ? 'gp-mono !text-[12px] break-all' : ''}`}
    >
      {children}
    </dd>
  </div>
);

const Party = ({ title, party }) => (
  <div>
    <div className="text-[12px] text-[var(--text-muted)]">
      {title}: <span className="font-medium text-[var(--text-primary)]">{party.label}</span>
    </div>
    <code className="gp-mono block !text-[11.5px] break-all text-[var(--text-secondary)]">{party.address}</code>
  </div>
);

/**
 * The confirmation screen shown before every signature, for practice wallets and real wallets. Mounted once in App;
 * signingGate.js opens it and nothing can be signed while it isn't mounted. It only displays what the gate read from
 * the prepared transaction, and Continue calls request.confirm() inside the click so a wallet window can open.
 *
 * While it is open every other dialog is hidden by CSS (body[data-signing-open]) but stays mounted, so there is one
 * backdrop, and cancelling brings the person back to the dialog they came from.
 */
const SigningConfirmationModal = () => {
  const [request, setRequest] = useState(null);
  const [isWaiting, setIsWaiting] = useState(false);
  const dialogRef = useRef(null);
  const requestRef = useRef(null);

  useEffect(() => {
    const unregister = registerSigningScreen((next) => {
      requestRef.current = next;
      setIsWaiting(false);
      setRequest(next);
      return () => {
        if (requestRef.current !== next) return;
        requestRef.current = null;
        setRequest(null);
      };
    });
    return () => {
      unregister();
      requestRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    if (!request) return undefined;
    const { body } = document;
    const previousFocus = document.activeElement;
    const previousOverflow = body.style.overflow;
    body.dataset.signingOpen = 'true';
    body.style.overflow = 'hidden';
    dialogRef.current?.focus();

    // Runs before the hidden dialogs' own Escape handlers, so one key press can't close both.
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopImmediatePropagation();
        request.cancel();
        return;
      }
      if (event.key !== 'Tab') return;
      const buttons = [...(dialogRef.current?.querySelectorAll('button:not(:disabled)') || [])];
      const last = buttons.length - 1;
      const index = buttons.indexOf(document.activeElement);
      if (last < 0 || (event.shiftKey ? index > 0 : index >= 0 && index < last)) return;
      event.preventDefault();
      buttons[event.shiftKey ? last : 0].focus();
    };
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      delete body.dataset.signingOpen;
      body.style.overflow = previousOverflow;
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [request]);

  if (!request) return null;

  const { description, walletName, isPractice } = request;
  const { amountText, from, to, details } = description;

  const handleContinue = () => {
    request.confirm();
    setIsWaiting(true);
  };

  return createPortal(
    <div className="gp-modal-backdrop gp-signing-backdrop" data-testid="signing-confirmation">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="signing-title"
        aria-describedby="signing-summary"
        tabIndex={-1}
        className="gp-modal !max-w-[480px] outline-none"
      >
        <button type="button" onClick={request.cancel} aria-label="Cancel signing" className="gp-modal-close">
          <X size={18} />
        </button>

        <div className="flex flex-wrap items-center gap-2 pr-10">
          <span className="gp-status gp-status--money">{description.network}</span>
          <span className="gp-status">{walletName}</span>
        </div>

        <h2 id="signing-title" className="mt-3 mb-0 text-lg font-semibold tracking-tight text-[var(--text-primary)]">
          {description.title}
        </h2>
        <p id="signing-summary" className="mt-1.5 mb-0 text-[13.5px] leading-relaxed text-[var(--text-muted)]">
          {description.summary}
        </p>

        <div className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5">
          {amountText ? (
            <>
              <div className="gp-amount text-2xl break-words" data-testid="signing-amount">{amountText}</div>
              <div className="mt-3 flex flex-col gap-1.5" data-testid="signing-parties">
                <Party title="From" party={from} />
                <ArrowDown size={14} aria-hidden="true" className="text-[var(--text-muted)]" />
                <Party title="To" party={to} />
              </div>
            </>
          ) : (
            <div className="text-[14px] font-semibold text-[var(--text-primary)]" data-testid="signing-amount">
              {description.label || 'No money moves in this step'}
            </div>
          )}
        </div>

        <dl className="mt-2 mb-0 divide-y divide-[var(--border-subtle)]" data-testid="signing-details">
          {details.map(({ label, value, mono }) => (
            <Row key={label} label={label} mono={mono}>{value}</Row>
          ))}
          <Row label="Network fee">{description.feeText}</Row>
          {!from && <Row label="Signing wallet" mono>{description.signerAddress}</Row>}
        </dl>

        <p className="mt-2 mb-0 flex items-start gap-2 text-[12.5px] leading-relaxed text-[var(--text-muted)]" aria-live="polite">
          <ShieldCheck size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--signal-money)]" />
          {isWaiting && !isPractice
            ? `Waiting for ${walletName}. Check that it shows the same details, then approve it there.`
            : 'Read from the transaction itself. Nothing is signed until you press Continue.'}
        </p>

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={request.cancel} className="gp-btn gp-btn-secondary">
            Cancel
          </button>
          <button type="button" onClick={handleContinue} disabled={isWaiting} className="gp-btn gp-btn-money">
            {isWaiting ? 'Waiting…' : isPractice ? 'Continue and sign' : `Continue in ${walletName.replace(/ \(.*\)$/, '')}`}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default SigningConfirmationModal;
