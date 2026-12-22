import { describe, it, expect, vi, afterEach } from 'vitest';
import * as StellarSdk from '@stellar/stellar-sdk';
import {
  DEFAULT_TESTNET_CONTRACT_ID,
  GIGPAY_ESCROW_CONTRACT_ID,
  V1_ESCROW_CONTRACT_ID,
  V2_ESCROW_CONTRACT_ID,
  V1_FLOW_CONTRACT_ID,
  DEMO_FREELANCER_KEY,
  DEMO_PUBLIC_KEY,
  getOnChainTask,
  resolveTaskContractId,
} from '../lib/stellar';
import { submitV2FundTask, submitV2AcceptTask, submitV2CancelTask } from '../lib/escrowV2';
import { isV2ContractId, isTaskContractInScope } from '../lib/v2TaskRouting';

// Sprint 2 D3.4 Commit 5: new Testnet escrows are funded on Escrow v2; legacy v1 tasks keep working on v1.

const CLIENT = 'GAXX2PXI2HLKSOULUQGADC5II24UW3IRKSL65UWROLIWIBQSHMZVBAYG';
const FREELANCER = 'GAPQPUY2J6W4VL5G2F4OL7NF2WO3UPAE4TKZOYPW5FQDB22XRIZUUQBI';

const invokedContract = (tx) =>
  StellarSdk.Address.fromScAddress(tx.operations[0].func.invokeContract().contractAddress()).toString();

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('default contract after the v2 cutover', () => {
  it('funds new Testnet escrows on Escrow v2', () => {
    expect(DEFAULT_TESTNET_CONTRACT_ID).toBe(V2_ESCROW_CONTRACT_ID);
    expect(GIGPAY_ESCROW_CONTRACT_ID).toBe(V2_ESCROW_CONTRACT_ID);
    expect(isV2ContractId(GIGPAY_ESCROW_CONTRACT_ID)).toBe(true);
  });

  it('keeps legacy v1 rows on v1, visible and routed to the v1 entry points', () => {
    expect(V1_FLOW_CONTRACT_ID).toBe(V1_ESCROW_CONTRACT_ID);
    expect(resolveTaskContractId({ contract_id: null })).toBe(V1_ESCROW_CONTRACT_ID);
    expect(isTaskContractInScope({ contract_id: null })).toBe(true);
    expect(isTaskContractInScope({ contract_id: V1_ESCROW_CONTRACT_ID })).toBe(true);
  });

  it('reads a legacy escrow with get_task on the v1 contract, never on v2', async () => {
    let sent = null;
    const server = {
      simulateTransaction: async (tx) => {
        sent = tx;
        return { error: 'HostError: Error(Contract, #3)', events: [] };
      },
    };
    await getOnChainTask(4, { server }).catch(() => null);
    expect(sent).not.toBeNull();
    expect(invokedContract(sent)).toBe(V1_ESCROW_CONTRACT_ID);
  });
});

describe('submitV2FundTask in offline demo and on a real escrow', () => {
  it('needs no network and uses the demo freelancer when the demo payout is left blank', async () => {
    const checkPayout = vi.fn();
    const checkBalance = vi.fn();
    const execute = vi.fn(async () => ({ success: true, hash: 'demo-fund', returnValue: null, isDemo: true }));
    const res = await submitV2FundTask(
      { clientAddress: DEMO_PUBLIC_KEY, freelancerAddress: '', amount: '2', offlineDemo: true },
      { checkPayout, checkBalance, execute }
    );
    expect(checkPayout).not.toHaveBeenCalled();
    expect(checkBalance).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ offlineDemo: true, operation: null }));
    expect(res.freelancerAddress).toBe(DEMO_FREELANCER_KEY);
    expect(res.isDemo).toBe(true);
  });

  it('never falls back to the demo freelancer on a real escrow', async () => {
    vi.stubEnv('VITE_OFFLINE_DEMO', 'false');
    const execute = vi.fn();
    await expect(
      submitV2FundTask({ clientAddress: CLIENT, freelancerAddress: '', amount: '2' }, { execute })
    ).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });

  it('checks the payout account and balance, then funds the real freelancer on v2', async () => {
    vi.stubEnv('VITE_OFFLINE_DEMO', 'false');
    const checkPayout = vi.fn(async () => ({ ok: true }));
    const checkBalance = vi.fn(async () => ({ sufficient: true }));
    const execute = vi.fn(async () => ({ success: true, hash: 'a'.repeat(64), returnValue: 12n }));
    const res = await submitV2FundTask(
      { clientAddress: CLIENT, freelancerAddress: FREELANCER, amount: '2', contractId: GIGPAY_ESCROW_CONTRACT_ID },
      { checkPayout, checkBalance, execute }
    );
    expect(checkPayout).toHaveBeenCalledWith(FREELANCER);
    expect(checkBalance).toHaveBeenCalledWith(CLIENT, '2');
    const { operation, offlineDemo } = execute.mock.calls[0][0];
    expect(offlineDemo).toBe(false);
    expect(operation).not.toBeNull();
    expect(res).toMatchObject({ contractId: V2_ESCROW_CONTRACT_ID, onChainTaskId: 12, freelancerAddress: FREELANCER });
  });
});

describe('v2 actions on a demo-funded task', () => {
  it('run the demo flow without an on-chain ID, and never build a Stellar call', async () => {
    const execute = vi.fn(async () => ({ success: true, hash: 'demo', isDemo: true }));
    await submitV2AcceptTask({ freelancerAddress: DEMO_FREELANCER_KEY, taskId: null, offlineDemo: true }, { execute });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ operation: null, offlineDemo: true }));
  });

  it('fail closed for a real escrow with no on-chain ID', async () => {
    vi.stubEnv('VITE_OFFLINE_DEMO', 'false');
    const execute = vi.fn();
    await expect(submitV2CancelTask({ clientAddress: CLIENT, taskId: null }, { execute })).rejects.toThrow(
      'This escrow ID was not found on the v2 contract.'
    );
    expect(execute).not.toHaveBeenCalled();
  });
});
