/**
 * MPP's `usdc` method, one pairing per profile. On EVM the payer signs an EIP-3009 authorization whose nonce, and on
 * Gateway a burn intent whose TransferSpec salt, is `usdc`'s derivation over the challenge `id`, which carries the ATR
 * hash. On Solana the signed memo carries the hash's LCP string. On Stacks the signed SIP-010 `transfer` carries the
 * hash's 32 bytes as its memo argument.
 */
import { base64 } from "@scure/base";
import { canonicalJson, parseJson, type AtrHash, type Json } from "./core.js";
import { bytesOf, hexOf, keccakHex, sameBytes, type Hex } from "./evm-abi.js";
import { base64UrlBytes, fromBase64 } from "./rail-bytes.js";
import {
  AUTHORIZATION_USED_TOPIC,
  TRANSFER_TOPIC,
  eip3009TypedData,
  transferDigest,
  type Eip3009TypedData,
  type EvmReader,
  type EvmRef,
} from "./evm.js";
import { UINT256_LIMIT, checksumRefusal, isAddress, normalHash, uint256Of } from "./fields.js";
import { c32Address } from "./internal/c32.js";
import { evmPosition, withPayee, type EvmQuery } from "./internal/evm.js";
import {
  eip3009Presented,
  mppEip3009Status,
  type MppEip3009Ref,
  type MppEvmReader,
  type MppEvmStatus,
} from "./internal/mpp-evm-read.js";
import { mppPayee } from "./internal/payee.js";
import { memoArgument, originSigned } from "./internal/stacks.js";
import { readStacksTransaction, type StacksTransaction } from "./internal/stacks-transaction.js";
import { keyString, type SolanaNetwork } from "./internal/svm.js";
import type { SvmQuery, SvmReader, SvmRef, SvmStatus } from "./internal/svm-read.js";
import {
  byType,
  chosenFor,
  credentialOf,
  deepFreeze,
  echoedFor,
  echoesOption,
  expiresOf,
  isHexBytes,
  isObject,
  measured,
  mppBroadcaster,
  pairingsOf,
  place,
  positionOf,
  read,
  requestAddress,
  tie,
  type Checked,
  type Echoed,
  type MppChallenge,
  type MppChoice,
  type MppCredential,
  type MppForms,
  withoutAgreement,
} from "./mpp-challenge.js";
import { isJcsRequest, stacksNetworkOf } from "./mpp-method-checks.js";
import { solanaChargePairing, type SolanaChargeChoice, type SolanaChargeUnsigned } from "./mpp-solana.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "./refusal.js";
import {
  MAX_STACKS_TX_BYTES,
  stacksRecover,
  stacksStatus,
  stacksTxid,
  type StacksNetwork,
  type StacksQuery,
  type StacksReader,
  type StacksRef,
  type StacksStatus,
} from "./stacks.js";
import type { LcpPattern } from "./x402.js";
import { MAX_SIGNATURE_BYTES } from "./internal/bounds.js";
import { EIP155_TEMPO_MPP } from "./internal/data/eip155-tempo-mpp.js";
import { STACKS as STACKS_DATA } from "./internal/data/stacks.js";
import type { Act } from "./internal/read.js";
import type { Entry, NoRead } from "./internal/registry.js";

const EVM = "mpp/charge/usdc/evm" as const;
const SOLANA = "mpp/charge/usdc/solana" as const;
const STACKS = "mpp/charge/usdc/stacks" as const;
const GATEWAY = "mpp/charge/usdc/gateway" as const;
type UsdcDirect = typeof EVM | typeof STACKS | typeof GATEWAY;

const MAX_REQUEST = 8192;
/**
 * The size bound of a `usdc` Stacks transaction, which `bound`, `reference` and `build`'s `complete` share: 1 to
 * `MAX_STACKS_TX_BYTES` bytes, else `mpp/stacks-tx-malformed`.
 */
const MAX_STACKS_TX = MAX_STACKS_TX_BYTES;
/** Stacks mainnet's chain id, `CHAIN_ID_MAINNET` (stacks-core 4.0.5, stacks-common/src/libcommon.rs:58). */
const STACKS_MAINNET_CHAIN = 1;
const STACKS_FORMAT = "stacks_transaction_v1";
const GATEWAY_FORMAT = "circle-gateway-v1";
const UINT = /^[0-9]{1,78}$/;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const C32_PRINCIPAL = /^S[0-9A-HJKMNP-TV-Z]{38,40}$/;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// ── The derivations.

/**
 * keccak256 of the challenge's `request` parameter's decoded bytes, as `0x` and lowercase hex. The bytes must be the
 * RFC 8785 form of their own parse, else `mpp/request-not-jcs`; they are hashed as received.
 */
export async function usdcRequestHash(requestParam: string): Promise<Hex | Refusal> {
  const bytes = base64UrlBytes(requestParam, MAX_REQUEST);
  if (typeof bytes === "string") return refusal("mpp/request-malformed");
  let text: string;
  let parsed: unknown;
  try {
    text = utf8.decode(bytes);
    parsed = parseJson(text);
  } catch {
    return refusal("mpp/request-malformed");
  }
  if (parsed === undefined) return refusal("mpp/request-malformed");
  if (!isJcsRequest(requestParam, parsed)) return refusal("mpp/request-not-jcs");
  return keccakHex(bytes);
}

