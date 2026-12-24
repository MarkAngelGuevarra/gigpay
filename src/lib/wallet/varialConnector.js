import varialSdk from '@stellar/varial-sdk';
import { withTimeout } from '../withTimeout.js';
import { walletError } from './walletNetwork.js';

// The SDK itself reports "not installed" after 2s, so wait a little longer than that for its answer.
const DETECT_TIMEOUT_MS = 3000;
const READ_TIMEOUT_MS = 5000;
// A person has to unlock Varial, read the request and approve it.
const APPROVAL_TIMEOUT_MS = 120000;
const SIGN_TIMEOUT_MS = 30000;

export const VARIAL_WALLET_NAME = 'Varial Wallet (formerly Freighter)';

const unwrap = (result) => {
  const error = result?.error;
  if (!error) return result || {};
  const message = typeof error === 'string' ? error : error.message;
  throw new Error(message || `${VARIAL_WALLET_NAME} error (${error.code ?? 'unknown'})`);
};

/**
 * Varial Wallet browser extension, the first wallet connector. Every connector exposes the same five members
 * (name, isConnected, requestAccess, getNetwork, signTransaction) with the SEP-43 argument and result shapes
 * that Stellar Wallets Kit modules use, so other wallets can be added without touching the escrow code.
 */
export const varialConnector = {
  name: VARIAL_WALLET_NAME,

  /** True when the extension is installed and answering. */
  isConnected: async () => {
    try {
      const result = unwrap(await withTimeout(varialSdk.isConnected(), DETECT_TIMEOUT_MS));
      return result.isConnected === true;
    } catch {
      return false;
    }
  },

  /** Asks the person to share their address with GigPay. Resolves to { address }. */
  requestAccess: async () => {
    let { isAllowed } = unwrap(await withTimeout(varialSdk.isAllowed(), READ_TIMEOUT_MS));
    if (!isAllowed) {
      ({ isAllowed } = unwrap(await withTimeout(varialSdk.setAllowed(), APPROVAL_TIMEOUT_MS)));
    }
    if (!isAllowed) {
      ({ isAllowed } = unwrap(await withTimeout(varialSdk.isAllowed(), READ_TIMEOUT_MS)));
    }
    if (!isAllowed) {
      throw walletError('WALLET_PERMISSION_DENIED', `Permission denied in ${VARIAL_WALLET_NAME}.`);
    }
    const access = unwrap(await withTimeout(varialSdk.requestAccess(), APPROVAL_TIMEOUT_MS));
    const current = unwrap(await withTimeout(varialSdk.getAddress(), READ_TIMEOUT_MS));
    return { address: current.address || access.address || '' };
  },

  /** The network selected in the wallet right now: { network, networkPassphrase }. */
  getNetwork: async () => unwrap(await withTimeout(varialSdk.getNetwork(), READ_TIMEOUT_MS)),

  /** Resolves to { signedTxXdr, signerAddress }. */
  signTransaction: async (xdr, options) =>
    unwrap(await withTimeout(varialSdk.signTransaction(xdr, options), SIGN_TIMEOUT_MS)),
};
