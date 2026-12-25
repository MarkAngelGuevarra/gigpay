/** The four things the copy job does in the database. The rules live in SQL (apply_chain_copy). */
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
