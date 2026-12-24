import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import * as StellarSdk from '@stellar/stellar-sdk';
import {
  V1_ESCROW_CONTRACT_ID,
  V2_ESCROW_CONTRACT_ID,
  SUPPORTED_ESCROW_CONTRACT_IDS,
  resolveTaskContractId,
  resolveTaskContractVersion,
  formatStellarError,
} from '../lib/stellar.js';
import {
  V2_ERROR_MAP,
  V2_LIMITS,
  parseV2ContractError,
  mapV2StatusToAppStatus,
  hexToBytes32,
  hashPayloadToBytes32,
  buildV2Deadlines,
  deriveV2ActionState,
  findFundedV2EscrowId,
  submitV2ApproveTask,
  submitV2ProposeSettlement,
} from '../lib/escrowV2.js';
import {
  V2_TEAM_TEST_WALLETS,
  V2_UI_QA_WALLETS,
  D2_WALLET_PAYMENT_WALLETS,
  isTeamWallet,
  labelLedgerRecord,
  findTaskForEscrow,
  describeDispute,
} from '../lib/ledgerIntegrity.js';
import { STATUS_RANK, mergeTaskRecords } from '../lib/taskLifecycle.js';

const CLIENT = StellarSdk.Keypair.random().publicKey();
const FREELANCER = StellarSdk.Keypair.random().publicKey();
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

