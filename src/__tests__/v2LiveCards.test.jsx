import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import * as StellarSdk from '@stellar/stellar-sdk';
import { ToastProvider } from '../context/ToastContext';

// Sprint 2 D3.4 Commit 2: v2 task cards show the live on-chain state and only offer what Stellar allows.

const V2_ID = 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB';
const CLIENT_ID = '11111111-1111-4111-8111-111111111111';
const FREELANCER_ID = '33333333-3333-4333-8333-333333333333';
const CLIENT_WALLET = StellarSdk.Keypair.random().publicKey();
const FREELANCER_WALLET = StellarSdk.Keypair.random().publicKey();
const TX = 'a'.repeat(64);
const PROOF = 'c'.repeat(64);

const mockAuthState = {
  user: { id: CLIENT_ID, email: 'client-test@example.com' },
  publicKey: CLIENT_WALLET,
  connectTesterWallet: vi.fn(),
  switchRole: vi.fn(),
  isSimulationMode: false,
};

const mockTaskState = {
  tasks: [],
  refreshTasks: vi.fn(async () => true),
  addTask: vi.fn(),
  updateTaskStatus: vi.fn(async () => ({ success: true, hash: TX })),
  raiseDispute: vi.fn(),
  resolveDispute: vi.fn(),
  submitProofOfWork: vi.fn(),
  cancelV2Task: vi.fn(async () => ({})),
  claimV2DeliveryTimeout: vi.fn(async () => ({})),
  claimV2ReviewTimeout: vi.fn(async () => ({})),
  claimV2Payout: vi.fn(async () => ({})),
  refundV2ByFreelancer: vi.fn(async () => ({})),
  proposeV2Settlement: vi.fn(async () => ({})),
  acceptV2Settlement: vi.fn(async () => ({})),
};

// Live state per task id, set by each test.
let liveById = {};
const emptyActions = {
  canCancel: false,
  canAccept: false,
  arbitratorBlocked: false,
  canSubmitWork: false,
  canApprove: false,
  canClaimDeliveryTimeout: false,
  canClaimReviewTimeout: false,
  canRaiseDispute: false,
  canResolveDispute: false,
  canRefundByFreelancer: false,
  canProposeSettlement: false,
  canAcceptSettlement: false,
  canClaimPayout: false,
  claimableStroops: 0n,
  remainingRevisions: 5,
  remainingDisputes: 3,
  countdown: null,
};
const loadedLive = (statusName, actions = {}, onChain = {}) => ({
  isV2: true,
  isUnsupportedContract: false,
  mismatchError: null,
  contractId: V2_ID,
  onChainTaskId: 7,
  onChainTask: { statusName, proofHashHex: null, clientPayoutStroops: 0n, freelancerPayoutStroops: 0n, ...onChain },
  actions: { ...emptyActions, ...actions },
  loading: false,
  error: null,
  actionsDisabled: false,
  refresh: vi.fn(),
});
const loadingLive = () => ({
  ...loadedLive('Submitted'),
  onChainTask: null,
  actions: null,
  loading: true,
  actionsDisabled: true,
});

// The freelancer dashboard looks up the display name in Supabase; unit tests never touch the network.
vi.mock('../lib/supabase', () => {
  const query = {
    select: () => query,
    eq: () => query,
    single: async () => ({ data: null, error: null }),
  };
  return { supabase: { from: () => query } };
});
vi.mock('../context/AuthContext', () => ({ useAuth: () => mockAuthState }));
vi.mock('../context/TaskContext', () => ({ useTasks: () => mockTaskState }));
// Options each card passed to the hook, by task id (checks that simulated tasks are never read).
let hookOptionsById = {};
vi.mock('../hooks/useEscrowV2State', () => {
  const inactive = { isV2: false, isUnsupportedContract: false, actions: null, actionsDisabled: false, onChainTask: null };
  const hook = (task, _wallet, options = {}) => {
    hookOptionsById[task?.id] = options;
    return liveById[task?.id] || inactive;
  };
  return { default: hook, useEscrowV2State: hook, emitEscrowV2Refresh: () => {} };
});