/** keccak256 of the UTF-8 of the core's `canonicalJson` of `v`, or `mpp/challenge-malformed` where `v` has no such form. */
function keccakJcs(v: { [k: string]: string }): Hex | Refusal {
  const text = canonicalJson(v);
  return typeof text === "string" ? keccakHex(text) : refusal("mpp/challenge-malformed");
}

/**
 * `usdc`'s EIP-3009 nonce: keccak256 of the JCS of `{id, method: "usdc", realm, intent: "charge", requestHash}`, with
 * `requestHash` written as `0x` and 64 lowercase hex.
 */
export function usdcNonce(id: string, realm: string, requestHash: Hex): Hex | Refusal {
  const rh = normalHash(requestHash);
  if (rh === null) return refusal("mpp/request-malformed");
  return keccakJcs({ id: String(id), method: "usdc", realm: String(realm), intent: "charge", requestHash: rh });
}

/** The inputs of `usdc`'s Gateway salt, every one a string. */
export interface GatewaySaltInput {
  id: string;
  realm: string;
  requestHash: Hex;
  sourceNetwork: string;
  destinationNetwork: string;
  sourceDepositor: string;
  sourceSigner: string;
  recipient: string;
  destinationRecipient: string;
  amount: string;
  maxFee: string;
}

/** The salt's inputs a Gateway signing request carries from the chosen challenge. */
export type GatewayPreimage = Pick<GatewaySaltInput, "id" | "realm" | "requestHash" | "recipient">;

const SALT_KEYS = [
  "id",
  "realm",
  "requestHash",
  "sourceNetwork",
  "destinationNetwork",
  "sourceDepositor",
  "sourceSigner",
  "recipient",
  "destinationRecipient",
  "amount",
  "maxFee",
] as const;

/** `usdc`'s Gateway salt: keccak256 of the JCS of the inputs with `method` "usdc", `intent` "charge", `type` "gateway". */
export function usdcGatewaySalt(i: GatewaySaltInput): Hex | Refusal {
  if (!isObject(i)) return refusal("mpp/input-malformed");
  const out: { [k: string]: string } = { method: "usdc", intent: "charge", type: "gateway" };
  for (const k of SALT_KEYS) {
    const v = (i as unknown as { [k: string]: unknown })[k];
    if (typeof v !== "string") return refusal("mpp/input-malformed");
    out[k] = v;
  }
  return keccakJcs(out);
}

// ── Shared steps.

function profileOf(c: Checked | Echoed): { [k: string]: Json } {
  const p = c.details[String(c.details["type"])];
  return isObject(p) ? (p as { [k: string]: Json }) : {};
}

function str(v: Json | undefined): string {
  return typeof v === "string" ? v : "";
}

function advertiseAs(pairing: UsdcDirect) {
  return (
    doc: readonly MppChallenge[],
    h: AtrHash,
    link: string,
    offer: MppChallenge,
    position: number | null,
    act?: Act,
    agreementUrl?: string,
  ): MppChallenge[] | Refusal => {
    const pairings = pairingsOf(offer);
    if (isRefusal(pairings)) return pairings;
    if (!pairings.includes(pairing)) return refusal("mpp/not-this-pairing");
    return place(doc, h, link, offer, position, act, agreementUrl);
  };
}

/**
 * The challenge as the ATR's binding slot holds it: no member of `request` carries H on the `evm`, `stacks` and
 * `gateway` profiles, and the agreement its payment follows, which the seller writes after H, is left out
 * (`withoutAgreement`). A challenge that carries a `refused` member is `mpp/challenge-malformed`; a value that is not
 * an object comes back as it is.
 */
function unplaced(option: MppChallenge): MppChallenge | Refusal {
  if (isObject(option) && carriesRefused(option)) return refusal("mpp/challenge-malformed");
  return withoutAgreement(option);
}

function pattern(p: LcpPattern): LcpPattern {
  return deepFreeze(p);
}

// ── mpp/charge/usdc/evm.

