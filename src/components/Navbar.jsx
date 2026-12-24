import { useCallback, useState, useEffect, useRef } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import {
  LogOut,
  User,
  ExternalLink,
  Wallet,
  FileSpreadsheet,
  ArrowLeftRight,
  Menu,
  X,
  Sun,
  Moon,
  Copy,
  Check,
  ChevronDown,
  KeyRound,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useTheme } from '../context/ThemeContext';
import { BrandLockup } from './BrandMark';
import {
  getAccountBalance,
  isDemoWallet,
  isSimulatorWallet,
  ensureEphemeralAccountFunded,
  practiceWalletFundingProblem,
  buildExplorerAccountUrl,
  isPracticeWalletNetwork,
  getStoredPracticeWalletAddress,
  STELLAR_NETWORK_NAME,
} from '../lib/stellar';
import { networkLabel } from '../lib/wallet/walletNetwork';
import { getActiveWallet } from '../lib/wallet/walletRegistry';
import VerificationLedgerModal from './VerificationLedgerModal';
import WalletConnectModal from './WalletConnectModal';
import PracticeWalletModal from './PracticeWalletModal';
import { usePilotFeedbackState, PILOT_FORM_URL } from '../hooks/usePilotFeedbackState';
import { isPilotToolsEnabled } from '../lib/env';

const NETWORK_LABEL = networkLabel(STELLAR_NETWORK_NAME);