import ClientDashboard from '../pages/ClientDashboard';
import FreelancerDashboard from '../pages/FreelancerDashboard';
import { v2ActionAllowed, describeLiveStatus, isSimulatedV2Task } from '../components/EscrowLiveState';

// What the real hook returns for a v2 task it was told not to read (simulated task).
const notReadLive = () => ({
  isV2: true,
  isUnsupportedContract: false,
  mismatchError: null,
  contractId: V2_ID,
  onChainTaskId: 7,
  onChainTask: null,
  actions: null,
  loading: false,
  error: null,
  actionsDisabled: false,
  refresh: vi.fn(),
});

const v2Task = (overrides = {}) => ({
  id: 't-v2',
  title: 'v2 logo',
  amount: '10',
  status: 'Under Review',
  client_id: CLIENT_ID,
  freelancer_id: FREELANCER_ID,
  client_wallet: CLIENT_WALLET,
  freelancer_wallet: FREELANCER_WALLET,
  contract_id: V2_ID,
  on_chain_task_id: 7,
  tx_hash: TX,
  proof_attached: true,
  doc_url: 'https://example.com/logo',
  is_simulated: false,
  ...overrides,
});

const renderClient = () =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <ClientDashboard />
      </ToastProvider>
    </MemoryRouter>
  );

const renderFreelancer = () =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <FreelancerDashboard />
      </ToastProvider>
    </MemoryRouter>
  );

describe('v2ActionAllowed', () => {
  it('uses the database rule for v1 and simulated tasks, and only the live state for real v2 escrows', () => {
    const v1Live = { isV2: false, isUnsupportedContract: false };
    expect(v2ActionAllowed(v1Live, {}, 'canApprove', true)).toBe(true);
    expect(v2ActionAllowed(v1Live, {}, 'canApprove', false)).toBe(false);

    expect(v2ActionAllowed(loadedLive('Submitted'), { is_simulated: true }, 'canApprove', true)).toBe(true);

    expect(v2ActionAllowed(loadedLive('Submitted', { canApprove: true }), {}, 'canApprove', false)).toBe(true);
    expect(v2ActionAllowed(loadedLive('Submitted', { canApprove: false }), {}, 'canApprove', true)).toBe(false);
    expect(v2ActionAllowed(loadingLive(), {}, 'canApprove', true)).toBe(false);
    expect(v2ActionAllowed({ ...loadedLive('Submitted', { canApprove: true }), actionsDisabled: true }, {}, 'canApprove', true)).toBe(false);
    expect(v2ActionAllowed({ isV2: false, isUnsupportedContract: true }, {}, 'canApprove', true)).toBe(false);
  });

  it('treats a task as simulated only without a real funding hash and only on Testnet or local', () => {
    const sim = { is_simulated: true, tx_hash: 'demo-fund-1' };
    expect(isSimulatedV2Task(sim, 'TESTNET')).toBe(true);
    expect(isSimulatedV2Task(sim, 'STANDALONE')).toBe(true);
    // Mainnet never qualifies, however it is spelled.
    expect(isSimulatedV2Task(sim, 'PUBLIC')).toBe(false);
    expect(isSimulatedV2Task(sim, 'MAINNET')).toBe(false);
    expect(isSimulatedV2Task(sim, '')).toBe(false);
    // A real funding transaction hash wins over the flag.
    expect(isSimulatedV2Task({ is_simulated: true, tx_hash: TX }, 'TESTNET')).toBe(false);
    expect(isSimulatedV2Task({ is_simulated: false, tx_hash: 'demo-fund-1' }, 'TESTNET')).toBe(false);
  });

  it('never unlocks a real escrow from the database rule when the Stellar read fails', () => {
    const rpcDown = { ...loadedLive('Submitted', { canApprove: true }), error: 'fetch failed', actionsDisabled: true };
    // Flagged simulated but funded on-chain: the live rule applies, and a failed read keeps it locked.
    expect(v2ActionAllowed(rpcDown, { is_simulated: true, tx_hash: TX }, 'canApprove', true, 'TESTNET')).toBe(false);
    // A simulated task on Mainnet gets no fallback either.
    expect(v2ActionAllowed(notReadLive(), { is_simulated: true, tx_hash: 'demo-fund-1' }, 'canApprove', true, 'PUBLIC')).toBe(false);
    // A simulated Testnet task uses the database rule.
    expect(v2ActionAllowed(notReadLive(), { is_simulated: true, tx_hash: 'demo-fund-1' }, 'canApprove', true, 'TESTNET')).toBe(true);
  });

  it('describes the live status in plain words', () => {
    expect(describeLiveStatus({ statusName: 'Submitted' })).toMatch(/client is reviewing/);
    expect(describeLiveStatus({ statusName: 'Settled', clientPayoutStroops: 100n, freelancerPayoutStroops: 0n })).toMatch(/waiting to be claimed/);
    expect(describeLiveStatus({ statusName: 'Settled', clientPayoutStroops: 0n, freelancerPayoutStroops: 0n })).toMatch(/all payouts claimed/);
  });
});

