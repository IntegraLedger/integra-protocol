/**
 * The request checks of MPP's `card`, `stripe` and `usdc` challenges, which `pairingsOf` runs for each (intent, method)
 * and which name the pairing a challenge offers. `usdc` names its pairing by `methodDetails.type`.
 */
import { canonicalJson, type Json } from "./core.js";
import { checksumRefusal, isAddress } from "./fields.js";
import { isCanonicalPrincipal } from "./internal/c32.js";
import type { MppChallenge, MppPairingId } from "./mpp-challenge.js";
import { NATIVE_USDC } from "./internal/data/native-usdc.js";
import { solanaChargePairings, solanaNetworkOf } from "./mpp-rail-checks.js";
import { toBase64Url } from "./rail-bytes.js";
import { isRefusal, refusal, type Refusal } from "./refusal.js";

type Obj = { [k: string]: Json };

const POSITIVE = /^[1-9][0-9]{0,77}$/;
const STACKS_CHAIN = /^(?:0|[1-9][0-9]{0,9})$/;
const STACKS_NAME = /^[a-zA-Z]([a-zA-Z0-9]|[-_])*$/;
const C32_PRINCIPAL = /^S[0-9A-HJKMNP-TV-Z]{38,40}$/;
/** Stripe metadata: at most 50 keys, key names at most 40 characters without square brackets, values at most 500. */
export const STRIPE_METADATA = Object.freeze({ keys: 50, keyLength: 40, valueLength: 500 });
/** The profiles `usdc`'s `methodDetails.type` names, and the pairing each one is. */
export const USDC_PROFILES: { readonly [type: string]: MppPairingId } = Object.freeze({
  evm: "mpp/charge/usdc/evm",
  solana: "mpp/charge/usdc/solana",
  stacks: "mpp/charge/usdc/stacks",
  gateway: "mpp/charge/usdc/gateway",
});

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
}

/**
 * A Stripe `metadata` map as Stripe bounds it, with `extra` more keys to come; absent is valid. Anything else is
 * `mpp/metadata-malformed`.
 */
export function stripeMetadataValid(m: unknown, extra = 0): true | Refusal {
  if (m === undefined) return true;
  if (!isObj(m)) return refusal("mpp/metadata-malformed");
  const entries = Object.entries(m);
  if (entries.length + extra > STRIPE_METADATA.keys) return refusal("mpp/metadata-malformed");
  for (const [k, v] of entries) {
    if (k.length === 0 || k.length > STRIPE_METADATA.keyLength || /[[\]]/.test(k)) return refusal("mpp/metadata-malformed");
    if (typeof v !== "string" || v.length > STRIPE_METADATA.valueLength) return refusal("mpp/metadata-malformed");
  }
  return true;
}

/** `charge` on `card`: `externalId`, the member that carries H, absent or a string. */
export function cardChargePairings(r: Obj): readonly MppPairingId[] | Refusal {
  if (r["externalId"] !== undefined && typeof r["externalId"] !== "string") return refusal("mpp/request-malformed");
  return ["mpp/charge/card"];
}

/** `charge` on `stripe`: `methodDetails.metadata`, which holds the member that carries H, within Stripe's bounds. */
export function stripeChargePairings(_r: Obj, d: Obj): readonly MppPairingId[] | Refusal {
  const m = stripeMetadataValid(d["metadata"]);
  return m === true ? ["mpp/charge/stripe"] : m;
}

/** `subscription` on `stripe`: `methodDetails.metadata` within Stripe's bounds. */
export function stripeSubscriptionPairings(_r: Obj, d: Obj): readonly MppPairingId[] | Refusal {
  const m = stripeMetadataValid(d["metadata"]);
  return m === true ? ["mpp/subscription/stripe"] : m;
}

/**
 * The active `usdc` profile: `methodDetails.type` names one of `evm`, `solana`, `stacks` or `gateway`, and
 * `methodDetails` holds exactly that one profile details object. Anything else is `mpp/usdc-profile`.
 */
export function usdcProfile(d: Obj): { type: string; details: Obj } | Refusal {
  const type = d["type"];
  if (typeof type !== "string" || !Object.hasOwn(USDC_PROFILES, type)) return refusal("mpp/usdc-profile");
  const details = d[type];
  if (!isObj(details)) return refusal("mpp/usdc-profile");
  for (const other of Object.keys(USDC_PROFILES)) {
    if (other !== type && d[other] !== undefined) return refusal("mpp/usdc-profile");
  }
  return { type, details };
}

/**
 * True when a challenge's `request` parameter is the base64url, without padding, of the UTF-8 of the RFC 8785 form of
 * `parsed`, its own parse: the bytes `usdc`'s request hash covers.
 */
