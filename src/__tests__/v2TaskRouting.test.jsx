import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, waitFor, act } from '@testing-library/react';
import * as StellarSdk from '@stellar/stellar-sdk';

// Sprint 2 D3.4: tasks are routed to the escrow contract they were funded on.

const V1_ID = 'CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3';
const V2_ID = 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB';
const FOREIGN_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';

const CLIENT_ID = '11111111-1111-4111-8111-111111111111';
const FREELANCER_ID = '33333333-3333-4333-8333-333333333333';
const CLIENT_WALLET = StellarSdk.Keypair.random().publicKey();
const FREELANCER_WALLET = StellarSdk.Keypair.random().publicKey();
const OTHER_WALLET = StellarSdk.Keypair.random().publicKey();
const TX = 'e'.repeat(64);

describe('v2TaskRouting pure helpers', () => {
  beforeEach(() => vi.resetModules());

  it('keeps v1, legacy and v2 tasks in scope and drops unsupported contracts', async () => {
    const { isTaskContractInScope, isV2Task, isV2ContractId } = await import('../lib/v2TaskRouting.js');
    expect(isTaskContractInScope({ id: 'a' }, V2_ID)).toBe(true);
    expect(isTaskContractInScope({ id: 'b', contract_id: V1_ID }, V2_ID)).toBe(true);
    expect(isTaskContractInScope({ id: 'c', contract_id: V2_ID }, V1_ID)).toBe(true);
    expect(isTaskContractInScope({ id: 'd', contract_id: FOREIGN_ID }, V1_ID)).toBe(false);
    expect(isTaskContractInScope({ id: 'e', contract_id: FOREIGN_ID }, FOREIGN_ID)).toBe(true);
    expect(isTaskContractInScope(null)).toBe(false);

    expect(isV2Task({ contract_id: V2_ID })).toBe(true);
    expect(isV2Task({ contract_id: V1_ID })).toBe(false);
    expect(isV2Task({})).toBe(false);
    expect(isV2Task({ contract_id: FOREIGN_ID })).toBe(false);
    expect(isV2ContractId(V2_ID)).toBe(true);
    expect(isV2ContractId(V1_ID)).toBe(false);
    expect(isV2ContractId('')).toBe(false);
  });

  it('hashes the same deliverables to the same proof hash and refuses an empty submission', async () => {
    const { buildV2ProofPayload, PROOF_REQUIRED_MESSAGE } = await import('../lib/v2TaskRouting.js');
    const { hashPayloadToBytes32 } = await import('../lib/escrowV2.js');

    const a = await hashPayloadToBytes32(buildV2ProofPayload({ githubPrUrl: ' https://github.com/x/y/pull/1 ', notes: 'done' }));
    const b = await hashPayloadToBytes32(buildV2ProofPayload({ notes: 'done', githubPrUrl: 'https://github.com/x/y/pull/1', docUrl: '' }));
    const c = await hashPayloadToBytes32(buildV2ProofPayload({ githubPrUrl: 'https://github.com/x/y/pull/2', notes: 'done' }));
    expect(a.hex).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hex).toBe(b.hex);
    expect(a.hex).not.toBe(c.hex);

    expect(() => buildV2ProofPayload({ githubPrUrl: ' ', notes: '' })).toThrow(PROOF_REQUIRED_MESSAGE);
  });

  it('only lets the escrow party wallet sign', async () => {
    const { requireV2PartyWallet, v2PartyRole } = await import('../lib/v2TaskRouting.js');
    const task = { client_wallet: CLIENT_WALLET, freelancer_wallet: FREELANCER_WALLET };

    expect(requireV2PartyWallet(task, CLIENT_WALLET, 'client')).toBe(CLIENT_WALLET);
    expect(requireV2PartyWallet(task, FREELANCER_WALLET, 'freelancer')).toBe(FREELANCER_WALLET);
    expect(requireV2PartyWallet(task, FREELANCER_WALLET, 'party')).toBe(FREELANCER_WALLET);
    expect(() => requireV2PartyWallet(task, OTHER_WALLET, 'client')).toThrow(/Connect the client wallet/);
    expect(() => requireV2PartyWallet(task, CLIENT_WALLET, 'freelancer')).toThrow(/Connect the freelancer wallet/);
    expect(() => requireV2PartyWallet(task, OTHER_WALLET, 'party')).toThrow(/client or freelancer wallet/);
    expect(() => requireV2PartyWallet({ client_wallet: null }, CLIENT_WALLET, 'client')).toThrow(/doesn't have this task's client wallet/);

    expect(v2PartyRole(task, CLIENT_WALLET)).toBe('client');
    expect(v2PartyRole(task, FREELANCER_WALLET)).toBe('freelancer');
    expect(v2PartyRole(task, OTHER_WALLET)).toBeNull();
  });

  it('turns contract error codes into plain messages', async () => {
    const { toFriendlyV2Error } = await import('../lib/v2TaskRouting.js');
    const friendly = toFriendlyV2Error(new Error('HostError: Error(Contract, #23)'));
    expect(friendly.message).toMatch(/Maximum deliverable revisions \(5\)/);
    expect(friendly.v2Code).toBe(23);
    const passthrough = new Error('Wallet rejected');
    expect(toFriendlyV2Error(passthrough)).toBe(passthrough);
  });

  it('lets a simulation session act only on tasks that were never funded on Stellar', async () => {
    const { v2SimulationModeFor, SIMULATION_ON_REAL_ESCROW_MESSAGE } = await import('../lib/v2TaskRouting.js');
    expect(v2SimulationModeFor({ tx_hash: TX }, false)).toBe(false);
    expect(v2SimulationModeFor({ tx_hash: 'demo-offline-fund' }, true)).toBe(true);
    expect(v2SimulationModeFor({ tx_hash: null }, true)).toBe(true);
    expect(() => v2SimulationModeFor({ tx_hash: TX }, true)).toThrow(SIMULATION_ON_REAL_ESCROW_MESSAGE);
  });
});