/** The EIP-3009 authorization for the payer to sign, whose nonce is `usdcNonce` over the chosen challenge. */
async function evmBuild(choice: MppChoice, h: AtrHash) {
  if (!isObject(choice)) return refusal("mpp/input-malformed");
  const o = chosenFor(choice.challenge, h, EVM);
  if (isRefusal(o)) return o;
  const td = choice.tokenDomain;
  if (!isObject(td) || typeof td.name !== "string" || td.name === "" || typeof td.version !== "string" || td.version === "") {
    return refusal("mpp/input-malformed");
  }
  if (!isAddress(choice.from)) return checksumRefusal(choice.from) ?? refusal("mpp/input-malformed");
  const requestHash = await usdcRequestHash(o.challenge.request);
  if (isRefusal(requestHash)) return requestHash;
  const nonce = usdcNonce(o.challenge.id, o.challenge.realm, requestHash);
  if (isRefusal(nonce)) return nonce;
  const chainId = profileOf(o)["chainId"] as number;
  const expires = expiresOf(o);
  if (isRefusal(expires)) return expires;
  const validBefore = BigInt(expires);
  const typedData = eip3009TypedData({
    network: `eip155:${chainId}`,
    asset: str(o.request["currency"]) as Hex,
    name: td.name,
    version: td.version,
    from: choice.from,
    to: str(o.request["recipient"]) as Hex,
    value: str(o.request["amount"]),
    validAfter: 0n,
    validBefore,
    nonce,
  });
  if (isRefusal(typedData)) return typedData;
  const challenge = o.challenge;
  const from = choice.from;
  return {
    request: { kind: "eip712" as const, typedData },
    complete(signature: Hex): MppCredential<MppChallenge> | Refusal {
      if (!isHexBytes(signature, 1, MAX_SIGNATURE_BYTES)) return refusal("mpp/credential-malformed");
      return measured({
        challenge,
        source: `did:pkh:eip155:${chainId}:${from}`,
        payload: {
          type: "authorization",
          from,
          to: str(o.request["recipient"]),
          value: str(o.request["amount"]),
          validAfter: "0",
          validBefore: validBefore.toString(),
          nonce,
          signature,
        },
      });
    },
  };
}

/** H from the echoed challenge, once the authorization's nonce equals `usdcNonce` over it, by bytes. */
async function evmBinding(input: unknown): Promise<{ h: AtrHash; checked: Echoed; nonce: Hex } | Refusal> {
  const credential = credentialOf(input);
  if (isRefusal(credential)) return credential;
  const e = echoedFor(credential, EVM);
  if (isRefusal(e)) return e;
  if (e.payload["type"] !== "authorization") return refusal("mpp/credential-type");
  if (normalHash(e.payload["nonce"]) === null) return refusal("mpp/credential-malformed");
  const requestHash = await usdcRequestHash(credential.challenge.request);
  if (isRefusal(requestHash)) return requestHash;
  const nonce = usdcNonce(credential.challenge.id, credential.challenge.realm, requestHash);
  if (isRefusal(nonce)) return nonce;
  if (!sameBytes(e.payload["nonce"], nonce)) return refusal("mpp/nonce-not-usdc-derivation");
  return { h: e.h, checked: e.checked, nonce };
}

async function evmBound(input: unknown): Promise<AtrHash | Refusal> {
  const b = await evmBinding(input);
  return isRefusal(b) ? b : b.h;
}

/**
 * The authorization's read keys: its `AuthorizationUsed` nonce, its transfer's digest, `validBefore`, the
 * authorization as the token records its use, the payer (its `from`) and the members of the payment presented; and the
 * payee of `option`, the issued challenge the payment answers (`mppPayee`), whose refusal comes after the payment's,
 * then `mpp/challenge-not-option` where `option` is not the challenge the credential echoes (`echoesOption`); and the
 * position at issue `option` states, where it states one, from its `opaque.legalContextPosition` (`positionOf`), a
 * block number and that block's hash, from which `status` reads, a malformed one `mpp/issue-position-malformed`.
 */
async function evmReference(input: unknown, option: MppChallenge): Promise<(EvmRef & MppEip3009Ref) | Refusal> {
  const ref = withPayee(await evmKeys(input), mppPayee(option));
  if (isRefusal(ref)) return ref;
  const held = echoesOption((input as MppCredential).challenge, option);
  if (held !== true) return held;
  const position = evmPosition(positionOf(option));
  return isRefusal(position) ? position : { ...ref, ...position };
}

async function evmKeys(input: unknown): Promise<(Omit<EvmRef, "payee"> & Omit<MppEip3009Ref, "payee">) | Refusal> {
  const b = await evmBinding(input);
  if (isRefusal(b)) return b;
  const p = (input as MppCredential).payload;
  const value = uint256Of(p["value"]);
  const validBefore = uint256Of(p["validBefore"]);
  if (!isAddress(p["from"]) || !isAddress(p["to"]) || value === undefined || validBefore === undefined) {
    return checksumRefusal(p["from"], p["to"]) ?? refusal("mpp/credential-malformed");
  }
  const currency = requestAddress(b.checked, "currency");
  if (isRefusal(currency)) return currency;
  const chainId = profileOf(b.checked)["chainId"];
  if (typeof chainId !== "number" || !Number.isSafeInteger(chainId) || chainId <= 0) return refusal("mpp/request-malformed");
  const digest = await transferDigest({ from: p["from"], to: p["to"], value });
  if (isRefusal(digest)) return digest;
  return {
    network: `eip155:${chainId}`,
    settleBy: validBefore.toString(),
    bindingLog: { address: currency, topic0: AUTHORIZATION_USED_TOPIC, index: 2, value: b.nonce },
    transferLog: { address: currency, topic0: TRANSFER_TOPIC, identity: "from,to,value", digest },
    search: { address: currency, topics: [AUTHORIZATION_USED_TOPIC, null, b.nonce] },
    authorization: { scheme: "eip3009", at: currency, nonce: b.nonce, deadline: validBefore.toString(), asset: currency },
    payer: p["from"].toLowerCase() as Hex,
    presented: eip3009Presented(currency, p["from"], p["to"], value, b.nonce),
  };
}

