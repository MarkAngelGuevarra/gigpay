import { supabase } from './supabase';
import { isConfirmedTxHash } from './v2TaskRouting';

// The payment is already confirmed when this is asked, so nobody should wait long for the record to catch up.
const COPY_TIMEOUT_MS = 20000;

const askCopyJob = async (body) => {
  try {
    return await supabase.functions.invoke('copy-escrow-status', { body, timeout: COPY_TIMEOUT_MS });
  } catch (error) {
    return { data: null, error };
  }
};

/**
 * Asks GigPay's copy job to read one payment from its escrow contract and save what it finds
 * (supabase/functions/copy-escrow-status). The app never sends a status: it only says which payment to look at.
 * The job also runs every minute by itself, so a failed request here only means the shared record is a little late.
 * Returns the saved record as { task }, with { error } when it couldn't be brought up to date.
 */
export const requestChainCopy = async (taskId, txHash = null) => {
  const { data, error } = await askCopyJob({ taskId, ...(isConfirmedTxHash(txHash) ? { txHash } : {}) });
  if (error) return { error };
  if (!data?.task?.id) return { error: new Error('The copy job returned no record.') };
  return { task: data.task, ...(data.problem ? { error: new Error(data.problem) } : {}) };
};

/**
 * Tells the copy job which account signed this accept_task, before it is sent. Once Stellar confirms that exact
 * transaction, the job attaches the account to the payment. Throws when it wasn't saved, so the caller sends nothing:
 * an accept can't be undone or repeated, and without this the freelancer couldn't add their work in GigPay.
 */
export const registerSignedAccept = async (taskId, signedAccept) => {
  const { data, error } = await askCopyJob({ taskId, signedAccept });
  if (data?.registered) return;
  console.warn('[GigPay] Accept registration notice:', error?.message || data?.problem);
  throw new Error("GigPay couldn't save your account to this payment, so nothing was sent. Refresh the page and try again.");
};