describe('Sprint 2 D3.1 — Escrow v2 pure-ESM adapter and dual-contract foundations', () => {
  it('maps all 32 EscrowError codes and surfaces them through formatStellarError', () => {
    expect(Object.keys(V2_ERROR_MAP)).toHaveLength(32);
    for (let code = 1; code <= 32; code++) {
      const parsed = parseV2ContractError(`HostError: Error(Contract, #${code})`);
      expect(parsed).not.toBeNull();
      expect(parsed.code).toBe(code);
      expect(parsed.message.length).toBeGreaterThan(10);
    }
    expect(parseV2ContractError('HostError: Error(Contract, #999)')).toBeNull();
    expect(formatStellarError(new Error('Soroban simulation failed: HostError: Error(Contract, #20)')))
      .toMatch(/frozen on-chain/i);
    expect(formatStellarError(new Error('HostError: Error(Contract, #24)')))
      .toMatch(/Deliverables changed on-chain/i);
  });

  it('hashes deliverables deterministically via Web Crypto SHA-256 and rejects zero hashes', async () => {
    const h1 = await hashPayloadToBytes32({ github: 'https://github.com/a/b/pull/1', notes: 'ready' });
    const h2 = await hashPayloadToBytes32({ notes: 'ready', github: 'https://github.com/a/b/pull/1' });
    expect(h1.hex).toBe(h2.hex);
    expect(h1.hex).toMatch(/^[0-9a-f]{64}$/);
    expect(h1.bytes).toBeInstanceOf(Uint8Array);
    expect(h1.bytes).toHaveLength(32);
    expect(() => hexToBytes32('0'.repeat(64))).toThrow(/cannot be empty/i);
    await expect(hashPayloadToBytes32('   ')).rejects.toThrow(/cannot be empty/i);
  });

  it('enforces clock-skew-safe v2 deadline bounds and maps all 7 statuses cleanly', () => {
    const now = 1_800_000_000;
    const d = buildV2Deadlines({ acceptWindowSecs: 60, deliveryWindowSecs: 60, reviewWindowSecs: 60, nowSecs: now });
    expect(d.acceptDeadline).toBe(now + V2_LIMITS.MIN_ACCEPT_WINDOW_SECS + V2_LIMITS.CLOCK_SKEW_BUFFER_SECS);
    expect(d.deliveryDeadline).toBe(d.acceptDeadline + V2_LIMITS.MIN_DELIVERY_WINDOW_SECS + V2_LIMITS.CLOCK_SKEW_BUFFER_SECS);
    expect(d.reviewWindowSecs).toBe(V2_LIMITS.MIN_REVIEW_WINDOW_SECS);

    expect(mapV2StatusToAppStatus('Funded')).toBe('Available');
    expect(mapV2StatusToAppStatus('Accepted')).toBe('In Progress');
    expect(mapV2StatusToAppStatus('Submitted')).toBe('Under Review');
    expect(mapV2StatusToAppStatus('Disputed')).toBe('Disputed');
    expect(mapV2StatusToAppStatus('Released')).toBe('Completed');
    expect(mapV2StatusToAppStatus('Refunded')).toBe('Refunded');
    expect(mapV2StatusToAppStatus('Settled')).toBe('Settled');
  });

  it('derives exact button eligibility across Funded, Accepted, Submitted, Disputed, and Settled', () => {
    const base = {
      id: 10,
      client: CLIENT,
      freelancer: FREELANCER,
      arbitrator: null,
      amountStroops: 50_000_000n,
      acceptDeadline: 2000,
      deliveryDeadline: 4000,
      reviewDeadline: null,
      revisionCount: 0,
      disputedBy: null,
      clientDisputeCount: 0,
      freelancerDisputeCount: 0,
      proposalNonce: 0,
      proposalProposer: null,
      proposalClientStroops: null,
      proposalFreelancerStroops: null,
      clientPayoutStroops: 0n,
      freelancerPayoutStroops: 0n,
    };

    const fundedClient = deriveV2ActionState({ ...base, statusName: 'Funded' }, CLIENT, 1500);
    expect(fundedClient.canCancel).toBe(true);
    expect(fundedClient.canAccept).toBe(false);

    const fundedFl = deriveV2ActionState({ ...base, statusName: 'Funded' }, FREELANCER, 1500);
    expect(fundedFl.canAccept).toBe(true);
    expect(fundedFl.canCancel).toBe(false);

    const overdueClient = deriveV2ActionState({ ...base, statusName: 'Accepted' }, CLIENT, 4001);
    expect(overdueClient.canClaimDeliveryTimeout).toBe(true);
    expect(overdueClient.canRaiseDispute).toBe(false);

    const reviewExpiredFl = deriveV2ActionState(
      { ...base, statusName: 'Submitted', reviewDeadline: 5000, revisionCount: 1 },
      FREELANCER,
      5001
    );
    expect(reviewExpiredFl.canClaimReviewTimeout).toBe(true);
    expect(reviewExpiredFl.canSubmitWork).toBe(false);

    const disputedTask = {
      ...base,
      statusName: 'Disputed',
      disputedBy: CLIENT,
      proposalNonce: 1,
      proposalProposer: CLIENT,
      proposalClientStroops: 20_000_000n,
      proposalFreelancerStroops: 30_000_000n,
    };
    const disputedClient = deriveV2ActionState(disputedTask, CLIENT, 3000);
    expect(disputedClient.canResolveDispute).toBe(true);
    expect(disputedClient.canApprove).toBe(false);
    expect(disputedClient.canAcceptSettlement).toBe(false);

    const disputedFl = deriveV2ActionState(disputedTask, FREELANCER, 3000);
    expect(disputedFl.canResolveDispute).toBe(false);
    expect(disputedFl.canAcceptSettlement).toBe(true);
    expect(disputedFl.canRefundByFreelancer).toBe(true);

    const settledTask = {
      ...base,
      statusName: 'Settled',
      clientPayoutStroops: 20_000_000n,
      freelancerPayoutStroops: 30_000_000n,
    };
    expect(deriveV2ActionState(settledTask, CLIENT, 3000).canClaimPayout).toBe(true);
    expect(deriveV2ActionState(settledTask, FREELANCER, 3000).claimableStroops).toBe(30_000_000n);
  });

  it('supports dual-contract resolution, excludes all 4 v2 team wallets, and prevents v1/v2 ID collisions', () => {
    expect(SUPPORTED_ESCROW_CONTRACT_IDS.has(V1_ESCROW_CONTRACT_ID)).toBe(true);
    expect(SUPPORTED_ESCROW_CONTRACT_IDS.has(V2_ESCROW_CONTRACT_ID)).toBe(true);
    expect(resolveTaskContractVersion({ contract_id: null })).toBe('v1');
    expect(resolveTaskContractId({ contract_id: null })).toBe(V1_ESCROW_CONTRACT_ID);
    expect(resolveTaskContractVersion({ contract_id: V2_ESCROW_CONTRACT_ID })).toBe('v2');

    expect(V2_TEAM_TEST_WALLETS).toHaveLength(4);
    // PR #15 smoke-test QA wallets are team wallets too.
    expect(V2_UI_QA_WALLETS).toHaveLength(2);
    // The founder's xBull and Albedo accounts for the D2 wallet payments, too.
    expect(D2_WALLET_PAYMENT_WALLETS).toHaveLength(2);
    // The indexing script keeps its own copy of the list; a wallet missing there would count as a user.
    const indexScript = fs.readFileSync('scripts/index_escrows.mjs', 'utf8');
    for (const wallet of [...V2_TEAM_TEST_WALLETS, ...V2_UI_QA_WALLETS, ...D2_WALLET_PAYMENT_WALLETS]) {
      expect(StellarSdk.StrKey.isValidEd25519PublicKey(wallet)).toBe(true);
      expect(indexScript).toContain(`${wallet}:`);
      expect(isTeamWallet(wallet)).toBe(true);
      const row = labelLedgerRecord({ txHash: HASH_A, clientWallet: wallet, freelancerWallet: FREELANCER });
      expect(row.countsAsOutsideUser).toBe(false);
    }

    const v1Task1 = { id: 'v1-1', contract_id: V1_ESCROW_CONTRACT_ID, on_chain_task_id: 1, title: 'Legacy v1' };
    const v2Task1 = { id: 'v2-1', contract_id: V2_ESCROW_CONTRACT_ID, on_chain_task_id: 1, title: 'New v2' };
    expect(findTaskForEscrow({ contractId: V1_ESCROW_CONTRACT_ID, onChainTaskId: 1 }, [v1Task1, v2Task1])?.id).toBe('v1-1');
    expect(findTaskForEscrow({ contractId: V2_ESCROW_CONTRACT_ID, onChainTaskId: 1 }, [v1Task1, v2Task1])?.id).toBe('v2-1');

    const v2Dispute = describeDispute({
      contract_id: V2_ESCROW_CONTRACT_ID,
      status: 'Disputed',
      disputed_at: '2026-12-21T03:00:00Z',
      disputed_by: FREELANCER,
      freelancer_wallet: FREELANCER,
      dispute_reason: 'Scope changed',
    });
    expect(v2Dispute).toMatch(/by freelancer/);
    expect(v2Dispute).toMatch(/frozen on-chain on Soroban v2/);
  });

  it('keeps Refunded and Settled terminal in taskLifecycle and builds expected_proof_hash + split ScVals', async () => {
    expect(STATUS_RANK.Refunded).toBe(3);
    expect(STATUS_RANK.Settled).toBe(3);
    expect(mergeTaskRecords({ status: 'Refunded' }, { status: 'In Progress' }).status).toBe('Refunded');
    expect(mergeTaskRecords({ status: 'Settled' }, { status: 'Disputed', disputed_at: '2026-12-21T01:00:00Z' }).status).toBe('Settled');

    const captured = [];
    const mockExecute = vi.fn(async (arg) => {
      captured.push(arg);
      return { success: true, hash: HASH_B, isDemo: false };
    });

    await submitV2ApproveTask(
      { clientAddress: CLIENT, taskId: 8, expectedProofHash: HASH_A },
      { execute: mockExecute, readTask: async () => ({ statusName: 'Submitted', proofHashHex: HASH_A }) }
    );
    expect(captured[0].operation.body().invokeHostFunctionOp().hostFunction().invokeContract().functionName().toString())
      .toBe('approve_task');

    await submitV2ProposeSettlement(
      { proposerAddress: CLIENT, taskId: 9, clientAmount: '0.4', freelancerAmount: '0.6' },
      { execute: mockExecute }
    );
    expect(captured[1].operation.body().invokeHostFunctionOp().hostFunction().invokeContract().functionName().toString())
      .toBe('propose_settlement');

    const found = await findFundedV2EscrowId(
      { clientWallet: CLIENT, freelancerWallet: FREELANCER, amount: '0.1', tokenAddress: 'CTOK' },
      {
        readCounter: async () => 9,
        readTask: async (id) => (id === 9 ? {
          client: CLIENT,
          freelancer: FREELANCER,
          amountStroops: 1_000_000n,
          token: 'CTOK',
          statusName: 'Funded',
        } : null),
      }
    );
    expect(found).toBe(9);
  });
});