describe('TaskContext routes each task to its own escrow contract', () => {
  let rows;
  let updates;
  let inserts;
  let auth;
  let v2Mocks;
  let v1Mocks;

  const setupMocks = async () => {
    vi.doMock('../lib/supabase.js', () => ({
      supabase: {
        auth: {
          getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
          onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: () => {} } } })),
        },
        from: vi.fn(() => ({
          select: () => ({
            order: () => Promise.resolve({ data: rows, error: null }),
            eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }),
          }),
          update: (fields) => {
            updates.push(fields);
            return { eq: () => ({ select: () => Promise.resolve({ data: [{ id: 'ok' }], error: null }) }) };
          },
          insert: (insertRows) => {
            inserts.push(...insertRows);
            return Promise.resolve({ error: null });
          },
        })),
        channel: vi.fn(() => ({
          on: function () { return this; },
          subscribe: function () { return this; },
        })),
        removeChannel: vi.fn(),
        functions: { invoke: vi.fn() },
      },
    }));

    vi.doMock('../context/AuthContext.jsx', () => ({
      useAuth: () => auth,
      AuthProvider: ({ children }) => children,
    }));

    vi.doMock('../lib/escrowV2.js', async (importOriginal) => {
      const actual = await importOriginal();
      return { ...actual, ...v2Mocks };
    });

    vi.doMock('../lib/stellar.js', async (importOriginal) => {
      const actual = await importOriginal();
      return { ...actual, ...v1Mocks };
    });
  };

  const mountTasks = async (seedTasks = []) => {
    localStorage.setItem('gigpay_tasks_owner_id', auth.user.id);
    localStorage.setItem('gigpay_shared_tasks', JSON.stringify(seedTasks));
    const { ToastProvider } = await import('../context/ToastContext.jsx');
    const { TaskProvider, useTasks } = await import('../context/TaskContext.jsx');
    const ref = { current: null };
    const Probe = () => {
      ref.current = useTasks();
      return null;
    };
    render(
      <ToastProvider>
        <TaskProvider>
          <Probe />
        </TaskProvider>
      </ToastProvider>
    );
    await waitFor(() => expect(ref.current).not.toBeNull());
    return ref;
  };

  const v2Task = (overrides = {}) => ({
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    title: 'v2 logo',
    amount: '10',
    status: 'In Progress',
    client_id: CLIENT_ID,
    freelancer_id: FREELANCER_ID,
    client_wallet: CLIENT_WALLET,
    freelancer_wallet: FREELANCER_WALLET,
    contract_id: V2_ID,
    on_chain_task_id: 7,
    tx_hash: TX,
    created_at: '2026-12-22T00:00:00Z',
    ...overrides,
  });

  const v1Task = (overrides = {}) => ({
    ...v2Task(),
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    title: 'v1 banner',
    contract_id: V1_ID,
    on_chain_task_id: 3,
    ...overrides,
  });

  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    vi.stubEnv('VITE_OFFLINE_DEMO', 'false');
    rows = [];
    updates = [];
    inserts = [];
    auth = {
      user: { id: FREELANCER_ID, email: 'f@gigpay.local' },
      publicKey: FREELANCER_WALLET,
      isLoading: false,
      ensureDbRole: vi.fn(async () => true),
    };
    const ok = (extra = {}) => vi.fn(async () => ({ success: true, hash: TX, explorerUrl: null, ...extra }));
    v2Mocks = {
      submitV2FundTask: ok({ onChainTaskId: 9, acceptDeadline: 1_900_000_000, deliveryDeadline: 1_900_600_000, reviewWindowSecs: 259_200 }),
      submitV2AcceptTask: ok(),
      submitV2SubmitWork: ok(),
      submitV2ApproveTask: ok(),
      submitV2RaiseDispute: ok(),
      submitV2ResolveDispute: ok(),
      submitV2CancelTask: ok(),
      submitV2ClaimReviewTimeout: ok(),
      submitV2RefundByFreelancer: ok(),
      submitV2AcceptSettlement: ok(),
    };
    v1Mocks = {
      submitFundTask: ok({ onChainTaskId: 4 }),
      submitApproveTask: ok(),
      requestWalletSignature: vi.fn(async () => ({ signed: true })),
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.doUnmock('../lib/supabase.js');
    vi.doUnmock('../context/AuthContext.jsx');
    vi.doUnmock('../lib/escrowV2.js');
    vi.doUnmock('../lib/stellar.js');
  });

  it('keeps v1-bound tasks visible when the app defaults to Escrow v2', async () => {
    vi.stubEnv('VITE_GIGPAY_ESCROW_CONTRACT_ID', V2_ID);
    rows = [v1Task(), v2Task(), v2Task({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', contract_id: FOREIGN_ID })];
    await setupMocks();
    const ref = await mountTasks();
    await waitFor(() => {
      expect(ref.current.tasks.map((t) => t.id).sort()).toEqual([v2Task().id, v1Task().id].sort());
    });
  });

  it('submits v2 work on-chain with the deliverables hash, then saves proof_hash and refreshes the card', async () => {
    rows = [v2Task()];
    await setupMocks();
    const ref = await mountTasks([v2Task()]);
    const refreshEvents = [];
    const onRefresh = (e) => refreshEvents.push(e.detail?.taskId);
    window.addEventListener('gigpay:v2-task-refresh', onRefresh);

    await act(async () => {
      await ref.current.submitProofOfWork(v2Task().id, { githubPrUrl: 'https://github.com/x/y/pull/1', notes: 'v1 of the logo' });
    });
    window.removeEventListener('gigpay:v2-task-refresh', onRefresh);

    const { hashPayloadToBytes32 } = await import('../lib/escrowV2.js');
    const { buildV2ProofPayload } = await import('../lib/v2TaskRouting.js');
    const expected = await hashPayloadToBytes32(buildV2ProofPayload({ githubPrUrl: 'https://github.com/x/y/pull/1', notes: 'v1 of the logo' }));

    expect(v2Mocks.submitV2SubmitWork).toHaveBeenCalledTimes(1);
    const call = v2Mocks.submitV2SubmitWork.mock.calls[0][0];
    expect(call).toMatchObject({ freelancerAddress: FREELANCER_WALLET, taskId: 7, proofHash: expected.hex, contractId: V2_ID });
    expect(updates.at(-1)).toMatchObject({ status: 'Under Review', proof_hash: expected.hex, proof_attached: true });
    expect(refreshEvents).toContain(7);
  });

  it('keeps the v1 proof flow off-chain for v1 tasks', async () => {
    rows = [v1Task()];
    await setupMocks();
    const ref = await mountTasks([v1Task()]);
    await act(async () => {
      await ref.current.submitProofOfWork(v1Task().id, { githubPrUrl: 'https://github.com/x/y/pull/1', notes: '' });
    });
    expect(v2Mocks.submitV2SubmitWork).not.toHaveBeenCalled();
    expect(updates.at(-1)).toMatchObject({ status: 'Under Review' });
    expect(updates.at(-1)).not.toHaveProperty('proof_hash');
  });

  it('refuses to sign v2 work from a wallet that is not the escrow freelancer', async () => {
    auth.publicKey = OTHER_WALLET;
    rows = [v2Task()];
    await setupMocks();
    const ref = await mountTasks([v2Task()]);
    await expect(ref.current.submitProofOfWork(v2Task().id, { notes: 'done' })).rejects.toThrow(/Connect the freelancer wallet/);
    expect(v2Mocks.submitV2SubmitWork).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it('releases a v2 escrow with the reviewed on-chain proof hash and never calls the v1 release', async () => {
    auth.user = { id: CLIENT_ID, email: 'c@gigpay.local' };
    auth.publicKey = CLIENT_WALLET;
    const reviewed = 'f'.repeat(64);
    const task = v2Task({ status: 'Under Review', proof_hash: reviewed, proof_attached: true });
    rows = [task];
    await setupMocks();
    const ref = await mountTasks([task]);

    await act(async () => {
      await ref.current.approveMilestone(task.id, { expectedProofHash: reviewed });
    });

    expect(v1Mocks.submitApproveTask).not.toHaveBeenCalled();
    expect(v2Mocks.submitV2ApproveTask).toHaveBeenCalledWith(expect.objectContaining({
      clientAddress: CLIENT_WALLET,
      taskId: 7,
      expectedProofHash: reviewed,
      contractId: V2_ID,
    }));
    expect(updates.at(-1)).toMatchObject({ status: 'Completed', release_tx_hash: TX });
  });

  it('accepts a v2 task on-chain instead of the v1 signature-only step', async () => {
    const task = v2Task({ status: 'Available', freelancer_id: null });
    rows = [task];
    await setupMocks();
    const ref = await mountTasks([task]);
    await act(async () => {
      await ref.current.updateTaskStatus(task.id, 'In Progress', true);
    });
    expect(v1Mocks.requestWalletSignature).not.toHaveBeenCalled();
    expect(v2Mocks.submitV2AcceptTask).toHaveBeenCalledWith(expect.objectContaining({ freelancerAddress: FREELANCER_WALLET, taskId: 7 }));
    expect(updates.at(-1)).toMatchObject({ status: 'In Progress', freelancer_id: FREELANCER_ID });
  });

  it('funds new tasks on Escrow v2 with no arbitrator and stores the v2 deadlines', async () => {
    vi.stubEnv('VITE_GIGPAY_ESCROW_CONTRACT_ID', V2_ID);
    auth.user = { id: CLIENT_ID, email: 'c@gigpay.local' };
    auth.publicKey = CLIENT_WALLET;
    await setupMocks();
    const ref = await mountTasks([]);

    await expect(
      ref.current.addTask({ title: 'Arb task', amount: '5', freelancer_wallet: FREELANCER_WALLET, arbitrator_wallet: OTHER_WALLET })
    ).rejects.toThrow(/doesn't use an arbitrator/);
    expect(v2Mocks.submitV2FundTask).not.toHaveBeenCalled();

    await act(async () => {
      await ref.current.addTask({ title: 'Logo', amount: '5', freelancer_wallet: FREELANCER_WALLET });
    });
    expect(v1Mocks.submitFundTask).not.toHaveBeenCalled();
    expect(v2Mocks.submitV2FundTask).toHaveBeenCalledWith(
      expect.objectContaining({ clientAddress: CLIENT_WALLET, freelancerAddress: FREELANCER_WALLET, arbitrator: null, contractId: V2_ID }),
      expect.anything()
    );
    expect(inserts.at(-1)).toMatchObject({
      contract_id: V2_ID,
      on_chain_task_id: 9,
      accept_deadline: new Date(1_900_000_000 * 1000).toISOString(),
      delivery_deadline: new Date(1_900_600_000 * 1000).toISOString(),
      review_window_secs: 259_200,
    });
    expect(inserts.at(-1).arbitrator_wallet ?? null).toBeNull();
  });

  it('records a v2 cancel as Refunded only with the confirmed transaction hash', async () => {
    auth.user = { id: CLIENT_ID, email: 'c@gigpay.local' };
    auth.publicKey = CLIENT_WALLET;
    const task = v2Task({ status: 'Available', freelancer_id: null });
    rows = [task];
    await setupMocks();
    const ref = await mountTasks([task]);
    await act(async () => {
      await ref.current.cancelV2Task(task.id);
    });
    expect(v2Mocks.submitV2CancelTask).toHaveBeenCalledWith(expect.objectContaining({ clientAddress: CLIENT_WALLET, taskId: 7 }));
    expect(updates.at(-1)).toEqual({ status: 'Refunded', refund_tx_hash: TX });
  });

  it('records a freelancer refund as Settled with the full amount waiting for the client to claim', async () => {
    const task = v2Task({ status: 'Under Review' });
    rows = [task];
    await setupMocks();
    const ref = await mountTasks([task]);
    await act(async () => {
      await ref.current.refundV2ByFreelancer(task.id);
    });
    expect(v2Mocks.submitV2RefundByFreelancer).toHaveBeenCalledWith(expect.objectContaining({ freelancerAddress: FREELANCER_WALLET, taskId: 7 }));
    expect(updates.at(-1)).toEqual({
      status: 'Settled',
      settlement_tx_hash: TX,
      client_payout_stroops: 100_000_000,
      freelancer_payout_stroops: 0,
    });
    expect(updates.at(-1).status).not.toBe('Refunded');
  });

  it('accepts a split only with the live offer nonce and amounts', async () => {
    const task = v2Task({ status: 'Disputed' });
    rows = [task];
    await setupMocks();
    const ref = await mountTasks([task]);
    await expect(ref.current.acceptV2Settlement(task.id, null)).rejects.toThrow(/couldn't read the current split offer/);

    const live = { proposalNonce: 2, proposalClientStroops: 40_000_000n, proposalFreelancerStroops: 60_000_000n };
    await act(async () => {
      await ref.current.acceptV2Settlement(task.id, live);
    });
    expect(v2Mocks.submitV2AcceptSettlement).toHaveBeenCalledWith(expect.objectContaining({
      acceptorAddress: FREELANCER_WALLET,
      expectedNonce: 2,
      expectedClientStroops: 40_000_000n,
      expectedFreelancerStroops: 60_000_000n,
    }));
    expect(updates.at(-1)).toEqual({
      status: 'Settled',
      settlement_tx_hash: TX,
      client_payout_stroops: '40000000',
      freelancer_payout_stroops: '60000000',
    });
  });

  it('rejects a split offer that does not add up to the escrow amount before signing', async () => {
    const task = v2Task({ status: 'Disputed' });
    rows = [task];
    await setupMocks();
    const ref = await mountTasks([task]);
    await expect(ref.current.proposeV2Settlement(task.id, { clientAmount: '3', freelancerAmount: '3' }))
      .rejects.toThrow(/add up to exactly 10 XLM/);
  });

  it('never acts on a real v2 escrow from a simulation session, and still runs demo tasks there', async () => {
    auth = { ...auth, user: { id: CLIENT_ID, email: 'c@gigpay.local', is_simulation_mode: true }, publicKey: CLIENT_WALLET };
    const real = v2Task({ status: 'Available' });
    const demo = v2Task({
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      status: 'Available',
      on_chain_task_id: null,
      tx_hash: 'demo-offline-fund',
      is_simulated: true,
    });
    rows = [real, demo];
    await setupMocks();
    const ref = await mountTasks([real, demo]);
    await waitFor(() => expect(ref.current.tasks.map((t) => t.id)).toContain(real.id));

    await expect(ref.current.cancelV2Task(real.id)).rejects.toThrow(/real on Stellar, but this is a simulation session/);
    expect(v2Mocks.submitV2CancelTask).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);

    await act(async () => {
      await ref.current.cancelV2Task(demo.id);
    });
    expect(v2Mocks.submitV2CancelTask).toHaveBeenCalledTimes(1);
    expect(v2Mocks.submitV2CancelTask.mock.calls[0][0]).toMatchObject({ offlineDemo: true });
  });
});