export function isJcsRequest(requestParam: string, parsed: unknown): boolean {
  const text = canonicalJson(parsed as Json);
  return typeof text === "string" && toBase64Url(new TextEncoder().encode(text)) === requestParam;
}

/**
 * `charge` on `usdc`: the active profile, `amount` a positive integer string, `recipient` a string, and what each
 * profile's build reads: EVM `chainId` and addresses, with `decimals` 6 (else `mpp/request-malformed`, or
 * `eip155/address-checksum` for an address whose checksum fails) and
 * `credentialTypes` absent or `["authorization"]`, the Gateway profile's absent or `["transfer"]` (else
 * `mpp/credential-types`), as v00 of the draft requires (draft-usdc-charge-00 at tempoxyz/mpp-specs 1f0574a, lines
 * 297-298 and 414), and an EVM `currency` that is the native USDC Circle publishes for its `chainId` (`NATIVE_USDC`;
 * lines 300-301), else `mpp/usdc-not-native`, a chain the table lacks included; the Solana charge's checks on the Solana details, whose `network`
 * is required, and on `externalId`, its carrier; Stacks `chainId`, the token contract, and `recipient` as a Stacks node
 * writes a principal (`isCanonicalPrincipal`), the spelling the read compares with. The Gateway build reads
 * `recipient` and the request's hash, and none of the Gateway details. No other profile reads `externalId`. The EVM and
 * Gateway derivations hash the request as received, so on those profiles it is in its RFC 8785 form
 * (`mpp/request-not-jcs`).
 */
export function usdcChargePairings(r: Obj, d: Obj, c: MppChallenge): readonly MppPairingId[] | Refusal {
  const profile = usdcProfile(d);
  if (isRefusal(profile)) return profile;
  const p = profile.details;
  if (typeof r["amount"] !== "string" || !POSITIVE.test(r["amount"]) || typeof r["recipient"] !== "string") {
    return refusal("mpp/request-malformed");
  }
  switch (profile.type) {
    case "evm": {
      if (!isPositiveInt(p["chainId"])) return refusal("mpp/request-malformed");
      if (!isAddress(r["currency"]) || !isAddress(r["recipient"])) {
        return checksumRefusal(r["currency"], r["recipient"]) ?? refusal("mpp/request-malformed");
      }
      if (p["decimals"] !== 6) return refusal("mpp/request-malformed");
      if (!onlyType(p["credentialTypes"], "authorization")) return refusal("mpp/credential-types");
      if (NATIVE_USDC.get(p["chainId"] as number) !== (r["currency"] as string).toLowerCase()) return refusal("mpp/usdc-not-native");
      return isJcsRequest(c.request, r) ? ["mpp/charge/usdc/evm"] : refusal("mpp/request-not-jcs");
    }
    case "solana": {
      const network = solanaNetworkOf(p, true);
      if (network !== null && typeof network === "object") return network;
      const solana = solanaChargePairings(r, p);
      return isRefusal(solana) ? solana : ["mpp/charge/usdc/solana"];
    }
    case "stacks": {
      const chainId = p["chainId"];
      if (typeof chainId !== "string" || !STACKS_CHAIN.test(chainId) || Number(chainId) > 0xffffffff) {
        return refusal("mpp/request-malformed");
      }
      if (typeof p["contractAddress"] !== "string" || !C32_PRINCIPAL.test(p["contractAddress"])) {
        return refusal("mpp/request-malformed");
      }
      if (typeof p["contractName"] !== "string" || p["contractName"].length > 128 || !STACKS_NAME.test(p["contractName"])) {
        return refusal("mpp/request-malformed");
      }
      if (!isCanonicalPrincipal(r["recipient"])) return refusal("mpp/request-malformed");
      return ["mpp/charge/usdc/stacks"];
    }
    default:
      if (!onlyType(p["credentialTypes"], "transfer")) return refusal("mpp/credential-types");
      return isJcsRequest(c.request, r) ? ["mpp/charge/usdc/gateway"] : refusal("mpp/request-not-jcs");
  }
}

/**
 * A profile's `credentialTypes`: absent, which implies the one type v00 of the `usdc` draft admits, or exactly a list
 * holding that type alone (draft-usdc-charge-00 at tempoxyz/mpp-specs 1f0574a, lines 298 and 414).
 */
function onlyType(types: unknown, only: string): boolean {
  return types === undefined || (Array.isArray(types) && types.length === 1 && types[0] === only);
}

/** The CAIP-2 network of a `usdc` Stacks profile: `stacks:` and its `chainId`. */
export function stacksNetworkOf(details: Obj): `stacks:${string}` | undefined {
  const p = details["stacks"];
  const chainId = isObj(p) ? p["chainId"] : undefined;
  return typeof chainId === "string" && STACKS_CHAIN.test(chainId) ? `stacks:${chainId}` : undefined;
}
