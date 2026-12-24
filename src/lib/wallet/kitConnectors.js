import { Networks, StrKey } from '@stellar/stellar-sdk';
import { withTimeout } from '../withTimeout.js';
import { walletError } from './walletNetwork.js';

const LOAD_TIMEOUT_MS = 15000;
// A person has to sign in to the wallet in its own window, read the request and approve it.
const CONNECT_TIMEOUT_MS = 120000;
const SIGN_TIMEOUT_MS = 180000;
const WINDOW_POLL_MS = 500;
// A wallet can close its window a moment before its answer reaches this page.
const CLOSED_GRACE_MS = 1000;

const toWalletError = (walletName, error) => {
  if (error?.notSent) return error;
  const message = String(error?.message || error || '').trim();
  if (message === 'TIMEOUT') {
    return walletError('WALLET_TIMEOUT', `${walletName} didn't answer in time, so nothing was sent. Please try again.`);
  }
  if (error?.code === -4 || /reject|denied|declined|cancel/i.test(message)) {
    return walletError('WALLET_REJECTED', `The request was declined in ${walletName}. Nothing was sent.`);
  }
  return walletError('WALLET_ERROR', `${walletName} couldn't finish the request, so nothing was sent.${message ? ` (${message})` : ''}`);
};

/**
 * Runs one request in a wallet's own window. `start` must reach window.open without waiting for anything, so the
 * browser still counts it as part of the person's click. window.open is watched only while `start` runs, because
 * these wallets never report a blocked window, and Albedo never reports a closed one: both would hang for good.
 */
const createWindowRunner = (walletName) => {
  let current = null;

  const run = async (start, timeoutMs) => {
    let asked = false;
    let walletWindow = null;
    let answer;
    const openWindow = window.open;
    window.open = (...args) => {
      asked = true;
      walletWindow = openWindow.apply(window, args);
      return walletWindow;
    };
    try {
      answer = Promise.resolve(start());
    } catch (error) {
      answer = Promise.reject(error);
    } finally {
      window.open = openWindow;
    }

    let poll;
    try {
      if (asked && !walletWindow) {
        answer.catch(() => {});
        throw walletError(
          'WALLET_POPUP_BLOCKED',
          `Your browser blocked the ${walletName} window. Allow pop-ups for GigPay, then try again. Nothing was sent.`
        );
      }
      current = walletWindow;
      const closed = new Promise((_, reject) => {
        if (!walletWindow) return; // answered by the wallet's extension, without a window
        poll = setInterval(() => {
          if (!walletWindow.closed) return;
          clearInterval(poll);
          setTimeout(
            () => reject(walletError('WALLET_WINDOW_CLOSED', `The ${walletName} window was closed before it finished. Nothing was sent.`)),
            CLOSED_GRACE_MS
          );
        }, WINDOW_POLL_MS);
      });
      return await withTimeout(Promise.race([answer, closed]), timeoutMs);
    } catch (error) {
      if (walletWindow && !walletWindow.closed) walletWindow.close();
      // Closing the xBull window also ends its request with an empty answer, which says nothing useful.
      if (walletWindow?.closed && /no elements in sequence/i.test(String(error?.message || ''))) {
        throw walletError('WALLET_WINDOW_CLOSED', `The ${walletName} window was closed before it finished. Nothing was sent.`);
      }
      throw toWalletError(walletName, error);
    } finally {
      clearInterval(poll);
      if (current === walletWindow) current = null;
    }
  };

  return { run, close: () => { if (current && !current.closed) current.close(); } };
};

/**
 * A Stellar Wallets Kit module behind GigPay's connector interface. These wallets can't say which network they are
 * on (reportsNetwork: false), so GigPay always names the network in the request and then checks the signature itself
 * (see signingGate.js). `prepare` loads the module ahead of the click, so the click can open the window at once.
 */
const createKitConnector = ({ id, name, load, networks = null }) => {
  let kitModule = null;
  const walletWindow = createWindowRunner(name);

  const prepare = async () => {
    if (kitModule) return;
    try {
      kitModule = await withTimeout(load(), LOAD_TIMEOUT_MS);
    } catch {
      throw walletError('WALLET_LOAD_FAILED', `GigPay couldn't load ${name}. Check your connection and try again. Nothing was sent.`);
    }
  };

  const ready = () => {
    if (!kitModule) throw walletError('WALLET_NOT_READY', `${name} is still loading. Wait a moment and try again. Nothing was sent.`);
    return kitModule;
  };

  return {
    id,
    name,
    reportsNetwork: false,
    supportsNetwork: (passphrase) => !networks || networks.includes(passphrase),
    prepare,

    /** These wallets open as a web page, so they are available wherever their module loads. */
    isConnected: async () => {
      try {
        await prepare();
        return true;
      } catch {
        return false;
      }
    },

    requestAccess: async () => {
      const wallet = ready();
      const { address } = (await walletWindow.run(() => wallet.getAddress(), CONNECT_TIMEOUT_MS)) || {};
      if (!StrKey.isValidEd25519PublicKey(address)) {
        throw walletError('WALLET_ADDRESS_INVALID', `${name} didn't share a valid Stellar address. Nothing was sent.`);
      }
      return { address };
    },

    getNetwork: async () => ({}),

    signTransaction: async (xdr, options) => {
      const wallet = ready();
      return walletWindow.run(() => wallet.signTransaction(xdr, options), SIGN_TIMEOUT_MS);
    },

    /** Closes the wallet's window when the person cancels in GigPay. */
    cancel: () => walletWindow.close(),
  };
};

export const xbullConnector = createKitConnector({
  id: 'xbull',
  name: 'xBull',
  load: async () => {
    const { xBullModule } = await import('@creit.tech/stellar-wallets-kit/modules/xbull');
    return new xBullModule();
  },
});

export const albedoConnector = createKitConnector({
  id: 'albedo',
  name: 'Albedo',
  load: async () => {
    const { AlbedoModule } = await import('@creit.tech/stellar-wallets-kit/modules/albedo');
    return new AlbedoModule();
  },
  // Albedo treats every network that isn't Mainnet as Testnet, so it must never be asked to sign for a local one.
  networks: [Networks.PUBLIC, Networks.TESTNET],
});