const Navbar = () => {
  const { user, signOut, publicKey, connectWallet, connectTesterWallet, switchRole, activeRole, isSimulationMode } = useAuth();
  const { addToast } = useToast();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const pilotToolsEnabled = isPilotToolsEnabled();

  const [showWalletModal, setShowWalletModal] = useState(false);
  // Which practice wallet screen is open: null, 'manage', 'restore' or 'signout'.
  const [practiceView, setPracticeView] = useState(null);
  const [showLedgerModal, setShowLedgerModal] = useState(false);
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [copiedWallet, setCopiedWallet] = useState(false);
  const [balance, setBalance] = useState(null);
  const [isLoadingBalance, setIsLoadingBalance] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [balanceRefreshTick, setBalanceRefreshTick] = useState(0);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const walletPopoverRef = useRef(null);

  useEffect(() => {
    setMenuOpen(false);
    setWalletMenuOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!walletMenuOpen) return undefined;
    const handlePointerDown = (e) => {
      if (walletPopoverRef.current && !walletPopoverRef.current.contains(e.target)) {
        setWalletMenuOpen(false);
      }
    };
    const handleKey = (e) => {
      if (e.key === 'Escape') setWalletMenuOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKey);
    };
  }, [walletMenuOpen]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const triggerRefresh = () => setBalanceRefreshTick((n) => n + 1);
    window.addEventListener('gigpay:balance-refresh', triggerRefresh);
    return () => window.removeEventListener('gigpay:balance-refresh', triggerRefresh);
  }, []);

  const {
    isCompleted: isPilotCompleted,
    isSnoozed: isPilotSnoozed,
    isFormOpened: isPilotFormOpened,
    openFormLink,
    markCompleted: markPilotCompleted,
  } = usePilotFeedbackState();

  useEffect(() => {
    const controller = new AbortController();
    const activeUserId = user?.id || null;
    if (!activeUserId || !publicKey) {
      setBalance(null);
      setIsLoadingBalance(false);
      return () => controller.abort();
    }

    const isStale = () => controller.signal.aborted;
    setIsLoadingBalance(true);

    const showBalance = (res) => {
      if (isStale()) return;
      if (res.unknown || (res.isDemo && isSimulatorWallet(publicKey))) setBalance('unavailable');
      else setBalance(res.balance);
      setIsLoadingBalance(false);
    };

    getAccountBalance(publicKey)
      .then(async (res) => {
        if (isStale()) return;
        if (!isSimulationMode && !isDemoWallet(publicKey) && !res.active && !res.unknown && isSimulatorWallet(publicKey)) {
          if (!isStale()) setBalance('Funding… (up to 30s)');
          const funded = await ensureEphemeralAccountFunded(publicKey);
          if (isStale()) return;
          const after = await getAccountBalance(publicKey);
          if (isStale()) return;
          if (!funded && !after.active) {
            setBalance('Not funded yet, refresh in a minute');
            addToast(practiceWalletFundingProblem(publicKey), 'warning');
            setIsLoadingBalance(false);
            return;
          }
          showBalance(after);
          return;
        }
        showBalance(res);
      })
      .catch(() => {
        if (!isStale()) setIsLoadingBalance(false);
      });

    return () => controller.abort();
  }, [publicKey, user, user?.id, isSimulationMode, balanceRefreshTick, addToast]);

  const completeSignOut = async (options) => {
    if (isSigningOut) return;
    setIsSigningOut(true);
    setBalance(null);
    setIsLoadingBalance(false);
    try {
      await signOut(options);
      setPracticeView(null);
      navigate('/');
    } finally {
      setIsSigningOut(false);
    }
  };

  // Signing out clears the practice wallet from this browser, so its backup warning comes first.
  const handleSignOut = () => {
    if (!isSimulationMode && getStoredPracticeWalletAddress()) setPracticeView('signout');
    else completeSignOut();
  };

  const formatKey = (key) => {
    if (!key) return '';
    const str = typeof key === 'string' ? key : (key?.address || String(key));
    return `${str.slice(0, 5)}…${str.slice(-4)}`;
  };

  const openWalletModal = () => setShowWalletModal(true);
  const closeWalletModal = useCallback(() => setShowWalletModal(false), []);

  // Runs straight from the click in the wallet list: nothing may be awaited before connectWallet, or browsers block
  // the xBull and Albedo windows. Errors are shown in the list itself.
  const handleConnect = async (wallet) => {
    const { publicKey: address } = await connectWallet(wallet.id);
    setShowWalletModal(false);
    addToast(`${wallet.label} connected to ${NETWORK_LABEL.full}: ${formatKey(address)}`, 'success');
  };

  const hasPracticeWallet = !isSimulationMode && Boolean(getStoredPracticeWalletAddress());

  const handleUsePracticeWallet = () => {
    connectTesterWallet(undefined, { startNew: true });
    setShowWalletModal(false);
    addToast(
      hasPracticeWallet
        ? 'Your practice wallet is in use.'
        : `Practice ${NETWORK_LABEL.short} wallet created in this browser. Test XLM can take up to 30 seconds to arrive.`,
      'success'
    );
  };

  const closePracticeWallet = useCallback(() => setPracticeView(null), []);
  const handlePracticeWalletDone = (message) => {
    setPracticeView(null);
    addToast(message, 'success');
  };

  const handleCopyWallet = async () => {
    if (!publicKey) return;
    try {
      await navigator.clipboard.writeText(publicKey);
      setCopiedWallet(true);
      addToast('Wallet address copied.', 'success');
      setTimeout(() => setCopiedWallet(false), 1800);
    } catch {
      addToast('Could not copy wallet address.', 'warning');
    }
  };

  const formattedBalance =
    balance === null
      ? null
      : isLoadingBalance && !String(balance).startsWith('Funding')
        ? '…'
        : /^[\d,.]+$/.test(String(balance))
          ? `${balance} XLM`
          : balance;

  const isSandbox = Boolean(user?.is_simulation_mode || isSimulationMode);
  const explorerAccountUrl = publicKey && !isDemoWallet(publicKey) ? buildExplorerAccountUrl(publicKey) : null;
  const isAuthRoute = location.pathname === '/auth';
  const isClientRoute = location.pathname === '/client';
  const isFreelancerRoute = location.pathname === '/freelancer';
  const isProfileRoute = location.pathname === '/profile';

  return (
    <header className="sticky top-0 z-40 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 backdrop-blur-md">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6">
        <nav
          className="navbar !mb-0 !py-2 flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap"
          aria-label="Workspace navigation"
        >
          <div className="flex shrink-0 items-center gap-2.5">
            <Link to="/" className="no-underline" aria-label="GigPay home">
              <BrandLockup size={28} />
            </Link>
            {user && !isSandbox && (
              <span
                data-testid="navbar-role-badge"
                className="hidden rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[12px] font-medium capitalize text-[var(--text-secondary)] sm:inline-flex"
              >
                {activeRole === 'freelancer' ? 'freelancer' : 'client'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:hidden">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="gp-btn gp-btn-ghost !min-h-[40px] !w-[40px] !p-0"
            >
              {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            <button
              type="button"
              className="gp-btn gp-btn-secondary navbar-menu-toggle"
              aria-expanded={menuOpen}
              aria-controls="navbar-menu"
              onClick={() => setMenuOpen((o) => !o)}
            >
              {menuOpen ? <X size={16} /> : <Menu size={16} />}
              <span>{menuOpen ? 'Close' : 'Menu'}</span>
            </button>
          </div>

          <div className="navbar-actions">
            <div
              id="navbar-menu"
              className={`navbar-secondary${menuOpen ? ' is-open' : ''}`}
              onClick={(e) => {
                if (e.target.closest('a, button')) setMenuOpen(false);
              }}
            >
              {pilotToolsEnabled && (
                isPilotCompleted ? (
                  <button
                    type="button"
                    onClick={() => addToast('Feedback received. Thank you for shaping GigPay.', 'info')}
                    className="gp-btn gp-btn-secondary !min-h-[36px] !px-2.5 text-[var(--signal-money-fg)]"
                  >
                    Feedback sent
                  </button>
                ) : isPilotFormOpened ? (
                  <button
                    type="button"
                    onClick={() => {
                      markPilotCompleted();
                      addToast('Thanks for your feedback.', 'success');
                    }}
                    className="gp-btn gp-btn-secondary !min-h-[36px] !px-2.5 text-[var(--signal-warn)]"
                  >
                    Confirm feedback
                  </button>
                ) : isPilotSnoozed ? (
                  <a
                    href={PILOT_FORM_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => openFormLink('navbar_clicked')}
                    className="gp-btn gp-btn-ghost !min-h-[36px] !px-2.5"
                  >
                    Feedback Form (Snoozed)
                    <ExternalLink size={13} />
                  </a>
                ) : (
                  <a
                    href={PILOT_FORM_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => openFormLink('navbar_clicked')}
                    className="gp-btn gp-btn-secondary !min-h-[36px] !px-2.5"
                  >
                    Tester Feedback Form
                    <ExternalLink size={13} />
                  </a>
                )
              )}

              <button
                type="button"
                onClick={() => setShowLedgerModal(true)}
                aria-label="Public ledger"
                className="gp-btn gp-btn-ghost !min-h-[36px] !px-2.5"
              >
                <FileSpreadsheet size={15} />
                <span className="hidden lg:inline">Public ledger</span>
                <span className="lg:hidden">Ledger</span>
              </button>

              {user && isSandbox && (
                <div className="inline-flex items-center gap-1.5">
                  <div className="gp-segmented !p-0.5">
                    <Link
                      to="/client"
                      aria-current={isClientRoute ? 'page' : undefined}
                      className={`gp-segmented-btn !min-h-[30px] !px-2.5 no-underline ${
                        isClientRoute ? '!bg-[var(--bg-surface)] !font-semibold !text-[var(--text-primary)] shadow-[var(--shadow-xs)]' : ''
                      }`}
                    >
                      Client
                    </Link>
                    <Link
                      to="/freelancer"
                      aria-current={isFreelancerRoute ? 'page' : undefined}
                      className={`gp-segmented-btn !min-h-[30px] !px-2.5 no-underline ${
                        isFreelancerRoute ? '!bg-[var(--bg-surface)] !font-semibold !text-[var(--text-primary)] shadow-[var(--shadow-xs)]' : ''
                      }`}
                    >
                      Freelancer
                    </Link>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const nextRole = switchRole();
                      if (!nextRole) return;
                      addToast(`Switched active role to ${nextRole}.`, 'success');
                      navigate(nextRole === 'client' ? '/client' : '/freelancer');
                    }}
                    className="gp-btn gp-btn-secondary !min-h-[36px] !px-2.5"
                    title="Toggle active role between Client and Freelancer"
                    aria-label="Toggle active role between Client and Freelancer"
                  >
                    <ArrowLeftRight size={13} />
                  </button>
                </div>
              )}

              {user && !isSandbox && (
                <Link
                  to={activeRole === 'freelancer' ? '/freelancer' : '/client'}
                  aria-current={isClientRoute || isFreelancerRoute ? 'page' : undefined}
                  className={`gp-btn !min-h-[36px] !px-2.5 ${
                    isClientRoute || isFreelancerRoute ? 'gp-btn-secondary' : 'gp-btn-ghost'
                  }`}
                >
                  Workspace
                </Link>
              )}
            </div>

            {user && (
              <>
                {publicKey ? (
                  <div
                    ref={walletPopoverRef}
                    className="navbar-wallet-pills relative"
                    style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}
                  >
                    <button
                      type="button"
                      onClick={() => setWalletMenuOpen((o) => !o)}
                      aria-expanded={walletMenuOpen}
                      aria-haspopup="dialog"
                      className="gp-btn gp-btn-secondary !min-h-[36px] !px-2.5"
                    >
                      <span className="h-2 w-2 rounded-full bg-[var(--signal-money)]" />
                      <span className="text-[12.5px] font-medium text-[var(--text-muted)]">
                        {NETWORK_LABEL.short}
                      </span>
                      {formattedBalance && (
                        <span className="text-[13px] font-semibold text-[var(--text-primary)] tabular-nums">
                          {formattedBalance}
                        </span>
                      )}
                      <span className="gp-mono hidden text-[12px] text-[var(--text-muted)] xl:inline">
                        {formatKey(publicKey)}
                      </span>
                      <ChevronDown size={13} className="text-[var(--text-muted)]" />
                    </button>

                    {walletMenuOpen && (
                      <div
                        role="dialog"
                        aria-label="Wallet details"
                        className="absolute top-full right-0 z-50 mt-2 w-72 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 shadow-[var(--shadow-lg)]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-medium text-[var(--text-muted)]">
                            Stellar {NETWORK_LABEL.short}
                          </span>
                          {isSimulatorWallet(publicKey) ? (
                            <span className="gp-status gp-status--warn !py-0.5 !text-[11.5px]">
                              Practice wallet
                            </span>
                          ) : !isDemoWallet(publicKey) && (
                            <span className="gp-status !py-0.5 !text-[11.5px]">{getActiveWallet().label}</span>
                          )}
                        </div>

                        {formattedBalance && (
                          <div className="mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
                            {formattedBalance}
                          </div>
                        )}

                        <div className="mt-3 flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5">
                          <code className="gp-mono min-w-0 flex-1 truncate text-[12px] text-[var(--text-primary)]">
                            {publicKey}
                          </code>
                          <button
                            type="button"
                            onClick={handleCopyWallet}
                            aria-label="Copy wallet address"
                            className="gp-btn gp-btn-ghost !min-h-[30px] !w-[30px] !p-0"
                          >
                            {copiedWallet ? <Check size={14} className="text-[var(--signal-money)]" /> : <Copy size={14} />}
                          </button>
                        </div>

                        {isSimulatorWallet(publicKey) && (
                          <p className="mt-2.5 mb-0 text-[12px] leading-relaxed text-[var(--text-muted)]">
                            Browser-stored practice wallet with Testnet XLM only (no cash value).
                          </p>
                        )}

                        <div className="mt-3 flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-3">
                          {explorerAccountUrl && (
                            <a
                              href={explorerAccountUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="gp-btn gp-btn-ghost w-full justify-between !px-2.5 text-[13px]"
                            >
                              View on Stellar Expert
                              <ExternalLink size={13} />
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setWalletMenuOpen(false);
                              openWalletModal();
                            }}
                            className="gp-btn gp-btn-ghost w-full justify-between !px-2.5 text-[13px]"
                          >
                            Connect another wallet
                            <Wallet size={13} />
                          </button>
                          {hasPracticeWallet && (
                            <button
                              type="button"
                              onClick={() => {
                                setWalletMenuOpen(false);
                                setPracticeView('manage');
                              }}
                              className="gp-btn gp-btn-ghost w-full justify-between !px-2.5 text-[13px]"
                            >
                              Back up, restore or delete
                              <KeyRound size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <button type="button" className="gp-btn gp-btn-primary" onClick={openWalletModal}>
                    Connect Wallet
                  </button>
                )}

                <button
                  type="button"
                  onClick={toggleTheme}
                  aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  className="gp-btn gp-btn-ghost hidden !min-h-[38px] !w-[38px] !p-0 sm:inline-flex"
                >
                  {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
                </button>

                <div className={`navbar-secondary navbar-secondary-end${menuOpen ? ' is-open' : ''}`}>
                  <Link
                    to="/profile"
                    aria-current={isProfileRoute ? 'page' : undefined}
                    className={`gp-btn !min-h-[36px] !px-2.5 ${isProfileRoute ? 'gp-btn-secondary' : 'gp-btn-ghost'}`}
                  >
                    <User size={15} />
                    Profile
                  </Link>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    disabled={isSigningOut}
                    aria-label={isSigningOut ? 'Signing Out' : 'Sign Out'}
                    title="Sign Out"
                    className="gp-btn gp-btn-ghost !min-h-[36px] !px-2.5 text-[var(--text-muted)]"
                  >
                    <LogOut size={15} />
                    <span className="sm:hidden lg:inline">
                      {isSigningOut ? 'Signing Out…' : 'Sign Out'}
                    </span>
                  </button>
                </div>
              </>
            )}

            {!user && (
              <>
                <button
                  type="button"
                  onClick={toggleTheme}
                  aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  className="gp-btn gp-btn-ghost hidden !min-h-[36px] !w-[36px] !p-0 sm:inline-flex"
                >
                  {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
                </button>
                {!isAuthRoute && (
                  <Link to="/auth?mode=signup" className="gp-btn gp-btn-primary !min-h-[36px] !px-3.5">
                    Sign in
                  </Link>
                )}
              </>
            )}
          </div>
        </nav>

      </div>

      {showWalletModal && (
        <WalletConnectModal
          networkName={NETWORK_LABEL.full}
          onConnect={handleConnect}
          onUsePractice={isPracticeWalletNetwork() ? handleUsePracticeWallet : null}
          hasPracticeWallet={hasPracticeWallet}
          onRestorePractice={
            isPracticeWalletNetwork() && !isSimulationMode
              ? () => {
                  setShowWalletModal(false);
                  setPracticeView('restore');
                }
              : null
          }
          onClose={closeWalletModal}
        />
      )}

      {practiceView && (
        <PracticeWalletModal
          initialView={practiceView}
          onDone={handlePracticeWalletDone}
          onSignOut={() => completeSignOut({ clearPracticeWallet: true })}
          onClose={closePracticeWallet}
        />
      )}

      {showLedgerModal && (
        <VerificationLedgerModal
          isOpen={showLedgerModal}
          onClose={() => setShowLedgerModal(false)}
        />
      )}
    </header>
  );
};

export default Navbar;
