import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ArrowLeft, ChevronRight, Download, Eye, LogOut, Trash2, Upload, Wallet, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTasks } from '../context/TaskContext';
import { openPaymentsForWallet } from '../lib/taskLifecycle';
import { backupPasswordProblem, MAX_BACKUP_FILE_BYTES, MIN_BACKUP_PASSWORD_LENGTH } from '../lib/practiceWalletBackup';
import {
  backUpPracticeWallet,
  getStoredPracticeWalletAddress,
  hasPracticeWalletBackup,
  inspectPracticeWalletBackup,
  recordPracticeWalletBackup,
  revealPracticeWalletSecret,
} from '../lib/stellar';

const short = (address) => `${address.slice(0, 6)}…${address.slice(-4)}`;

const Note = ({ tone = 'plain', children }) => (
  <div
    className={`rounded-xl border p-3 text-[13px] leading-relaxed text-[var(--text-primary)] ${
      tone === 'warn'
        ? 'border-[var(--signal-warn-border)] bg-[var(--signal-warn-bg)]'
        : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]'
    }`}
  >
    {children}
  </div>
);

const ActionRow = ({ icon: Icon, label, detail, onClick }) => (
  <button type="button" onClick={onClick} className="gp-btn gp-btn-secondary !h-auto w-full !justify-between !px-3.5 !py-2.5">
    <span className="flex min-w-0 items-center gap-3">
      <Icon size={17} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
      <span className="flex min-w-0 flex-col items-start gap-0.5 text-left leading-snug">
        <span className="text-[14px] font-semibold text-[var(--text-primary)]">{label}</span>
        <span className="text-[12.5px] font-normal whitespace-normal text-[var(--text-muted)]">{detail}</span>
      </span>
    </span>
    <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
  </button>
);

const PasswordField = ({ id, label, value, onChange, autoComplete }) => (
  <div className="gp-field">
    <label htmlFor={id} className="gp-label">{label}</label>
    <input
      id={id}
      type="password"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      autoComplete={autoComplete}
      className="gp-input"
    />
  </div>
);

/** What this wallet still has at stake. `usage` is { status: 'checking' | 'known' | 'unknown', payments }. */
const OpenPayments = ({ usage }) => {
  if (usage.status === 'checking') return <Note>Checking for payments that still need this wallet…</Note>;
  if (usage.status === 'unknown') {
    return (
      <Note tone="warn">
        GigPay couldn&apos;t load your payments just now, so treat this wallet as in use. Without its key, nobody can sign for its payments.
      </Note>
    );
  }
  if (!usage.payments.length) return <Note>No open payments use this wallet.</Note>;
  return (
    <Note tone="warn">
      <strong>
        {usage.payments.length === 1 ? '1 payment still needs' : `${usage.payments.length} payments still need`} this wallet:
      </strong>
      <ul className="mt-1.5 mb-1.5 flex max-h-32 list-disc flex-col gap-0.5 overflow-y-auto pl-5">
        {usage.payments.map((task) => (
          <li key={task.id} className="break-words">{task.title || 'Untitled task'} ({task.amount} XLM, {task.status})</li>
        ))}
      </ul>
      Without its key you can&apos;t release, refund or claim them.
    </Note>
  );
};

