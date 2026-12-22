import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import * as StellarSdk from '@stellar/stellar-sdk';
import {
  V1_ESCROW_CONTRACT_ID,
  V2_ESCROW_CONTRACT_ID,
  SUPPORTED_ESCROW_CONTRACT_IDS,
  resolveTaskContractId,
  resolveTaskContractVersion,
} from '../lib/stellar.js';
import {
  V2_ERROR_MAP,
  V2_RECOVERY_SCAN_LIMIT,
  APPROVE_PROOF_REQUIRED_MESSAGE,
  APPROVE_LIVE_READ_FAILED_MESSAGE,
  deriveV2ActionState,
  checkV2TaskBinding,
  findFundedV2EscrowId,
  submitV2ApproveTask,
} from '../lib/escrowV2.js';
import useEscrowV2State from '../hooks/useEscrowV2State.js';

const CLIENT = StellarSdk.Keypair.random().publicKey();
const FREELANCER = StellarSdk.Keypair.random().publicKey();
const OTHER = StellarSdk.Keypair.random().publicKey();
const ARBITRATOR = StellarSdk.Keypair.random().publicKey();
const UNKNOWN_CONTRACT = 'CA3KPJIZIW5NOU52NX46WBG4EXGKISB3U4YXQSV37M65HZAY27U35DDM';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const repoRoot = path.resolve(import.meta.dirname, '../..');

const onChain = (overrides = {}) => ({
  id: 7,
  client: CLIENT,
  freelancer: FREELANCER,
  arbitrator: null,
  token: 'CTOK',
  amountStroops: 1_000_000n,
  statusName: 'Funded',
  acceptDeadline: 2000,
  deliveryDeadline: 5000,
  reviewDeadline: null,
  proofHashHex: null,
  revisionCount: 0,
  clientDisputeCount: 0,
  freelancerDisputeCount: 0,
  clientPayoutStroops: 0n,
  freelancerPayoutStroops: 0n,
  ...overrides,
});

const dbRow = (overrides = {}) => ({
  id: 't-1',
  contract_id: V2_ESCROW_CONTRACT_ID,
  on_chain_task_id: 7,
  amount: '0.1',
  client_wallet: CLIENT,
  freelancer_wallet: FREELANCER,
  ...overrides,
});

const fnName = (op) => op.body().invokeHostFunctionOp().hostFunction().invokeContract().functionName().toString();