/** The account whose signature authorises the pull: the authorization's `from`, which its signed message holds, lowercase. */
async function evmAuthorizer(input: unknown): Promise<Hex | Refusal> {
  const b = await evmBinding(input);
  if (isRefusal(b)) return b;
  const from = (input as MppCredential).payload["from"];
  return isAddress(from) ? (from.toLowerCase() as Hex) : (checksumRefusal(from) ?? refusal("mpp/credential-malformed"));
}

/**
 * `mpp/charge/usdc/evm`. The payee broadcasts (`broadcaster` answers `"payee"` for a credential of `type`
 * `authorization`): the payer signs an EIP-3009 authorization, and the seller's server submits it and pays the gas;
 * `status` reads that transaction. A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.
 */
export const chargeUsdcEvm = Object.freeze({
  id: EVM,
  data: EIP155_TEMPO_MPP[EVM],
  pattern: pattern({
    pattern: "id-reuse",
    profile: "mpp/charge",
    onChain: true,
    zeroPartyRecoverable: false,
    forwardIndexable: false,
  }),
  claims: true as boolean,
  unplaced,
  tie,
  advertise: advertiseAs(EVM),
  read,
  build: evmBuild as (choice: MppChoice, h: AtrHash) => Promise<UsdcUnsigned | Refusal>,
  bound: evmBound,
  broadcaster: mppBroadcaster(byType({ authorization: "payee" })),
  reference: evmReference,
  authorizer: evmAuthorizer,
  status: mppEip3009Status,
}) satisfies Entry<
  typeof EVM,
  MppCredential,
  EvmRef & MppEip3009Ref,
  MppEvmReader,
  MppForms & {
    choice: MppChoice;
    unsigned: UsdcUnsigned;
    landed: { transaction?: Hex };
    network: never;
    query: EvmQuery<unknown>;
    answer: MppEvmStatus;
  }
>;

// ── mpp/charge/usdc/solana.

/**
 * `mpp/charge/usdc/solana`, which takes only `type="transaction"` credentials. The payee broadcasts (`broadcaster`
 * answers `"payee"` for them): the seller's server broadcasts the transaction the payer signed, and `status` reads it.
 * A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.
 */
export const chargeUsdcSolana = solanaChargePairing({
  id: SOLANA,
  details: (c: Checked | Echoed) => profileOf(c),
  networkRequired: true,
  occupied: () => refusal("mpp/carrier-occupied"),
}) satisfies Entry<
  typeof SOLANA,
  MppCredential,
  SvmRef,
  SvmReader,
  MppForms & {
    choice: SolanaChargeChoice;
    unsigned: SolanaChargeUnsigned;
    landed: object;
    network: SolanaNetwork;
    query: SvmQuery;
    answer: SvmStatus;
  }
>;

// ── mpp/charge/usdc/stacks.

/** The buyer's inputs to the Stacks build: the chosen challenge and the payer's c32 standard principal. */
export interface StacksChargeChoice {
  challenge: MppChallenge & { id: string };
  from: string;
}

/**
 * What the signer is handed for each `usdc` profile, and how its answer completes the credential. Each `complete`
 * measures the credential it would return as `bound` measures every credential, its echoed challenge included, and
 * refuses one over the credential size bound, 64 KiB, with `mpp/credential-malformed`, the code `bound` gives it.
 */
export type UsdcUnsigned =
  | {
      request: { kind: "eip712"; typedData: Eip3009TypedData };
      complete(signature: Hex): MppCredential<MppChallenge> | Refusal;
    }
  | {
      /**
       * The transfer to sign for the challenge's chain, `chainId`, at that network's version: 0x00 on chain 1, mainnet,
       * and 0x80 on any other. `complete` takes the signed transaction's bytes, and refuses a value that is not a
       * `Uint8Array` with `mpp/credential-malformed`. It then checks in `bound`'s order: a credential over the credential
       * size bound, its echoed challenge included, is `mpp/credential-malformed`, read first; then bytes that are empty,
       * over 16,384 bytes or that a Stacks node does not decode are `mpp/stacks-tx-malformed`, and a transaction of
       * another chain id or version is `stacks/chain-mismatch`, as `bound` refuses them.
       */
      request: {
        kind: "stacks-contract-call";
        chainId: number;
        contract: string;
        functionName: "transfer";
        args: { amount: string; sender: string; recipient: string; memo: AtrHash };
        postCondition: "SentEq";
        postConditionMode: "deny";
        anchorMode: "onChainOnly";
      };
      complete(serializedTx: Uint8Array): MppCredential<MppChallenge> | Refusal;
    }
  | {
      /**
       * The salt's preimage from the chosen challenge, and the `maxBlockHeight` the burn intent signs, a decimal
       * string. `complete` refuses a burn intent whose `maxBlockHeight`, read as a decimal, is not that value, with
       * `mpp/max-block-height-changed`. `challengeRequest` is the chosen challenge's `request` parameter as issued
       * (base64url): `usdcRequestHash(challengeRequest)` is `preimage.requestHash`, and it holds the amount, the currency,
       * the destination network and the `maxFee` the burn intent grants, so a client can show them and hold the hash to
       * them.
       */
      request: {
        kind: "gateway-burn-intent";
        preimage: GatewayPreimage;
        maxBlockHeight: string;
        challengeRequest: string;
      };
      complete(c: {
        source: string;
        sourceNetwork: string;
        destinationNetwork: string;
        maxFee: string;
        burnIntent: Json;
        signature: Hex;
      }): MppCredential<MppChallenge> | Refusal;
    };

