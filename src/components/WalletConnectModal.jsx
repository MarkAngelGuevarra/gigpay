import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, ExternalLink, Shield, Wallet, X } from 'lucide-react';
import { WALLETS } from '../lib/wallet/walletRegistry';

const RowText = ({ label, detail }) => (
  <span className="flex min-w-0 flex-col items-start gap-0.5 text-left leading-snug">
    <span className="text-[14px] font-semibold text-[var(--text-primary)]">{label}</span>
    <span className="text-[12.5px] font-normal whitespace-normal text-[var(--text-muted)]">{detail}</span>
  </span>
);

const ROW_CLASS = 'gp-btn gp-btn-secondary !h-auto w-full !justify-between !px-3.5 !py-2.5';

/**
 * The list of wallets people can connect. Opening it loads the xBull and Albedo modules, so that choosing one can
 * open its window straight from the click; browsers block windows that open any later. Mount it only while it is open.
 */
const WalletConnectModal = ({ networkName, onConnect, onUsePractice = null, hasPracticeWallet = false, onRestorePractice = null, onClose }) => {
  const [busyId, setBusyId] = useState(null);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    WALLETS.forEach(({ connector }) => connector.prepare?.().catch(() => {}));
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleConnect = async (wallet) => {
    setBusyId(wallet.id);
    setNotice(null);
    try {
      await onConnect(wallet);
    } catch (error) {
      setNotice(
        error?.message === 'WALLET_NOT_INSTALLED'
          ? { text: `${wallet.label} isn't installed in this browser. Install it, refresh this page, then connect again.`, wallet }
          : { text: error?.message || `Couldn't connect ${wallet.label}. Please try again.` }
      );
      // The module may have failed to load the first time (slow Wi-Fi); have it ready for the next click.
      wallet.connector.prepare?.().catch(() => {});
    } finally {
      setBusyId(null);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Connect Stellar Wallet"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="gp-modal-backdrop"
    >
      <div className="gp-modal !max-w-[480px]" onClick={(e) => e.stopPropagation()}>
        <button type="button" aria-label="Close" onClick={onClose} className="gp-modal-close">
          <X size={18} />
        </button>

        <div className="flex items-center gap-3 pr-10">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--signal-money-bg)] text-[var(--signal-money)]">
            <Wallet size={20} />
          </div>
          <div>
            <h2 className="m-0 text-lg font-semibold text-[var(--text-primary)]">Connect a Stellar Wallet</h2>
            <p className="m-0 text-[13px] text-[var(--text-muted)]">Your own wallet keeps your keys. Set it to {networkName}.</p>
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-2">
          {WALLETS.map((wallet) => (
            <button
              key={wallet.id}
              type="button"
              disabled={busyId !== null}
              onClick={() => handleConnect(wallet)}
              className={ROW_CLASS}
            >
              <RowText label={wallet.label} detail={busyId === wallet.id ? 'Waiting for your approval…' : wallet.detail} />
              <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
            </button>
          ))}

          {onUsePractice && (
            <>
              <div className="mt-2 text-[12.5px] text-[var(--text-muted)]">No wallet yet?</div>
              <button type="button" disabled={busyId !== null} onClick={onUsePractice} className={ROW_CLASS}>
                <RowText
                  label={hasPracticeWallet ? 'Practice wallet' : 'New practice wallet'}
                  detail={hasPracticeWallet ? 'Use the one already in this browser' : `Kept in this browser, free test XLM on ${networkName}`}
                />
                <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
              </button>
              {onRestorePractice && (
                <button type="button" disabled={busyId !== null} onClick={onRestorePractice} className={ROW_CLASS}>
                  <RowText label="Restore from a backup" detail="Bring your practice wallet back from its backup file" />
                  <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
                </button>
              )}
            </>
          )}
        </div>

        <div role="status">
          {notice && (
            <div className="mt-4 rounded-xl border border-[var(--signal-warn-border)] bg-[var(--signal-warn-bg)] p-3 text-[13px] text-[var(--text-primary)]">
              {notice.text}
              {notice.wallet && (
                <a
                  href={notice.wallet.installUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1.5 flex items-center gap-1 font-medium text-[var(--text-primary)] underline"
                >
                  Get {notice.wallet.label}
                  <ExternalLink size={13} aria-hidden="true" />
                </a>
              )}
            </div>
          )}
        </div>

        <p className="mt-4 mb-0 flex items-start gap-2 text-[12.5px] leading-relaxed text-[var(--text-muted)]">
          <Shield size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--signal-money)]" />
          GigPay never asks for your recovery phrase or secret key. Before every signature you see what it does, how much and to whom.
        </p>
      </div>
    </div>,
    document.body
  );
};

export default WalletConnectModal;