describe('Sprint 2 D3.3 — Escrow v2 security hardening', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  describe('1. contract allowlist (fail closed)', () => {
    it('trusts exactly v1 and v2 on Testnet and maps everything else to unsupported', () => {
      expect([...SUPPORTED_ESCROW_CONTRACT_IDS].sort()).toEqual([V1_ESCROW_CONTRACT_ID, V2_ESCROW_CONTRACT_ID].sort());

      expect(resolveTaskContractId({ contract_id: null })).toBe(V1_ESCROW_CONTRACT_ID);
      expect(resolveTaskContractId({ contract_id: '   ' })).toBe(V1_ESCROW_CONTRACT_ID);
      expect(resolveTaskContractId({})).toBe(V1_ESCROW_CONTRACT_ID);
      expect(resolveTaskContractVersion({ contract_id: null })).toBe('v1');

      expect(resolveTaskContractId({ contract_id: V1_ESCROW_CONTRACT_ID })).toBe(V1_ESCROW_CONTRACT_ID);
      expect(resolveTaskContractId({ contract_id: ` ${V2_ESCROW_CONTRACT_ID} ` })).toBe(V2_ESCROW_CONTRACT_ID);
      expect(resolveTaskContractVersion({ contract_id: V2_ESCROW_CONTRACT_ID })).toBe('v2');

      for (const bad of [UNKNOWN_CONTRACT, 'garbage', V2_ESCROW_CONTRACT_ID.toLowerCase()]) {
        expect(resolveTaskContractId({ contract_id: bad })).toBeNull();
        expect(resolveTaskContractVersion({ contract_id: bad })).toBe('unsupported');
      }
    });

    it('does not trust a custom env contract on Testnet, only on a local STANDALONE network', async () => {
      vi.resetModules();
      vi.stubEnv('VITE_STELLAR_NETWORK', 'TESTNET');
      vi.stubEnv('VITE_GIGPAY_ESCROW_CONTRACT_ID', UNKNOWN_CONTRACT);
      const testnet = await import('../lib/stellar.js');
      expect(testnet.SUPPORTED_ESCROW_CONTRACT_IDS.has(UNKNOWN_CONTRACT)).toBe(false);
      expect(testnet.resolveTaskContractVersion({ contract_id: UNKNOWN_CONTRACT })).toBe('unsupported');

      vi.resetModules();
      vi.stubEnv('VITE_STELLAR_NETWORK', 'STANDALONE');
      vi.stubEnv('VITE_GIGPAY_ESCROW_CONTRACT_ID', UNKNOWN_CONTRACT);
      const local = await import('../lib/stellar.js');
      expect(local.SUPPORTED_ESCROW_CONTRACT_IDS.has(UNKNOWN_CONTRACT)).toBe(true);
      expect(local.resolveTaskContractVersion({ contract_id: UNKNOWN_CONTRACT })).toBe('v2');
    });
  });

  describe('2. no arbitrator during the pilot', () => {
    it('never lets a freelancer accept an escrow that names an arbitrator', () => {
      const plain = deriveV2ActionState(onChain(), FREELANCER, 1500);
      expect(plain.canAccept).toBe(true);
      expect(plain.arbitratorBlocked).toBe(false);

      const withArb = deriveV2ActionState(onChain({ arbitrator: ARBITRATOR }), FREELANCER, 1500);
      expect(withArb.canAccept).toBe(false);
      expect(withArb.arbitratorBlocked).toBe(true);

      expect(deriveV2ActionState(null, FREELANCER, 1500).arbitratorBlocked).toBe(false);
    });
  });

  describe('3. DB row vs live on-chain task', () => {
    it('returns null only when amount, client and freelancer all match', () => {
      expect(checkV2TaskBinding(dbRow(), onChain())).toBeNull();
      expect(checkV2TaskBinding(dbRow({ amount: 0.1 }), onChain())).toBeNull();
    });

    it('names the first mismatched field and fails closed on missing values', () => {
      expect(checkV2TaskBinding(dbRow({ amount: '100' }), onChain())).toMatch(/amount/);
      expect(checkV2TaskBinding(dbRow({ amount: 'abc' }), onChain())).toMatch(/amount/);
      expect(checkV2TaskBinding(dbRow({ client_wallet: OTHER }), onChain())).toMatch(/client wallet/);
      expect(checkV2TaskBinding(dbRow({ client_wallet: null }), onChain())).toMatch(/client wallet/);
      expect(checkV2TaskBinding(dbRow({ freelancer_wallet: OTHER }), onChain())).toMatch(/freelancer wallet/);
      // Funded v2 Available rows: freelancer is fixed at fund time, so a null DB wallet is a mismatch.
      expect(checkV2TaskBinding(dbRow({ freelancer_wallet: null }), onChain({ statusName: 'Funded' }))).toMatch(/freelancer wallet/);
      expect(checkV2TaskBinding(null, onChain())).toBeTruthy();
      expect(checkV2TaskBinding(dbRow(), null)).toBeTruthy();
    });
  });

  describe('3b. useEscrowV2State fail-closed flags', () => {
    const Harness = ({ task, readTask }) => {
      const s = useEscrowV2State(task, CLIENT, { pollIntervalMs: 0, readTask, nowSecs: 1500 });
      return (
        <div>
          <span data-testid="disabled">{String(s.actionsDisabled)}</span>
          <span data-testid="unsupported">{String(s.isUnsupportedContract)}</span>
          <span data-testid="mismatch">{s.mismatchError || ''}</span>
          <span data-testid="can-cancel">{String(Boolean(s.actions?.canCancel))}</span>
        </div>
      );
    };

    it('disables actions for an unsupported contract without any RPC read', () => {
      const readTask = vi.fn();
      render(<Harness task={dbRow({ contract_id: UNKNOWN_CONTRACT })} readTask={readTask} />);
      expect(screen.getByTestId('unsupported').textContent).toBe('true');
      expect(screen.getByTestId('disabled').textContent).toBe('true');
      expect(screen.getByTestId('mismatch').textContent).toMatch(/does not support/);
      expect(readTask).not.toHaveBeenCalled();
    });

    it('disables actions and exposes mismatchError when the live task differs from the DB row', async () => {
      const readTask = vi.fn().mockResolvedValue(onChain({ amountStroops: 5_000_000n }));
      render(<Harness task={dbRow()} readTask={readTask} />);
      await waitFor(() => expect(screen.getByTestId('mismatch').textContent).toMatch(/amount/));
      expect(screen.getByTestId('disabled').textContent).toBe('true');
      expect(screen.getByTestId('can-cancel').textContent).toBe('false');
    });

    it('enables actions when the live task matches the DB row', async () => {
      const readTask = vi.fn().mockResolvedValue(onChain());
      render(<Harness task={dbRow()} readTask={readTask} />);
      await waitFor(() => expect(screen.getByTestId('disabled').textContent).toBe('false'));
      expect(screen.getByTestId('mismatch').textContent).toBe('');
      expect(screen.getByTestId('can-cancel').textContent).toBe('true');
    });
  });

  describe('4. approve requires the reviewed proof hash', () => {
    const run = (args, readTask) => {
      const execute = vi.fn(async () => ({ success: true, hash: HASH_B, isDemo: false }));
      const promise = submitV2ApproveTask({ clientAddress: CLIENT, taskId: 7, ...args }, { execute, readTask });
      return { promise, execute };
    };

    it('throws without signing when a Submitted task is approved without expectedProofHash', async () => {
      const { promise, execute } = run({}, async () => onChain({ statusName: 'Submitted', proofHashHex: HASH_A }));
      await expect(promise).rejects.toThrow(APPROVE_PROOF_REQUIRED_MESSAGE);
      expect(execute).not.toHaveBeenCalled();
    });

    it('throws ProofHashMismatch when a newer revision landed on-chain', async () => {
      const { promise, execute } = run(
        { expectedProofHash: HASH_A },
        async () => onChain({ statusName: 'Submitted', proofHashHex: HASH_B })
      );
      await expect(promise).rejects.toThrow(V2_ERROR_MAP[24].message);
      expect(execute).not.toHaveBeenCalled();
    });

    it('fails closed when the live read errors or finds nothing', async () => {
      const failing = run({ expectedProofHash: HASH_A }, async () => { throw new Error('TIMEOUT'); });
      await expect(failing.promise).rejects.toThrow(APPROVE_LIVE_READ_FAILED_MESSAGE);
      expect(failing.execute).not.toHaveBeenCalled();

      const missing = run({ expectedProofHash: HASH_A }, async () => null);
      await expect(missing.promise).rejects.toThrow(APPROVE_LIVE_READ_FAILED_MESSAGE);
      expect(missing.execute).not.toHaveBeenCalled();
    });

    it('rejects a malformed expectedProofHash before reading', async () => {
      const readTask = vi.fn();
      const { promise, execute } = run({ expectedProofHash: 'xyz' }, readTask);
      await expect(promise).rejects.toThrow(/64-character hex/);
      expect(readTask).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    });

    it('signs approve_task when the hash matches, and allows Accepted tasks with no proof yet', async () => {
      const matched = run(
        { expectedProofHash: HASH_A.toUpperCase() },
        async () => onChain({ statusName: 'Submitted', proofHashHex: HASH_A })
      );
      await matched.promise;
      expect(fnName(matched.execute.mock.calls[0][0].operation)).toBe('approve_task');

      const accepted = run({}, async () => onChain({ statusName: 'Accepted' }));
      await accepted.promise;
      expect(accepted.execute).toHaveBeenCalledTimes(1);
    });
  });

  describe('6. Confirming recovery scan', () => {
    const scan = (counter, matchIds) => {
      const reads = [];
      const readTask = vi.fn(async (id) => {
        reads.push(id);
        return matchIds.includes(id)
          ? onChain({ id, statusName: 'Funded' })
          : onChain({ id, client: OTHER, statusName: 'Funded' });
      });
      return {
        reads,
        result: findFundedV2EscrowId(
          { clientWallet: CLIENT, freelancerWallet: FREELANCER, amount: '0.1', tokenAddress: 'CTOK' },
          { readCounter: async () => counter, readTask }
        ),
      };
    };

    it('scans the last 100 escrows (was 20) in batches', async () => {
      expect(V2_RECOVERY_SCAN_LIMIT).toBe(100);
      const inWindow = scan(150, [60]);
      expect(await inWindow.result).toBe(60);
      expect(inWindow.reads).toHaveLength(100);
      expect(Math.min(...inWindow.reads)).toBe(51);

      const outside = scan(150, [40]);
      expect(await outside.result).toBeNull();
    });

    it('returns null when more than one escrow matches', async () => {
      const dup = scan(30, [29, 12]);
      expect(await dup.result).toBeNull();
    });
  });

  describe('5. migration, wording and docs', () => {
    const sql = fs.readFileSync(
      path.join(repoRoot, 'supabase/migrations/20261222000000_escrow_v2_security_hardening.sql'),
      'utf8'
    );

    it('adds the allowlist constraint, arbitrator insert guard and terminal-state rules', () => {
      expect(sql).toContain('tasks_contract_id_supported');
      expect(sql).toContain(`'${V1_ESCROW_CONTRACT_ID}'`);
      expect(sql).toContain(`'${V2_ESCROW_CONTRACT_ID}'`);
      expect(sql).toContain('not valid');
      expect(sql).toContain('tasks_payout_stroops_nonnegative');

      expect(sql).toContain('create or replace function public.enforce_task_v2_insert_hardening()');
      expect(sql).toContain('before insert on public.tasks');
      expect(sql).toMatch(/new\.arbitrator_wallet is not null/);

      expect(sql).toContain('create or replace function public.enforce_task_v2_update_hardening()');
      expect(sql).toContain('before update on public.tasks');
      expect(sql).toContain(`old.contract_id is distinct from '${V2_ESCROW_CONTRACT_ID}'`);
      expect(sql).toContain("old.status is distinct from 'Refunded'");
      expect(sql).toContain("old.status is distinct from 'Settled'");
      expect(sql).toMatch(/refund_tx_hash !~ '\^\[0-9a-f\]\{64\}\$'/);
      expect(sql).toMatch(/settlement_tx_hash !~ '\^\[0-9a-f\]\{64\}\$'/);
      expect(sql).toContain('round(new.amount * 10000000)::bigint');
      expect(sql).toContain('new.client_payout_stroops + new.freelancer_payout_stroops <> expected_stroops');
      expect(sql).toContain("set search_path = ''");
      // Additive: D3.1 trigger functions are not replaced.
      expect(sql).not.toContain('function public.enforce_task_update()');
      expect(sql).not.toContain('function public.enforce_task_insert()');
    });

    it('does not describe the adapter as Mainnet-ready', () => {
      const adapter = fs.readFileSync(path.join(repoRoot, 'src/lib/escrowV2.js'), 'utf8');
      expect(adapter).not.toMatch(/Mainnet is a pure config flip/i);
      expect(adapter).toContain('GigPay runs on Stellar Testnet only');
    });

    it('documents the no-arbitrator dispute freeze', () => {
      const doc = fs.readFileSync(path.join(repoRoot, 'docs/DISPUTE_RESOLUTION.md'), 'utf8');
      expect(doc).toContain('There is no timeout on a dispute');
      expect(doc).toContain(V2_ESCROW_CONTRACT_ID);
      for (const exit of ['resolve_dispute', 'refund_by_freelancer', 'accept_settlement']) {
        expect(doc).toContain(exit);
      }
    });
  });
});
