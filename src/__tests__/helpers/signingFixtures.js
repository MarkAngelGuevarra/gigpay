import * as StellarSdk from '@stellar/stellar-sdk';

const { Address, Contract, Keypair, Networks, StrKey, TransactionBuilder, nativeToScVal, xdr } = StellarSdk;

export const V1_CONTRACT = 'CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3';
export const V2_CONTRACT = 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB';
export const CONTRACT_IDS = new Set([V1_CONTRACT, V2_CONTRACT]);
export const TESTNET_XLM = StellarSdk.Asset.native().contractId(Networks.TESTNET);

export const client = Keypair.random();
export const freelancer = Keypair.random();
export const PROOF = 'ab'.repeat(32);

export const address = (value) => new Address(value).toScVal();
export const u32 = (value) => nativeToScVal(value, { type: 'u32' });
export const u64 = (value) => nativeToScVal(BigInt(value), { type: 'u64' });
export const i128 = (value) => nativeToScVal(BigInt(value), { type: 'i128' });
export const hash = (hex) => xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'));
export const none = () => xdr.ScVal.scvVoid();

export const buildTx = (operations, { signer = client.publicKey(), passphrase = Networks.TESTNET, seconds = 240 } = {}) => {
  const builder = new TransactionBuilder(new StellarSdk.Account(signer, '1'), { fee: '559154', networkPassphrase: passphrase });
  [].concat(operations).forEach((operation) => builder.addOperation(operation));
  return builder.setTimeout(seconds).build();
};

export const contractCall = (contractId, method, args, options) =>
  buildTx(new Contract(contractId).call(method, ...args), options);

/** One token transfer as a Soroban simulation reports it. */
export const transferEvent = ({ token = TESTNET_XLM, from, to, units }) =>
  new xdr.DiagnosticEvent({
    inSuccessfulContractCall: true,
    event: new xdr.ContractEvent({
      ext: new xdr.ExtensionPoint(0),
      contractId: StrKey.decodeContract(token),
      type: xdr.ContractEventType.contract(),
      body: new xdr.ContractEventBody(0, new xdr.ContractEventV0({
        topics: [nativeToScVal('transfer', { type: 'symbol' }), address(from), address(to), nativeToScVal('native')],
        data: i128(units),
      })),
    }),
  });

/** The escrow's stored record, in the shape simulateTransaction returns under stateChanges. */
export const escrowRecord = ({ id = 7, token = TESTNET_XLM, units = 50000000n, contractId = V2_CONTRACT } = {}) => {
  const entry = new xdr.LedgerEntry({
    lastModifiedLedgerSeq: 1,
    data: xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvVec([nativeToScVal('Task', { type: 'symbol' }), u64(id)]),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvMap(Object.entries({
        amount: i128(units),
        client: address(client.publicKey()),
        freelancer: address(freelancer.publicKey()),
        token: address(token),
      }).map(([key, val]) => new xdr.ScMapEntry({ key: nativeToScVal(key, { type: 'symbol' }), val }))),
    })),
    ext: new xdr.LedgerEntryExt(0),
  });
  return { type: 2, before: entry, after: entry };
};

export const simulationOf = ({ transfers = [], records = [] } = {}) => ({
  events: transfers.map(transferEvent),
  stateChanges: records.map(escrowRecord),
});

/** Everything a release needs to pass the gate: the client releases escrow #7 (5 XLM) to the freelancer. */
export const releaseRequest = () => ({
  preparedTx: contractCall(V2_CONTRACT, 'approve_task', [u64(7), hash(PROOF)]),
  simulation: simulationOf({
    transfers: [{ from: V2_CONTRACT, to: freelancer.publicKey(), units: 50000000n }],
    records: [{}],
  }),
  expect: 'contract',
  signerAddress: client.publicKey(),
  passphrase: Networks.TESTNET,
  contractIds: CONTRACT_IDS,
});

/** A wallet that signs like a real one, with whichever key and network it is given. */
export const signingWallet = (overrides = {}, { keypair = client, passphrase = Networks.TESTNET } = {}) => ({
  name: 'Test Wallet',
  sign: async (unsignedXdr) => {
    const tx = TransactionBuilder.fromXDR(unsignedXdr, passphrase);
    tx.sign(keypair);
    return tx.toXDR();
  },
  ...overrides,
});
