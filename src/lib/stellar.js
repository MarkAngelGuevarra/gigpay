import * as StellarSdk from '@stellar/stellar-sdk';
import { isDisputeActive } from './taskLifecycle.js';
import { getEnvVar, getRawEnvVar, isOfflineDemoEnabled } from './env.js';
import { withTimeout } from './withTimeout.js';
import { VARIAL_WALLET_NAME } from './wallet/varialConnector.js';
import { assertWalletNetwork, walletError } from './wallet/walletNetwork.js';
import { findWallet, getActiveWallet, rememberActiveWallet } from './wallet/walletRegistry.js';
import { connectWithWallet, signWithWallet } from './wallet/walletSession.js';
import { confirmAndSign, SIGNING_WINDOW_SECONDS } from './signing/signingGate.js';
import { backupFileName, createPracticeWalletBackup, openPracticeWalletBackup, readPracticeWalletBackup } from './practiceWalletBackup.js';

// Network waits sized for a classroom on one shared Wi-Fi: 5s/10s caps made healthy-but-slow Horizon and
// Soroban RPC answers fail (seen in the Nov 11, 2026 dry run). Nothing is sent before these steps finish.
export const NETWORK_LOAD_TIMEOUT_MS = 15000;
export const NETWORK_RPC_TIMEOUT_MS = 20000;

// A simulated public key used exclusively if the real wallet fails to load
export const DEMO_PUBLIC_KEY = 'GBDEMO_GIGPAY_WALLET_FALLBACK_ACTIVE_V9XQ3P';
export const DEMO_FREELANCER_KEY = 'GAATY4U2IOYKFY2IAZ3W5VRZQME4UD2Z3TAVLOE5ONEICGXZX7HRX7D3';

export const isDemoWallet = (key) => {
  if (!key) return true;
  const str = typeof key === 'string' ? key.trim() : (key?.address?.trim() || String(key).trim());
  return str === DEMO_PUBLIC_KEY || str === DEMO_FREELANCER_KEY || str.startsWith('GBDEMO_');
};

// Placeholder hashes returned ONLY by the offline demo path (no wallet, or a seeded mock task).
// Results carrying them always have isDemo: true and no explorer link. They are deliberately not
// 64-hex strings, so they can never be mistaken for, or resolve to, a real Stellar transaction.
export const DEMO_FUND_TX_HASH = 'demo-offline-fund';
export const DEMO_RELEASE_TX_HASH = 'demo-offline-release';

// Before Nov 2026 the demo path reused these two REAL Sprint 1 Testnet transactions as placeholders.
// They remain valid evidence for their own ledger rows; they are only used to recognise old cached
// tasks that were funded in demo mode (no on_chain_task_id) so their release stays a demo release.
const LEGACY_DEMO_PLACEHOLDER_HASHES = new Set([
  '40df1a722e724daf317630345cc00d07a81344134938ea9745a0b6440d432dda',
  'c0611300fce324394b3d906faac63fbe1d376c007ad81b6d3bef8e3d5e7e0bc5'
]);

/**
 * True when a hash is a simulation placeholder rather than a confirmed transaction.
 */
export const isSimulatedTxHash = (hash) => {
  if (!hash || typeof hash !== 'string') return true;
  return hash === DEMO_FUND_TX_HASH || hash === DEMO_RELEASE_TX_HASH || /^(demo|sim|rel|resilient)[-_]/.test(hash);
};

/**
 * The auto-signing simulator wallet exists for Testnet pilots only. It keeps its secret key in
 * browser storage, so it must never sign on Mainnet, where that key would control real funds.
 */
export const isOfflineMode = () =>
  isOfflineDemoEnabled() ||
  (typeof globalThis !== 'undefined' && globalThis.GIGPAY_DISABLE_SIMULATOR_SIGNER === true);

/** Practice wallets exist on Testnet and local networks only, never on Mainnet. */
export const isPracticeWalletNetwork = (network = NETWORK) =>
  ['TESTNET', 'STANDALONE', 'LOCAL'].includes(String(network || '').trim().toUpperCase());

export const isEphemeralSignerAllowed = (network = NETWORK) =>
  isPracticeWalletNetwork(network) && PASSPHRASE !== StellarSdk.Networks.PUBLIC && !isOfflineMode();
// GIGPAY_DISABLE_SIMULATOR_SIGNER lets test suites run the full flow in offline demo mode, so routine test
// runs do not create escrows on the shared production contract (and pollute its evidence).

// Friendbot routinely takes 10-25s to answer; an 8s cap left new simulator wallets unfunded.
const FRIENDBOT_TIMEOUT_MS = 30000;