describe('Client cards on Escrow v2', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    liveById = {};
    hookOptionsById = {};
    mockAuthState.user = { id: CLIENT_ID, email: 'client-test@example.com' };
    mockAuthState.publicKey = CLIENT_WALLET;
  });

  it('releases with the live proof hash the client is shown', async () => {
    mockTaskState.tasks = [v2Task()];
    liveById['t-v2'] = loadedLive('Submitted', { canApprove: true, canRaiseDispute: true }, { proofHashHex: PROOF });
    renderClient();

    expect(screen.getByTestId('v2-live-status')).toHaveTextContent('Work submitted, client is reviewing');
    // The v1 app-level dispute button is never offered on a v2 escrow.
    expect(screen.queryByRole('button', { name: /Pause Release & Dispute/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Approve & Release/i }));
    expect(screen.getByTestId('release-proof-hash')).toHaveTextContent(PROOF);
    // The dialog names the v2 contract that holds these funds, not the app's default contract.
    expect(screen.getByRole('dialog')).toHaveTextContent('CATD5O…EUPB');

    fireEvent.change(screen.getByLabelText(/Type CONFIRM to release the payment/i), { target: { value: 'CONFIRM' } });
    const releaseButtons = screen.getAllByRole('button', { name: /release/i });
    fireEvent.click(releaseButtons[releaseButtons.length - 1]);

    await waitFor(() => {
      expect(mockTaskState.updateTaskStatus).toHaveBeenCalledWith('t-v2', 'Completed', false, { expectedProofHash: PROOF });
    });
  });

  it('offers no v2 action while Stellar is still being read', () => {
    mockTaskState.tasks = [v2Task()];
    liveById['t-v2'] = loadingLive();
    renderClient();
    expect(screen.getByTestId('v2-live-status')).toHaveTextContent('Checking this escrow on Stellar');
    expect(screen.queryByTestId('v2-client-actions')).toBeNull();
    expect(screen.queryByRole('button', { name: /Approve & Release/i })).toBeNull();
  });

  it('pauses actions and says so when a refresh fails after a good read', () => {
    mockTaskState.tasks = [v2Task()];
    liveById['t-v2'] = {
      ...loadedLive('Submitted', { canApprove: true }, { proofHashHex: PROOF }),
      error: 'fetch failed',
      actionsDisabled: true,
    };
    renderClient();
    expect(screen.getByTestId('v2-live-status')).toHaveTextContent('Last read from Stellar: Work submitted');
    expect(screen.getByTestId('v2-refresh-failed')).toHaveTextContent("Couldn't refresh from Stellar");
    expect(screen.queryByRole('button', { name: /Approve & Release/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    expect(liveById['t-v2'].refresh).toHaveBeenCalled();
  });

  it('gives a simulated demo task its Approve button without reading Stellar', async () => {
    mockTaskState.tasks = [v2Task({ id: 't-sim', is_simulated: true, tx_hash: 'demo-fund-1' })];
    liveById['t-sim'] = notReadLive();
    renderClient();
    expect(hookOptionsById['t-sim']).toEqual({ enabled: false });
    expect(screen.getByTestId('v2-live-status')).toHaveTextContent('simulation only');

    fireEvent.click(screen.getByRole('button', { name: /Approve & Release/i }));
    // No on-chain submission to pin for a simulated task.
    expect(screen.queryByTestId('release-proof-hash')).toBeNull();
    fireEvent.change(screen.getByLabelText(/Type CONFIRM to release the payment/i), { target: { value: 'CONFIRM' } });
    const releaseButtons = screen.getAllByRole('button', { name: /release/i });
    fireEvent.click(releaseButtons[releaseButtons.length - 1]);
    await waitFor(() => expect(mockTaskState.updateTaskStatus).toHaveBeenCalledWith('t-sim', 'Completed'));
  });

  it('gives a simulated demo task Cancel while it is unaccepted', async () => {
    mockTaskState.tasks = [
      v2Task({ id: 't-sim', status: 'Available', freelancer_id: null, is_simulated: true, tx_hash: 'demo-fund-1', proof_attached: false, doc_url: null }),
    ];
    liveById['t-sim'] = notReadLive();
    renderClient();
    expect(screen.queryByRole('button', { name: /Approve & Release/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Cancel & Get Refund/i }));
    await waitFor(() => expect(mockTaskState.cancelV2Task).toHaveBeenCalledWith('t-sim'));
  });

  it('reads Stellar for a real v2 escrow', () => {
    mockTaskState.tasks = [v2Task()];
    liveById['t-v2'] = loadedLive('Submitted');
    renderClient();
    expect(hookOptionsById['t-v2']).toEqual({ enabled: true });
  });

  it('shows the v2 rules on the Fund form now that new escrows are funded on v2', () => {
    mockTaskState.tasks = [];
    renderClient();
    const rules = screen.getByTestId('v2-rules-summary');
    expect(rules).toHaveTextContent('How this escrow works on Stellar Testnet');
    expect(rules).toHaveTextContent(/The freelancer has 2 days to accept/);
    expect(rules).toHaveTextContent(/72-hour auto-release/);
    expect(rules).toHaveTextContent(/up to 5 submissions in total/);
    expect(rules).toHaveTextContent(/at least 72 hours/);
    expect(rules).toHaveTextContent(/no arbitrator and no automatic timeout/);
    // Shown before the client locks money.
    expect(rules.compareDocumentPosition(screen.getByRole('button', { name: /Lock Funds in Escrow/i }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it('shows cancel only while the escrow is still unaccepted on-chain', async () => {
    mockTaskState.tasks = [v2Task({ status: 'Available', freelancer_id: null, proof_attached: false, doc_url: null })];
    liveById['t-v2'] = loadedLive('Funded', { canCancel: true });
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: /Cancel & Get Refund/i }));
    await waitFor(() => expect(mockTaskState.cancelV2Task).toHaveBeenCalledWith('t-v2'));
  });
});

describe('Freelancer cards on Escrow v2', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    liveById = {};
    mockAuthState.user = { id: FREELANCER_ID, email: 'freelancer-test@example.com' };
    mockAuthState.publicKey = FREELANCER_WALLET;
  });

  it('disables Accept when Stellar says the escrow can no longer be accepted', () => {
    mockTaskState.tasks = [v2Task({ status: 'Available', freelancer_id: null, proof_attached: false, doc_url: null })];
    liveById['t-v2'] = loadedLive('Funded', { canAccept: false });
    renderFreelancer();
    expect(screen.getByRole('button', { name: /Accept Work/i })).toBeDisabled();
  });

  it('refuses an escrow that names an arbitrator', () => {
    mockTaskState.tasks = [v2Task({ status: 'Available', freelancer_id: null, proof_attached: false, doc_url: null })];
    liveById['t-v2'] = loadedLive('Funded', { canAccept: false, arbitratorBlocked: true });
    renderFreelancer();
    expect(screen.getByRole('button', { name: /Accept Work/i })).toBeDisabled();
    expect(screen.getByText(/Testnet pilot is two-party only/i)).toBeInTheDocument();
  });

  it('shows the v2 rules with the live review window before Accept, and none on a v1 card', () => {
    mockTaskState.tasks = [
      v2Task({ status: 'Available', freelancer_id: null, proof_attached: false, doc_url: null }),
      v2Task({ id: 't-v1', title: 'v1 banner', status: 'Available', freelancer_id: null, contract_id: null, on_chain_task_id: null, proof_attached: false, doc_url: null }),
    ];
    liveById['t-v2'] = loadedLive('Funded', { canAccept: true, role: 'freelancer' }, { reviewWindowSecs: 259_200 });
    renderFreelancer();
    const rules = screen.getAllByTestId('v2-rules-summary');
    expect(rules).toHaveLength(1);
    expect(rules[0]).toHaveTextContent('Before you accept: how this escrow works');
    expect(rules[0]).toHaveTextContent(/client has 72 hours to approve/);
    expect(rules[0]).toHaveTextContent(/up to 5 submissions in total/);
    expect(rules[0]).toHaveTextContent(/no arbitrator and no automatic timeout/);
  });

  it('lets the freelancer claim after the review window ends and blocks new submissions', async () => {
    mockTaskState.tasks = [v2Task()];
    liveById['t-v2'] = loadedLive('Submitted', { canClaimReviewTimeout: true, canSubmitWork: false });
    renderFreelancer();
    expect(screen.getByRole('button', { name: /Update Proof of Work/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Claim Payment \(review window ended\)/i }));
    await waitFor(() => expect(mockTaskState.claimV2ReviewTimeout).toHaveBeenCalledWith('t-v2'));
  });

  it('shows a settled payout to claim', async () => {
    mockTaskState.tasks = [v2Task({ status: 'Settled', freelancer_payout_stroops: '60000000' })];
    liveById['t-v2'] = loadedLive('Settled', { canClaimPayout: true, claimableStroops: 60_000_000n }, { freelancerPayoutStroops: 60_000_000n });
    renderFreelancer();
    expect(screen.getByTestId('v2-live-status')).toHaveTextContent('You can claim 6 XLM');
    expect(screen.queryByRole('button', { name: /Proof of Work/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Claim Payout/i }));
    await waitFor(() => expect(mockTaskState.claimV2Payout).toHaveBeenCalledWith('t-v2'));
  });

  it('drops a Settled task with nothing left for the freelancer to claim', () => {
    mockTaskState.tasks = [
      v2Task({ id: 't-refunded', title: 'Refunded by freelancer', status: 'Settled', freelancer_payout_stroops: 0, client_payout_stroops: 100_000_000 }),
      v2Task({ id: 't-claimed', title: 'Already claimed', status: 'Settled', freelancer_payout_stroops: '0' }),
    ];
    renderFreelancer();
    expect(screen.queryByText('Refunded by freelancer')).toBeNull();
    expect(screen.queryByText('Already claimed')).toBeNull();
  });
});

