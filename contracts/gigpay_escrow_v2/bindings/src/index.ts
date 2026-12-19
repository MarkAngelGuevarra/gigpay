import { Buffer } from "buffer";
import { Address } from "@stellar/stellar-sdk";
import {
  AssembledTransaction,
  Client as ContractClient,
  ClientOptions as ContractClientOptions,
  MethodOptions,
  Result,
  Spec as ContractSpec,
} from "@stellar/stellar-sdk/contract";
import type {
  u32,
  i32,
  u64,
  i64,
  u128,
  i128,
  u256,
  i256,
  Option,
  Timepoint,
  Duration,
} from "@stellar/stellar-sdk/contract";
export * from "@stellar/stellar-sdk";
export * as contract from "@stellar/stellar-sdk/contract";
export * as rpc from "@stellar/stellar-sdk/rpc";

if (typeof window !== "undefined") {
  //@ts-ignore Buffer exists
  window.Buffer = window.Buffer || Buffer;
}


export const networks = {
  testnet: {
    networkPassphrase: "Test SDF Network ; September 2015",
    contractId: "CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB",
  }
} as const


export interface Task {
  accept_deadline: u64;
  accepted_at: Option<u64>;
  amount: i128;
  arbitrator: Option<string>;
  client: string;
  client_dispute_count: u32;
  client_payout: i128;
  delivery_deadline: u64;
  dispute_reason_hash: Option<Buffer>;
  disputed_at: Option<u64>;
  disputed_by: Option<string>;
  freelancer: string;
  freelancer_dispute_count: u32;
  freelancer_payout: i128;
  funded_at: u64;
  id: u64;
  proof_hash: Option<Buffer>;
  proposal_client_amt: Option<i128>;
  proposal_fl_amt: Option<i128>;
  proposal_nonce: u32;
  proposal_proposer: Option<string>;
  remaining_review_secs: Option<u64>;
  review_deadline: Option<u64>;
  review_window_secs: u64;
  revision_count: u32;
  ruling_hash: Option<Buffer>;
  settled_at: Option<u64>;
  status: TaskStatus;
  submitted_at: Option<u64>;
  token: string;
}

export type DataKey = {tag: "Config", values: void} | {tag: "TaskCounter", values: void} | {tag: "TotalLocked", values: readonly [string]} | {tag: "Task", values: readonly [u64]};

export enum TaskStatus {
  Funded = 0,
  Accepted = 1,
  Submitted = 2,
  Disputed = 3,
  Released = 4,
  Refunded = 5,
  Settled = 6,
}

export enum RefundReason {
  Cancelled = 0,
  DeliveryTimeout = 1,
}

export enum ReleaseReason {
  ClientApproved = 0,
  ReviewTimeout = 1,
}


export interface ContractConfig {
  admin: Option<string>;
  allowed_tokens: Array<string>;
  funding_paused: boolean;
  min_escrow_amount: i128;
  pending_admin: Option<string>;
  version: u32;
}

export enum SettlementReason {
  FreelancerRefund = 0,
  MutualAgreement = 1,
  ArbitrationRuling = 2,
}


export interface SettlementProposal {
  client_amount: i128;
  freelancer_amount: i128;
  nonce: u32;
  proposer: string;
}

export const EscrowError = {
  1: {message:"Unauthorized"},
  2: {message:"FundingPaused"},
  3: {message:"InvalidAmount"},
  4: {message:"AmountBelowMinimum"},
  5: {message:"SelfDealingNotAllowed"},
  6: {message:"InvalidPartyAddress"},
  7: {message:"TokenNotAllowed"},
  8: {message:"InvalidToken"},
  9: {message:"EmptyAllowlist"},
  10: {message:"TokenAllowlistFull"},
  11: {message:"InvalidAdmin"},
  12: {message:"PendingAdminMissing"},
  13: {message:"InvalidArbitrator"},
  14: {message:"InvalidDeadline"},
  15: {message:"InvalidReviewWindow"},
  16: {message:"CounterOverflow"},
  17: {message:"UnsupportedTokenBehavior"},
  18: {message:"TaskNotFound"},
  19: {message:"InvalidState"},
  20: {message:"TaskDisputed"},
  21: {message:"DeadlineExpired"},
  22: {message:"DeadlineNotReached"},
  23: {message:"MaxRevisionsReached"},
  24: {message:"ProofHashMismatch"},
  25: {message:"MaxDisputesReached"},
  26: {message:"InvalidSplit"},
  27: {message:"NoActiveProposal"},
  28: {message:"ProposalMismatch"},
  29: {message:"ArbitrationNotEnabled"},
  30: {message:"EscalationDelayNotElapsed"},
  31: {message:"NothingToClaim"},
  32: {message:"EmptyHash"}
}