// Returns true when Friendbot accepted the request. It rate-limits by IP, so a room of testers on one
// Wi-Fi gets refusals (or timeouts) after the first few wallets.
const requestFriendbotFunding = async (publicKey) => {
  try {
    const res = await withTimeout(
      fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`),
      FRIENDBOT_TIMEOUT_MS
    );
    return !!res?.ok;
  } catch (err) {
    console.warn("[Friendbot] Ephemeral funding notice:", err.message);
    return false;
  }
};

// Practice wallets get test XLM from Friendbot only: no GigPay server holds a funding key (Sprint 2 D2).
const FAUCET_TRIES = 2;
const FAUCET_BUSY_WAIT_ATTEMPTS = 2;
const PRACTICE_WALLET_SETTING_UP_MESSAGE =
  'Your practice wallet is still being set up with free Testnet funds. Wait a few seconds, then try again. No money was moved.';
export const FAUCET_BUSY_MESSAGE =
  "Stellar's free test XLM faucet is busy. It limits how many wallets one Wi-Fi can create. Wait a minute and try again, or switch to mobile data. No money was moved.";
const walletsRefusedByFaucet = new Set();

/** Why this practice wallet has no test XLM yet, in words the person can act on. */
export const practiceWalletFundingProblem = (publicKey) =>
  walletsRefusedByFaucet.has(publicKey) ? FAUCET_BUSY_MESSAGE : PRACTICE_WALLET_SETTING_UP_MESSAGE;

const waitForAccount = async (publicKey, attempts, delayMs) => {
  for (let i = 0; i < attempts; i++) {
    if ((await getAccountBalance(publicKey)).active) return true;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return false;
};

/**
 * Makes sure a practice wallet exists on Testnet before it signs. Covers a fresh wallet whose Friendbot request is
 * still settling and a stored wallet whose first funding attempt failed. If Friendbot refuses, it is asked once more.
 * Returns false if the account still is not visible on Horizon; practiceWalletFundingProblem() then says why.
 */
const inflightFundingByKey = new Map();

export const ensureEphemeralAccountFunded = async (publicKey, { attempts = 5, delayMs = 2000 } = {}) => {
  if (!publicKey) return false;
  if (inflightFundingByKey.has(publicKey)) {
    return inflightFundingByKey.get(publicKey);
  }
  const run = (async () => {
    const first = await getAccountBalance(publicKey);
    if (first.active) return true;
    // Horizon can't be reached, so we can't tell whether the wallet is funded. Let the signing step proceed through
    // Soroban RPC, which fails clearly if the account is missing.
    if (first.unknown) return true;
    for (let i = 0; i < FAUCET_TRIES; i++) {
      const accepted = await requestFriendbotFunding(publicKey);
      if (accepted) walletsRefusedByFaucet.delete(publicKey);
      else walletsRefusedByFaucet.add(publicKey);
      // Refused: look briefly anyway, because the request made when the wallet was created may still land.
      if (await waitForAccount(publicKey, accepted ? attempts : Math.min(attempts, FAUCET_BUSY_WAIT_ATTEMPTS), delayMs)) return true;
      if (accepted) return false;
    }
    return false;
  })().finally(() => {
    inflightFundingByKey.delete(publicKey);
  });
  inflightFundingByKey.set(publicKey, run);
  return run;
};

// Practice-wallet keys for extensionless / mobile testers (Testnet only; see isEphemeralSignerAllowed).
// Practice wallets belong to the signed-in account, not just the browser. Unscoped keys meant the next
// student on a shared lab PC inherited the previous student's wallet (and its escrows), merging two people
// into one wallet in the evidence. Once someone signs in, keys live under `<key>:<userId>`; the browser's
// unscoped wallet (created before sign-in) is handed to the first account that signs in here, so nobody
// loses a wallet that already funded an escrow.
const EPHEMERAL_PUB = 'gigpay_ephemeral_pubkey';
const EPHEMERAL_SEC = 'gigpay_ephemeral_seckey';
// Set when the person deleted their practice wallet, or cleared it by signing out. While it is set, nothing creates a
// new wallet by itself: they choose to restore the old one or start a new one. It holds no key and no address.
const PRACTICE_WALLET_REMOVED = 'gigpay_practice_wallet_removed';
// The address whose backup file the person said they saved. An address only: never the file, the password or the key.
const PRACTICE_WALLET_BACKED_UP = 'gigpay_practice_wallet_backed_up';
let practiceWalletOwner = null;
const scoped = (base) => (practiceWalletOwner ? `${base}:${practiceWalletOwner}` : base);

export const setPracticeWalletOwner = (userId) => {
  practiceWalletOwner = userId || null;
  if (!practiceWalletOwner || typeof localStorage === 'undefined') return;
  try {
    const looseSec = (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(EPHEMERAL_SEC)) || localStorage.getItem(EPHEMERAL_SEC);
    const loosePub = (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(EPHEMERAL_PUB)) || localStorage.getItem(EPHEMERAL_PUB);
    if (looseSec && loosePub && !localStorage.getItem(scoped(EPHEMERAL_SEC))) {
      localStorage.setItem(scoped(EPHEMERAL_PUB), loosePub);
      localStorage.setItem(scoped(EPHEMERAL_SEC), looseSec);
    }
    // The browser-level copy must not leak to the next account that signs in on this device.
    localStorage.removeItem(EPHEMERAL_PUB);
    localStorage.removeItem(EPHEMERAL_SEC);
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(EPHEMERAL_PUB);
      sessionStorage.removeItem(EPHEMERAL_SEC);
    }
  } catch (e) {
    console.warn("Practice wallet storage notice:", e);
  }
};

const storeEphemeralKeys = (publicKey, secretKey) => {
  try {
    if (!practiceWalletOwner && typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(EPHEMERAL_PUB, publicKey);
      sessionStorage.setItem(EPHEMERAL_SEC, secretKey);
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(scoped(EPHEMERAL_PUB), publicKey);
      localStorage.setItem(scoped(EPHEMERAL_SEC), secretKey);
      localStorage.removeItem(scoped(PRACTICE_WALLET_REMOVED));
    }
  } catch (e) {
    console.warn("Session storage notice:", e);
  }
};

// One reader for every signing path (an earlier sessionStorage-only read made accepting a task hang for
// 30s on the wallet extension after the tab was reopened).
const readStoredEphemeralKeys = () => {
  try {
    if (practiceWalletOwner) {
      return {
        pub: (typeof localStorage !== 'undefined' && localStorage.getItem(scoped(EPHEMERAL_PUB))) || null,
        sec: (typeof localStorage !== 'undefined' && localStorage.getItem(scoped(EPHEMERAL_SEC))) || null
      };
    }
    return {
      pub: (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(EPHEMERAL_PUB)) ||
        (typeof localStorage !== 'undefined' && localStorage.getItem(EPHEMERAL_PUB)) || null,
      sec: (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(EPHEMERAL_SEC)) ||
        (typeof localStorage !== 'undefined' && localStorage.getItem(EPHEMERAL_SEC)) || null
    };
  } catch {
    return { pub: null, sec: null };
  }
};

const readStoredEphemeralPublicKey = () => readStoredEphemeralKeys().pub;

/** True when this key is the practice wallet generated in this browser (used for the "Practice wallet" badge). */
export const isSimulatorWallet = (key) => !!key && key === readStoredEphemeralPublicKey();

/** The practice wallet stored in this browser for the signed-in account, whether or not it is the one in use. */
export const getStoredPracticeWalletAddress = () => {
  const { pub, sec } = readStoredEphemeralKeys();
  return pub && sec ? pub : null;
};

/** True when this account's practice wallet was deleted or cleared here, and no new one has been chosen since. */
export const isPracticeWalletRemoved = () => {
  try {
    return !readStoredEphemeralPublicKey() && localStorage.getItem(scoped(PRACTICE_WALLET_REMOVED)) === '1';
  } catch {
    return false;
  }
};

/** The storage key other tabs watch to notice that the practice wallet was deleted or replaced. Holds an address only. */
export const practiceWalletStorageKey = () => scoped(EPHEMERAL_PUB);

const readOwnPracticeWallet = () => {
  if (!isPracticeWalletNetwork() || PASSPHRASE === StellarSdk.Networks.PUBLIC) {
    throw walletError('PRACTICE_WALLET_BLOCKED', 'Practice wallets only work on Stellar Testnet.');
  }
  const { pub, sec } = readStoredEphemeralKeys();
  if (!pub || !sec) throw walletError('PRACTICE_WALLET_MISSING', "There is no practice wallet in this browser.");
  return { publicKey: pub, secretKey: sec };
};

/** The practice wallet's encrypted backup file: { publicKey, fileName, text }. */
export const backUpPracticeWallet = async (password) => {
  const { publicKey, secretKey } = readOwnPracticeWallet();
  const text = await createPracticeWalletBackup({ secretKey, network: NETWORK, password });
  return { publicKey, fileName: backupFileName(publicKey), text };
};

/** Notes that the person has the current practice wallet's backup file. */
export const recordPracticeWalletBackup = () => {
  const address = getStoredPracticeWalletAddress();
  try {
    if (address) localStorage.setItem(scoped(PRACTICE_WALLET_BACKED_UP), address);
  } catch (e) {
    console.warn("Practice wallet storage notice:", e);
  }
};

/** True when the person saved a backup of the practice wallet that is in this browser now. */
export const hasPracticeWalletBackup = () => {
  const address = getStoredPracticeWalletAddress();
  try {
    return Boolean(address) && localStorage.getItem(scoped(PRACTICE_WALLET_BACKED_UP)) === address;
  } catch {
    return false;
  }
};

/** The practice wallet's secret key, for the person to see on their own screen after they ask for it. */
export const revealPracticeWalletSecret = () => readOwnPracticeWallet().secretKey;

/** The address in a backup file, checked before asking for its password. */
export const inspectPracticeWalletBackup = (text) => readPracticeWalletBackup(text, { network: NETWORK }).publicKey;

/** Opens a backup file and makes its wallet this account's practice wallet, replacing any other. Returns its address. */
export const restorePracticeWallet = async (text, password) => {
  if (!isEphemeralSignerAllowed()) {
    throw walletError('PRACTICE_WALLET_BLOCKED', 'Practice wallets only work on Stellar Testnet.');
  }
  const owner = practiceWalletOwner;
  if (!owner) throw walletError('SIGN_IN_REQUIRED', 'Sign in before restoring a practice wallet.');
  const { publicKey, secretKey } = await openPracticeWalletBackup(text, password, { network: NETWORK });
  // Opening the file takes a moment: never store one person's wallet under the account that signed in meanwhile.
  if (practiceWalletOwner !== owner) throw walletError('SIGN_IN_REQUIRED', 'The signed-in account changed. Nothing was restored.');
  storeEphemeralKeys(publicKey, secretKey);
  if (getStoredPracticeWalletAddress() !== publicKey) {
    throw walletError('STORAGE_BLOCKED', "This browser didn't let GigPay save the wallet. Turn off private browsing, then try again.");
  }
  recordPracticeWalletBackup();
  return publicKey;
};

/** Removes this account's practice wallet key from this browser for good. Returns the address it had, or null. */
export const deletePracticeWallet = () => {
  const publicKey = readStoredEphemeralPublicKey();
  try {
    // The marker goes first: if storage fails part way, no new wallet quietly takes this one's place.
    if (practiceWalletOwner) localStorage.setItem(scoped(PRACTICE_WALLET_REMOVED), '1');
    for (const storage of [localStorage, typeof sessionStorage === 'undefined' ? null : sessionStorage]) {
      for (const key of [scoped(EPHEMERAL_SEC), scoped(EPHEMERAL_PUB), EPHEMERAL_SEC, EPHEMERAL_PUB]) storage?.removeItem(key);
    }
  } catch (e) {
    console.warn("Practice wallet storage notice:", e);
  }
  const { pub, sec } = readStoredEphemeralKeys();
  if (pub || sec) {
    throw walletError('STORAGE_BLOCKED', "This browser didn't let GigPay remove the wallet. Clear this site's data in your browser settings to remove it.");
  }
  return publicKey;
};

export const NO_WALLET_MESSAGE =
  'Connect a wallet first: choose Connect Wallet at the top, or restore your practice wallet from its backup file. Nothing was sent and no money moved.';

// With no wallet at all, the signing steps below fall back to a pretend demo payment. That is right for the offline demo,
// but someone who deleted their practice wallet must never be shown a payment that didn't happen.
export const requireWalletAfterRemoval = (address) => {
  if (isDemoWallet(address) && isPracticeWalletRemoved()) throw walletError('NO_WALLET', NO_WALLET_MESSAGE);
};

/**
 * Returns this browser's own practice (simulator) wallet address, creating one if needed.
 * Synchronous so a "Use Test Wallet" tap responds instantly; Friendbot funding runs in the background
 * and ensureEphemeralAccountFunded() waits for it before anything is signed.
 *
 * Every tester gets a distinct real Testnet address, unlike the shared DEMO keys (one of which is the
 * team's own wallet), so a freelancer has a payout address of their own to give the client.
 * Returns null where the simulator is not allowed (anything other than Testnet), and after the person removed their
 * practice wallet, until they ask for a new one (startNew).
 */
export const provisionSimulatorWallet = ({ startNew = false } = {}) => {
  if (!isEphemeralSignerAllowed()) return null;
  const existing = readStoredEphemeralPublicKey();
  if (existing) return existing;
  if (!startNew && isPracticeWalletRemoved()) return null;
  const keypair = StellarSdk.Keypair.random();
  storeEphemeralKeys(keypair.publicKey(), keypair.secret());
  requestFriendbotFunding(keypair.publicKey());
  return keypair.publicKey();
};

const createFundedPracticeKeypair = async () => {
  if (!isEphemeralSignerAllowed()) {
    throw new Error('The practice wallet is only available on Stellar Testnet or Local networks.');
  }
  const keypair = StellarSdk.Keypair.random();
  storeEphemeralKeys(keypair.publicKey(), keypair.secret());
  await requestFriendbotFunding(keypair.publicKey());
  return keypair;
};

/**
 * Retrieves or automatically provisions a real Friendbot-funded Testnet keypair
 * for extensionless / mobile / simulator mode users so their actions execute on-chain.
 */
export const getOrProvisionEphemeralSigner = async (requestedAddress) => {
  if (!isEphemeralSignerAllowed()) return null;
  requireWalletAfterRemoval(requestedAddress);
  try {
    const { sec: storedSec, pub: storedPub } = readStoredEphemeralKeys();

    if (storedSec && storedPub && (requestedAddress === storedPub || isDemoWallet(requestedAddress))) {
      return {
        keypair: StellarSdk.Keypair.fromSecret(storedSec),
        publicKey: storedPub
      };
    }

    if (!requestedAddress || isDemoWallet(requestedAddress)) {
      const keypair = await createFundedPracticeKeypair();
      return { keypair, publicKey: keypair.publicKey() };
    }
  } catch (err) {
    console.warn("[Ephemeral Signer] Provision notice:", err.message);
  }
  return null;
};

const normalizeNetwork = (raw) => {
  const value = String(raw || '').trim().toUpperCase();
  if (value === 'LOCAL' || value === 'STANDALONE') return 'STANDALONE';
  // Mainnet is explicitly out of scope and always forced back to TESTNET.
  return 'TESTNET';
};

const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const BLOCKED_MAINNET_HOSTS = new Set(['horizon.stellar.org', 'soroban.stellar.org', 'mainnet.sorobanrpc.com']);

const parseHttpUrl = (raw) => {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
};

export const isLocalHttpUrl = (url) => {
  const parsed = parseHttpUrl(url);
  if (!parsed || parsed.protocol !== 'http:') return false;
  if (parsed.username || parsed.password) return false;
  return LOCAL_HTTP_HOSTS.has(parsed.hostname.toLowerCase());
};

const sanitizeStellarEndpoint = (raw, fallback) => {
  const parsed = parseHttpUrl(raw);
  if (!parsed || parsed.username || parsed.password) return fallback;
  if (BLOCKED_MAINNET_HOSTS.has(parsed.hostname.toLowerCase())) return fallback;
  if (parsed.protocol !== 'https:' && !isLocalHttpUrl(raw)) return fallback;
  return parsed.href.replace(/\/+$/, '');
};

const sanitizeExplorerBaseUrl = (raw, fallback) => {
  if (raw !== undefined && String(raw).trim() === '') return '';
  const parsed = parseHttpUrl(raw);
  if (!parsed || parsed.username || parsed.password) return fallback;
  if (BLOCKED_MAINNET_HOSTS.has(parsed.hostname.toLowerCase())) return fallback;
  if (/^\/explorer\/public(?:\/|$)/i.test(parsed.pathname)) return fallback;
  if (parsed.protocol !== 'https:' && !isLocalHttpUrl(raw)) return fallback;
  return parsed.href.replace(/\/+$/, '');
};

const NETWORK = normalizeNetwork(getEnvVar('VITE_STELLAR_NETWORK', 'TESTNET'));
const IS_LOCAL_NETWORK = NETWORK === 'STANDALONE';
const DEFAULT_HORIZON_URL = IS_LOCAL_NETWORK ? 'http://localhost:8000' : 'https://horizon-testnet.stellar.org';
const DEFAULT_SOROBAN_RPC_URL = IS_LOCAL_NETWORK ? 'http://localhost:8000/soroban/rpc' : 'https://soroban-testnet.stellar.org';
const DEFAULT_FRIENDBOT_URL = IS_LOCAL_NETWORK ? 'http://localhost:8000/friendbot' : 'https://friendbot.stellar.org';
const DEFAULT_EXPLORER_BASE_URL = IS_LOCAL_NETWORK ? '' : 'https://stellar.expert/explorer/testnet';

export const HORIZON_URL = sanitizeStellarEndpoint(getEnvVar('VITE_HORIZON_URL', DEFAULT_HORIZON_URL), DEFAULT_HORIZON_URL);
export const FRIENDBOT_URL = sanitizeStellarEndpoint(getEnvVar('VITE_FRIENDBOT_URL', DEFAULT_FRIENDBOT_URL), DEFAULT_FRIENDBOT_URL);
export const V1_ESCROW_CONTRACT_ID = 'CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3';
export const V2_ESCROW_CONTRACT_ID = 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB';
// New Testnet escrows are funded on Escrow v2 (Sprint 2 D3.4, PR #15). Tasks keep the contract they were
// funded on: legacy v1 rows still read and release through V1_FLOW_CONTRACT_ID below.
export const DEFAULT_TESTNET_CONTRACT_ID = V2_ESCROW_CONTRACT_ID;
export const GIGPAY_ESCROW_CONTRACT_ID = String(getEnvVar('VITE_GIGPAY_ESCROW_CONTRACT_ID', DEFAULT_TESTNET_CONTRACT_ID)).trim() || DEFAULT_TESTNET_CONTRACT_ID;
// The legacy entry points (fund_task / get_task / approve_task with u32 IDs) exist only on Escrow v1, so
// they never follow the default to v2. A custom local contract (STANDALONE) keeps its earlier behaviour.
export const V1_FLOW_CONTRACT_ID =
  GIGPAY_ESCROW_CONTRACT_ID === V2_ESCROW_CONTRACT_ID ? V1_ESCROW_CONTRACT_ID : GIGPAY_ESCROW_CONTRACT_ID;
// Fail-closed allowlist: Testnet trusts only the published v1 and v2 escrows. A custom contract from
// VITE_GIGPAY_ESCROW_CONTRACT_ID is trusted only on a local STANDALONE network.
export const SUPPORTED_ESCROW_CONTRACT_IDS = new Set(
  IS_LOCAL_NETWORK
    ? [V1_ESCROW_CONTRACT_ID, V2_ESCROW_CONTRACT_ID, GIGPAY_ESCROW_CONTRACT_ID]
    : [V1_ESCROW_CONTRACT_ID, V2_ESCROW_CONTRACT_ID]
);
/**
 * Contract a task row is bound to. A missing contract_id means a legacy v1 row. Any contract_id that is
 * not on SUPPORTED_ESCROW_CONTRACT_IDS returns null, so callers never read from or sign for it.
 */
export const resolveTaskContractId = (task) => {
  const raw = task && typeof task === 'object' && typeof task.contract_id === 'string' ? task.contract_id.trim() : '';
  if (!raw) return V1_ESCROW_CONTRACT_ID;
  return SUPPORTED_ESCROW_CONTRACT_IDS.has(raw) ? raw : null;
};
/** 'v1' | 'v2' | 'unsupported' */
export const resolveTaskContractVersion = (task) => {
  const id = resolveTaskContractId(task);
  if (id === null) return 'unsupported';
  return id === V1_ESCROW_CONTRACT_ID ? 'v1' : 'v2';
};
export const SOROBAN_RPC_URL = sanitizeStellarEndpoint(getEnvVar('VITE_SOROBAN_RPC_URL', DEFAULT_SOROBAN_RPC_URL), DEFAULT_SOROBAN_RPC_URL);

const rawPassphrase = getEnvVar('VITE_STELLAR_NETWORK_PASSPHRASE', '').trim();
const PASSPHRASE = IS_LOCAL_NETWORK
  ? (rawPassphrase && rawPassphrase !== StellarSdk.Networks.PUBLIC && rawPassphrase !== StellarSdk.Networks.TESTNET
      ? rawPassphrase
      : StellarSdk.Networks.STANDALONE)
  : StellarSdk.Networks.TESTNET;

export const STELLAR_NETWORK_PASSPHRASE = PASSPHRASE;
export const STELLAR_NETWORK_NAME = NETWORK;
const rawExplorerBase = getRawEnvVar('VITE_EXPLORER_BASE_URL');
export const EXPLORER_BASE_URL = sanitizeExplorerBaseUrl(
  rawExplorerBase !== undefined ? rawExplorerBase : DEFAULT_EXPLORER_BASE_URL,
  DEFAULT_EXPLORER_BASE_URL
);
export const buildExplorerTxUrl = (txHash) => {
  const clean = String(txHash || '').trim();
  return EXPLORER_BASE_URL && /^[0-9a-f]{64}$/i.test(clean) ? `${EXPLORER_BASE_URL}/tx/${clean}` : null;
};
export const buildExplorerAccountUrl = (address) => {
  const clean = String(address || '').trim();
  return EXPLORER_BASE_URL && StellarSdk.StrKey.isValidEd25519PublicKey(clean) ? `${EXPLORER_BASE_URL}/account/${clean}` : null;
};
export const isStaticTestnetSnapshotEnabled = () =>
  NETWORK === 'TESTNET' &&
  (GIGPAY_ESCROW_CONTRACT_ID === V1_ESCROW_CONTRACT_ID || GIGPAY_ESCROW_CONTRACT_ID === V2_ESCROW_CONTRACT_ID) &&
  !isOfflineDemoEnabled();

export const NATIVE_SAC_CONTRACT_ID = StellarSdk.Asset.native().contractId(PASSPHRASE);
export const DEFAULT_FREELANCER_TESTNET_ADDRESS = 'GAATY4U2IOYKFY2IAZ3W5VRZQME4UD2Z3TAVLOE5ONEICGXZX7HRX7D3';

const createHorizonServer = () => new StellarSdk.Horizon.Server(HORIZON_URL, {
  allowHttp: isLocalHttpUrl(HORIZON_URL)
});

// Initialize Soroban RPC Client for Contract Invocations
export const sorobanServer = new StellarSdk.rpc.Server(SOROBAN_RPC_URL, {
  allowHttp: isLocalHttpUrl(SOROBAN_RPC_URL)
});

/**
 * Checks connection health of the Soroban Testnet RPC endpoint.
 * Returns healthy status or graceful fallback details if RPC is slow.
 */
export const checkSorobanRpcHealth = async () => {
  if (isOfflineDemoEnabled()) {
    return { status: 'OFFLINE_DEMO', rpcUrl: SOROBAN_RPC_URL };
  }
  try {
    const health = await withTimeout(sorobanServer.getHealth(), 10000);
    return { status: health.status || 'HEALTHY', rpcUrl: SOROBAN_RPC_URL };
  } catch (err) {
    console.warn("[Soroban RPC Health] Warning or timeout:", err.message);
    return { status: 'DEGRADED', error: err.message, rpcUrl: SOROBAN_RPC_URL };
  }
};

/**
 * The one place a practice wallet's key signs. Refuses to run on Mainnet, whichever way the network is given.
 */
const signXdrWithPracticeWallet = async (xdr, keypair) => {
  if (!isPracticeWalletNetwork() || PASSPHRASE === StellarSdk.Networks.PUBLIC) {
    throw walletError('PRACTICE_WALLET_BLOCKED', 'Practice wallets only work on Stellar Testnet. Nothing was signed or sent.');
  }
  const tx = StellarSdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
  tx.sign(keypair);
  return tx.toXDR();
};

/**
 * Shows the confirmation screen for a prepared transaction and returns it signed, by this browser's practice wallet
 * when practiceKeypair is given, otherwise by the connected wallet. Every signature in the app goes through here.
 */
const signPreparedTransaction = ({ preparedTx, simulation = null, address, practiceKeypair = null, expect = 'contract' }) => {
  const { connector } = getActiveWallet();
  const wallet = practiceKeypair
    ? {
        name: 'Practice wallet',
        isPractice: true,
        sign: (xdr) => signXdrWithPracticeWallet(xdr, practiceKeypair),
      }
    : {
        name: connector.name,
        prepare: async () => {
          await connector.prepare?.();
          if (connector.reportsNetwork !== false) {
            assertWalletNetwork(await connector.getNetwork(), PASSPHRASE, connector.name);
          }
        },
        sign: (xdr) => signWithWallet(connector, xdr, { address, expectedPassphrase: PASSPHRASE }),
        cancel: () => connector.cancel?.(),
      };
  return confirmAndSign({
    preparedTx,
    simulation,
    expect,
    signerAddress: address,
    passphrase: PASSPHRASE,
    contractIds: SUPPORTED_ESCROW_CONTRACT_IDS,
    wallet,
  });
};

/**
 * Checks if the connected wallet (Varial Wallet unless another one was chosen) can be reached.
 * @returns {Promise<boolean>}
 */
export const checkFreighterConnection = () => getActiveWallet().connector.isConnected();

/**
 * Connects one of the wallets in walletRegistry.js, only when it is on this build's network.
 * Falls back to a simulated key only when explicit offline demo mode is enabled.
 */
export const connectWallet = async (walletId = 'varial') => {
  try {
    const wallet = findWallet(walletId);
    if (!wallet) throw walletError('WALLET_UNKNOWN', 'GigPay doesn’t support that wallet.');
    // xBull and Albedo open their window inside this call, so nothing may be awaited before it.
    const connection = await connectWithWallet(wallet.connector, PASSPHRASE);
    rememberActiveWallet(wallet.id);
    return connection;
  } catch (error) {
    // A refusal (wrong network, permission denied) or a missing wallet is never turned into a demo wallet.
    const isRefusal = !!error.code && error.code !== 'WALLET_TIMEOUT';
    if (isRefusal || error.message === 'WALLET_NOT_INSTALLED' || !isOfflineDemoEnabled()) {
      throw error;
    }
    console.error("Wallet extension blocked or frozen. Activating Demo Fallback Mode.", error);
    return { publicKey: DEMO_PUBLIC_KEY, network: NETWORK, networkPassphrase: PASSPHRASE };
  }
};

/**
 * Fetches the real-time native XLM balance for a connected Stellar Testnet account.
 * Formats the balance cleanly and handles uninitialized/unfunded accounts gracefully.
 *
 * @param {string} publicKey - Stellar public address (G...)
 * @returns {Promise<{ balance: string, raw: number, active: boolean, isDemo: boolean }>}
 */
export const getAccountBalance = async (publicKey) => {
  if (isOfflineDemoEnabled() || !publicKey || isDemoWallet(publicKey)) {
    const isFreelancer = (typeof publicKey === 'string' ? publicKey.trim() : '') === DEMO_FREELANCER_KEY;
    const amount = isFreelancer ? "500.00" : "10,000.00";
    const rawVal = isFreelancer ? 500 : 10000;
    return { balance: amount, raw: rawVal, active: true, isDemo: true };
  }

  try {
    const server = createHorizonServer();
    const account = await withTimeout(server.loadAccount(publicKey), NETWORK_LOAD_TIMEOUT_MS);
    const nativeBalance = account.balances.find((b) => b.asset_type === "native");
    const rawNum = nativeBalance ? parseFloat(nativeBalance.balance) : 0;

    return {
      balance: rawNum.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      raw: rawNum,
      active: true,
      isDemo: false
    };
  } catch (error) {
    // If account is not yet funded on Testnet (Horizon 404)
    if (error?.response?.status === 404 || error?.message?.includes("404")) {
      return { balance: "0.00 (Unfunded)", raw: 0, active: false, isDemo: false };
    }
    // Horizon unreachable (slow Wi-Fi, outage): say we don't know. Never show a placeholder balance for a real wallet.
    console.warn("[getAccountBalance] Could not reach Horizon:", error.message);
    return { balance: "unavailable", raw: 0, active: false, unknown: true, isDemo: false };
  }
};

/**
 * Asks the connected wallet to sign a transaction.
 * If in Demo Mode, automatically simulates a successful signature after a 1.5s delay.
 */
export const requestWalletSignature = async (publicKey, description, { offlineDemo = false } = {}) => {
  if (!offlineDemo && !isOfflineDemoEnabled()) requireWalletAfterRemoval(publicKey);
  try {
    // Offline/simulation sessions and demo keys simulate signatures locally without Horizon or a wallet.
    if (offlineDemo || isOfflineDemoEnabled() || isDemoWallet(publicKey)) {
      console.log(`[DEMO MODE] Simulating signature for: ${description}`);
      await new Promise(resolve => setTimeout(resolve, 1500)); // Fake loading delay
      return { success: true, signedXdr: "DEMO_SIGNED_XDR_PAYLOAD" };
    }

    let account;
    const server = createHorizonServer();
    try {
      account = await withTimeout(server.loadAccount(publicKey), NETWORK_LOAD_TIMEOUT_MS);
    } catch (loadErr) {
      if ((NETWORK === 'TESTNET' || NETWORK === 'STANDALONE') && (loadErr?.response?.status === 404 || loadErr?.message?.includes("404"))) {
        try {
          await withTimeout(fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`), FRIENDBOT_TIMEOUT_MS);
          account = await withTimeout(server.loadAccount(publicKey), NETWORK_LOAD_TIMEOUT_MS);
        } catch {
          account = new StellarSdk.Account(publicKey, "0");
        }
      } else {
        account = new StellarSdk.Account(publicKey, "0");
      }
    }
    
    const transaction = new StellarSdk.TransactionBuilder(account, {
      fee: StellarSdk.BASE_FEE,
      networkPassphrase: PASSPHRASE,
    })
      .addOperation(StellarSdk.Operation.manageData({
        name: "GigPay_Action",
        value: description.substring(0, 64)
      }))
      .setTimeout(SIGNING_WINDOW_SECONDS)
      .build();

    // A practice wallet belonging to this browser signs with its stored key, any other address with its own wallet.
    const { sec: storedSecKey, pub: storedPubKey } = readStoredEphemeralKeys();
    const isOwnPracticeWallet = isPracticeWalletNetwork() && storedSecKey && storedPubKey && publicKey === storedPubKey;
    const signedTx = await signPreparedTransaction({
      preparedTx: transaction,
      address: publicKey,
      practiceKeypair: isOwnPracticeWallet ? StellarSdk.Keypair.fromSecret(storedSecKey) : null,
      expect: 'note',
    });
    return { success: true, signedXdr: signedTx.toXDR() };
  } catch (error) {
    console.error("Wallet Signature Error or Timeout.", error);
    throw error;
  }
};

