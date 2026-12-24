import { assertWalletNetwork, networkLabel, networkNameOf, walletError } from './walletNetwork.js';

const reportsNetwork = (connector) => connector.reportsNetwork !== false;

const assertSupportsNetwork = (connector, expectedPassphrase) => {
  if (!connector.supportsNetwork || connector.supportsNetwork(expectedPassphrase)) return;
  throw walletError(
    'WALLET_NETWORK_UNSUPPORTED',
    `${connector.name} doesn't work on ${networkLabel(networkNameOf(expectedPassphrase)).full}. Please use another wallet. Nothing was signed.`
  );
};

/**
 * Connects through any wallet connector. The wallet's network is checked before it asks for access, so a wallet on
 * the wrong network is refused without opening a prompt, and again afterwards, in case it was switched meanwhile.
 * A wallet that can't report its network only shares an address here; its network is proven by every signature.
 */
export const connectWithWallet = async (connector, expectedPassphrase) => {
  assertSupportsNetwork(connector, expectedPassphrase);
  if (!reportsNetwork(connector)) {
    // Nothing may be awaited before this call: it opens the wallet's window, and browsers only allow that in a click.
    const { address } = await connector.requestAccess();
    return { publicKey: address, network: networkNameOf(expectedPassphrase), networkPassphrase: expectedPassphrase };
  }
  if (!(await connector.isConnected())) {
    throw new Error('WALLET_NOT_INSTALLED');
  }
  try {
    assertWalletNetwork(await connector.getNetwork(), expectedPassphrase, connector.name);
    const { address } = await connector.requestAccess();
    if (!address) throw new Error(`Could not read a Stellar address from ${connector.name}.`);
    const walletNetwork = await connector.getNetwork();
    assertWalletNetwork(walletNetwork, expectedPassphrase, connector.name);
    return {
      publicKey: address,
      network: walletNetwork.network,
      networkPassphrase: walletNetwork.networkPassphrase,
    };
  } catch (error) {
    if (error?.message !== 'TIMEOUT') throw error;
    throw walletError('WALLET_TIMEOUT', `${connector.name} didn't answer in time. Open and unlock it, then connect again.`);
  }
};

/**
 * Signs one transaction. The network is read again right before every signature, because the person can switch
 * networks after connecting, and the expected passphrase always goes to the wallet with the transaction.
 * Called straight from the Continue click, so for wallets that open a window nothing may be awaited first.
 */
export const signWithWallet = async (connector, xdr, { address, expectedPassphrase }) => {
  assertSupportsNetwork(connector, expectedPassphrase);
  if (reportsNetwork(connector)) {
    assertWalletNetwork(await connector.getNetwork(), expectedPassphrase, connector.name);
  }
  let signed;
  try {
    signed = await connector.signTransaction(xdr, {
      networkPassphrase: expectedPassphrase,
      ...(address ? { address } : {}),
    });
  } catch (error) {
    if (error?.message !== 'TIMEOUT') throw error;
    throw walletError('WALLET_TIMEOUT', `${connector.name} didn't answer in time, so nothing was sent. Open and unlock it, then try again.`);
  }
  const signedTxXdr = signed?.signedTxXdr;
  if (!signedTxXdr || typeof signedTxXdr !== 'string') {
    throw new Error(`${connector.name} did not return a signed transaction.`);
  }
  return signedTxXdr;
};
