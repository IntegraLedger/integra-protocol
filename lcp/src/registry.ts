/**
 * The registry's types: what a pairing is (`Binding`), its id and surface, what the buyer presents to one
 * (`Presented`), a pairing's data and codec, and the read of a landed payment or agreement (`Act`, `StatusQuery`,
 * `StatusAnswer`), with no pairing.
 *
 * It exports types alone, and names each pairing through an import of its type alone, so a module that imports it loads
 * nothing at run time. Its declarations import each pairing's declarations, as the root's do, and those import only the
 * package's dependencies. The package root exports the same types; `BINDINGS` and `pairingOf`, which load every pairing,
 * are the root's alone.
 *
 * @module
 */
import type { AtrHash, Json } from "./core.js";
import type { paymentRequest } from "./ack.js";
import type { delegated, Presented as AcpPresented, undelegated } from "./acp.js";
import type { checkoutMandate, checkoutMandateX402, Presented as Ap2Presented, X402Presented as Ap2X402Presented } from "./ap2.js";
import type { exactAptos } from "./aptos.js";
import type { exactAvm } from "./avm.js";
import type { agentPay, sellerReference, TapPresented, VicPresented, viAutonomous, ViAutonomous, viImmediate, ViImmediate, visaTap, visaVic } from "./card.js";
import type { exactCardano, exactCardanoLock } from "./cardano.js";
import type { exactCasper } from "./casper.js";
import type { exactCcd } from "./ccd.js";
import type { exactHedera, exactHederaExecutor } from "./hedera.js";
import type { AptosPaymentPayload } from "./internal/aptos.js";
import type { AvmPaymentPayload } from "./internal/avm.js";
import type { CardanoPaymentPayload } from "./internal/cardano.js";
import type { CasperPaymentPayload } from "./internal/casper.js";
import type { CcdPaymentPayload } from "./internal/ccd.js";
import type { ExecutorPaymentPayload, HederaPaymentPayload } from "./internal/hedera.js";
import type { NearPayment } from "./internal/near.js";
import type { PolkadotPaymentPayload } from "./internal/polkadot.js";
import type { StarknetPayment } from "./internal/starknet.js";
import type { StellarPaymentPayload } from "./internal/stellar.js";
import type { SuiPaymentPayload } from "./internal/sui.js";
import type { SvmPaymentPayload, UptoSvmPaymentPayload } from "./internal/svm.js";
import type { TronPayment } from "./internal/tron.js";
import type { TvmPayment } from "./internal/tvm.js";
import type { BatchPaymentPayload, CloudflarePaymentPayload } from "./internal/x402-batch-settlement.js";
import type { XrplPaymentPayload } from "./internal/xrpl.js";
import type { exactLnbtcPaymentHash, LnPaymentPayload } from "./lightning.js";
import type { MPP_BINDINGS, MppCredential } from "./mpp.js";
import type { exactNear } from "./near.js";
import type { exactPolkadotRemark } from "./polkadot.js";
import type { Refusal } from "./refusal.js";
import type { exactStarknet } from "./starknet.js";
import type { spendPermissionsEip155, SpendPermissionReturn } from "./spend-permissions.js";
import type { exactStellarPrecondition } from "./x402-exact-stellar-precondition.js";
import type { exactSui } from "./sui.js";
import type { exactTronMemo } from "./tron.js";
import type { exactTvm } from "./tvm.js";
import type { agentSigned, ap2Mandate, bookingAp2Mandate, bookingUnsigned, unsigned, AgentSignedPresented } from "./ucp.js";
import type { authCaptureEip3009, authCapturePermit2, exactEip3009, exactErc7710, exactErc7710Salt, exactGatewayBatched, exactPermit2, exactTempoSettlement, PaymentPayload, uptoPermit2 } from "./x402.js";
import type { batchCloudflare, batchEvm, batchSvm } from "./x402-batch-settlement.js";
import type { exactSvm } from "./x402-exact-solana.js";
import type { exactXrpl } from "./x402-exact-xrpl.js";
import type { uptoSvm } from "./x402-upto-solana.js";
import type { uptoXrpl, UptoXrplPaymentPayload } from "./x402-upto-xrpl.js";

export type {
  AgreementData,
  Carrier,
  ChannelKind,
  Codec,
  Coverage,
  DataMembers,
  EndpointKind,
  Entry,
  Family,
  FeeParty,
  FeePayer,
  IsNever,
  Life,
  NoneWhereNever,
  NonZeroDigit,
  OptionData,
  PairingData,
  ReadData,
} from "./internal/registry.js";
export type {
  Act,
  CarriesUndecoded,
  FailedReason,
  ForeignItem,
  ForeignReason,
  Moved,
  Named,
  OtherAct,
  PendingReason,
  RecoverInput,
  StatusAnswer,
  StatusQuery,
  UnreadableReason,
} from "./internal/read.js";
export type { AtIssue, IssuePosition } from "./internal/position.js";