/**
 * True when a node of the challenge's network takes the transaction: its chain id is the challenge's `chainId`, and
 * its version is that network's, 0x00 on mainnet and 0x80 on any other. stacks-core 4.0.5 refuses a transaction of
 * another chain id, then one of version 0x00 on a node that is not mainnet's and one of version 0x80 on mainnet's
 * (stackslib/src/chainstate/stacks/db/transactions/processing/validation.rs:49-79), and a mainnet node's chain id is
 * `CHAIN_ID_MAINNET`, 1, and no other (stackslib/src/config/mod.rs:1844-1857; stacks-common/src/libcommon.rs:58).
 * That source ties mainnet to chain id 1; the reverse, that chain id 1 names mainnet, is the CAIP-2 convention, under
 * which `stacks:1` is Stacks mainnet (`StacksNetwork`). So a challenge's `chainId` 1 is read as mainnet, version 0x00.
 */
function onNetwork(tx: StacksTransaction, chainId: number): boolean {
  return tx.chainId === chainId && tx.version === (chainId === STACKS_MAINNET_CHAIN ? 0x00 : 0x80);
}

/**
 * The SIP-010 `transfer` for the buyer's Stacks wallet to build and sign: `(amount, sender, recipient, (some H))` on
 * the profile's token contract, one `SentEq` post-condition, post-condition mode Deny and anchor mode OnChainOnly, for
 * the profile's `chainId`. `complete` reads the credential as `bound` reads it, in its order: a credential over the
 * credential size bound is `mpp/credential-malformed` (`measured`); then bytes that are empty, over the size bound or
 * that a Stacks node does not decode are `mpp/stacks-tx-malformed`, and a transaction a node of the challenge's network
 * does not take (`onNetwork`) is `stacks/chain-mismatch`.
 */
async function stacksBuild(choice: StacksChargeChoice, h: AtrHash) {
  if (!isObject(choice)) return refusal("mpp/input-malformed");
  const o = chosenFor(choice.challenge, h, STACKS);
  if (isRefusal(o)) return o;
  if (typeof choice.from !== "string" || !C32_PRINCIPAL.test(choice.from)) return refusal("mpp/input-malformed");
  const p = profileOf(o);
  const memo = normalHash(h)!;
  const chainId = str(p["chainId"]);
  const challenge = o.challenge;
  const from = choice.from;
  return {
    request: {
      kind: "stacks-contract-call" as const,
      chainId: Number(chainId),
      contract: `${str(p["contractAddress"])}.${str(p["contractName"])}`,
      functionName: "transfer" as const,
      args: { amount: str(o.request["amount"]), sender: from, recipient: str(o.request["recipient"]), memo },
      postCondition: "SentEq" as const,
      postConditionMode: "deny" as const,
      anchorMode: "onChainOnly" as const,
    },
    complete(serializedTx: Uint8Array): MppCredential<MppChallenge> | Refusal {
      if (!(serializedTx instanceof Uint8Array)) return refusal("mpp/credential-malformed");
      const credential = measured({
        challenge,
        source: `stacks:${chainId}:${from}`,
        payload: { type: "transaction", transaction: base64.encode(serializedTx), transactionFormat: STACKS_FORMAT },
      });
      if (isRefusal(credential)) return credential;
      if (serializedTx.length === 0 || serializedTx.length > MAX_STACKS_TX) return refusal("mpp/stacks-tx-malformed");
      const tx = readStacksTransaction(serializedTx);
      if (tx === undefined) return refusal("mpp/stacks-tx-malformed");
      return onNetwork(tx, Number(chainId)) ? credential : refusal("stacks/chain-mismatch");
    },
  };
}

/**
 * H from the echoed challenge, once its transaction is one a Stacks node decodes and serializes back to the same bytes
 * (`readStacksTransaction`), one a node of the challenge's network takes (`onNetwork`, else
 * `stacks/chain-mismatch`), and calls `transfer` with `(some H)` as its fourth argument. Nothing but that argument
 * is read for H.
 */
async function stacksBinding(
  input: unknown,
): Promise<
  { h: AtrHash; checked: Echoed; wire: Uint8Array; tx: StacksTransaction; call: NonNullable<StacksTransaction["call"]> } | Refusal
