import { Networks } from '@stellar/stellar-sdk';

const NETWORK_LABELS = {
  TESTNET: { short: 'Testnet', full: 'Stellar Testnet' },
  STANDALONE: { short: 'Local', full: 'Stellar Local (Standalone)' },
  PUBLIC: { short: 'Mainnet', full: 'Stellar Mainnet' },
};

export const networkNameOf = (passphrase) =>
  passphrase === Networks.PUBLIC ? 'PUBLIC' : passphrase === Networks.TESTNET ? 'TESTNET' : 'STANDALONE';

/** Display names for a network: { short: 'Testnet', full: 'Stellar Testnet' }. */
export const networkLabel = (name) => NETWORK_LABELS[name] || NETWORK_LABELS.TESTNET;

// Nothing has been signed or sent when one of these is thrown, so callers can roll back safely.
export const walletError = (code, message) => Object.assign(new Error(message), { code, notSent: true });

/**
 * Fails closed unless the wallet is on exactly the network this build uses. The passphrase decides, because
 * that is what a signature commits to; a wallet that doesn't report one is refused, never assumed to match.
 * The same check covers Testnet and Mainnet builds: the expected passphrase is the only thing that changes.
 */
export const assertWalletNetwork = ({ network, networkPassphrase } = {}, expectedPassphrase, walletName) => {
  const expected = networkLabel(networkNameOf(expectedPassphrase));
  const reportedName = String(network || '').trim();
  const reportedPassphrase = String(networkPassphrase || '').trim();
  const isMainnetWallet = reportedPassphrase === Networks.PUBLIC || /^(PUBLIC|MAINNET)$/i.test(reportedName);

  if (isMainnetWallet && expectedPassphrase !== Networks.PUBLIC) {
    throw walletError(
      'MAINNET_WALLET_BLOCKED',
      `Mainnet wallets are disabled. Please switch ${walletName} to ${expected.full}. Nothing was signed.`
    );
  }
  if (!reportedPassphrase) {
    throw walletError(
      'WALLET_NETWORK_UNKNOWN',
      `GigPay couldn't confirm which network ${walletName} is on, so nothing was signed. Unlock the wallet, connect it again and retry.`
    );
  }
  if (reportedPassphrase !== expectedPassphrase) {
    const current = reportedPassphrase === Networks.TESTNET ? NETWORK_LABELS.TESTNET.full : reportedName || 'another network';
    throw walletError(
      'WALLET_NETWORK_MISMATCH',
      `${walletName} is on ${current}. Please switch it to ${expected.full} in the wallet settings. Nothing was signed.`
    );
  }
};