/** An x402 pairing of scheme and rail. */
export type X402Binding =
  | typeof exactEip3009
  | typeof authCaptureEip3009
  | typeof authCapturePermit2
  | typeof batchCloudflare
  | typeof batchEvm
  | typeof batchSvm
  | typeof exactAvm
  | typeof exactAptos
  | typeof exactCardano
  | typeof exactCardanoLock
  | typeof exactCasper
  | typeof exactCcd
  | typeof exactErc7710
  | typeof exactErc7710Salt
  | typeof exactPermit2
  | typeof exactHedera
  | typeof exactHederaExecutor
  | typeof exactLnbtcPaymentHash
  | typeof exactNear
  | typeof exactPolkadotRemark
  | typeof exactSvm
  | typeof exactStarknet
  | typeof exactStellarPrecondition
  | typeof exactSui
  | typeof exactTronMemo
  | typeof exactTvm
  | typeof exactXrpl
  | typeof uptoPermit2
  | typeof uptoSvm
  | typeof exactGatewayBatched
  | typeof exactTempoSettlement
  | typeof uptoXrpl;
/** An MPP pairing of intent and method. */
export type MppBinding = (typeof MPP_BINDINGS)[number];
/** The optional member of a push-mode pairing: the transaction its credential names, or undefined. */
export interface PushMode {
  landedTx?(presented: unknown): string | undefined;
}
/**
 * The optional member of a pairing whose carrier the seller writes after H: `advertise`'s checks and placement, without
 * the checks on that carrier. It takes the arguments its pairing's `advertise` takes.
 */
export interface CarrierAfterH {
  advertiseBeforeCarrier?(doc: never, h: AtrHash, link: string, offer: never, ...rest: never[]): unknown;
}
/**
 * The optional member of a pull pairing whose payer signs an authorization that the chain executes later: the account
 * whose signature authorises the pull, from the presented payment, as lowercase hex. With a `reference` that records
 * the authorization as `authorization` (its scheme, the contract that records its use, its nonce, deadline and token),
 * as the MPP EVM `authorization` and `permit2` charges' and the `usdc` EVM charge's do, it is what `authorizationUsed`
 * (`@integraledger/lcp/evm`) needs to read the authorization's use before any transaction is named. The x402 pull
 * pairings' references record no `authorization`.
 */
export interface Authorizer {
  authorizer?(presented: unknown): Promise<string | Refusal>;
}
/** A pairing of protocol, scheme and rail. */
export type Binding = (
  | X402Binding
  | MppBinding
  | typeof paymentRequest
  | typeof delegated
  | typeof undelegated
  | typeof checkoutMandate
  | typeof viAutonomous
  | typeof viImmediate
  | typeof sellerReference
  | typeof visaTap
  | typeof agentPay
  | typeof visaVic
  | typeof bookingAp2Mandate
  | typeof bookingUnsigned
  | typeof ap2Mandate
  | typeof unsigned
  | typeof checkoutMandateX402
  | typeof agentSigned
  | typeof spendPermissionsEip155
) &
  PushMode &
  CarrierAfterH &
  Authorizer;
/** The id of a pairing this package implements: the `id` of an entry of `BINDINGS`. */
export type PairingId = Binding["id"];
export type SurfaceOf<I> = I extends `${infer S}/${string}` ? S : never;
/** The surfaces: each pairing id's first "/" segment. */
export type Surface = SurfaceOf<PairingId>;
/**
 * What the buyer presents as payment, per surface: the union of the payment types of every pairing on it. Every
 * pairing's `bound` and `reference` take `unknown` and check what they are given. `Presented` indexes it by every
 * surface, so a pairing on a surface it does not name does not compile.
 */
export interface PresentedOn {
  /** ACK defines no payer signature; its `bound` refuses whatever is presented. */
  ack: Json;
  acp: AcpPresented;
  ap2: Ap2Presented | Ap2X402Presented;
  card: TapPresented | VicPresented | ViAutonomous | ViImmediate;
  mpp: MppCredential;
  "spend-permissions": SpendPermissionReturn;
  ucp: Ap2Presented | AgentSignedPresented;
  x402:
    | PaymentPayload
    | AptosPaymentPayload
    | AvmPaymentPayload
    | BatchPaymentPayload
    | CardanoPaymentPayload
    | CasperPaymentPayload
    | CcdPaymentPayload
    | CloudflarePaymentPayload
    | ExecutorPaymentPayload
    | HederaPaymentPayload
    | LnPaymentPayload
    | NearPayment
    | PolkadotPaymentPayload
    | StarknetPayment
    | StellarPaymentPayload
    | SuiPaymentPayload
    | SvmPaymentPayload
    | TronPayment
    | TvmPayment
    | UptoSvmPaymentPayload
    | UptoXrplPaymentPayload
    | XrplPaymentPayload;
}
/** What the buyer presents as payment. */
export type Presented = PresentedOn[Surface];
/** The pairing ids of one surface. */
export type PairingOn<S extends Surface> = Extract<PairingId, `${S}/${string}`>;
