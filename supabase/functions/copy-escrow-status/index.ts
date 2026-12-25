// Entry point of the copy job (see handler.js). It holds no Stellar key: it reads the public contracts and saves
// a copy with the database access Supabase gives every function in this project.
import { createClient } from '@supabase/supabase-js';
import { corsHeaders } from '@supabase/supabase-js/cors';
import { createCopyJob, createHandler } from './handler.js';
import { createStellarReader } from './stellarReader.js';
import { createDb } from './db.js';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const db = createDb(supabase);
const stellar = createStellarReader({ rpcUrl: 'https://soroban-testnet.stellar.org' });

const getUserId = async (request: Request) => {
  const token = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  return error ? null : data.user?.id ?? null;
};

Deno.serve(createHandler({ job: createCopyJob({ stellar, db }), db, getUserId, corsHeaders }));