const STROOPS_PER_XLM = 10_000_000n;
const MAX_XLM_STROOPS = 1_000_000_000n * STROOPS_PER_XLM;

/** Parses a positive XLM decimal amount (<= 7 decimals) into non-zero i128 stroops (BigInt). */
export const parseXlmToStroops = (amount) => {
  if (amount === null || amount === undefined || typeof amount === 'boolean') {
    throw new Error('Enter a valid positive amount in XLM.');
  }
  let raw;
  if (typeof amount === 'number') {
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('Enter a valid positive amount in XLM.');
    }
    raw = String(amount);
    if (/e/i.test(raw)) {
      throw new Error('XLM amounts support at most 7 decimal places (1 stroop = 0.0000001 XLM).');
    }
  } else {
    raw = String(amount).trim();
  }
  if (!/^(?:\d+(?:\.\d{1,7})?|\.\d{1,7})$/.test(raw)) {
    if (/^\d*\.\d{8,}$/.test(raw)) {
      throw new Error('XLM amounts support at most 7 decimal places (1 stroop = 0.0000001 XLM).');
    }
    throw new Error('Enter a valid positive amount in XLM.');
  }
  const normalized = raw.startsWith('.') ? `0${raw}` : raw;
  const [wholePart, fracPart = ''] = normalized.split('.');
  const stroops = BigInt(wholePart) * STROOPS_PER_XLM + BigInt(fracPart.padEnd(7, '0'));
  if (stroops <= 0n || stroops > MAX_XLM_STROOPS) {
    throw new Error('Enter a valid positive amount in XLM.');
  }
  return stroops;
};