> {
  const credential = credentialOf(input);
  if (isRefusal(credential)) return credential;
  const e = echoedFor(credential, STACKS);
  if (isRefusal(e)) return e;
  if (e.payload["type"] !== "transaction") return refusal("mpp/credential-type");
  const format = e.payload["transactionFormat"];
  if (format !== undefined && format !== STACKS_FORMAT) return refusal("mpp/stacks-tx-malformed");
  const text = e.payload["transaction"];
  if (typeof text !== "string" || text.length > Math.ceil(MAX_STACKS_TX / 3) * 4) return refusal("mpp/stacks-tx-malformed");
  const wire = fromBase64(text);
  if (wire === null || wire.length === 0 || wire.length > MAX_STACKS_TX) return refusal("mpp/stacks-tx-malformed");
  const tx = readStacksTransaction(wire);
  if (tx === undefined) return refusal("mpp/stacks-tx-malformed");
  if (!onNetwork(tx, Number(str(profileOf(e.checked)["chainId"])))) return refusal("stacks/chain-mismatch");
  const call = tx.call;
  const fourth = call?.functionName === "transfer" ? call.args[3] : undefined;
  if (call === null || fourth === undefined || hexOf(fourth) !== memoArgument(e.h)) return refusal("mpp/stacks-memo-not-h");
  return { h: e.h, checked: e.checked, wire, tx, call };
}

async function stacksBound(input: unknown): Promise<AtrHash | Refusal> {
  const b = await stacksBinding(input);
  return isRefusal(b) ? b : b.h;
}

/**
 * The read keys of the decoded transaction: the profile's network, the origin's c32 address and spending-condition
 * nonce, `signed`, the digest of what the origin signed, which a read compares with the landed transaction's
 * (`presented`), and, for a standard authorization, the transaction id, a hint the read takes first. The origin's
 * address is written in c32check as a Stacks node writes it (`c32Address`): its signer's hash160 at its hash mode's
 * version on the transaction's network, as stacks-core 4.0.5 gives a transaction's origin address
 * (stacks-codec/src/transaction.rs:3441-3458): P2PKH's single-signature version, 22 on mainnet and 26 on testnet, and
 * every other hash mode's multisig version, 20 and 21 (transaction.rs:897-905, :1087-1095, :1245-1261;
 * stacks-common/src/address/mod.rs:31-34). With them, the payee of `option`, the issued challenge the payment answers
 * (`mppPayee`), whose refusal comes after the payment's, and the position at issue `option` states (`positionOf`:
 * `opaque.legalContextPosition`, a Stacks block height and its `index_block_hash`), absent where it states none; a
 * credential whose echoed challenge is not `option`, by its `id` and each member MPP binds the id to, its `request` and
 * `opaque` by their decoded members (`echoesOption`), one whose `opaque` states another position at issue among them,
 * is `mpp/challenge-not-option`, and an `option` that is no challenge `mpp/challenge-malformed`. The position is read
 * from `option` alone, after that compare.
 */
async function stacksReference(
  input: unknown,
  option: MppChallenge,
): Promise<(Omit<StacksRef, "payee"> & { payee: string }) | Refusal> {
  const keys = await stacksKeys(input, option);
  return isRefusal(keys) ? keys : withPayee(keys, mppPayee(option));
}

async function stacksKeys(input: unknown, option: MppChallenge): Promise<Omit<StacksRef, "payee"> | Refusal> {
  const b = await stacksBinding(input);
  if (isRefusal(b)) return b;
  const network = stacksNetworkOf(b.checked.details);
  if (network === undefined) return refusal("mpp/request-malformed");
  const held = echoesOption(b.checked.challenge, option);
  if (held !== true) return held;
  const position = positionOf(option);
  if (isRefusal(position)) return position;
  const { tx } = b;
  const single = tx.origin.hashMode === 0x00;
  const version = tx.version === 0x00 ? (single ? 22 : 20) : single ? 26 : 21;
  const origin = c32Address(version, tx.origin.signer);
  const signed = originSigned(b.wire)!;
  const ref: Omit<StacksRef, "payee"> = {
    network,
    origin,
    nonce: tx.origin.nonce.toString(),
    signed,
    ...(position === undefined ? {} : { position: { number: BigInt(position.number), hash: position.hash as Hex } }),
  };
  return tx.standard ? { ...ref, transaction: stacksTxid(b.wire) } : ref;
}

/**
 * `mpp/charge/usdc/stacks`. The payee broadcasts (`broadcaster` answers `"payee"` for a credential of `type`
 * `transaction`): the seller's server sponsors and broadcasts the Stacks transaction the payer signed; `status` reads
 * it. A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.
 */
export const chargeUsdcStacks = Object.freeze({
  id: STACKS,
  data: STACKS_DATA[STACKS],
  pattern: pattern({
    pattern: "native-field",
    profile: "mpp/charge/usdc/stacks",
    onChain: true,
    zeroPartyRecoverable: true,
    forwardIndexable: false,
  }),
  claims: true as boolean,
  unplaced,
  tie,
  advertise: advertiseAs(STACKS),
  read,
  build: stacksBuild,
  bound: stacksBound,
  broadcaster: mppBroadcaster(byType({ transaction: "payee" })),
  reference: stacksReference,
  status: stacksStatus,
  recover: stacksRecover,
}) satisfies Entry<
  typeof STACKS,
  MppCredential,
  StacksRef,
  StacksReader,
  MppForms & {
    choice: StacksChargeChoice;
    unsigned: UsdcUnsigned;
    landed: { h: AtrHash };
    network: StacksNetwork;
    query: StacksQuery;
    answer: StacksStatus;
  }
