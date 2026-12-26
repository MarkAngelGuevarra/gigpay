import { FeeBumpTransaction, Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { walletError } from '../wallet/walletNetwork.js';
import { describeTransaction } from './describeTransaction.js';

/**
 * How long a prepared transaction stays valid. Long enough to read the confirmation screen and approve in a wallet,
 * and shorter than the 5 minutes after which the copy job marks an unconfirmed funding Failed (FUNDING_EXPIRY_SECS in
 * supabase/functions/copy-escrow-status/chainCopy.js), so a late signature can never lock money for a task GigPay already gave up on.
 */
export const SIGNING_WINDOW_SECONDS = 240;
// Leaves the network time to include the transaction after it is sent.
const SEND_MARGIN_SECONDS = 10;

// The confirmation screen mounted in this page. Without one, nothing can be signed.
let showScreen = null;
let isScreenBusy = false;

/**
 * Registers the confirmation screen. `show(request)` must display request.description, call request.confirm() straight
 * from the person's click or request.cancel(), and return a function that closes the screen.
 */
export const registerSigningScreen = (show) => {
  showScreen = show;
  return () => {
    if (showScreen === show) showScreen = null;
  };
};

/**
 * Signing always comes before sending, so nothing has reached Stellar when any error leaves this file. GigPay's own
 * refusals are already worded for the person reading them; a wallet's raw error still goes through formatStellarError.
 */
const asNotSent = (error) =>
  Object.assign(error instanceof Error ? error : new Error(String(error)), {
    passThrough: Boolean(error?.notSent),
    notSent: true,
  });

const hasExpired = (tx) => {
  const validUntil = Number(tx.timeBounds?.maxTime || 0);
  return validUntil > 0 && Date.now() / 1000 > validUntil - SEND_MARGIN_SECONDS;
};

const expiredError = () =>
  walletError('SIGNING_EXPIRED', 'This request waited too long, so GigPay cancelled it to keep you safe. Nothing was sent. Please try again.');

/**
 * Accepts a signed transaction only if it is exactly the one GigPay prepared, signed by the expected wallet for this
 * network. Some wallets can't say which network they are on; a signature made for another network fails this check.
 */
export const verifySignedTransaction = (preparedTx, signedXdr, { signerAddress, passphrase, walletName }) => {
  const reject = (code, reason) => walletError(code, `${walletName} ${reason} GigPay refused it and nothing was sent.`);
  let signedTx;
  try {
    signedTx = TransactionBuilder.fromXDR(signedXdr, passphrase);
  } catch {
    throw reject('SIGNATURE_UNREADABLE', 'returned something GigPay can’t read.');
  }
  if (signedTx instanceof FeeBumpTransaction) {
    throw reject('SIGNATURE_FEE_BUMP', 'wrapped the transaction in a different one.');
  }
  if (signedTx.tx.toXDR('base64') !== preparedTx.tx.toXDR('base64')) {
    throw reject('SIGNATURE_TRANSACTION_CHANGED', 'changed the transaction you confirmed.');
  }
  const signer = Keypair.fromPublicKey(signerAddress);
  const isSignedByExpectedWallet = signedTx.signatures.some((sig) => {
    try {
      return signer.verify(preparedTx.hash(), sig.signature());
    } catch {
      return false;
    }
  });
  if (!isSignedByExpectedWallet) {
    throw reject('SIGNATURE_INVALID', 'signed with a different account or for a different network.');
  }
  return signedTx;
};

/**
 * The only way anything gets signed in GigPay, for practice wallets and real wallets alike. Describes the prepared
 * transaction, shows it, signs only on the person's click, and checks the result. Resolves to the signed transaction.
 *
 * `wallet` is { name, isPractice, prepare?, sign(xdr), cancel? }. Everything slow (loading the wallet, its network
 * check) happens in `prepare`, before the screen opens, so `sign` can open a wallet window from the click itself.
 */
export const confirmAndSign = async ({ preparedTx, simulation, expect, signerAddress, passphrase, contractIds, wallet }) => {
  try {
    if (preparedTx.networkPassphrase !== passphrase) {
      throw walletError('SIGNING_WRONG_NETWORK', 'This request is for a different Stellar network, so GigPay refused it. Nothing was signed or sent.');
    }
    // Describe, sign and check the same bytes.
    const xdr = preparedTx.toXDR();
    const tx = TransactionBuilder.fromXDR(xdr, passphrase);
    if (tx instanceof FeeBumpTransaction) {
      throw walletError('SIGNING_NOT_GIGPAY', 'This request isn’t a GigPay escrow action, so GigPay refused it. Nothing was signed or sent.');
    }
    const description = describeTransaction(tx, { signerAddress, passphrase, contractIds, simulation, expect });
    await wallet.prepare?.();

    if (!showScreen) {
      throw walletError('SIGNING_SCREEN_MISSING', 'GigPay couldn’t show what you’re about to sign, so nothing was signed or sent. Refresh the page and try again.');
    }
    if (isScreenBusy) {
      throw walletError('SIGNING_BUSY', 'Another request is waiting for your confirmation. Finish or cancel it first. Nothing was signed or sent.');
    }

    isScreenBusy = true;
    let closeScreen = null;
    try {
      return await new Promise((resolve, reject) => {
        let hasStarted = false;
        const confirm = () => {
          if (hasStarted) return;
          hasStarted = true;
          if (hasExpired(tx)) {
            reject(expiredError());
            return;
          }
          // No await before wallet.sign: xBull and Albedo open their window here, and only a click may do that.
          new Promise((signed) => signed(wallet.sign(xdr)))
            .then((signedXdr) => {
              const signedTx = verifySignedTransaction(tx, signedXdr, { signerAddress, passphrase, walletName: wallet.name });
              if (hasExpired(tx)) throw expiredError();
              resolve(signedTx);
            })
            .catch(reject);
        };
        const cancel = () => {
          // Rejecting first means a signature that still arrives is ignored.
          reject(walletError('SIGNING_CANCELLED', 'You cancelled before signing. Nothing was sent and no money moved.'));
          wallet.cancel?.();
        };
        closeScreen = showScreen({ description, walletName: wallet.name, isPractice: Boolean(wallet.isPractice), confirm, cancel });
      });
    } finally {
      isScreenBusy = false;
      closeScreen?.();
    }
  } catch (error) {
    throw asNotSent(error);
  }
};