const simulateAndAssemble = async (tx) => {
  const simResult = await withTimeout(sorobanServer.simulateTransaction(tx), NETWORK_RPC_TIMEOUT_MS);
  if (StellarSdk.rpc.Api.isSimulationError(simResult)) {
    throw new Error(`Soroban simulation failed: ${simResult.error}`);
  }
  const preparedTx = StellarSdk.rpc.assembleTransaction(tx, simResult).build();
  return { simResult, preparedTx };
};

/**
 * Assembles and simulates a Soroban fund_task invocation.
 * Converts amount to stroops (7 decimals) and builds Soroban host function call.
 * 
 * @param {Object} params
 * @param {string} params.clientAddress - Public key of client funding the escrow
 * @param {string} [params.freelancerAddress] - Public key of freelancer (defaults to testnet QA recipient)
 * @param {number|string} params.amount - Amount of tokens (e.g. 1.5 XLM)
 * @param {string} [params.tokenAddress] - SAC contract address (defaults to native XLM SAC)
 * @returns {Promise<{ simulation: Object, preparedTx: StellarSdk.Transaction, minResourceFee: string, isDemo: boolean }>}
 */
export const simulateFundTask = async ({
  clientAddress,
  freelancerAddress = DEFAULT_FREELANCER_TESTNET_ADDRESS,
  amount,
  tokenAddress = NATIVE_SAC_CONTRACT_ID,
  offlineDemo = false
}) => {
  const stroops = parseXlmToStroops(amount);

  if (offlineDemo || isOfflineDemoEnabled() || !clientAddress || isDemoWallet(clientAddress)) {
    return {
      simulation: { status: 'SUCCESS_SIMULATED_DEMO', minResourceFee: '100' },
      preparedTx: null,
      minResourceFee: '100',
      isDemo: true
    };
  }

  const horizon = createHorizonServer();
  const account = await withTimeout(horizon.loadAccount(clientAddress), NETWORK_LOAD_TIMEOUT_MS);
  const contract = new StellarSdk.Contract(V1_FLOW_CONTRACT_ID);

  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: PASSPHRASE
  })
    .addOperation(
      contract.call(
        'fund_task',
        StellarSdk.nativeToScVal(clientAddress, { type: 'address' }),
        StellarSdk.nativeToScVal(freelancerAddress, { type: 'address' }),
        StellarSdk.nativeToScVal(tokenAddress, { type: 'address' }),
        StellarSdk.nativeToScVal(stroops, { type: 'i128' })
      )
    )
    .setTimeout(SIGNING_WINDOW_SECONDS)
    .build();

  const { simResult, preparedTx } = await simulateAndAssemble(tx);

  return {
    simulation: simResult,
    preparedTx,
    minResourceFee: simResult.minResourceFee || preparedTx.fee,
    isDemo: false
  };
};