>;

// ── mpp/charge/usdc/gateway.

/**
 * The buyer's inputs to the Gateway build: the chosen challenge; `sourceNetwork`, the CAIP-2 network the burn intent
 * spends from, for which the next two were read; the `burnIntentExpirationHeight` Circle Gateway's `GET /v1/info`
 * serves for that network; and that network's Gateway Wallet's `withdrawalDelay()`, in blocks, each of the two a
 * decimal string below 2^256.
 */
export interface GatewayChargeChoice {
  challenge: MppChallenge & { id: string };
  sourceNetwork: string;
  burnIntentExpirationHeight: string;
  withdrawalDelay: string;
}

/** The 100 seconds of margin, and the 7 days `withdrawalDelay` spans, in seconds. */
const MARGIN_SECONDS = 100n;
const DELAY_SECONDS = 604_800n;

/**
 * The `maxBlockHeight` a Gateway burn intent signs: `burnIntentExpirationHeight` plus 100 seconds counted in blocks at
 * the pace of `withdrawalDelay`'s 7 days, ceil(withdrawalDelay × 100 / 604,800), as a decimal string; undefined where
 * an input is not a decimal string below 2^256 or the sum exceeds 2^256 − 1.
 */
function gatewayMaxBlockHeight(height: unknown, delay: unknown): string | undefined {
  const h = uint256Of(height);
  const d = uint256Of(delay);
  if (h === undefined || d === undefined) return undefined;
  const ceiling = h + (d * MARGIN_SECONDS + DELAY_SECONDS - 1n) / DELAY_SECONDS;
  return ceiling < UINT256_LIMIT ? ceiling.toString() : undefined;
}

/**
 * CAIP-10 of a TransferSpec `bytes32` account on `network`: on `eip155:*` the last 20 bytes as `0x` lowercase hex, the
 * first 12 being zero; on `solana:*` base58 of the 32 bytes. Anything else is undefined.
 */
export function gatewayAccount(network: string, word: unknown): string | undefined {
  if (typeof word !== "string" || !BYTES32.test(word)) return undefined;
  const b = bytesOf(word)!;
  if (network.startsWith("eip155:")) {
    if (b.subarray(0, 12).some((x) => x !== 0)) return undefined;
    return `${network}:0x${word.slice(26).toLowerCase()}`;
  }
  if (network.startsWith("solana:")) return `${network}:${keyString(b)}`;
  return undefined;
}

/** A Gateway uint256 as a decimal string without leading zeros, from a decimal string or a safe integer. */
function decimalOf(v: unknown): string | undefined {
  if (typeof v === "string" && UINT.test(v)) return BigInt(v).toString();
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return String(v);
  return undefined;
}

/**
 * H from the echoed challenge, once the signed burn intent's TransferSpec salt equals `usdcGatewaySalt` over the
 * challenge and the credential's own values, by bytes. The layout read is `authorization.format` absent or
 * `circle-gateway-v1`, and `authorization.transfer` a SignedBurnIntent `{burnIntent: {maxBlockHeight, maxFee, spec},
 * signature}`; anything else is `mpp/gateway-unread`. The request's `recipient`, which the salt's preimage carries, is a
 * string, else `mpp/request-malformed`, the code `advertise` gives. No signature is verified and no value is compared.
 */
async function gatewayBound(input: unknown): Promise<AtrHash | Refusal> {
  const credential = credentialOf(input);
  if (isRefusal(credential)) return credential;
  const e = echoedFor(credential, GATEWAY);
  if (isRefusal(e)) return e;
  const p = e.payload;
  if (p["type"] !== "transfer") return refusal("mpp/credential-type");
  const source = credential.source;
  const sourceNetwork = p["sourceNetwork"];
  const destinationNetwork = p["destinationNetwork"];
  if (typeof source !== "string" || typeof sourceNetwork !== "string" || typeof destinationNetwork !== "string") {
    return refusal("mpp/credential-malformed");
  }
  const a = p["authorization"];
  if (!isObject(a) || (a["format"] !== undefined && a["format"] !== GATEWAY_FORMAT)) return refusal("mpp/gateway-unread");
  const transfer = a["transfer"];
  if (!isObject(transfer) || transfer["burnIntentSet"] !== undefined || typeof transfer["signature"] !== "string") {
    return refusal("mpp/gateway-unread");
  }
  const intent = transfer["burnIntent"];
  const spec = isObject(intent) ? intent["spec"] : undefined;
  if (!isObject(intent) || !isObject(spec)) return refusal("mpp/gateway-unread");
  const salt = spec["salt"];
  const amount = decimalOf(spec["value"]);
  const maxFee = decimalOf(intent["maxFee"]);
  const sourceSigner = gatewayAccount(sourceNetwork, spec["sourceSigner"]);
  const destinationRecipient = gatewayAccount(destinationNetwork, spec["destinationRecipient"]);
  if (
    typeof salt !== "string" ||
    !BYTES32.test(salt) ||
    amount === undefined ||
    maxFee === undefined ||
    sourceSigner === undefined ||
    destinationRecipient === undefined
  ) {
    return refusal("mpp/gateway-unread");
  }
  const requestHash = await usdcRequestHash(credential.challenge.request);
  if (isRefusal(requestHash)) return requestHash;
  const recipient = e.checked.request["recipient"];
  if (typeof recipient !== "string") return refusal("mpp/request-malformed");
  const expected = usdcGatewaySalt({
    id: credential.challenge.id,
    realm: credential.challenge.realm,
    requestHash,
    sourceNetwork,
    destinationNetwork,
    sourceDepositor: source,
    sourceSigner,
    recipient,
    destinationRecipient,
    amount,
    maxFee,
  });
  if (isRefusal(expected)) return expected;
  return sameBytes(salt, expected) ? e.h : refusal("mpp/salt-not-usdc-derivation");
}