export interface TaskFundedEvent {
  accept_deadline: u64;
  amount: i128;
  arbitrator: Option<string>;
  client: string;
  delivery_deadline: u64;
  freelancer: string;
  funded_at: u64;
  review_window_secs: u64;
  token: string;
}


export interface AdminConfigEvent {
  admin: Option<string>;
  pending_admin: Option<string>;
  updated_by: string;
}


export interface PauseConfigEvent {
  paused: boolean;
  updated_by: string;
}


export interface TaskSettledEvent {
  client_amount: i128;
  freelancer_amount: i128;
  reason: SettlementReason;
  ruling_hash: Option<Buffer>;
  settled_at: u64;
}


export interface TokenConfigEvent {
  allowed: boolean;
  token: string;
  updated_by: string;
}


export interface TaskAcceptedEvent {
  accepted_at: u64;
  freelancer: string;
}


export interface TaskDisputedEvent {
  client_dispute_count: u32;
  disputed_at: u64;
  disputed_by: string;
  freelancer_dispute_count: u32;
  reason_hash: Buffer;
}


export interface TaskRefundedEvent {
  amount: i128;
  client: string;
  reason: RefundReason;
  settled_at: u64;
}


export interface TaskReleasedEvent {
  amount: i128;
  freelancer: string;
  proof_hash: Option<Buffer>;
  reason: ReleaseReason;
  settled_at: u64;
}


export interface TaskResolvedEvent {
  new_deadline: u64;
  resolved_at: u64;
  resolved_by: string;
  resumed_status: TaskStatus;
}


export interface PayoutClaimedEvent {
  amount: i128;
  recipient: string;
  remaining_client: i128;
  remaining_freelancer: i128;
}


export interface TaskSubmittedEvent {
  freelancer: string;
  proof_hash: Buffer;
  review_deadline: u64;
  revision_count: u32;
  submitted_at: u64;
}


export interface SettlementProposedEvent {
  client_amount: i128;
  freelancer_amount: i128;
  nonce: u32;
  proposer: string;
}