/**
 * Executes the complete fund_task flow:
 * 1. Simulates & prepares the Soroban invocation transaction.
 * 2. Asks the connected wallet for the user's signature.
 * 3. Submits signed transaction to Soroban Testnet RPC.
 * 4. Polls for final on-chain transaction confirmation.
 *
 * @param {Object} params
 * @param {string} params.clientAddress - Public key of client
 * @param {string} [params.freelancerAddress] - Public key of freelancer
 * @param {number|string} params.amount - Escrow amount in XLM
 * @param {string} [params.tokenAddress] - SAC token contract
 * @returns {Promise<{ success: boolean, hash: string, explorerUrl: string, isDemo: boolean }>}
 */
/**
 * Normalizes blockchain and wallet error messages for clean user presentation.
 * 
 * @param {Error|Object|string} error 
 * @returns {string} Human-friendly error description
 */
export const TIMEOUT_MESSAGE =
  "Stellar took too long to answer, so nothing was sent and no money moved. Wait a few seconds and try again. (Using Varial Wallet, formerly Freighter? Unlock it first.)";

const V2_CONTRACT_ERROR_MESSAGES = {
  1: 'Your connected wallet is not authorized to perform this escrow action.',
  2: 'New escrow funding is temporarily paused on this contract. Existing escrows remain active.',
  3: 'Escrow amount must be a valid positive number.',
  4: 'Escrow amount is below the contract minimum (0.1 XLM on Testnet).',
  5: 'Client and freelancer wallet addresses must be different.',
  6: 'Client or freelancer address cannot be the escrow contract address.',
  7: 'This token is not allowlisted on the escrow contract.',
  13: 'Arbitrator address must be distinct from the client, freelancer, and contract.',
  14: 'Escrow acceptance or delivery deadline is outside the allowed contract window.',
  15: 'Review window must be between 72 hours and 30 days.',
  17: 'This token did not transfer the exact escrow amount and is unsupported.',
  18: 'This escrow ID was not found on the v2 contract.',
  19: 'This action is no longer valid for the escrow’s current on-chain status. Refresh to see the latest state.',
  20: 'This escrow is frozen on-chain because a dispute is open. Resolve or settle the dispute before funds can move.',
  21: 'The on-chain deadline for this step has already expired.',
  22: 'The on-chain countdown has not expired yet. Wait until the timer reaches zero.',
  23: 'Maximum deliverable revisions (5) reached for this escrow.',
  24: 'Deliverables changed on-chain since you loaded this task. Refresh and review the latest submission before approving.',
  25: 'You have reached the maximum number of disputes (3) allowed per party on this escrow.',
  26: 'Split settlement amounts must be non-negative and add up to the exact escrow amount.',
  27: 'There is no active split settlement proposal to accept.',
  28: 'The split settlement proposal changed while you were reviewing it. Refresh to see the latest offer.',
  29: 'This escrow was funded without an opt-in arbitrator.',
  30: 'Arbitration cannot be invoked until 72 hours after the dispute was raised.',
  31: 'There is no remaining payout left to claim for this wallet.',
  32: 'Proof or dispute reason hash cannot be empty.',
};