// Sprint 2 D3.4 Commit 3: revisions copy, Pause & Dispute, resume, split and freelancer refund on the cards.
describe('Escrow v2 disputes and revisions on the client card', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    liveById = {};
    hookOptionsById = {};
    mockAuthState.user = { id: CLIENT_ID, email: 'client-test@example.com' };
    mockAuthState.publicKey = CLIENT_WALLET;
  });

  it('shows the submission count and pauses only after the confirmation', async () => {
    mockTaskState.tasks = [v2Task()];
    liveById['t-v2'] = loadedLive(
      'Submitted',
      { role: 'client', canApprove: true, canRaiseDispute: true, remainingDisputes: 3 },
      { proofHashHex: PROOF, revisionCount: 2 }
    );
    renderClient();
    expect(screen.getByTestId('v2-revisions-note')).toHaveTextContent('Submission 2 of 5. Need changes? Message the freelancer');

    fireEvent.click(screen.getByRole('button', { name: /Pause & Dispute/i }));
    const dialog = screen.getByRole('dialog', { name: 'Pause & Dispute' });
    expect(dialog).toHaveTextContent('You have 3 left, so 2 after this one.');
    // The v1 app-level modal is not used for v2.
    expect(screen.queryByRole('dialog', { name: 'Raise Escrow Dispute' })).toBeNull();
    expect(mockTaskState.raiseDispute).not.toHaveBeenCalled();

    const confirm = screen.getByRole('button', { name: 'Pause escrow on Stellar' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Reason for pausing/), { target: { value: 'Logo colours do not match the brief' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause escrow on Stellar' }));
    await waitFor(() =>
      expect(mockTaskState.raiseDispute).toHaveBeenCalledWith('t-v2', 'Logo colours do not match the brief')
    );
  });

  it('lets the client resume, see the live split offer and accept it after a second click', async () => {
    mockTaskState.tasks = [v2Task({ status: 'Disputed', dispute_reason: 'Wrong format' })];
    liveById['t-v2'] = loadedLive(
      'Disputed',
      { canResolveDispute: true, canProposeSettlement: true, canAcceptSettlement: true, countdown: null },
      {
        disputedBy: CLIENT_WALLET,
        proposalProposer: FREELANCER_WALLET,
        proposalClientStroops: 40_000_000n,
        proposalFreelancerStroops: 60_000_000n,
        proposalNonce: 2,
      }
    );
    renderClient();
    const panel = screen.getByTestId('v2-dispute-panel');
    expect(panel).toHaveTextContent('You paused this escrow.');
    expect(panel).toHaveTextContent('There is no automatic timeout.');
    expect(screen.getByTestId('v2-split-offer')).toHaveTextContent(
      'Split offer on Stellar (from the freelancer): client gets 4 XLM, freelancer gets 6 XLM.'
    );
    // v1 copy does not apply to an on-chain pause.
    expect(screen.queryByText(/Release stays paused until the client who raised the dispute resolves it/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Resolve Dispute/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Accept this split…' }));
    expect(mockTaskState.acceptV2Settlement).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Yes, accept this split/ }));
    await waitFor(() =>
      expect(mockTaskState.acceptV2Settlement).toHaveBeenCalledWith('t-v2', liveById['t-v2'].onChainTask)
    );

    fireEvent.click(screen.getByRole('button', { name: /Resume escrow/ }));
    await waitFor(() => expect(mockTaskState.resolveDispute).toHaveBeenCalledWith('t-v2'));
  });

  it('sends a split that adds up to the escrow and keeps the form after a failure', async () => {
    mockTaskState.tasks = [v2Task({ status: 'Disputed' })];
    liveById['t-v2'] = loadedLive('Disputed', { canProposeSettlement: true }, { disputedBy: FREELANCER_WALLET });
    mockTaskState.proposeV2Settlement.mockRejectedValueOnce(new Error('Wallet rejected the request. Nothing was sent.'));
    renderClient();
    expect(screen.getByTestId('v2-dispute-panel')).toHaveTextContent('The freelancer paused this escrow.');

    fireEvent.click(screen.getByRole('button', { name: 'Offer a split…' }));
    const input = screen.getByLabelText(/Freelancer gets \(XLM\), out of 10 XLM/);
    fireEvent.change(input, { target: { value: '11' } });
    expect(screen.getByText('The freelancer can get at most 10 XLM.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send split offer' })).toBeDisabled();

    fireEvent.change(input, { target: { value: '2.5' } });
    expect(screen.getByText(/Client gets 7\.5 XLM\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send split offer' }));
    await waitFor(() =>
      expect(mockTaskState.proposeV2Settlement).toHaveBeenCalledWith('t-v2', { clientAmount: '7.5', freelancerAmount: '2.5' })
    );
    // The wallet refused, so the form and the typed amount are still there.
    await waitFor(() => expect(screen.getByLabelText(/Freelancer gets \(XLM\)/)).toHaveValue('2.5'));
  });

  it('shows the dispute controls when Stellar says paused even if the database row is behind', async () => {
    // The pause confirmed on Stellar but the database write failed, so the row still says Under Review.
    mockTaskState.tasks = [v2Task({ status: 'Under Review' })];
    liveById['t-v2'] = loadedLive(
      'Disputed',
      { role: 'client', canResolveDispute: true, canProposeSettlement: true },
      { disputedBy: CLIENT_WALLET }
    );
    renderClient();
    expect(screen.getByTestId('v2-dispute-panel')).toHaveTextContent('You paused this escrow.');
    fireEvent.click(screen.getByRole('button', { name: /Resume escrow/ }));
    await waitFor(() => expect(mockTaskState.resolveDispute).toHaveBeenCalledWith('t-v2'));
  });
});

describe('Escrow v2 disputes, refunds and revisions on the freelancer card', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    liveById = {};
    hookOptionsById = {};
    mockAuthState.user = { id: FREELANCER_ID, email: 'freelancer-test@example.com' };
    mockAuthState.publicKey = FREELANCER_WALLET;
  });

  it('shows submissions left and refunds the client only after confirming', async () => {
    mockTaskState.tasks = [v2Task()];
    liveById['t-v2'] = loadedLive(
      'Submitted',
      { role: 'freelancer', canSubmitWork: true, canRefundByFreelancer: true, canRaiseDispute: true, remainingDisputes: 1 },
      { revisionCount: 2 }
    );
    renderFreelancer();
    expect(screen.getByTestId('v2-revisions-note')).toHaveTextContent(
      "Submission 2 of 5 sent. You can send 3 more if the client asks for changes; each one restarts their 72-hour review."
    );

    fireEvent.click(screen.getByRole('button', { name: 'Refund the client…' }));
    expect(mockTaskState.refundV2ByFreelancer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, refund the client' }));
    await waitFor(() => expect(mockTaskState.refundV2ByFreelancer).toHaveBeenCalledWith('t-v2'));
  });

  it('opens the same Pause & Dispute confirmation for the freelancer', async () => {
    mockTaskState.tasks = [v2Task()];
    liveById['t-v2'] = loadedLive('Submitted', { canRaiseDispute: true, remainingDisputes: 1 }, { revisionCount: 1 });
    renderFreelancer();
    fireEvent.click(screen.getByRole('button', { name: /Pause & Dispute/i }));
    const dialog = screen.getByRole('dialog', { name: 'Pause & Dispute' });
    expect(dialog).toHaveTextContent('You have 1 left, so 0 after this one.');
    expect(dialog).toHaveTextContent(/Waiting on the client\?/);
    fireEvent.change(screen.getByLabelText(/Reason for pausing/), { target: { value: 'Client asked for work outside the brief' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause escrow on Stellar' }));
    await waitFor(() =>
      expect(mockTaskState.raiseDispute).toHaveBeenCalledWith('t-v2', 'Client asked for work outside the brief')
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Pause & Dispute' })).toBeNull());
  });

  it('shows the paused panel with refund and no proof form while disputed', () => {
    mockTaskState.tasks = [v2Task({ status: 'Disputed', dispute_reason: 'Scope' })];
    liveById['t-v2'] = loadedLive('Disputed', { canRefundByFreelancer: true, canProposeSettlement: true }, { disputedBy: CLIENT_WALLET });
    renderFreelancer();
    expect(screen.getByTestId('v2-dispute-panel')).toHaveTextContent('The client paused this escrow.');
    expect(screen.getByText('New submissions are blocked while the escrow is paused on Stellar.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refund the client…' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Resume escrow/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Proof of Work/ })).toBeNull();
  });

  it('follows Stellar, not a stale Disputed row, once the escrow is resumed on-chain', () => {
    // The client resumed on Stellar but the database still says Disputed.
    mockTaskState.tasks = [v2Task({ status: 'Disputed', dispute_reason: 'Scope' })];
    liveById['t-v2'] = loadedLive(
      'Submitted',
      { role: 'freelancer', canSubmitWork: true, canRaiseDispute: true, remainingDisputes: 3 },
      { revisionCount: 1 }
    );
    renderFreelancer();
    expect(screen.queryByTestId('v2-dispute-panel')).toBeNull();
    expect(screen.queryByText('New submissions are blocked while the escrow is paused on Stellar.')).toBeNull();
    expect(screen.getByRole('button', { name: /Pause & Dispute/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Proof of Work/ })).toBeEnabled();
  });
});