export interface Client {
  /**
   * Construct and simulate a get_task transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_task: ({task_id}: {task_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Task>>>

  /**
   * Construct and simulate a fund_task transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  fund_task: ({client, freelancer, token, amount, accept_deadline, delivery_deadline, review_window_secs, arbitrator}: {client: string, freelancer: string, token: string, amount: i128, accept_deadline: u64, delivery_deadline: u64, review_window_secs: u64, arbitrator: Option<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a get_config transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_config: (options?: MethodOptions) => Promise<AssembledTransaction<Result<ContractConfig>>>

  /**
   * Construct and simulate a accept_task transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  accept_task: ({task_id}: {task_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a cancel_task transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  cancel_task: ({task_id}: {task_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a submit_work transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  submit_work: ({task_id, proof_hash}: {task_id: u64, proof_hash: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a accept_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  accept_admin: (options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a approve_task transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  approve_task: ({task_id, expected_proof_hash}: {task_id: u64, expected_proof_hash: Option<Buffer>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a claim_payout transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  claim_payout: ({task_id, recipient}: {task_id: u64, recipient: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<i128>>>

  /**
   * Construct and simulate a propose_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  propose_admin: ({new_admin}: {new_admin: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a raise_dispute transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  raise_dispute: ({task_id, caller, reason_hash}: {task_id: u64, caller: string, reason_hash: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a renounce_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  renounce_admin: (options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a resolve_dispute transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  resolve_dispute: ({task_id}: {task_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_task_counter transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_task_counter: (options?: MethodOptions) => Promise<AssembledTransaction<u64>>

  /**
   * Construct and simulate a get_total_locked transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_total_locked: ({token}: {token: string}, options?: MethodOptions) => Promise<AssembledTransaction<i128>>

  /**
   * Construct and simulate a accept_settlement transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  accept_settlement: ({task_id, acceptor, expected_nonce, expected_client_amount, expected_freelancer_amount}: {task_id: u64, acceptor: string, expected_nonce: u32, expected_client_amount: i128, expected_freelancer_amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a arbitrate_dispute transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  arbitrate_dispute: ({task_id, client_amount, freelancer_amount, ruling_hash}: {task_id: u64, client_amount: i128, freelancer_amount: i128, ruling_hash: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a set_token_allowed transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  set_token_allowed: ({token, allowed}: {token: string, allowed: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a propose_settlement transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  propose_settlement: ({task_id, proposer, client_amount, freelancer_amount}: {task_id: u64, proposer: string, client_amount: i128, freelancer_amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u32>>>

  /**
   * Construct and simulate a set_funding_paused transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  set_funding_paused: ({paused}: {paused: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a claim_review_timeout transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  claim_review_timeout: ({task_id}: {task_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a refund_by_freelancer transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  refund_by_freelancer: ({task_id}: {task_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a claim_delivery_timeout transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  claim_delivery_timeout: ({task_id}: {task_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

}
export class Client extends ContractClient {
  static async deploy<T = Client>(
        /** Constructor/Initialization Args for the contract's `__constructor` method */
        {admin, allowed_tokens, min_escrow_amount}: {admin: Option<string>, allowed_tokens: Array<string>, min_escrow_amount: i128},
    /** Options for initializing a Client as well as for calling a method, with extras specific to deploying. */
    options: MethodOptions &
      Omit<ContractClientOptions, "contractId"> & {
        /** The hash of the Wasm blob, which must already be installed on-chain. */
        wasmHash: Buffer | string;
        /** Salt used to generate the contract's ID. Passed through to {@link Operation.createCustomContract}. Default: random. */
        salt?: Buffer | Uint8Array;
        /** The format used to decode `wasmHash`, if it's provided as a string. */
        format?: "hex" | "base64";
      }
  ): Promise<AssembledTransaction<T>> {
    return ContractClient.deploy({admin, allowed_tokens, min_escrow_amount}, options)
  }
  constructor(public readonly options: ContractClientOptions) {
    super(
      new ContractSpec([ "AAAAAAAAAAAAAAAIZ2V0X3Rhc2sAAAABAAAAAAAAAAd0YXNrX2lkAAAAAAYAAAABAAAD6QAAB9AAAAAEVGFzawAAB9AAAAALRXNjcm93RXJyb3IA",
        "AAAAAAAAAAAAAAAJZnVuZF90YXNrAAAAAAAACAAAAAAAAAAGY2xpZW50AAAAAAATAAAAAAAAAApmcmVlbGFuY2VyAAAAAAATAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAPYWNjZXB0X2RlYWRsaW5lAAAAAAYAAAAAAAAAEWRlbGl2ZXJ5X2RlYWRsaW5lAAAAAAAABgAAAAAAAAAScmV2aWV3X3dpbmRvd19zZWNzAAAAAAAGAAAAAAAAAAphcmJpdHJhdG9yAAAAAAPoAAAAEwAAAAEAAAPpAAAABgAAB9AAAAALRXNjcm93RXJyb3IA",
        "AAAAAAAAAAAAAAAKZ2V0X2NvbmZpZwAAAAAAAAAAAAEAAAPpAAAH0AAAAA5Db250cmFjdENvbmZpZwAAAAAH0AAAAAtFc2Nyb3dFcnJvcgA=",
        "AAAAAAAAAAAAAAALYWNjZXB0X3Rhc2sAAAAAAQAAAAAAAAAHdGFza19pZAAAAAAGAAAAAQAAA+kAAAPtAAAAAAAAB9AAAAALRXNjcm93RXJyb3IA",
        "AAAAAAAAAAAAAAALY2FuY2VsX3Rhc2sAAAAAAQAAAAAAAAAHdGFza19pZAAAAAAGAAAAAQAAA+kAAAPtAAAAAAAAB9AAAAALRXNjcm93RXJyb3IA",
        "AAAAAAAAAAAAAAALc3VibWl0X3dvcmsAAAAAAgAAAAAAAAAHdGFza19pZAAAAAAGAAAAAAAAAApwcm9vZl9oYXNoAAAAAAPuAAAAIAAAAAEAAAPpAAAD7QAAAAAAAAfQAAAAC0VzY3Jvd0Vycm9yAA==",
        "AAAAAAAAAAAAAAAMYWNjZXB0X2FkbWluAAAAAAAAAAEAAAPpAAAD7QAAAAAAAAfQAAAAC0VzY3Jvd0Vycm9yAA==",
        "AAAAAAAAAAAAAAAMYXBwcm92ZV90YXNrAAAAAgAAAAAAAAAHdGFza19pZAAAAAAGAAAAAAAAABNleHBlY3RlZF9wcm9vZl9oYXNoAAAAA+gAAAPuAAAAIAAAAAEAAAPpAAAD7QAAAAAAAAfQAAAAC0VzY3Jvd0Vycm9yAA==",
        "AAAAAAAAAAAAAAAMY2xhaW1fcGF5b3V0AAAAAgAAAAAAAAAHdGFza19pZAAAAAAGAAAAAAAAAAlyZWNpcGllbnQAAAAAAAATAAAAAQAAA+kAAAALAAAH0AAAAAtFc2Nyb3dFcnJvcgA=",
        "AAAAAAAAAAAAAAANcHJvcG9zZV9hZG1pbgAAAAAAAAEAAAAAAAAACW5ld19hZG1pbgAAAAAAABMAAAABAAAD6QAAA+0AAAAAAAAH0AAAAAtFc2Nyb3dFcnJvcgA=",
        "AAAAAAAAAAAAAAANcmFpc2VfZGlzcHV0ZQAAAAAAAAMAAAAAAAAAB3Rhc2tfaWQAAAAABgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAtyZWFzb25faGFzaAAAAAPuAAAAIAAAAAEAAAPpAAAD7QAAAAAAAAfQAAAAC0VzY3Jvd0Vycm9yAA==",
        "AAAAAAAAAAAAAAANX19jb25zdHJ1Y3RvcgAAAAAAAAMAAAAAAAAABWFkbWluAAAAAAAD6AAAABMAAAAAAAAADmFsbG93ZWRfdG9rZW5zAAAAAAPqAAAAEwAAAAAAAAARbWluX2VzY3Jvd19hbW91bnQAAAAAAAALAAAAAQAAA+kAAAPtAAAAAAAAB9AAAAALRXNjcm93RXJyb3IA",
        "AAAAAAAAAAAAAAAOcmVub3VuY2VfYWRtaW4AAAAAAAAAAAABAAAD6QAAA+0AAAAAAAAH0AAAAAtFc2Nyb3dFcnJvcgA=",
        "AAAAAAAAAAAAAAAPcmVzb2x2ZV9kaXNwdXRlAAAAAAEAAAAAAAAAB3Rhc2tfaWQAAAAABgAAAAEAAAPpAAAD7QAAAAAAAAfQAAAAC0VzY3Jvd0Vycm9yAA==",
        "AAAAAAAAAAAAAAAQZ2V0X3Rhc2tfY291bnRlcgAAAAAAAAABAAAABg==",
        "AAAAAAAAAAAAAAAQZ2V0X3RvdGFsX2xvY2tlZAAAAAEAAAAAAAAABXRva2VuAAAAAAAAEwAAAAEAAAAL",
        "AAAAAAAAAAAAAAARYWNjZXB0X3NldHRsZW1lbnQAAAAAAAAFAAAAAAAAAAd0YXNrX2lkAAAAAAYAAAAAAAAACGFjY2VwdG9yAAAAEwAAAAAAAAAOZXhwZWN0ZWRfbm9uY2UAAAAAAAQAAAAAAAAAFmV4cGVjdGVkX2NsaWVudF9hbW91bnQAAAAAAAsAAAAAAAAAGmV4cGVjdGVkX2ZyZWVsYW5jZXJfYW1vdW50AAAAAAALAAAAAQAAA+kAAAPtAAAAAAAAB9AAAAALRXNjcm93RXJyb3IA",
        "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bgAAAAAAABM=",
        "AAAAAgAAAAAAAAAAAAAAB0RhdGFLZXkAAAAABAAAAAAAAAAAAAAABkNvbmZpZwAAAAAAAAAAAAAAAAALVGFza0NvdW50ZXIAAAAAAQAAAAAAAAALVG90YWxMb2NrZWQAAAAAAQAAABMAAAABAAAAAAAAAARUYXNrAAAAAQAAAAY=",
        "AAAAAwAAAAAAAAAAAAAAClRhc2tTdGF0dXMAAAAAAAcAAAAAAAAABkZ1bmRlZAAAAAAAAAAAAAAAAAAIQWNjZXB0ZWQAAAABAAAAAAAAAAlTdWJtaXR0ZWQAAAAAAAACAAAAAAAAAAhEaXNwdXRlZAAAAAMAAAAAAAAACFJlbGVhc2VkAAAABAAAAAAAAAAIUmVmdW5kZWQAAAAFAAAAAAAAAAdTZXR0bGVkAAAAAAY=",
        "AAAAAwAAAAAAAAAAAAAADFJlZnVuZFJlYXNvbgAAAAIAAAAAAAAACUNhbmNlbGxlZAAAAAAAAAAAAAAAAAAAD0RlbGl2ZXJ5VGltZW91dAAAAAAB",
        "AAAAAwAAAAAAAAAAAAAADVJlbGVhc2VSZWFzb24AAAAAAAACAAAAAAAAAA5DbGllbnRBcHByb3ZlZAAAAAAAAAAAAAAAAAANUmV2aWV3VGltZW91dAAAAAAAAAE=",
        "AAAAAQAAAAAAAAAAAAAADkNvbnRyYWN0Q29uZmlnAAAAAAAGAAAAAAAAAAVhZG1pbgAAAAAAA+gAAAATAAAAAAAAAA5hbGxvd2VkX3Rva2VucwAAAAAD6gAAABMAAAAAAAAADmZ1bmRpbmdfcGF1c2VkAAAAAAABAAAAAAAAABFtaW5fZXNjcm93X2Ftb3VudAAAAAAAAAsAAAAAAAAADXBlbmRpbmdfYWRtaW4AAAAAAAPoAAAAEwAAAAAAAAAHdmVyc2lvbgAAAAAE",
        "AAAAAwAAAAAAAAAAAAAAEFNldHRsZW1lbnRSZWFzb24AAAADAAAAAAAAABBGcmVlbGFuY2VyUmVmdW5kAAAAAAAAAAAAAAAPTXV0dWFsQWdyZWVtZW50AAAAAAEAAAAAAAAAEUFyYml0cmF0aW9uUnVsaW5nAAAAAAAAAg==",
        "AAAAAQAAAAAAAAAAAAAAElNldHRsZW1lbnRQcm9wb3NhbAAAAAAABAAAAAAAAAANY2xpZW50X2Ftb3VudAAAAAAAAAsAAAAAAAAAEWZyZWVsYW5jZXJfYW1vdW50AAAAAAAACwAAAAAAAAAFbm9uY2UAAAAAAAAEAAAAAAAAAAhwcm9wb3NlcgAAABM=",
        "AAAABAAAAAAAAAAAAAAAC0VzY3Jvd0Vycm9yAAAAACAAAAAAAAAADFVuYXV0aG9yaXplZAAAAAEAAAAAAAAADUZ1bmRpbmdQYXVzZWQAAAAAAAACAAAAAAAAAA1JbnZhbGlkQW1vdW50AAAAAAAAAwAAAAAAAAASQW1vdW50QmVsb3dNaW5pbXVtAAAAAAAEAAAAAAAAABVTZWxmRGVhbGluZ05vdEFsbG93ZWQAAAAAAAAFAAAAAAAAABNJbnZhbGlkUGFydHlBZGRyZXNzAAAAAAYAAAAAAAAAD1Rva2VuTm90QWxsb3dlZAAAAAAHAAAAAAAAAAxJbnZhbGlkVG9rZW4AAAAIAAAAAAAAAA5FbXB0eUFsbG93bGlzdAAAAAAACQAAAAAAAAASVG9rZW5BbGxvd2xpc3RGdWxsAAAAAAAKAAAAAAAAAAxJbnZhbGlkQWRtaW4AAAALAAAAAAAAABNQZW5kaW5nQWRtaW5NaXNzaW5nAAAAAAwAAAAAAAAAEUludmFsaWRBcmJpdHJhdG9yAAAAAAAADQAAAAAAAAAPSW52YWxpZERlYWRsaW5lAAAAAA4AAAAAAAAAE0ludmFsaWRSZXZpZXdXaW5kb3cAAAAADwAAAAAAAAAPQ291bnRlck92ZXJmbG93AAAAABAAAAAAAAAAGFVuc3VwcG9ydGVkVG9rZW5CZWhhdmlvcgAAABEAAAAAAAAADFRhc2tOb3RGb3VuZAAAABIAAAAAAAAADEludmFsaWRTdGF0ZQAAABMAAAAAAAAADFRhc2tEaXNwdXRlZAAAABQAAAAAAAAAD0RlYWRsaW5lRXhwaXJlZAAAAAAVAAAAAAAAABJEZWFkbGluZU5vdFJlYWNoZWQAAAAAABYAAAAAAAAAE01heFJldmlzaW9uc1JlYWNoZWQAAAAAFwAAAAAAAAARUHJvb2ZIYXNoTWlzbWF0Y2gAAAAAAAAYAAAAAAAAABJNYXhEaXNwdXRlc1JlYWNoZWQAAAAAABkAAAAAAAAADEludmFsaWRTcGxpdAAAABoAAAAAAAAAEE5vQWN0aXZlUHJvcG9zYWwAAAAbAAAAAAAAABBQcm9wb3NhbE1pc21hdGNoAAAAHAAAAAAAAAAVQXJiaXRyYXRpb25Ob3RFbmFibGVkAAAAAAAAHQAAAAAAAAAZRXNjYWxhdGlvbkRlbGF5Tm90RWxhcHNlZAAAAAAAAB4AAAAAAAAADk5vdGhpbmdUb0NsYWltAAAAAAAfAAAAAAAAAAlFbXB0eUhhc2gAAAAAAAAg",
        "AAAAAQAAAAAAAAAAAAAAD1Rhc2tGdW5kZWRFdmVudAAAAAAJAAAAAAAAAA9hY2NlcHRfZGVhZGxpbmUAAAAABgAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAphcmJpdHJhdG9yAAAAAAPoAAAAEwAAAAAAAAAGY2xpZW50AAAAAAATAAAAAAAAABFkZWxpdmVyeV9kZWFkbGluZQAAAAAAAAYAAAAAAAAACmZyZWVsYW5jZXIAAAAAABMAAAAAAAAACWZ1bmRlZF9hdAAAAAAAAAYAAAAAAAAAEnJldmlld193aW5kb3dfc2VjcwAAAAAABgAAAAAAAAAFdG9rZW4AAAAAAAAT",
        "AAAAAQAAAAAAAAAAAAAAEEFkbWluQ29uZmlnRXZlbnQAAAADAAAAAAAAAAVhZG1pbgAAAAAAA+gAAAATAAAAAAAAAA1wZW5kaW5nX2FkbWluAAAAAAAD6AAAABMAAAAAAAAACnVwZGF0ZWRfYnkAAAAAABM=",
        "AAAAAQAAAAAAAAAAAAAAEFBhdXNlQ29uZmlnRXZlbnQAAAACAAAAAAAAAAZwYXVzZWQAAAAAAAEAAAAAAAAACnVwZGF0ZWRfYnkAAAAAABM=",
        "AAAAAQAAAAAAAAAAAAAAEFRhc2tTZXR0bGVkRXZlbnQAAAAFAAAAAAAAAA1jbGllbnRfYW1vdW50AAAAAAAACwAAAAAAAAARZnJlZWxhbmNlcl9hbW91bnQAAAAAAAALAAAAAAAAAAZyZWFzb24AAAAAB9AAAAAQU2V0dGxlbWVudFJlYXNvbgAAAAAAAAALcnVsaW5nX2hhc2gAAAAD6AAAA+4AAAAgAAAAAAAAAApzZXR0bGVkX2F0AAAAAAAG",
        "AAAAAQAAAAAAAAAAAAAAEFRva2VuQ29uZmlnRXZlbnQAAAADAAAAAAAAAAdhbGxvd2VkAAAAAAEAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAKdXBkYXRlZF9ieQAAAAAAEw==",
        "AAAAAQAAAAAAAAAAAAAAEVRhc2tBY2NlcHRlZEV2ZW50AAAAAAAAAgAAAAAAAAALYWNjZXB0ZWRfYXQAAAAABgAAAAAAAAAKZnJlZWxhbmNlcgAAAAAAEw==",
        "AAAAAQAAAAAAAAAAAAAAEVRhc2tEaXNwdXRlZEV2ZW50AAAAAAAABQAAAAAAAAAUY2xpZW50X2Rpc3B1dGVfY291bnQAAAAEAAAAAAAAAAtkaXNwdXRlZF9hdAAAAAAGAAAAAAAAAAtkaXNwdXRlZF9ieQAAAAATAAAAAAAAABhmcmVlbGFuY2VyX2Rpc3B1dGVfY291bnQAAAAEAAAAAAAAAAtyZWFzb25faGFzaAAAAAPuAAAAIA==",
        "AAAAAQAAAAAAAAAAAAAAEVRhc2tSZWZ1bmRlZEV2ZW50AAAAAAAABAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAZjbGllbnQAAAAAABMAAAAAAAAABnJlYXNvbgAAAAAH0AAAAAxSZWZ1bmRSZWFzb24AAAAAAAAACnNldHRsZWRfYXQAAAAAAAY=",
        "AAAAAQAAAAAAAAAAAAAAEVRhc2tSZWxlYXNlZEV2ZW50AAAAAAAABQAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAApmcmVlbGFuY2VyAAAAAAATAAAAAAAAAApwcm9vZl9oYXNoAAAAAAPoAAAD7gAAACAAAAAAAAAABnJlYXNvbgAAAAAH0AAAAA1SZWxlYXNlUmVhc29uAAAAAAAAAAAAAApzZXR0bGVkX2F0AAAAAAAG",
        "AAAAAQAAAAAAAAAAAAAAEVRhc2tSZXNvbHZlZEV2ZW50AAAAAAAABAAAAAAAAAAMbmV3X2RlYWRsaW5lAAAABgAAAAAAAAALcmVzb2x2ZWRfYXQAAAAABgAAAAAAAAALcmVzb2x2ZWRfYnkAAAAAEwAAAAAAAAAOcmVzdW1lZF9zdGF0dXMAAAAAB9AAAAAKVGFza1N0YXR1cwAA",
        "AAAAAQAAAAAAAAAAAAAAElBheW91dENsYWltZWRFdmVudAAAAAAABAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAlyZWNpcGllbnQAAAAAAAATAAAAAAAAABByZW1haW5pbmdfY2xpZW50AAAACwAAAAAAAAAUcmVtYWluaW5nX2ZyZWVsYW5jZXIAAAAL",
        "AAAAAQAAAAAAAAAAAAAAElRhc2tTdWJtaXR0ZWRFdmVudAAAAAAABQAAAAAAAAAKZnJlZWxhbmNlcgAAAAAAEwAAAAAAAAAKcHJvb2ZfaGFzaAAAAAAD7gAAACAAAAAAAAAAD3Jldmlld19kZWFkbGluZQAAAAAGAAAAAAAAAA5yZXZpc2lvbl9jb3VudAAAAAAABAAAAAAAAAAMc3VibWl0dGVkX2F0AAAABg==",
        "AAAAAQAAAAAAAAAAAAAAF1NldHRsZW1lbnRQcm9wb3NlZEV2ZW50AAAAAAQAAAAAAAAADWNsaWVudF9hbW91bnQAAAAAAAALAAAAAAAAABFmcmVlbGFuY2VyX2Ftb3VudAAAAAAAAAsAAAAAAAAABW5vbmNlAAAAAAAABAAAAAAAAAAIcHJvcG9zZXIAAAAT" ]),
      options
    )
  }
  public readonly fromJSON = {
    get_task: this.txFromJSON<Result<Task>>,
        fund_task: this.txFromJSON<Result<u64>>,
        get_config: this.txFromJSON<Result<ContractConfig>>,
        accept_task: this.txFromJSON<Result<void>>,
        cancel_task: this.txFromJSON<Result<void>>,
        submit_work: this.txFromJSON<Result<void>>,
        accept_admin: this.txFromJSON<Result<void>>,
        approve_task: this.txFromJSON<Result<void>>,
        claim_payout: this.txFromJSON<Result<i128>>,
        propose_admin: this.txFromJSON<Result<void>>,
        raise_dispute: this.txFromJSON<Result<void>>,
        renounce_admin: this.txFromJSON<Result<void>>,
        resolve_dispute: this.txFromJSON<Result<void>>,
        get_task_counter: this.txFromJSON<u64>,
        get_total_locked: this.txFromJSON<i128>,
        accept_settlement: this.txFromJSON<Result<void>>,
        arbitrate_dispute: this.txFromJSON<Result<void>>,
        set_token_allowed: this.txFromJSON<Result<void>>,
        propose_settlement: this.txFromJSON<Result<u32>>,
        set_funding_paused: this.txFromJSON<Result<void>>,
        claim_review_timeout: this.txFromJSON<Result<void>>,
        refund_by_freelancer: this.txFromJSON<Result<void>>,
        claim_delivery_timeout: this.txFromJSON<Result<void>>
  }
}