export const formatStellarError = (error) => {
  if (!error) return "Unknown transaction error occurred.";
  const msg = typeof error === 'string' ? error : error.message || JSON.stringify(error);

  if (msg.includes("TIMEOUT")) {
    return TIMEOUT_MESSAGE;
  }
  if (/declined|user rejected/i.test(msg)) {
    return `Transaction signing was rejected in ${VARIAL_WALLET_NAME}.`;
  }
  if (msg.includes("Self-dealing")) {
    return msg;
  }
  const v2Match = /Error\(Contract,\s*#(\d+)\)/i.exec(msg);
  if (v2Match && V2_CONTRACT_ERROR_MESSAGES[Number(v2Match[1])]) {
    return V2_CONTRACT_ERROR_MESSAGES[Number(v2Match[1])];
  }
  if (msg.includes("already approved")) {
    return "This payment was already released to the freelancer. No new payment was sent.";
  }
  if (error?.name === 'NotFoundError' || msg === 'Not Found' || msg.includes('status code 404')) {
    return PRACTICE_WALLET_SETTING_UP_MESSAGE;
  }
  if (msg.includes("HostError") || msg.includes("UnreachableCodeReached")) {
    // Never tell people to lock funds again: the cause may be the contract's capacity, not their task.
    return "The escrow contract rejected this transaction, so nothing was sent and no money moved. Please don't lock funds again; tell the GigPay team which task this was.";
  }
  if (msg.includes("insufficient_balance") || msg.includes("Insufficient balance") || msg.includes("balance")) {
    return msg.includes("Account holds") ? msg : "Insufficient Testnet XLM balance to fund this escrow.";
  }
  if (msg.includes("Failed to fetch")) {
    return "Network connection to Stellar RPC interrupted. Please check connection and retry.";
  }
  return msg;
};

/**
 * Validates whether a provided string is a syntactically valid Stellar Ed25519 public address (G...).
 * 
 * @param {string} address - Public key to validate
 * @returns {boolean} True if address is valid G... public key
 */
export const isValidStellarAddress = (address) => {
  if (!address || typeof address !== 'string') return false;
  if (address === DEMO_PUBLIC_KEY || address === DEMO_FREELANCER_KEY || address.startsWith('GBDEMO_')) return true;
  return StellarSdk.StrKey.isValidEd25519PublicKey(address);
};

/**
 * Validates the parties of an escrow task to enforce multi-wallet separation and prevent self-dealing.
 * 
 * @param {string} clientAddress - Address of the client funding escrow
 * @param {string} freelancerAddress - Destination address of the freelancer
 * @returns {{ valid: boolean, error?: string }} Validation result with descriptive error
 */
export const validateEscrowParties = (clientAddress, freelancerAddress) => {
  if (!clientAddress) {
    return { valid: false, error: "Client wallet address is required." };
  }
  if (!freelancerAddress) {
    return { valid: false, error: "Freelancer recipient wallet address is required." };
  }
  if (!isValidStellarAddress(clientAddress)) {
    return { valid: false, error: "Client address is not a valid Stellar public key." };
  }
  if (!isValidStellarAddress(freelancerAddress)) {
    return { valid: false, error: "Freelancer address is not a valid Stellar public key." };
  }
  if (clientAddress === freelancerAddress) {
    return { 
      valid: false, 
      error: "Self-dealing prevented: Client wallet and Freelancer destination wallet cannot be identical. Multi-wallet separation is required." 
    };
  }
  return { valid: true };
};

/**
 * Asserts that the client account holds sufficient balance to cover the task amount
 * plus the required base reserve (1.0 XLM) and network transaction gas fee buffer.
 *
 * @param {string} clientAddress - Client public key
 * @param {number|string} amount - Task amount in XLM
 * @returns {Promise<{ sufficient: boolean, balance: number, required: number, error?: string }>}
 */
export const checkBalanceSufficiency = async (clientAddress, amount) => {
  const taskAmount = parseFloat(amount) || 0;
  const reserveBuffer = 1.5; // 1.0 XLM base reserve + 0.5 XLM fee buffer
  const totalRequired = taskAmount + reserveBuffer;

  const { raw: currentBalance, active, isDemo, unknown } = await getAccountBalance(clientAddress);

  if (isDemo) {
    return { sufficient: true, balance: 10000, required: totalRequired };
  }
  if (unknown) {
    // Balance can't be checked right now; the contract call itself rejects an underfunded account.
    return { sufficient: true, balance: null, required: totalRequired, unchecked: true };
  }

  if (!active || currentBalance < totalRequired) {
    return {
      sufficient: false,
      balance: currentBalance,
      required: totalRequired,
      error: `Insufficient balance: Account holds ${currentBalance.toFixed(2)} XLM, but ${totalRequired.toFixed(2)} XLM is required (including 1.5 XLM base reserve & gas buffer).`
    };
  }

  return { sufficient: true, balance: currentBalance, required: totalRequired };
};

/**
 * Polls the Soroban RPC for transaction finality using an exponential backoff schedule.
 * Mitigates network latency, prevents RPC rate-limiting, and catches temporary transport errors.
 *
 * @param {string} txHash - Transaction hash to query
 * @param {Object} [options]
 * @param {number} [options.maxAttempts=8] - Maximum number of polling retries
 * @param {number} [options.initialDelayMs=1500] - Initial delay in milliseconds
 * @param {number} [options.backoffMultiplier=1.5] - Exponential multiplier per attempt
 * @param {number} [options.maxDelayMs=5000] - Maximum delay ceiling
 * @returns {Promise<{ status: string, hash: string, explorerUrl: string, attempts: number }>}
 */
export const pollSorobanTransactionWithBackoff = async (
  txHash,
  {
    maxAttempts = 8,
    initialDelayMs = 1500,
    backoffMultiplier = 1.5,
    maxDelayMs = 5000
  } = {}
) => {
  let attempts = 0;
  let currentDelay = initialDelayMs;

  while (attempts < maxAttempts) {
    attempts++;
    await new Promise((resolve) => setTimeout(resolve, currentDelay));

    try {
      const txStatus = await withTimeout(sorobanServer.getTransaction(txHash), NETWORK_RPC_TIMEOUT_MS);
      if (txStatus.status === 'SUCCESS') {
        let returnValue = null;
        try {
          if (txStatus.returnValue) {
            returnValue = Number(StellarSdk.scValToNative(txStatus.returnValue));
          }
        } catch {
          // ignore returnValue parse warning
        }
        return {
          status: 'SUCCESS',
          hash: txHash,
          returnValue,
          explorerUrl: buildExplorerTxUrl(txHash),
          attempts
        };
      } else if (txStatus.status === 'FAILED') {
        throw Object.assign(new Error(`Soroban contract invocation failed on-chain: ${txHash}`), { onChainFailed: true });
      }
    } catch (queryErr) {
      if (queryErr.message.includes("failed on-chain")) {
        throw queryErr;
      }
      console.warn(`[Soroban RPC Poll] Attempt ${attempts}/${maxAttempts} transient notice:`, queryErr.message);
    }

    currentDelay = Math.min(Math.round(currentDelay * backoffMultiplier), maxDelayMs);
  }

  return {
    status: 'SUBMITTED',
    hash: txHash,
    explorerUrl: buildExplorerTxUrl(txHash),
    attempts
  };
};

export const NETWORK_BUSY_MESSAGE =
  "The Stellar network is busy right now, so nothing was sent and no money moved. Wait a few seconds and try again.";
export const RELEASE_PENDING_MESSAGE =
  "The release is still confirming on Stellar. Nothing is marked as paid yet. Wait a minute, refresh, then press Release again: if it already went through, GigPay will tell you.";

/**
 * Sends a signed Soroban transaction and waits for the ledger to confirm it.
 *  - TRY_AGAIN_LATER / ERROR: the network did not accept it, so nothing was sent -> throw.
 *  - send timed out: it may still have been accepted, so keep polling by the hash computed locally.
 *  - accepted but not confirmed within the poll window -> { status: 'PENDING' }, never success.
 */
export const sendAndConfirm = async (signedTx, { server = sorobanServer, poll = pollSorobanTransactionWithBackoff } = {}) => {
  const localHash = signedTx.hash().toString('hex');
  let sendResult = null;
  try {
    sendResult = await withTimeout(server.sendTransaction(signedTx), 10000);
  } catch (sendErr) {
    if (!String(sendErr?.message || '').includes('TIMEOUT')) throw sendErr;
    console.warn('[sendAndConfirm] send timed out; checking whether the network accepted it:', localHash);
  }
  // Both mean the network refused the transaction, so it can never land: notSent.
  if (sendResult?.status === 'TRY_AGAIN_LATER') throw Object.assign(new Error(NETWORK_BUSY_MESSAGE), { notSent: true });
  if (sendResult?.status === 'ERROR') {
    const errPayload = sendResult.errorResultXdr ?? sendResult.errorResult ?? sendResult;
    throw Object.assign(new Error(`Transaction submission error: ${JSON.stringify(errPayload)}`), { notSent: true });
  }
  const txHash = sendResult?.hash || localHash;
  const pollResult = await poll(txHash);
  if (pollResult.status !== 'SUCCESS') {
    return { status: 'PENDING', hash: txHash, explorerUrl: buildExplorerTxUrl(txHash) };
  }
  return pollResult;
};

/**
 * Looks up a fund_task transaction that was still pending when the client's page gave up waiting.
 * Returns { status: 'SUCCESS', onChainTaskId } | { status: 'FAILED' } | { status: 'NOT_FOUND' }.
 */
export const getFundTaskOutcome = async (txHash, { server = sorobanServer } = {}) => {
  if (isOfflineDemoEnabled() && server === sorobanServer) {
    return { status: 'NOT_FOUND' };
  }
  const tx = await withTimeout(server.getTransaction(txHash), NETWORK_RPC_TIMEOUT_MS);
  if (tx.status === 'SUCCESS') {
    let onChainTaskId = null;
    try { onChainTaskId = tx.returnValue ? Number(StellarSdk.scValToNative(tx.returnValue)) : null; } catch { /* no return value */ }
    return { status: 'SUCCESS', onChainTaskId };
  }
  return { status: tx.status === 'FAILED' ? 'FAILED' : 'NOT_FOUND' };
};

export const FREELANCER_ADDRESS_REQUIRED_MESSAGE =
  "Add your freelancer's payout address first. It starts with G and is 56 characters; they copy it from their GigPay dashboard. No money was locked.";
export const FREELANCER_ADDRESS_INVALID_MESSAGE =
  "The freelancer wallet address isn't valid. It should start with G and be 56 characters long. No money was locked.";
export const FREELANCER_NOT_ACTIVATED_MESSAGE =
  "This payout address isn't activated on Stellar Testnet yet. Ask the freelancer to open GigPay once so their practice wallet is funded.";
export const FREELANCER_UNCHECKED_WARNING =
  "GigPay couldn't reach Stellar to check that the payout address is activated. If your freelancer hasn't opened GigPay yet, the release can fail until they do.";

/**
 * Checks that the freelancer's payout account exists on Horizon before money is locked for it.
 * { ok: false, error } when Horizon says the account doesn't exist (404); { ok: true, warning } when
 * Horizon can't be reached (unknown, so funding may go ahead); { ok: true } when the account exists.
 */
export const checkFreelancerPayoutAccount = async (address, { getBalance = getAccountBalance } = {}) => {
  const info = await getBalance(address);
  if (info?.unknown) return { ok: true, warning: FREELANCER_UNCHECKED_WARNING };
  if (!info?.active) return { ok: false, error: FREELANCER_NOT_ACTIVATED_MESSAGE };
  return { ok: true };
};

/**
 * Executes the complete fund_task flow:
 * 1. Simulates & prepares the Soroban invocation transaction.
 * 2. Shows the confirmation screen, then signs with the connected wallet or this browser's practice wallet.
 * 3. Submits signed transaction to Soroban Testnet RPC.
 * 4. Polls for final on-chain transaction confirmation and records the u32 onChainTaskId.
 *
 * @param {Object} params
 * @param {string} params.clientAddress - Public key of client
 * @param {string} [params.freelancerAddress] - Public key of freelancer
 * @param {number|string} params.amount - Escrow amount in XLM
 * @param {string} [params.tokenAddress] - SAC token contract
 * @returns {Promise<{ success: boolean, hash: string, onChainTaskId?: number, clientAddress?: string, explorerUrl: string, isDemo: boolean }>}
 */
export const submitFundTask = async ({
  clientAddress,
  freelancerAddress,
  amount,
  tokenAddress = NATIVE_SAC_CONTRACT_ID,
  offlineDemo = false
}, { checkPayout = checkFreelancerPayoutAccount, onSigned = null } = {}) => {
  // onSigned({ hash, clientAddress, freelancerAddress }) runs after signing and BEFORE sending, so the caller
  // can save the task as "Confirming" first. If it throws, nothing is sent and no money moves. (At BCC 2026,
  // tasks were saved only after confirmation, up to ~35s later; a reload in that window left an escrow with
  // no task card, and the client locked again: duplicate escrows #52, #53, #66.)
  const requestedPayout = typeof freelancerAddress === 'string' ? freelancerAddress.trim() : '';
  // 1. Enforce multi-wallet separation and anti-self-dealing check
  if (!clientAddress) throw new Error("Client wallet address is required.");
  if (requestedPayout) {
    const partyValidation = validateEscrowParties(clientAddress, requestedPayout);
    if (!partyValidation.valid) {
      throw new Error(partyValidation.error);
    }
  }

  // 2. Resolve the signer: Ephemeral / Simulator / Extensionless mode signs on-chain automatically,
  //    once its Testnet account is confirmed to exist. Offline/sandbox sessions never provision Testnet keys.
  const simulationOnly = offlineDemo || isOfflineDemoEnabled();
  const ephemeralSigner = simulationOnly ? null : await getOrProvisionEphemeralSigner(clientAddress);
  const effectiveClientAddress = ephemeralSigner ? ephemeralSigner.publicKey : clientAddress;
  const isOfflineDemo = simulationOnly || !effectiveClientAddress || isDemoWallet(effectiveClientAddress);

  // 2b. The payout address is fixed at fund time. Only the offline demo (nothing on-chain) may fall back to
  //     the demo freelancer key; a real escrow never silently pays a team wallet instead of the freelancer.
  const payoutAddress = requestedPayout || (isOfflineDemo ? DEMO_FREELANCER_KEY : '');
  let payoutWarning = null;
  if (!isOfflineDemo) {
    if (!payoutAddress) throw new Error(FREELANCER_ADDRESS_REQUIRED_MESSAGE);
    if (!StellarSdk.StrKey.isValidEd25519PublicKey(payoutAddress)) throw new Error(FREELANCER_ADDRESS_INVALID_MESSAGE);
    const parties = validateEscrowParties(effectiveClientAddress, payoutAddress);
    if (!parties.valid) throw new Error(parties.error);
    const payoutCheck = await checkPayout(payoutAddress);
    if (!payoutCheck.ok) throw new Error(payoutCheck.error);
    payoutWarning = payoutCheck.warning || null;
  }

  if (ephemeralSigner && !(await ensureEphemeralAccountFunded(effectiveClientAddress))) {
    throw new Error(practiceWalletFundingProblem(effectiveClientAddress));
  }

  if (isOfflineDemo) {
    console.log(`[DEMO MODE] Offline fallback for fund_task (${amount} XLM)`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return {
      success: true,
      hash: DEMO_FUND_TX_HASH,
      explorerUrl: null, // demo: no on-chain transaction to link
      freelancerAddress: payoutAddress,
      isDemo: true
    };
  }

  // 3. Pre-flight base reserve and gas fee check against the wallet that will actually pay
  //    (checking the placeholder demo key here always reported 10,000 XLM).
  const balanceCheck = await checkBalanceSufficiency(effectiveClientAddress, amount);
  if (!balanceCheck.sufficient) {
    throw new Error(balanceCheck.error);
  }

  try {
    // 4. Prepare & simulate transaction on Soroban Testnet RPC
    const { preparedTx, simulation } = await simulateFundTask({
      clientAddress: effectiveClientAddress,
      freelancerAddress: payoutAddress,
      amount,
      tokenAddress
    });

    const signedTx = await signPreparedTransaction({
      preparedTx,
      simulation,
      address: effectiveClientAddress,
      practiceKeypair: ephemeralSigner?.keypair,
    });

    if (typeof onSigned === 'function') {
      try {
        await onSigned({ hash: signedTx.hash().toString('hex'), clientAddress: effectiveClientAddress, freelancerAddress: payoutAddress });
      } catch (saveErr) {
        throw Object.assign(new Error(saveErr?.message || "GigPay couldn't save this task, so nothing was sent and no money was locked. Please try again."), { notSent: true, passThrough: true });
      }
    }

    // 5-6. Submit and wait for confirmation. Not confirmed yet is reported as pending, never as success.
    const outcome = await sendAndConfirm(signedTx);
    if (outcome.status === 'PENDING') {
      return {
        success: false,
        pending: true,
        hash: outcome.hash,
        onChainTaskId: null,
        clientAddress: effectiveClientAddress,
        freelancerAddress: payoutAddress,
        payoutWarning,
        explorerUrl: outcome.explorerUrl,
        isDemo: false
      };
    }

    return {
      success: true,
      hash: outcome.hash,
      onChainTaskId: outcome.returnValue || null,
      clientAddress: effectiveClientAddress,
      freelancerAddress: payoutAddress,
      payoutWarning,
      explorerUrl: outcome.explorerUrl,
      isDemo: false
    };
  } catch (error) {
    // A real signer attempted a real transaction. Never convert that failure into a success:
    // the caller must roll back its optimistic card and show the user that no funds moved.
    console.error("[submitFundTask] Error:", error);
    if (error?.passThrough) throw error;
    // notSent: the network definitely did not take the transaction (rejected or busy). Without it, an error
    // after signing may still have landed, so a task saved by onSigned stays "Confirming" and is checked on-chain.
    throw Object.assign(new Error(formatStellarError(error)), { notSent: !!error?.notSent, onChainFailed: !!error?.onChainFailed });
  }
};

const U32_MAX = 4294967295;
const toU32TaskId = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isInteger(num) && num > 0 && num <= U32_MAX ? num : null;
};

/**
 * Resolves the u32 on-chain task ID that fund_task returned for this task.
 * Returns null when it is unknown. Callers must NOT substitute a guess (such as the last task this
 * browser funded, or #1): approve_task pays whichever escrow the ID names, so a guess can release
 * a different freelancer's locked funds.
 */
export const resolveOnChainTaskId = (taskId) => {
  if (taskId && typeof taskId === 'object') {
    return toU32TaskId(taskId.on_chain_task_id);
  }
  return toU32TaskId(taskId);
};

// Read-only simulations still need a source account; this existing Testnet account is never charged or signed for.
const READ_ONLY_SOURCE_ACCOUNT = DEFAULT_FREELANCER_TESTNET_ADDRESS;
// get_task on an ID the contract never issued traps on unwrap() (panic = "abort" in release builds).
const isMissingTaskError = (msg) => /UnreachableCodeReached|InvalidAction|MissingValue/i.test(String(msg || ''));

/**
 * Reads one escrow through the contract's read-only get_task, by simulation: nothing is signed or sent.
 * Returns { client, freelancer, amount (stroops, BigInt), token, is_funded, is_approved }, or null when the
 * contract has no task with that ID. Throws when Soroban RPC can't answer, so "unknown" is never read as "not found".
 */
export const getOnChainTask = async (onChainTaskId, { server = sorobanServer } = {}) => {
  if (isOfflineDemoEnabled() && server === sorobanServer) return null;
  const id = toU32TaskId(onChainTaskId);
  if (id === null) return null;
  const tx = new StellarSdk.TransactionBuilder(new StellarSdk.Account(READ_ONLY_SOURCE_ACCOUNT, '0'), {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: PASSPHRASE
  })
    .addOperation(new StellarSdk.Contract(V1_FLOW_CONTRACT_ID).call('get_task', StellarSdk.nativeToScVal(id, { type: 'u32' })))
    .setTimeout(60)
    .build();
  const sim = await withTimeout(server.simulateTransaction(tx), NETWORK_RPC_TIMEOUT_MS);
  if (StellarSdk.rpc.Api.isSimulationError(sim)) {
    if (isMissingTaskError(sim.error)) return null;
    throw new Error(`get_task simulation failed: ${sim.error}`);
  }
  if (!sim?.result?.retval) throw new Error('get_task returned no value');
  const t = StellarSdk.scValToNative(sim.result.retval);
  return {
    client: String(t.client),
    freelancer: String(t.freelancer),
    amount: BigInt(t.amount),
    token: String(t.token),
    is_funded: !!t.is_funded,
    is_approved: !!t.is_approved
  };
};

/**
 * Finds the escrow ID of a confirmed fund_task whose return value the RPC didn't give us.
 * The contract issues IDs 1, 2, 3... (ledger order), so this reads get_task upward until the first missing ID
 * and returns the ID only when exactly ONE open escrow has this client, freelancer, amount and token
 * (our own escrow is always one of them). Ambiguous or no match -> null; never a guess, because approve_task
 * pays whichever escrow the ID names. Throws when Soroban RPC can't answer, so the caller can retry later.
 */
export const findFundedEscrowId = async (
  { clientWallet, freelancerWallet, amount, tokenAddress = NATIVE_SAC_CONTRACT_ID },
  { readTask = getOnChainTask, maxId = 1000 } = {}
) => {
  let stroops = null;
  try {
    stroops = parseXlmToStroops(amount);
  } catch {
    stroops = null;
  }
  if (!clientWallet || !freelancerWallet || stroops === null) return null;
  const matches = [];
  for (let id = 1; id <= maxId; id++) {
    const t = await readTask(id);
    if (!t) return matches.length === 1 ? matches[0] : null;
    if (t.client === clientWallet && t.freelancer === freelancerWallet && t.amount === stroops &&
        t.token === tokenAddress && t.is_funded && !t.is_approved) {
      matches.push(id);
    }
  }
  return null; // didn't reach the end of the list: not sure enough to pick an ID
};

/**
 * Decides what a "Confirming" task (funding sent, not confirmed while the client waited) becomes, from the
 * chain's answer for its fund transaction. Returns the fields to apply, or null to check again later.
 *  - SUCCESS with an escrow ID -> Available with that ID.
 *  - SUCCESS without a return value -> look the ID up (findFundedEscrowId); if it can't be pinned down the task
 *    still becomes Available (the money is locked; escrowIdUnknown is a local flag, not a DB column).
 *  - FAILED, or still unknown after 5 minutes (Soroban transactions expire long before that) -> Failed.
 */
export const resolveConfirmingFunding = async (task, outcome, { findEscrowId = findFundedEscrowId, now = Date.now() } = {}) => {
  if (outcome?.status === 'SUCCESS') {
    const onChainTaskId = outcome.onChainTaskId || await findEscrowId({
      clientWallet: task.client_wallet,
      freelancerWallet: task.freelancer_wallet,
      amount: task.amount
    });
    return onChainTaskId
      ? { status: 'Available', on_chain_task_id: onChainTaskId, is_simulated: false }
      : { status: 'Available', is_simulated: false, escrowIdUnknown: true };
  }
  const createdMs = Date.parse(task?.created_at || '');
  const staleOrInvalidTimestamp = !Number.isFinite(createdMs) || (now - createdMs > 5 * 60 * 1000);
  if (outcome?.status === 'FAILED' || (outcome?.status === 'NOT_FOUND' && staleOrInvalidTimestamp)) {
    return { status: 'Failed' };
  }
  return null;
};

/**
 * Assembles and simulates a Soroban approve_task invocation.
 * Releases the escrowed funds from contract to the designated freelancer.
 *
 * @param {Object} params
 * @param {string} params.clientAddress - Public key of client authorizing the release
 * @param {number|string} params.taskId - On-chain task ID (u32)
 * @returns {Promise<{ simulation: Object, preparedTx: StellarSdk.Transaction, minResourceFee: string, isDemo: boolean }>}
 */
export const simulateApproveTask = async ({ clientAddress, taskId, offlineDemo = false }) => {
  const resolvedTaskId = (taskId && typeof taskId === 'object') ? (taskId.id || taskId.taskId) : taskId;
  const isMockTask = typeof resolvedTaskId === 'string' && resolvedTaskId.startsWith('task-mock');
  if (offlineDemo || isOfflineDemoEnabled() || !clientAddress || isDemoWallet(clientAddress) || isMockTask) {
    return {
      simulation: { status: 'SUCCESS_SIMULATED_DEMO', minResourceFee: '100' },
      preparedTx: null,
      minResourceFee: '100',
      isDemo: true
    };
  }

  const numericTaskId = resolveOnChainTaskId(taskId);
  if (numericTaskId === null) {
    throw new Error(ESCROW_NOT_FOUND_MESSAGE);
  }
  const horizon = createHorizonServer();
  const account = await withTimeout(horizon.loadAccount(clientAddress), NETWORK_LOAD_TIMEOUT_MS);
  const contract = new StellarSdk.Contract(V1_FLOW_CONTRACT_ID);

  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: PASSPHRASE
  })
    .addOperation(
      contract.call('approve_task', StellarSdk.nativeToScVal(numericTaskId, { type: 'u32' }))
    )
    .setTimeout(SIGNING_WINDOW_SECONDS)
    .build();

  const { simResult, preparedTx } = await simulateAndAssemble(tx);

  return {
    simulation: simResult,
    preparedTx,
    minResourceFee: simResult.minResourceFee || preparedTx.fee,
    isDemo: false
  };
};

