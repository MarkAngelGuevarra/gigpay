import { supabase } from './supabase';
import { isConfirmedTxHash } from './v2TaskRouting';

// The payment is already confirmed when this is asked, so nobody should wait long for the record to catch up.
const COPY_TIMEOUT_MS = 20000;

/**
 * Asks GigPay's copy job to read one payment from its escrow contract and save what it finds
 * (supabase/functions/copy-escrow-status). The app never sends a status: it only says which payment to look at.
 * The job also runs every minute by itself, so a failed request here only means the shared record is a little late.
 * Returns the saved record as { task }, with { error } when it couldn't be brought up to date.
 */
export const requestChainCopy = async (taskId, txHash = null) => {
  try {
    const { data, error } = await supabase.functions.invoke('copy-escrow-status', {
      body: { taskId, ...(isConfirmedTxHash(txHash) ? { txHash } : {}) },
      timeout: COPY_TIMEOUT_MS,
    });
    if (error) return { error };
    if (!data?.task?.id) return { error: new Error('The copy job returned no record.') };
    return { task: data.task, ...(data.problem ? { error: new Error(data.problem) } : {}) };
  } catch (error) {
    return { error };
  }
};
