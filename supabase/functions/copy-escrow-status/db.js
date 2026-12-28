const ACCEPTS_PER_CHECK = 10;

/** Everything the copy job does in the database. The rules live in SQL (20261226010000_copy_status_from_chain.sql). */
export const createDb = (supabase) => {
  const must = ({ data, error }) => {
    if (error) throw new Error(`Database: ${error.message}`);
    return data;
  };

  return {
    rowById: async (id) => must(await supabase.from('tasks').select('*').eq('id', id).maybeSingle()),
    unfinishedRows: async (includeV1) => must(await supabase.rpc('chain_copy_queue', { p_include_v1: includeV1 })) ?? [],
    applyCopy: async (id, ledger, fields) =>
      must(await supabase.rpc('apply_chain_copy', { p_task_id: id, p_ledger: ledger, p_fields: fields })),
    registerAccept: async (id, hash, freelancerId) =>
      must(await supabase.rpc('register_accept', { p_task_id: id, p_tx_hash: hash, p_freelancer_id: freelancerId })) === true,
    // Only the newest: each one costs a Stellar read, and one payment must never hold up the run for the others.
    registeredAccepts: async (id) =>
      must(await supabase.from('accept_registrations').select('tx_hash, freelancer_id').eq('task_id', id)
        .order('registered_at', { ascending: false }).limit(ACCEPTS_PER_CHECK)) ?? [],
    linkFreelancer: async (id, hash, closedAt) => {
      const saved = must(await supabase.rpc('link_accepted_freelancer', { p_task_id: id, p_tx_hash: hash, p_closed_at: closedAt }));
      return saved?.id ? saved : null;
    },
    startRun: async (everySecs) => must(await supabase.rpc('chain_copy_start', { p_every_secs: everySecs })) === true,
    finishRun: async ({ checked, changed, problems, ledger, error }) => {
      must(await supabase.from('chain_copy_runs').update({
        finished_at: new Date().toISOString(),
        checked,
        changed,
        problems,
        last_error: error,
        ...(ledger ? { ledger } : {}),
      }).eq('id', 1));
    },
  };
};