const ESCROW_NOT_FOUND_MESSAGE =
  "We couldn't find this task's locked payment on Stellar Testnet, so nothing was released. Please refresh the page and try again.";

const DISPUTE_FROZEN_MESSAGE =
  "This payment is on hold because the task is in dispute. Resolve the dispute first, then release the payment.";

/**
 * The status a task returns to when its dispute is resolved: back to Under Review when the freelancer had
 * already submitted proof of work (so the client can review and release), otherwise In Progress.
 */
export const statusAfterDisputeResolved = (task) =>
  (task?.proof_attached || task?.submitted_at || task?.github_pr_url || task?.doc_url || task?.loom_url)
    ? 'Under Review'
    : 'In Progress';

const demoReleaseResult = async (label) => {
  console.log(`[DEMO MODE] Simulating approve_task release for ${label}`);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return {
    success: true,
    hash: DEMO_RELEASE_TX_HASH,
    explorerUrl: null, // demo: no on-chain transaction to link
    isDemo: true
  };
};

/**
 * Executes the complete approve_task flow:
 * 1. Simulates & prepares the Soroban release invocation.
 * 2. Shows the confirmation screen, then signs with the connected wallet or this browser's practice wallet.
 * 3. Submits signed transaction to Soroban Testnet RPC.
 * 4. Polls for final transaction confirmation.
 *
 * @param {Object} params
 * @param {string} params.clientAddress - Public key of client
 * @param {number|string|Object} params.taskId - On-chain task ID
 * @param {Object} [deps] - Injectable network steps (offline tests): prepare, send, readTask
 * @returns {Promise<{ success: boolean, hash: string|null, explorerUrl: string|null, isDemo: boolean, alreadyReleased?: boolean }>}
 *
 * If the release fails or is still pending, the contract's get_task decides: when it says the escrow is
 * already approved, this returns { success: true, alreadyReleased: true, hash: null } (no new release is
 * sent, and no release hash is invented). The contract's own "Task already approved" text often never
 * reaches the app, because release builds abort on panic.
 */