/**
 * The chosen challenge's values of the salt's preimage, as data, and the `maxBlockHeight` the burn intent signs,
 * `gatewayMaxBlockHeight` of the choice's `burnIntentExpirationHeight` and `withdrawalDelay`: the buyer's Gateway client
 * adds its own values, computes `usdcGatewaySalt`, sets the result as `spec.salt` and `maxBlockHeight` as given, then
 * signs. A `sourceNetwork` that is absent or empty, or a height or delay that is absent, not a decimal string below
 * 2^256, or whose ceiling exceeds 2^256 − 1, is `mpp/input-malformed`. `complete` wraps the signed burn intent; it
 * refuses a `sourceNetwork` other than the choice's, the network the height was read for, `mpp/input-malformed`, and a
 * burn intent whose `maxBlockHeight`, read as a decimal string or a safe integer, is not the one built,
 * `mpp/max-block-height-changed`.
 */
async function gatewayBuild(choice: GatewayChargeChoice, h: AtrHash) {
  if (!isObject(choice)) return refusal("mpp/input-malformed");
  const o = chosenFor(choice.challenge, h, GATEWAY);
  if (isRefusal(o)) return o;
  const sourceNetwork = choice.sourceNetwork;
  if (typeof sourceNetwork !== "string" || sourceNetwork === "") return refusal("mpp/input-malformed");
  const maxBlockHeight = gatewayMaxBlockHeight(choice.burnIntentExpirationHeight, choice.withdrawalDelay);
  if (maxBlockHeight === undefined) return refusal("mpp/input-malformed");
  const requestHash = await usdcRequestHash(o.challenge.request);
  if (isRefusal(requestHash)) return requestHash;
  const challenge = o.challenge;
  const preimage: GatewayPreimage = { id: challenge.id, realm: challenge.realm, requestHash, recipient: str(o.request["recipient"]) };
  return {
    request: { kind: "gateway-burn-intent" as const, preimage, maxBlockHeight, challengeRequest: challenge.request },
    complete(c: {
      source: string;
      sourceNetwork: string;
      destinationNetwork: string;
      maxFee: string;
      burnIntent: Json;
      signature: Hex;
    }): MppCredential<MppChallenge> | Refusal {
      if (!isObject(c) || !isObject(c.burnIntent) || !isHexBytes(c.signature, 1, MAX_SIGNATURE_BYTES)) {
        return refusal("mpp/credential-malformed");
      }
      for (const k of ["source", "sourceNetwork", "destinationNetwork", "maxFee"] as const) {
        if (typeof c[k] !== "string" || c[k] === "") return refusal("mpp/credential-malformed");
      }
      if (c.sourceNetwork !== sourceNetwork) return refusal("mpp/input-malformed");
      if (decimalOf(c.burnIntent["maxBlockHeight"]) !== maxBlockHeight) return refusal("mpp/max-block-height-changed");
      return measured({
        challenge,
        source: c.source,
        payload: {
          type: "transfer",
          sourceNetwork: c.sourceNetwork,
          destinationNetwork: c.destinationNetwork,
          maxFee: c.maxFee,
          authorization: { format: GATEWAY_FORMAT, transfer: { burnIntent: c.burnIntent, signature: c.signature } },
        },
      });
    },
  };
}

/**
 * `mpp/charge/usdc/gateway`. The payee broadcasts (`broadcaster` answers `"payee"` for a credential of `type`
 * `transfer`): the seller's server submits the burn intent the payer signed through Circle Gateway, which settles it;
 * no `status` reads it. A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.
 */
export const chargeUsdcGateway = Object.freeze({
  id: GATEWAY,
  data: EIP155_TEMPO_MPP[GATEWAY],
  pattern: pattern({
    pattern: "id-reuse",
    profile: "mpp/charge",
    onChain: true,
    zeroPartyRecoverable: false,
    forwardIndexable: false,
  }),
  claims: true as boolean,
  unplaced,
  tie,
  advertise: advertiseAs(GATEWAY),
  read,
  build: gatewayBuild,
  bound: gatewayBound,
  broadcaster: mppBroadcaster(byType({ transfer: "payee" })),
}) satisfies Entry<
  typeof GATEWAY,
  MppCredential,
  never,
  never,
  MppForms & NoRead & { choice: GatewayChargeChoice; unsigned: UsdcUnsigned }
>;
