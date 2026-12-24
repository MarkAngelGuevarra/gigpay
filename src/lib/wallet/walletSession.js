import { assertWalletNetwork, walletError } from './walletNetwork.js';

/**
 * Connects through any wallet connector. The wallet's network is checked before it asks for access, so a wallet on
 * the wrong network is refused without opening a prompt, and again afterwards, in case it was switched meanwhile.
 */
export const connectWithWallet = async (connector, expectedPassphrase) => {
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
 */
export const signWithWallet = async (connector, xdr, { address, expectedPassphrase }) => {
  assertWalletNetwork(await connector.getNetwork(), expectedPassphrase, connector.name);
  const { signedTxXdr } = await connector.signTransaction(xdr, {
    networkPassphrase: expectedPassphrase,
    ...(address ? { address } : {}),
  });
  if (!signedTxXdr || typeof signedTxXdr !== 'string') {
    throw new Error(`${connector.name} did not return a signed transaction.`);
  }
  return signedTxXdr;
};