/** The connected wallet can be reached. */
export const isFreighterReady = checkFreighterConnection;

// A practice wallet's key lives only in the browser that created it. Releasing from another browser (for
// example Chrome after locking inside Messenger's in-app browser) used to fall through to the wallet extension, wait
// 30s and say "unlock Freighter", which phone testers can't act on (Nov 11, 2026 dry run).
export const wrongBrowserReleaseMessage = (address) =>
  `This escrow was locked from practice wallet ${String(address || '').slice(0, 8)}…, which isn't in this browser. ` +
  "Restore it here from its backup file (Connect Wallet, then Restore from a backup), or open GigPay in the browser where you locked the funds " +
  "(usually the one you opened from the invite link) and release it there. Nothing was sent and no money moved.";

export const submitApproveTask = async (
  { clientAddress, taskId, offlineDemo = false },
  { prepare = simulateApproveTask, send = sendAndConfirm, readTask = getOnChainTask, freighterReady = isFreighterReady } = {}
) => {
  const taskRecord = (taskId && typeof taskId === 'object') ? taskId : null;
  const resolvedTaskId = taskRecord ? (taskRecord.id || taskRecord.taskId) : taskId;
  const isMockTask = typeof resolvedTaskId === 'string' && resolvedTaskId.startsWith('task-mock');

  // 0. Dispute freeze (Sprint 2 draft D3b). The deployed contract has no dispute state, so this
  // signing layer is the last point that can refuse a release while a task is Disputed.
  // The dispute timestamps decide, not just the status, so a stale "In Progress" copy can't slip through.
  if (isDisputeActive(taskRecord)) {
    throw new Error(DISPUTE_FROZEN_MESSAGE);
  }

  const simulationOnly = offlineDemo || isOfflineDemoEnabled();
  const ephemeralSigner = simulationOnly ? null : await getOrProvisionEphemeralSigner(clientAddress);
  const effectiveClientAddress = ephemeralSigner ? ephemeralSigner.publicKey : clientAddress;

  if (simulationOnly || !effectiveClientAddress || isDemoWallet(effectiveClientAddress) || isMockTask) {
    return demoReleaseResult(`Task #${resolvedTaskId}`);
  }

  if (!ephemeralSigner && isEphemeralSignerAllowed() && !(await freighterReady())) {
    throw new Error(wrongBrowserReleaseMessage(effectiveClientAddress));
  }

  // A task funded in demo mode has no on-chain escrow, so its release is a demo too (isDemo: true).
  // A task funded on-chain whose ID is missing is an error: releasing by guesswork could pay the wrong escrow.
  if (resolveOnChainTaskId(taskId) === null) {
    if (taskRecord && (isSimulatedTxHash(taskRecord.tx_hash) || LEGACY_DEMO_PLACEHOLDER_HASHES.has(taskRecord.tx_hash))) {
      return demoReleaseResult(`demo-funded Task #${resolvedTaskId}`);
    }
    throw new Error(ESCROW_NOT_FOUND_MESSAGE);
  }

  // Returns the on-chain escrow when get_task says it was already paid out, otherwise null
  // (including when get_task can't be reached: then the original error stands).
  const findAlreadyReleased = async () => {
    try {
      const onChain = await readTask(resolveOnChainTaskId(taskId));
      return onChain?.is_approved ? onChain : null;
    } catch (readErr) {
      console.warn("[submitApproveTask] get_task check notice:", readErr?.message || readErr);
      return null;
    }
  };
  const alreadyReleasedResult = (onChainTask) => ({
    success: true,
    alreadyReleased: true,
    hash: null,
    explorerUrl: null,
    isDemo: false,
    onChainTask
  });

  try {
    // 1. Prepare & simulate transaction (throws if the contract would reject the release)
    const { preparedTx, simulation } = await prepare({ clientAddress: effectiveClientAddress, taskId });

    // 2. Show what will be signed, then sign it with the practice wallet or the connected wallet
    const signedTx = await signPreparedTransaction({
      preparedTx,
      simulation,
      address: effectiveClientAddress,
      practiceKeypair: ephemeralSigner?.keypair,
    });

    // 3-4. Submit and wait for confirmation. A release that is not confirmed yet must not mark the task
    // as paid: throw, so the task stays unreleased; pressing Release again later either confirms it or
    // reports "already released" if this one landed in the meantime.
    const outcome = await send(signedTx);
    if (outcome.status === 'PENDING') {
      const released = await findAlreadyReleased();
      if (released) return alreadyReleasedResult(released);
      throw new Error(RELEASE_PENDING_MESSAGE);
    }

    return {
      success: true,
      hash: outcome.hash,
      explorerUrl: outcome.explorerUrl,
      isDemo: false
    };
  } catch (error) {
    // Cancelled or refused before anything was sent: nothing to look up on-chain.
    if (error?.passThrough) throw error;
    // Never report a failed release as a success: TaskContext rolls back the optimistic
    // "Completed" state on throw, which is what keeps every open tab truthful.
    // The one exception is an escrow the contract itself reports as already paid out.
    if (error?.message !== RELEASE_PENDING_MESSAGE) {
      const released = await findAlreadyReleased();
      if (released) return alreadyReleasedResult(released);
    }
    console.error("[submitApproveTask] Error:", error);
    throw new Error(formatStellarError(error));
  }
};

/**
 * Shared Soroban operation preparation, confirmation screen and signing (connected wallet or practice wallet),
 * pre-send onSigned persistence hook, and confirmation polling used by Escrow v2 entrypoints.
 */
export const signAndSubmitSorobanOperation = async (
  { signerAddress, operation, offlineDemo = false, onSigned = null },
  { send = sendAndConfirm, freighterReady = isFreighterReady } = {}
) => {
  const simulationOnly = offlineDemo || isOfflineDemoEnabled();
  const ephemeralSigner = simulationOnly ? null : await getOrProvisionEphemeralSigner(signerAddress);
  const effectiveSigner = ephemeralSigner ? ephemeralSigner.publicKey : signerAddress;

  if (simulationOnly || !effectiveSigner || isDemoWallet(effectiveSigner)) {
    return {
      success: true,
      hash: DEMO_FUND_TX_HASH,
      returnValue: null,
      explorerUrl: null,
      isDemo: true,
    };
  }

  if (!ephemeralSigner && isEphemeralSignerAllowed() && !(await freighterReady())) {
    throw new Error(wrongBrowserReleaseMessage(effectiveSigner));
  }

  if (ephemeralSigner && !(await ensureEphemeralAccountFunded(effectiveSigner))) {
    throw new Error(practiceWalletFundingProblem(effectiveSigner));
  }

  try {
    const horizon = createHorizonServer();
    const account = await withTimeout(horizon.loadAccount(effectiveSigner), NETWORK_LOAD_TIMEOUT_MS);
    const tx = new StellarSdk.TransactionBuilder(account, {
      fee: StellarSdk.BASE_FEE,
      networkPassphrase: PASSPHRASE,
    })
      .addOperation(operation)
      .setTimeout(SIGNING_WINDOW_SECONDS)
      .build();

    const { preparedTx, simResult } = await simulateAndAssemble(tx);

    const signedTx = await signPreparedTransaction({
      preparedTx,
      simulation: simResult,
      address: effectiveSigner,
      practiceKeypair: ephemeralSigner?.keypair,
    });

    if (typeof onSigned === 'function') {
      try {
        await onSigned({ hash: signedTx.hash().toString('hex'), signerAddress: effectiveSigner });
      } catch (saveErr) {
        throw Object.assign(
          new Error(saveErr?.message || "GigPay couldn't save this update, so nothing was sent and no money moved. Please try again."),
          { notSent: true, passThrough: true }
        );
      }
    }

    const outcome = await send(signedTx);
    if (outcome.status === 'PENDING') {
      return {
        success: false,
        pending: true,
        hash: outcome.hash,
        returnValue: null,
        explorerUrl: outcome.explorerUrl,
        isDemo: false,
      };
    }

    return {
      success: true,
      hash: outcome.hash,
      returnValue: outcome.returnValue ?? null,
      explorerUrl: outcome.explorerUrl,
      isDemo: false,
    };
  } catch (error) {
    if (error?.passThrough) throw error;
    throw Object.assign(new Error(formatStellarError(error)), {
      notSent: !!error?.notSent,
      onChainFailed: !!error?.onChainFailed,
    });
  }
};

export const approveMilestone = submitApproveTask;
export const releaseMilestone = submitApproveTask;