const downloadBackup = ({ fileName, text }) => {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

/** The secret key stays hidden until the person asks for it, so they can move the wallet into a wallet app. */
const SecretKey = () => {
  const [secret, setSecret] = useState(null);
  const [problem, setProblem] = useState(null);

  const handleShow = () => {
    try {
      setSecret(revealPracticeWalletSecret());
    } catch (error) {
      setProblem(error.message);
    }
  };

  return (
    <div className="border-t border-[var(--border-subtle)] pt-3">
      {secret ? (
        <Note tone="warn">
          Anyone with this key controls the wallet. Only type it into a wallet app like Varial, never into a website or a chat. GigPay will never ask for it.
          <code data-testid="practice-secret-key" className="gp-mono mt-2 block !text-[12px] break-all select-all">{secret}</code>
          <button type="button" className="gp-btn gp-btn-secondary mt-2.5" onClick={() => setSecret(null)}>Hide</button>
        </Note>
      ) : (
        <button type="button" className="gp-btn gp-btn-ghost w-full text-[13px]" onClick={handleShow}>
          <Eye size={14} aria-hidden="true" />
          Show secret key (to move this wallet to Varial)
        </button>
      )}
      <div role="alert">{problem && <Note tone="warn">{problem}</Note>}</div>
    </div>
  );
};

const BackupView = ({ address, onSaved }) => {
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [backup, setBackup] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);

  const handleSubmit = async (event) => {
    event.preventDefault();
    const weak = backupPasswordProblem(password, repeated);
    setProblem(weak);
    if (weak || busy) return;
    setBusy(true);
    try {
      const file = await backUpPracticeWallet(password);
      downloadBackup(file);
      setBackup(file);
      setPassword('');
      setRepeated('');
    } catch (error) {
      setProblem(error?.message || "Couldn't make the backup file. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  if (backup) {
    return (
      <>
        <Note>
          Look for <strong className="break-all">{backup.fileName}</strong> in your downloads. You need this file <strong>and</strong> its password to restore the wallet.
        </Note>
        <p className="m-0 text-[12.5px] leading-relaxed text-[var(--text-muted)]">
          Nothing downloaded? Apps like Messenger can block downloads. You can add this wallet to Varial with its secret key instead.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="gp-btn gp-btn-secondary" onClick={() => downloadBackup(backup)}>Download again</button>
          <button type="button" className="gp-btn gp-btn-primary" onClick={onSaved}>I&apos;ve saved the file</button>
        </div>
        <SecretKey />
      </>
    );
  }

  return (
    <>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <p className="m-0 text-[13px] leading-relaxed text-[var(--text-secondary)]">
          Downloads a locked file for <span className="gp-mono !text-[12px]">{short(address)}</span>. Only your password opens it. GigPay never sees or saves the password and can&apos;t reset it.
        </p>
        <PasswordField
          id="backup-password"
          label={`Backup password (at least ${MIN_BACKUP_PASSWORD_LENGTH} characters)`}
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
        />
        <PasswordField id="backup-password-repeat" label="Type it again" value={repeated} onChange={setRepeated} autoComplete="new-password" />
        <div role="alert">{problem && <Note tone="warn">{problem}</Note>}</div>
        <button type="submit" disabled={busy} className="gp-btn gp-btn-primary w-full">
          <Download size={15} aria-hidden="true" />
          {busy ? 'Locking the file…' : 'Download backup file'}
        </button>
      </form>

      <SecretKey />
    </>
  );
};

const RestoreView = ({ current, usage, isBackedUp, onBackUpFirst, onRestore }) => {
  const [file, setFile] = useState(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);

  const replaces = Boolean(file && current && file.address !== current);
  const atStake = usage.status !== 'known' || usage.payments.length > 0;
  const mustBackUpFirst = replaces && atStake && !isBackedUp;

  const handleFile = async (event) => {
    const chosen = event.target.files?.[0];
    setFile(null);
    setProblem(null);
    if (!chosen) return;
    try {
      const text = chosen.size > MAX_BACKUP_FILE_BYTES ? '' : await chosen.text();
      setFile({ text, address: inspectPracticeWalletBackup(text) });
    } catch (error) {
      setProblem(error.message);
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!file || busy || mustBackUpFirst) return;
    setBusy(true);
    setProblem(null);
    try {
      await onRestore(file.text, password);
    } catch (error) {
      setProblem(error?.message || "Couldn't restore this wallet. Please try again.");
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3">
      <div className="gp-field">
        <label htmlFor="restore-file" className="gp-label">Your GigPay backup file (.json)</label>
        <input id="restore-file" type="file" accept=".json,application/json" onChange={handleFile} className="gp-input !h-auto !py-2 text-[13px]" />
      </div>
      {file && (
        <Note>
          This file holds practice wallet <span className="gp-mono !text-[12px]">{short(file.address)}</span>.
        </Note>
      )}
      {replaces && (
        <>
          <Note tone="warn">
            It will replace <span className="gp-mono !text-[12px]">{short(current)}</span>, the practice wallet in this browser now.
          </Note>
          <OpenPayments usage={usage} />
        </>
      )}
      {mustBackUpFirst ? (
        <button type="button" disabled={usage.status === 'checking'} className="gp-btn gp-btn-primary w-full" onClick={onBackUpFirst}>
          Back up {short(current)} first
        </button>
      ) : (
        <>
          <PasswordField id="restore-password" label="Backup password" value={password} onChange={setPassword} autoComplete="off" />
          <button type="submit" disabled={!file || !password || busy} className="gp-btn gp-btn-primary w-full">
            <Upload size={15} aria-hidden="true" />
            {busy ? 'Opening the file…' : replaces ? 'Replace and restore' : 'Restore wallet'}
          </button>
        </>
      )}
      <div role="alert">{problem && <Note tone="warn">{problem}</Note>}</div>
      <p className="m-0 text-[12.5px] leading-relaxed text-[var(--text-muted)]">
        Only a backup file works here. GigPay never asks you to type or paste a secret key.
      </p>
    </form>
  );
};

const DeleteView = ({ address, usage, isBackedUp, onBackUpFirst, onDelete }) => {
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState(null);
  const atStake = usage.status !== 'known' || usage.payments.length > 0;
  const mustBackUpFirst = atStake && !isBackedUp;

  const handleSubmit = (event) => {
    event.preventDefault();
    if (typed !== 'DELETE' || mustBackUpFirst) return;
    try {
      onDelete();
    } catch (error) {
      setProblem(error.message);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3">
      <p className="m-0 text-[13px] leading-relaxed text-[var(--text-secondary)]">
        Deletes the key of <span className="gp-mono !text-[12px]">{short(address)}</span> from this browser. Only a backup file or its secret key can bring it back. GigPay can&apos;t.
      </p>
      <OpenPayments usage={usage} />
      {mustBackUpFirst ? (
        <button type="button" disabled={usage.status === 'checking'} className="gp-btn gp-btn-primary w-full" onClick={onBackUpFirst}>
          Back up this wallet first
        </button>
      ) : (
        <>
          <div className="gp-field">
            <label htmlFor="delete-wallet-input" className="gp-label">Type <strong>DELETE</strong> to confirm</label>
            <input
              id="delete-wallet-input"
              type="text"
              value={typed}
              onChange={(e) => setTyped(e.target.value.toUpperCase())}
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="DELETE"
              className="gp-input gp-mono tracking-wider"
            />
          </div>
          <button type="submit" disabled={typed !== 'DELETE'} className="gp-btn gp-btn-danger w-full">
            <Trash2 size={15} aria-hidden="true" />
            Delete practice wallet
          </button>
        </>
      )}
      <div role="alert">{problem && <Note tone="warn">{problem}</Note>}</div>
    </form>
  );
};

const SignOutView = ({ usage, isBackedUp, onBackUpFirst, onSignOut, onCancel }) => {
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const atStake = usage.status !== 'known' || usage.payments.length > 0;
  const needsTick = atStake && !isBackedUp;

  const handleSignOut = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await onSignOut();
    } catch (error) {
      setProblem(error?.message || "Couldn't sign out. Please try again.");
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-[13px] leading-relaxed text-[var(--text-secondary)]">
        Signing out deletes your practice wallet&apos;s key from this browser, so nobody else on this device can use it.{' '}
        {isBackedUp
          ? 'You saved a backup file. Keep it and its password: they bring this wallet back when you sign in again.'
          : "You haven't saved a backup, so you couldn't use this wallet again."}
      </p>
      <OpenPayments usage={usage} />
      {needsTick && (
        <label className="flex cursor-pointer items-start gap-2.5 text-[13px] leading-relaxed text-[var(--text-primary)]">
          <input
            type="checkbox"
            checked={accepted}
            onChange={(e) => setAccepted(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--signal-money)]"
          />
          Sign out without a backup. I understand I lose this wallet and can&apos;t sign for its payments again.
        </label>
      )}
      <div role="alert">{problem && <Note tone="warn">{problem}</Note>}</div>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" disabled={busy} className="gp-btn gp-btn-ghost" onClick={onCancel}>Cancel</button>
        <button
          type="button"
          disabled={busy || usage.status === 'checking' || (needsTick && !accepted)}
          className="gp-btn gp-btn-danger"
          onClick={handleSignOut}
        >
          <LogOut size={15} aria-hidden="true" />
          {busy ? 'Signing out…' : 'Sign out and clear'}
        </button>
        {!isBackedUp && (
          <button type="button" disabled={busy} className="gp-btn gp-btn-primary" onClick={onBackUpFirst}>
            <Download size={15} aria-hidden="true" />
            Back up first
          </button>
        )}
      </div>
    </div>
  );
};

const TITLES = {
  manage: 'Practice wallet',
  backup: 'Back up practice wallet',
  restore: 'Restore a practice wallet',
  delete: 'Delete practice wallet',
  signout: 'Sign out and clear this wallet?',
};

/**
 * Back up, restore or delete the practice wallet, and the warning before a sign-out clears it (Sprint 2 D2).
 * Mount it only while it is open: closing it forgets the password, the file and the revealed key.
 *
 * Deleting or replacing a wallet that still has open payments needs a saved backup first. When the payments can't be
 * loaded the wallet counts as in use, because an empty list then proves nothing.
 */
const PracticeWalletModal = ({ initialView = 'manage', onDone, onSignOut, onClose }) => {
  const { removePracticeWallet, restorePracticeWalletFromBackup } = useAuth();
  const { tasks, refreshTasks } = useTasks();
  const [address] = useState(getStoredPracticeWalletAddress);
  const [isBackedUp, setIsBackedUp] = useState(hasPracticeWalletBackup);
  const [loaded, setLoaded] = useState(null);
  // Where Back or a finished backup returns to; the first entry is the view this was opened on.
  const [views, setViews] = useState([initialView]);
  const dialogRef = useRef(null);
  const view = views[views.length - 1];

  const refreshRef = useRef(refreshTasks);
  useEffect(() => {
    let isOpen = true;
    Promise.resolve(refreshRef.current())
      .catch(() => false)
      .then((ok) => { if (isOpen) setLoaded(ok === true); });
    return () => { isOpen = false; };
  }, []);

  useEffect(() => {
    dialogRef.current?.focus();
  }, [view]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const payments = openPaymentsForWallet(tasks, address);
  const usage = { status: loaded === null ? 'checking' : loaded ? 'known' : 'unknown', payments };
  const open = (next) => setViews((prev) => [...prev, next]);
  const back = () => setViews((prev) => prev.slice(0, -1));

  const handleSaved = () => {
    recordPracticeWalletBackup();
    setIsBackedUp(true);
    if (views.length > 1) back();
    else onDone('Backup saved. Keep the file and its password somewhere safe.');
  };

  const handleRestore = async (text, password) => {
    const restored = await restorePracticeWalletFromBackup(text, password);
    onDone(`Practice wallet ${short(restored)} is restored and in use.`);
  };

  const handleDelete = () => {
    removePracticeWallet();
    onDone('Practice wallet deleted from this browser.');
  };

  const shared = { usage, isBackedUp, onBackUpFirst: () => open('backup') };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={TITLES[view]}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="gp-modal-backdrop"
    >
      <div ref={dialogRef} tabIndex={-1} className="gp-modal !max-w-[480px] outline-none">
        <button type="button" aria-label="Close" onClick={onClose} className="gp-modal-close">
          <X size={18} />
        </button>

        <div className="mb-4 flex items-center gap-3 pr-10">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--signal-money-bg)] text-[var(--signal-money)]">
            {view === 'delete' || view === 'signout' ? <AlertTriangle size={20} /> : <Wallet size={20} />}
          </div>
          <h2 className="m-0 text-lg font-semibold text-[var(--text-primary)]">{TITLES[view]}</h2>
        </div>

        <div className="flex flex-col gap-3">
          {view === 'manage' && (
            <>
              {address && (
                <p className="m-0 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                  <span className="gp-mono !text-[12px]">{short(address)}</span> lives only in this browser. {isBackedUp ? 'You saved a backup file.' : 'No backup saved yet.'}
                </p>
              )}
              {address && <ActionRow icon={Download} label="Back up" detail="Save a password-locked file" onClick={() => open('backup')} />}
              <ActionRow icon={Upload} label="Restore" detail="Bring a wallet back from its backup file" onClick={() => open('restore')} />
              {address && <ActionRow icon={Trash2} label="Delete" detail="Remove the key from this browser" onClick={() => open('delete')} />}
            </>
          )}
          {view === 'backup' && <BackupView address={address} onSaved={handleSaved} />}
          {view === 'restore' && <RestoreView current={address} onRestore={handleRestore} {...shared} />}
          {view === 'delete' && <DeleteView address={address} onDelete={handleDelete} {...shared} />}
          {view === 'signout' && <SignOutView onSignOut={onSignOut} onCancel={onClose} {...shared} />}

          {views.length > 1 && (
            <button type="button" onClick={back} className="gp-btn gp-btn-ghost self-start !px-2 text-[13px]">
              <ArrowLeft size={14} aria-hidden="true" />
              Back
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default PracticeWalletModal;
