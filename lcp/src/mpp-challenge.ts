/**
 * MPP's `Payment` challenge, shared by every MPP pairing: writing and parsing the `WWW-Authenticate` field, writing
 * and reading the credential's field and the `Payment-Receipt` field, the challenge `id` derived from the ATR hash, the
 * LCP reference in `opaque`, the binding slot, the digest of what was issued, the buyer's reading, the check on an
 * echoed challenge, the attribution memo and the problem types.
 */
import {
  canonicalJson,
  digestJson,
  fromLcpString,
  fromRawBytes,
  hashEquals,
  isHttpsLink,
  isOtherSchemeLink,
  parseJson,
  toLcpString,
  toRawBytes,
  type AtrHash,
  type Json,
} from "./core.js";
import { bytesOf, hexOf, keccak, keccakHex, sameBytes, type Hex } from "./evm-abi.js";
import { checksumRefusal, isAddress, normalHash } from "./fields.js";
import { agreementFault, agreementUrlFault } from "./internal/agreement.js";
import { decodeObject, decodeStringMap, opaqueMembers } from "./internal/base64url-json.js";
import type { Act } from "./internal/read.js";
import { broadcasterOf, type Broadcaster } from "./internal/broadcaster.js";
import { REFUSAL_CODES } from "./internal/codes.js";
import { decode as decodeInvoice, FIELD } from "./internal/lightning.js";
import {
  cardChargePairings,
  stripeChargePairings,
  stripeSubscriptionPairings,
  usdcChargePairings,
} from "./mpp-method-checks.js";
import {
  hederaSessionPairings,
  nearIntentsChargePairings,
  solanaChargePairings,
  solanaSessionPairings,
  solanaSubscriptionPairings,
  xrplChargePairings,
  xrplSessionPairings,
} from "./mpp-rail-checks.js";
import { lcpChargePairings } from "./mpp-lcp.js";
import { agreementText, LEGAL_CONTEXT_AGREEMENT, statedAgreementIn, type StatedAgreement } from "./internal/agreed.js";
import { issuePositionIn, LEGAL_CONTEXT_POSITION, namespaceOf, type IssuePosition } from "./internal/position.js";
import { base64UrlBytes, fromBase64Url, toBase64Url } from "./rail-bytes.js";
import { carriesRefused, isRefusal, readToRepeat, refusal, type Refusal } from "./refusal.js";
import {
  MAX_CHALLENGE_DEPTH,
  MAX_CHALLENGE_MEMBER_BYTES,
  MAX_CHALLENGES,
  MAX_CREDENTIAL_BYTES,
  MAX_HEADER_BYTES,
  MAX_LINK_LENGTH,
} from "./internal/bounds.js";
import { CARD } from "./internal/data/card.js";
import { EIP155_TEMPO_MPP } from "./internal/data/eip155-tempo-mpp.js";
import { LIGHTNING } from "./internal/data/lightning.js";
import { NEAR } from "./internal/data/near.js";
import { SOLANA } from "./internal/data/solana.js";
import { STACKS } from "./internal/data/stacks.js";
import { XRPL } from "./internal/data/xrpl.js";
import { HEDERA } from "./internal/data/hedera.js";

export { decodeObject, decodeStringMap, opaqueMembers };

/** A challenge's auth-params after quoted-string unescaping. `request` and `opaque` are base64url-nopad JSON. */
export interface MppChallenge {
  id?: string;
  realm: string;
  method: string;
  intent: string;
  request: string;
  expires?: string;
  digest?: string;
  description?: string;
  header?: string;
  opaque?: string;
}

/**
 * A challenge as a credential may echo it, and as `issuedDigest` reads it: `MppChallenge`'s members, with `opaque` the
 * base64url string a challenge carries on the wire or the object of its members, each a string, which `opaqueMembers`
 * reads. `credentialOf` and `decodeCredential` take an object of at most 8 KiB as RFC 8785 text
 * (`MAX_CHALLENGE_MEMBER_BYTES`) and refuse any other, `mpp/opaque-malformed`.
 */
export interface MppEchoedChallenge extends Omit<MppChallenge, "opaque"> {
  opaque?: string | { [k: string]: string };
}

/**
 * An MPP credential, as the buyer presents it: the challenge it answers, echoed with its `id`; an optional `source`
 * naming the payer, where the method writes one; and the method's `payload`. `C` is the form of the echoed challenge:
 * by default `MppEchoedChallenge`, whose `opaque` is either form `credentialOf` and `decodeCredential` take, the
 * base64url string or the object of its members, as a credential a seller is presented may carry it; `MppChallenge`,
 * whose `opaque` is the base64url string, for a credential lcp writes, which each pairing's `complete` returns.
 */
export interface MppCredential<C extends MppEchoedChallenge = MppEchoedChallenge> {
  challenge: C & { id: string };
  source?: string;
  payload: { [k: string]: Json };
}

/** The members of an MPP pairing's family descriptor that the MPP surface fixes. */
export interface MppForms {
  readonly doc: readonly MppChallenge[];
  readonly offered: { h: AtrHash; link: string; agreement?: string; offer: { challenges: MppChallenge[] } };
  readonly placedIn: readonly MppChallenge[];
  readonly offer: MppChallenge;
  readonly rest: [position: number | null, act?: Act, agreementUrl?: string];
  readonly advertised: MppChallenge[];
  readonly option: MppChallenge;
}

/**
 * The MPP payment methods this package knows a challenge's `method` as: the methods of a checked challenge
 * (`Checked.method`) and the keys of `CARRIER`.
 */
export type MppMethod =
  | "evm"
  | "tempo"
  | "solana"
  | "lightning"
  | "card"
  | "stripe"
  | "usdc"
  | "nearintents"
  | "stellar"
  | "xrpl"
  | "hedera"
  | "lcp";
export type MppIntent = "charge" | "session" | "subscription";

const INTENTS: readonly MppIntent[] = ["charge", "session", "subscription"];
const METHODS: readonly MppMethod[] = [
  "evm",
  "tempo",
  "solana",
  "lightning",
  "card",
  "stripe",
  "usdc",
  "nearintents",
  "stellar",
  "xrpl",
  "hedera",
  "lcp",
];

type CarrierTable = { [i in MppIntent]: { [m in MppMethod]?: readonly string[] | null } };

/**
 * The two tables `CARRIER` and `USDC_CARRIER` are, from the MPP entries' `carrier` datum: each entry's `member`, or null
 * where it has none, keyed by the intent and method its id `mpp/<intent>/<method>[/<rest>]` names, or, for `usdc`, by
 * the id's fourth segment, the profile its `methodDetails.type` names.
 */
function carrierTables(): { byMethod: CarrierTable; usdc: { [profile: string]: readonly string[] | null } } {
  const byMethod: CarrierTable = { charge: {}, session: {}, subscription: {} };
  const usdc: { [profile: string]: readonly string[] | null } = {};
  for (const family of [CARD, EIP155_TEMPO_MPP, LIGHTNING, NEAR, SOLANA, STACKS, XRPL, HEDERA]) {
    for (const [id, data] of Object.entries(family)) {
      const [protocol, i, m, rest] = id.split("/");
      const intent = INTENTS.find((x) => x === i);
      const method = METHODS.find((x) => x === m);
      if (protocol !== "mpp" || intent === undefined || method === undefined) continue;
      const member = data.carrier.member ?? null;
      if (method === "usdc" && rest !== undefined) usdc[rest] = member;
      else byMethod[intent][method] = member;
    }
  }
  return deepFreeze({ byMethod, usdc });
}

const CARRIERS = /* @__PURE__ */ carrierTables();

/**
 * The request member a pairing writes H into, by intent and method; null where no request member carries it. It is
 * derived from the MPP entries' `carrier` datum: each pairing's `carrier.member`, keyed by the intent and method its
 * id names. `usdc` carries H in a request member only on its Solana profile, which `USDC_CARRIER` keys by profile.
 */
export const CARRIER: { readonly [i in MppIntent]: { readonly [m in MppMethod]?: readonly string[] | null } } =
  CARRIERS.byMethod;

/** The request member `usdc` writes H into, by `methodDetails.type`; null where no request member carries it. */
const USDC_CARRIER: { readonly [profile: string]: readonly string[] | null } = CARRIERS.usdc;

/** The id of each MPP pairing `pairingsOf` can name. */
export type MppPairingId =
  | "mpp/charge/evm/permit2"
  | "mpp/charge/evm/authorization"
  | "mpp/charge/evm/transaction"
  | "mpp/charge/evm/hash"
  | "mpp/session/evm"
  | "mpp/charge/tempo/split-memo"
  | "mpp/charge/tempo/split-memo/push"
  | "mpp/session/tempo"
  | "mpp/subscription/tempo"
  | "mpp/charge/lightning"
  | "mpp/session/lightning"
  | "mpp/charge/solana"
  | "mpp/charge/solana/unsponsored"
  | "mpp/subscription/solana"
  | "mpp/session/solana/memo"
  | "mpp/session/solana/stock"
  | "mpp/charge/xrpl"
  | "mpp/charge/nearintents"
  | "mpp/session/xrpl"
  | "mpp/session/xrpl/stock"
  | "mpp/session/hedera/stock"
  | "mpp/charge/lcp/hedera"
  | "mpp/charge/card"
  | "mpp/charge/stripe"
  | "mpp/subscription/stripe"
  | "mpp/charge/usdc/evm"
  | "mpp/charge/usdc/solana"
  | "mpp/charge/usdc/stacks"
  | "mpp/charge/usdc/gateway";

/**
 * The buyer's inputs to `build`. `build` holds the chosen challenge as `bound` holds an echoed one (`chosenHeld`),
 * from a snapshot of its own members that the credential carries, checks the other inputs' form and that the
 * challenge's id carries H. It compares no deal value, except on `mpp/session/tempo`, whose `build` refuses a session
 * `deposit` below the request's `amount` (`SessionChoice`).
 */
export interface MppChoice {
  challenge: MppChallenge & { id: string };
  from: Hex;
  now: number;
  /** authorization only: the token's EIP-712 name and version. */
  tokenDomain?: { name: string; version: string };
  /** permit2 only: the seller server's submitting address. */
  spender?: Hex;
}

const PROBLEM_BASE = "https://paymentauth.org/problems/";
const MAX_FIELD = 8192;
const LCP_KEYS = ["legalContext", "legalContextUrl", "legalContextAgreementUrl"] as const;
const PARAMS = ["id", "realm", "method", "intent", "request", "expires", "digest", "description", "header", "opaque"];
const BOUND = ["realm", "method", "intent", "request", "expires", "digest", "header", "opaque"] as const;
const REQUIRED = ["id", "realm", "method", "intent", "request"];
const EVM_CREDENTIAL_TYPES: { readonly [t: string]: MppPairingId } = {
  permit2: "mpp/charge/evm/permit2",
  authorization: "mpp/charge/evm/authorization",
  transaction: "mpp/charge/evm/transaction",
  hash: "mpp/charge/evm/hash",
};
const DECIMAL = /^[0-9]{1,78}$/;
const MPP_TAG = keccak("mpp").subarray(0, 4);

// ── Attribution memo.

/**
 * MPP's 32-byte attribution memo: keccak256("mpp")[0..3], `0x01`, keccak256(realm)[0..9], keccak256(clientId)[0..9]
 * or ten zero bytes, then keccak256(challengeId)[0..6], each over the string's UTF-8. A string that is not well-formed
 * is written as `TextEncoder` writes it, with U+FFFD for each lone surrogate. No pairing in this package calls it.
 */
export function attributionMemo(realm: string, challengeId: string, clientId?: string): Hex {
  const out = new Uint8Array(32);
  out.set(MPP_TAG, 0);
  out[4] = 0x01;
  out.set(keccak(String(realm)).subarray(0, 10), 5);
  if (clientId !== undefined) out.set(keccak(String(clientId)).subarray(0, 10), 15);
  out.set(keccak(String(challengeId)).subarray(0, 7), 25);
  return hexOf(out);
}

/**
 * Checks a memo's tag, version, server id for `realm` and nonce for `challengeId`. The client id is not read. A `realm`
 * or `challengeId` that is not well-formed is hashed as `attributionMemo` hashes it, with U+FFFD for each lone
 * surrogate. No pairing in this package calls it.
 */
export function checkAttribution(memo: string, realm: string, challengeId: string): true | Refusal {
  const m = normalHash(memo);
  if (m === null) return refusal("mpp/attribution-malformed");
  const b = bytesOf(m)!;
  const expect = bytesOf(attributionMemo(realm, challengeId))!;
  for (let i = 0; i < 15; i++) if (b[i] !== expect[i]) return refusal("mpp/attribution-mismatch");
  for (let i = 25; i < 32; i++) if (b[i] !== expect[i]) return refusal("mpp/attribution-mismatch");
  return true;
}

// ── The WWW-Authenticate field.

/**
 * Reads `WWW-Authenticate` field values by RFC 9110's challenge grammar and keeps the `Payment` challenges, with
 * quoted-strings unescaped and unknown parameters dropped. At most 8,192 characters per `Payment` challenge, from its
 * scheme to its last character (the separators before the next challenge not counted), the size the MPP core draft asks a server to keep a challenge under ("Servers SHOULD
 * keep challenges under 8KB"); at most 32 `Payment` challenges; and at most 65,536 characters per value
 * (`MAX_HEADER_BYTES`, the bound lcp applies to a header field value), since a client reading a 402 with fetch gets
 * every `WWW-Authenticate` line joined into one value (`Headers.get`), which mppx's `Challenge.deserializeList` reads.
 */
export function parseChallenges(fieldValues: readonly string[]): MppChallenge[] | Refusal {
  if (!Array.isArray(fieldValues)) return refusal("mpp/header-malformed");
  const out: MppChallenge[] = [];
  for (const value of fieldValues) {
    if (typeof value !== "string" || value.length > MAX_HEADER_BYTES) return refusal("mpp/header-malformed");
    const parsed = parseField(value);
    if (parsed === undefined) return refusal("mpp/header-malformed");
    for (const c of parsed) {
      if (c.scheme.toLowerCase() !== "payment") continue;
      if (c.end - c.start > MAX_FIELD) return refusal("mpp/header-malformed");
      if (c.duplicate) return refusal("mpp/challenge-malformed");
      for (const k of REQUIRED) if (c.params[k] === undefined || c.params[k] === "") return refusal("mpp/challenge-malformed");
      out.push(c.params as unknown as MppChallenge);
      if (out.length > MAX_CHALLENGES) return refusal("mpp/header-malformed");
    }
  }
  return out;
}

/** One challenge, and where it runs in the value: from its scheme to its last character, the separators after it not counted. */
type Parsed = { scheme: string; params: { [k: string]: string }; duplicate: boolean; start: number; end: number };

/** One field value as a list of challenges, or undefined when it does not follow the grammar. */
function parseField(s: string): Parsed[] | undefined {
  const out: Parsed[] = [];
  let i = 0;
  const n = s.length;
  const ows = () => {
    while (i < n && (s[i] === " " || s[i] === "\t")) i++;
  };
  const token = (): string | undefined => {
    const start = i;
    while (i < n && isTchar(s.charCodeAt(i))) i++;
    return i > start ? s.slice(start, i) : undefined;
  };
  const quoted = (): string | undefined => {
    i++;
    let v = "";
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 0x22) {
        i++;
        return v;
      }
      if (c === 0x5c) {
        const e = s.charCodeAt(i + 1);
        if (!(e === 0x09 || e === 0x20 || (e >= 0x21 && e <= 0x7e) || (e >= 0x80 && e <= 0xff))) return undefined;
        v += s[i + 1];
        i += 2;
        continue;
      }
      if (!(c === 0x09 || c === 0x20 || c === 0x21 || (c >= 0x23 && c <= 0x7e) || (c >= 0x80 && c <= 0xff))) {
        return undefined;
      }
      v += s[i];
      i++;
    }
    return undefined;
  };
  /** After `name BWS "="`: a token or quoted-string value, or undefined. */
  const value = (): string | undefined => {
    ows();
    if (s[i] === '"') return quoted();
    return token();
  };
  /** Looks ahead from i for `BWS "=" BWS (token / quoted-string)`, without consuming. */
  const paramFollows = (): boolean => {
    let j = i;
    while (j < n && (s[j] === " " || s[j] === "\t")) j++;
    if (s[j] !== "=") return false;
    j++;
    while (j < n && (s[j] === " " || s[j] === "\t")) j++;
    return j < n && (s[j] === '"' || isTchar(s.charCodeAt(j)));
  };
  const addParam = (c: Parsed, name: string, v: string) => {
    const k = name.toLowerCase();
    if (!PARAMS.includes(k)) return;
    if (Object.hasOwn(c.params, k)) c.duplicate = true;
    else c.params[k] = v;
  };
  /** The end of a list element: OWS, then a comma or the end. */
  const elementEnd = (): boolean => {
    ows();
    if (i === n) return true;
    if (s[i] !== ",") return false;
    return true;
  };

  /** Where the challenge running up to `at` ends: before the separators (OWS and commas) that follow it. */
  const trimmedEnd = (at: number): number => {
    let e = at;
    while (e > 0 && (s[e - 1] === " " || s[e - 1] === "\t" || s[e - 1] === ",")) e--;
    return e;
  };

  let current: Parsed | undefined;
  for (;;) {
    while (i < n && (s[i] === " " || s[i] === "\t" || s[i] === ",")) i++;
    if (i === n) {
      if (current !== undefined) current.end = trimmedEnd(n);
      return out;
    }
    const at = i;
    const t = token();
    if (t === undefined) return undefined;
    if (paramFollows()) {
      if (current === undefined) return undefined;
      ows();
      i++;
      const v = value();
      if (v === undefined) return undefined;
      addParam(current, t, v);
      if (!elementEnd()) return undefined;
      continue;
    }
    if (current !== undefined) current.end = trimmedEnd(at);
    current = { scheme: t, params: {}, duplicate: false, start: at, end: n };
    out.push(current);
    if (i === n || s[i] === ",") continue;
    if (s[i] !== " ") return undefined;
    while (i < n && s[i] === " ") i++;
    if (i === n || s[i] === ",") continue;
    const start = i;
    const first = token();
    if (first !== undefined && paramFollows()) {
      ows();
      i++;
      const v = value();
      if (v === undefined) return undefined;
      addParam(current, first, v);
      if (!elementEnd()) return undefined;
      continue;
    }
    i = start;
    while (i < n && isToken68Char(s.charCodeAt(i))) i++;
    while (i < n && s[i] === "=") i++;
    if (i === start || !elementEnd()) return undefined;
  }
}

function isTchar(c: number): boolean {
  return (
    (c >= 0x30 && c <= 0x39) ||
    (c >= 0x41 && c <= 0x5a) ||
    (c >= 0x61 && c <= 0x7a) ||
    "!#$%&'*+-.^_`|~".includes(String.fromCharCode(c))
  );
}

function isToken68Char(c: number): boolean {
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || "-._~+/".includes(String.fromCharCode(c));
}

/**
 * Whether a challenge's `header` selects the one field MPP allows for the credential, `Payment-Authorization`, matched
 * without regard to ASCII case (a regular expression's `i` flag without `u` folds ASCII letters alone); the spelling is
 * kept as given, since a client echoes it unchanged and a server's id may bind it (mppx 0.22.10 src/Challenge.ts:66-73,
 * :1028-1031).
 */
function isCredentialField(header: string): boolean {
  return /^payment-authorization$/i.test(header);
}

/** The members `encodeChallenge` writes, in the order it writes them. */
const WRITTEN = ["id", "realm", "method", "intent", "request", "description", "digest", "expires", "header", "opaque"] as const;

/**
 * One `Payment` challenge as a `WWW-Authenticate` field value: `Payment`, a space, then each member the challenge holds
 * as an auth-param whose value is a quoted-string, `"` and `\` written as quoted-pairs, joined by `, `, in the order
 * `id`, `realm`, `method`, `intent`, `request`, `description`, `digest`, `expires`, `header`, `opaque`: the form
 * `mppx` 0.22.10's `Challenge.serialize` writes. The challenge is read as its JSON form carries it, its own members only
 * (as a pairing's `build` reads a chosen challenge), and each member is written as given: `request` and `opaque` stay
 * the base64url that `place` and each pairing's `advertise` write. `parseChallenges` reads the value back as the same
 * members. A challenge that is not an object, carries a `refused` member, lacks a string `id`, `realm`, `method`,
 * `intent` or `request` or holds one empty, has another member that is not a string, has a `header` other than
 * `Payment-Authorization` in any ASCII case, the one value MPP allows it, written as given, holds a character no
 * quoted-string carries (a control
 * character other than tab, DEL, or one above U+00FF), or whose field value is over 8,192 characters, which
 * `parseChallenges` refuses, is `mpp/challenge-malformed`. A response offering several challenges sends one
 * `WWW-Authenticate` field line for each.
 */
export function encodeChallenge(challenge: MppChallenge): string | Refusal {
  if (!isObject(challenge) || carriesRefused(challenge)) return refusal("mpp/challenge-malformed");
  const own = challengeSnapshot(challenge)!;
  if (!isChallengeShape(own)) return refusal("mpp/challenge-malformed");
  if (own.header !== undefined && !isCredentialField(own.header)) return refusal("mpp/challenge-malformed");
  const params: string[] = [];
  for (const k of WRITTEN) {
    const v = own[k];
    if (v === undefined || v === "") {
      if (REQUIRED.includes(k)) return refusal("mpp/challenge-malformed");
      if (v === undefined) continue;
    }
    const quoted = quotedString(v);
    if (quoted === undefined) return refusal("mpp/challenge-malformed");
    params.push(`${k}=${quoted}`);
  }
  const value = `Payment ${params.join(", ")}`;
  return value.length > MAX_FIELD ? refusal("mpp/challenge-malformed") : value;
}

/**
 * `v` as an RFC 9110 quoted-string: `"` and `\` as quoted-pairs, tab, space, visible ASCII and U+0080 to U+00FF as
 * they are; undefined for a string holding any other character.
 */
function quotedString(v: string): string | undefined {
  let out = '"';
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (c === 0x22 || c === 0x5c) out += "\\" + v[i];
    else if (c === 0x09 || (c >= 0x20 && c <= 0x7e) || (c >= 0x80 && c <= 0xff)) out += v[i];
    else return undefined;
  }
  return out + '"';
}

// ── The id.

/** base64url, without padding, of H's 32 bytes, then `.` and the challenge's position (0 to 31). */
export function challengeId(h: AtrHash, index: number): string | Refusal {
  const b = normalHash(h);
  if (b === null || !Number.isSafeInteger(index) || index < 0 || index >= MAX_CHALLENGES) {
    return refusal("mpp/challenge-malformed");
  }
  return `${toBase64Url(toRawBytes(b))}.${index}`;
}

/** H from an id `challengeId` wrote, or from the bare base64url of H; anything else is `mpp/id-not-ours`. */
export function challengeH(id: string): AtrHash | Refusal {
  if (typeof id !== "string") return refusal("mpp/id-not-ours");
  const dot = id.indexOf(".");
  const body = dot === -1 ? id : id.slice(0, dot);
  if (dot !== -1) {
    const pos = id.slice(dot + 1);
    if (!/^(?:0|[1-9][0-9]?)$/.test(pos) || Number(pos) >= MAX_CHALLENGES) return refusal("mpp/id-not-ours");
  }
  if (body.length !== 43) return refusal("mpp/id-not-ours");
  const raw = fromBase64Url(body);
  const h = raw === null ? null : fromRawBytes(raw);
  return h === null ? refusal("mpp/id-not-ours") : h;
}

/**
 * H from a challenge's id in the form its intent and method take: the bare base64url of H for a Tempo `subscription`
 * challenge, and `challengeId`'s form with a position for every other challenge. Any other id is `mpp/id-not-ours`.
 */
export function challengeIdH(c: { id?: unknown; intent: unknown; method: unknown }): AtrHash | Refusal {
  if (!isObject(c) || typeof c.id !== "string") return refusal("mpp/id-not-ours");
  const subscription = c.intent === "subscription" && c.method === "tempo";
  if (c.id.includes(".") === subscription) return refusal("mpp/id-not-ours");
  return challengeH(c.id);
}

/**
 * keccak256(UTF-8(JSON.stringify([id, realm]))), lowercase: the id and realm framed as a JSON array of two strings, as
 * `mppx` computes MPP's EVM challenge hash from 0.13.1, so that no two pairs give one preimage. A string that is not
 * well-formed is written as `JSON.stringify` writes it, with each lone surrogate escaped as `\uXXXX`; the pairings
 * refuse such an id or realm before they call it.
 */
export function challengeHash(id: string, realm: string): Hex {
  return keccakHex(JSON.stringify([String(id), String(realm)]));
}

// ── The challenge, checked.

/** A challenge as this module has checked it. */
export interface Checked {
  challenge: MppChallenge;
  intent: MppIntent;
  method: MppMethod;
  request: { [k: string]: Json };
  details: { [k: string]: Json };
  /** unix seconds of `expires`; undefined when the challenge carries none, and then `pairings` holds none that needs it. */
  expires: number | undefined;
  pairings: readonly MppPairingId[];
}

/**
 * The pairings that need the challenge's `expires`: each one's `build` writes it into what the payer signs (the
 * EIP-3009 `validBefore`, the Permit2 `deadline`, the session opening's deadline), or, on NEAR Intents and the XRP
 * Ledger charge, the method's draft requires it. Without `expires` a challenge offers none of them.
 */
const NEEDS_EXPIRES: ReadonlySet<MppPairingId> = new Set<MppPairingId>([
  "mpp/charge/evm/authorization",
  "mpp/charge/evm/permit2",
  "mpp/charge/usdc/evm",
  "mpp/charge/nearintents",
  "mpp/charge/xrpl",
  "mpp/session/evm",
  "mpp/session/tempo",
]);

/**
 * Unix seconds of a checked challenge's `expires`, for a `build` whose pairing writes it; none is
 * `mpp/expires-required`, as `pairingsOf` gives it.
 */
export function expiresOf(checked: Checked): number | Refusal {
  return checked.expires ?? refusal("mpp/expires-required");
}

/**
 * Checks a challenge as issued (no LCP member in `opaque`) and names its pairings, in the order they are offered. An
 * `expires` that is present must be an RFC 3339 date-time, else `mpp/expires-required`. Without `expires`, the pairings
 * whose `build` writes it into what the payer signs, and the NEAR Intents and XRP Ledger charges, whose drafts require
 * it, are left out, and a challenge left with no pairing is `mpp/expires-required`; a `charge` on the `lcp` method whose
 * `rail` is `hedera` or `stellar` is `mpp/expires-required` without it, by the method's own filter. A `header` other
 * than `Payment-Authorization`, matched without regard to ASCII case, is `mpp/challenge-malformed`: it selects a field
 * MPP does not carry the credential in. These checks are each pairing's one filter: they include every check its
 * `build`, `bound` and `reference` make on the challenge alone, and those take only a challenge `pairingsOfPlaced` names
 * for the pairing, refusing any other with the code these checks give it (`mpp/not-this-pairing` where they name only
 * other pairings), save that the Tempo charge's push form also reads a payment that already moved by push under a
 * challenge offering no push form (profile `mpp/charge/tempo/split-memo`, rule 3).
 */
export function pairingsOf(c: MppChallenge): readonly MppPairingId[] | Refusal {
  const checked = checkChallenge(c, false);
  return isRefusal(checked) ? checked : checked.pairings;
}

/**
 * The pairings a placed challenge offers: `pairingsOf`'s checks over the challenge with the LCP members `place` writes
 * allowed in its `opaque`, which must decode as a map of strings, so they are not read as an occupied carrier, and
 * with the carrier the seller writes after `place` required where `pairingsOf` takes a challenge without it (the
 * Lightning invoice). These are the pairings whose `build` takes the challenge and whose `bound` and `reference` take it
 * echoed. None when the challenge does not read.
 */
export function pairingsOfPlaced(c: MppChallenge): readonly MppPairingId[] {
  const checked = checkChallenge(c, true, true);
  return isRefusal(checked) ? [] : checked.pairings;
}

/**
 * The checks of `pairingsOf`. A position at issue the challenge's `opaque` states (`positionOf`) must be well formed, else
 * `mpp/issue-position-malformed`, and so must an agreement it states (`agreementOf`), else `mpp/agreement-malformed`. With `placed`, `opaque` may carry the LCP members `place` writes. With `carried`, the
 * carrier the seller writes after `place`, which `pairingsOf` takes absent (the Lightning invoice), is required. With
 * `landed`, a filter names, beside what the challenge offers, the forms by which a payment that already moved under it
 * is read: the Tempo charge's push form under every challenge it takes whose amount is above zero.
 */
export function checkChallenge(c: unknown, placed: boolean, carried = false, landed = false): Checked | Refusal {
  if (!isChallengeShape(c) || !hasHashableRealm(c)) return refusal("mpp/challenge-malformed");
  if (c.header !== undefined && !isCredentialField(c.header)) return refusal("mpp/challenge-malformed");
  const key = `${c.intent}/${c.method}`;
  const check = Object.hasOwn(PAIRING_CHECKS, key) ? PAIRING_CHECKS[key] : undefined;
  if (check === undefined) return refusal("mpp/not-this-pairing");
  const expires = c.expires === undefined ? undefined : unixOf(c.expires);
  if (c.expires !== undefined && expires === undefined) return refusal("mpp/expires-required");
  const request = decodeObject(c.request);
  if (request === undefined) return refusal("mpp/request-malformed");
  const map = c.opaque === undefined ? {} : decodeStringMap(c.opaque);
  if (map === undefined) return refusal("mpp/opaque-malformed");
  if (!placed && LCP_KEYS.some((k) => Object.hasOwn(map, k))) return refusal("mpp/carrier-taken");
  const md = request["methodDetails"];
  const details = md === undefined ? {} : isObject(md) ? (md as { [k: string]: Json }) : undefined;
  if (details === undefined) return refusal("mpp/request-malformed");
  if (positionIn(map, c.method, details) === null) return refusal("mpp/issue-position-malformed");
  if (agreementIn(map, c.method, details) === null) return refusal("mpp/agreement-malformed");
  const named = check(request, details, c, carried, landed);
  if (isRefusal(named)) return named;
  const pairings = expires === undefined ? named.filter((p) => !NEEDS_EXPIRES.has(p)) : named;
  if (pairings.length === 0 && named.length > 0) return refusal("mpp/expires-required");
  return { challenge: c, request, details, expires, intent: c.intent as MppIntent, method: c.method as MppMethod, pairings };
}

export type PairingCheck = (
  request: { [k: string]: Json },
  details: { [k: string]: Json },
  challenge: MppChallenge,
  carried: boolean,
  landed: boolean,
) => readonly MppPairingId[] | Refusal;

/**
 * `charge` on `evm`: `chainId` a positive safe integer, `currency` and `recipient` addresses, `amount` a decimal, and
 * `permit2Address` and `externalId`, when present, an address and a string, else `mpp/request-malformed`, or
 * `eip155/address-checksum` for an address whose checksum fails, as on every EVM and Tempo challenge; then the pairings
 * `credentialTypes` names (absent: `transaction` and `hash`). `splits`, when present, holds 1 to 10 entries, each an
 * address `recipient` and a decimal `amount`, zero included, and leaves only `permit2`. `permit2` pays the recipient
 * `amount` less the splits, which must be above zero (MPP's EVM charge: the splits' sum *"MUST be strictly less than
 * `amount`"*); where it is not, `permit2` is left out, and a challenge left with no pairing is `mpp/input-malformed`,
 * the code its `build` gives.
 */
function evmChargePairings(r: { [k: string]: Json }, d: { [k: string]: Json }, c: MppChallenge): readonly MppPairingId[] | Refusal {
  if (!isPositiveInt(d["chainId"])) return refusal("mpp/request-malformed");
  if (!isAddress(r["currency"]) || !isAddress(r["recipient"]) || !isDecimal(r["amount"])) {
    return checksumRefusal(r["currency"], r["recipient"]) ?? refusal("mpp/request-malformed");
  }
  let listed: MppPairingId[];
  const types = d["credentialTypes"];
  if (types === undefined) listed = ["mpp/charge/evm/transaction", "mpp/charge/evm/hash"];
  else {
    if (!Array.isArray(types) || types.length === 0) return refusal("mpp/credential-types");
    listed = [];
    for (const t of types) {
      const p = typeof t === "string" && Object.hasOwn(EVM_CREDENTIAL_TYPES, t) ? EVM_CREDENTIAL_TYPES[t] : undefined;
      if (p === undefined) return refusal("mpp/credential-types");
      if (!listed.includes(p)) listed.push(p);
    }
  }
  const splits = d["splits"];
  if (splits !== undefined) {
    if (!Array.isArray(splits) || splits.length < 1 || splits.length > 10) return refusal("mpp/splits-malformed");
    for (const s of splits) {
      if (!isObject(s)) return refusal("mpp/splits-malformed");
      if (!isAddress(s["recipient"]) || !isDecimal(s["amount"])) return checksumRefusal(s["recipient"]) ?? refusal("mpp/splits-malformed");
    }
    listed = listed.filter((p) => p === "mpp/charge/evm/permit2");
  }
  if (listed.length === 0) return refusal("mpp/credential-types");
  // The Permit2 build writes `permit2Address` as the verifying contract and `externalId` into the signed witness;
  // without `expires` no Permit2 pairing is offered.
  if (listed.includes("mpp/charge/evm/permit2") && c.expires !== undefined) {
    if (d["permit2Address"] !== undefined && !isAddress(d["permit2Address"])) {
      return checksumRefusal(d["permit2Address"]) ?? refusal("mpp/request-malformed");
    }
    if (r["externalId"] !== undefined && typeof r["externalId"] !== "string") return refusal("mpp/request-malformed");
    const split = Array.isArray(splits) ? splits.reduce((sum: bigint, x) => sum + BigInt((x as { amount: string }).amount), 0n) : 0n;
    if (BigInt(r["amount"]) - split <= 0n) {
      listed = listed.filter((p) => p !== "mpp/charge/evm/permit2");
      if (listed.length === 0) return refusal("mpp/input-malformed");
    }
  }
  return listed;
}

/**
 * `charge` on `tempo` (profile `mpp/charge/tempo/split-memo`, rules 2 to 4): `currency` and `recipient` addresses and
 * `amount` a decimal, else `mpp/request-malformed` (`eip155/address-checksum` for an address whose checksum fails);
 * `methodDetails.chainId` a positive integer, else
 * `mpp/chain-id-required`, since the draft reads an absent one as Moderato; `methodDetails.zones` present is
 * `mpp/zones-not-served`, and `machineTokenEnabled` other than absent or `false` is `mpp/machine-token-enabled`; a zero
 * `amount` names no pairing, its payment being an off-chain proof that moves nothing; `methodDetails.memo` present is
 * `mpp/carrier-taken`. The forms are read from `supportedModes`, absent being pull and push, and `feePayer`: pull names
 * `mpp/charge/tempo/split-memo`, and push `mpp/charge/tempo/split-memo/push` unless `feePayer` is `true`, since a
 * sponsored charge is paid only by the transaction the server co-signs; a list that is not of those two, or is empty,
 * is `mpp/request-malformed`, as is a `feePayer` that is not a boolean. With `landed` (`checkChallenge`), push is named
 * under every challenge these checks take whose amount is above zero: a payment that already moved by push is read as
 * the chain took it, under a challenge naming pull alone or a sponsored one (profile rule 3). `splits` reads as
 * `tempoSplits` reads them. The split carrying H is the one whose `memo` is the H the challenge's id carries: there is
 * at most one, and it is `{recipient, amount: 1, memo: H}` with the request's own `recipient`, else
 * `mpp/split-not-placed`; with `carried` (a challenge as placed, or echoed) it is required. Beside it the seller's own
 * splits number at most nine, else `mpp/splits-malformed`, and the primary transfer, `amount` less every split and the
 * one that carries H, must be above zero, else `mpp/input-malformed`.
 */
function tempoChargePairings(
  r: { [k: string]: Json },
  d: { [k: string]: Json },
  c: MppChallenge,
  carried: boolean,
  landed: boolean,
): readonly MppPairingId[] | Refusal {
  if (!isAddress(r["currency"]) || !isAddress(r["recipient"]) || !isDecimal(r["amount"])) {
    return checksumRefusal(r["currency"], r["recipient"]) ?? refusal("mpp/request-malformed");
  }
  if (!isPositiveInt(d["chainId"])) return refusal("mpp/chain-id-required");
  if (d["zones"] !== undefined) return refusal("mpp/zones-not-served");
  if (d["machineTokenEnabled"] !== undefined && d["machineTokenEnabled"] !== false) return refusal("mpp/machine-token-enabled");
  if (BigInt(r["amount"] as string) === 0n) return [];
  if (d["memo"] !== undefined) return refusal("mpp/carrier-taken");
  const modes = d["supportedModes"];
  if (modes !== undefined && (!Array.isArray(modes) || modes.length === 0 || !modes.every((m) => m === "pull" || m === "push"))) {
    return refusal("mpp/request-malformed");
  }
  if (d["feePayer"] !== undefined && typeof d["feePayer"] !== "boolean") return refusal("mpp/request-malformed");
  const splits = tempoSplits(d);
  if (isRefusal(splits)) return splits;
  const h = typeof c.id === "string" ? challengeIdH(c) : undefined;
  const carrier = typeof h === "string" ? (splits ?? []).filter((s) => s.memo !== undefined && sameBytes(s.memo, h)) : [];
  if (carrier.length > 1) return refusal("mpp/split-not-placed");
  const placed = carrier[0];
  if (placed !== undefined && (!sameBytes(placed.to, r["recipient"]) || placed.amount !== 1n)) return refusal("mpp/split-not-placed");
  if (carried && placed === undefined) return refusal("mpp/split-not-placed");
  const own = (splits ?? []).filter((s) => s !== placed);
  if (own.length > MAX_TEMPO_SPLITS - 1) return refusal("mpp/splits-malformed");
  const total = own.reduce((sum, s) => sum + s.amount, 1n);
  if (BigInt(r["amount"] as string) - total <= 0n) return refusal("mpp/input-malformed");
  const out: MppPairingId[] = [];
  if (modes === undefined || modes.includes("pull")) out.push("mpp/charge/tempo/split-memo");
  // Stock mppx 0.22.10's client never pushes a sponsored charge and its server refuses the `hash` credential for one
  // (src/tempo/client/Charge.ts:414-441, src/tempo/server/Charge.ts:338-343; draft-tempo-charge-00 req-tempo-charge-031).
  const offered = (modes === undefined || modes.includes("push")) && d["feePayer"] !== true;
  if (offered || landed) out.push("mpp/charge/tempo/split-memo/push");
  return out;
}

const MAX_TEMPO_SPLITS = 10;
const BYTES32_HEX = /^0x[0-9a-fA-F]{64}$/;

/** A Tempo charge split: the recipient, the amount and, when present, the memo. */
export interface TempoSplit {
  to: Hex;
  amount: bigint;
  memo?: Hex;
}

/**
 * A Tempo charge's `methodDetails.splits`, as draft-tempo-charge-00's Split Payments section gives them: absent, or 1 to
 * 10 entries, each an address `recipient`, a decimal `amount` above zero and, when present, a `bytes32` hex `memo`;
 * otherwise `mpp/splits-malformed`, or `eip155/address-checksum` for a `recipient` whose checksum fails.
 */
export function tempoSplits(details: { [k: string]: Json }): TempoSplit[] | undefined | Refusal {
  const splits = details["splits"];
  if (splits === undefined) return undefined;
  if (!Array.isArray(splits) || splits.length < 1 || splits.length > MAX_TEMPO_SPLITS) return refusal("mpp/splits-malformed");
  const out: TempoSplit[] = [];
  for (const s of splits) {
    if (!isObject(s)) return refusal("mpp/splits-malformed");
    if (!isAddress(s["recipient"]) || !isDecimal(s["amount"])) return checksumRefusal(s["recipient"]) ?? refusal("mpp/splits-malformed");
    const amount = BigInt(s["amount"] as string);
    if (amount === 0n) return refusal("mpp/splits-malformed");
    const memo = s["memo"];
    if (memo !== undefined && (typeof memo !== "string" || !BYTES32_HEX.test(memo))) return refusal("mpp/splits-malformed");
    out.push(memo === undefined ? { to: s["recipient"] as Hex, amount } : { to: s["recipient"] as Hex, amount, memo: memo as Hex });
  }
  return out;
}

/**
 * A Tempo charge's request without the split that carries H, the one whose `memo` is the H the challenge's id carries,
 * and without `splits` where that leaves it empty: the request as the seller issued it (profile
 * `mpp/charge/tempo/split-memo`, rule 1). The request itself where the id carries no H or no split carries it.
 */
function withoutSplitCarrier(c: MppChallenge, request: { [k: string]: Json }): { [k: string]: Json } {
  const h = typeof c.id === "string" ? challengeIdH(c) : undefined;
  const md = request["methodDetails"];
  if (typeof h !== "string" || !isObject(md) || !Array.isArray(md["splits"])) return request;
  const splits = md["splits"] as Json[];
  const kept = splits.filter((s) => !(isObject(s) && typeof s["memo"] === "string" && sameBytes(s["memo"], h)));
  if (kept.length === splits.length) return request;
  const { splits: _, ...rest } = md as { [k: string]: Json };
  return { ...request, methodDetails: kept.length === 0 ? rest : { ...rest, splits: kept } };
}

/**
 * `place`, given the act, for a Tempo charge (profile `mpp/charge/tempo/split-memo`, rule 1), then the split that
 * carries H appended to the placed challenge's `methodDetails.splits`: `{recipient, amount: "1", memo: H}`, `recipient`
 * the request's own, H as `0x` and 64 lowercase hex digits. The request is re-encoded as base64url of the core's
 * `canonicalJson`, at most 8 KiB, else `mpp/request-malformed`. The placed challenge is held to the pairings' filter with the split required
 * (`checkChallenge`), whose refusal it gives. Nothing else of the request is written: the seller's option names
 * `supportedModes` and `feePayer` as issued, which the ATR's binding slot holds.
 */
export function placeSplit(
  doc: readonly MppChallenge[],
  h: AtrHash,
  link: string,
  option: MppChallenge,
  position: number,
  act?: Act,
  agreementUrl?: string,
): MppChallenge[] | Refusal {
  const placed = place(doc, h, link, option, position, act, agreementUrl);
  if (isRefusal(placed)) return placed;
  const i = doc.findIndex((c) => sameBound(c, option));
  const request = decodeObject(placed[i]!.request);
  if (request === undefined) return refusal("mpp/request-malformed");
  const md = isObject(request["methodDetails"]) ? (request["methodDetails"] as { [k: string]: Json }) : {};
  const own = Array.isArray(md["splits"]) ? (md["splits"] as Json[]) : [];
  const split: Json = { recipient: request["recipient"] as Json, amount: "1", memo: normalHash(h)! };
  const text = canonicalJson({ ...request, methodDetails: { ...md, splits: [...own, split] } });
  if (typeof text !== "string") return refusal("mpp/request-malformed");
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_CHALLENGE_MEMBER_BYTES) return refusal("mpp/request-malformed");
  const out = { ...placed[i]!, request: toBase64Url(bytes) };
  const checked = checkChallenge(out, true, true);
  if (isRefusal(checked)) return checked;
  placed[i] = out;
  return placed;
}

function evmSessionPairings(r: { [k: string]: Json }, d: { [k: string]: Json }): readonly MppPairingId[] | Refusal {
  if (d["channelId"] !== undefined || d["sessionSnapshot"] !== undefined) return refusal("mpp/channel-named");
  if (!isAddress(d["escrowContract"])) return checksumRefusal(d["escrowContract"]) ?? refusal("mpp/escrow-malformed");
  if (!isPositiveInt(d["chainId"])) return refusal("mpp/chain-id-required");
  if (!isAddress(r["currency"]) || !isAddress(r["recipient"])) {
    return checksumRefusal(r["currency"], r["recipient"]) ?? refusal("mpp/request-malformed");
  }
  // The pairing is an opening the seller's settler submits, funded by an `authorization` or a `permit2`; an opening
  // funded by a `hash`, a transaction the buyer's client broadcasts, is no part of it and is not offered. So the challenge
  // names `credentialTypes`, without `hash`, since an absent member admits `hash` (draft-evm-session-00 reads it as
  // `["hash"]`).
  const types = d["credentialTypes"];
  if (!Array.isArray(types) || types.length === 0) return refusal("mpp/credential-types");
  if (!types.every((t) => t === "permit2" || t === "authorization")) return refusal("mpp/credential-types");
  // The Permit2 opening signs `permit2Contract` as the verifying contract.
  if (Array.isArray(types) && types.includes("permit2") && d["permit2Contract"] !== undefined && !isAddress(d["permit2Contract"])) {
    return checksumRefusal(d["permit2Contract"]) ?? refusal("mpp/request-malformed");
  }
  return ["mpp/session/evm"];
}

function tempoSessionPairings(r: { [k: string]: Json }, d: { [k: string]: Json }): readonly MppPairingId[] | Refusal {
  if (d["channelId"] !== undefined || d["sessionSnapshot"] !== undefined) return refusal("mpp/channel-named");
  const v = d["sessionProtocol"];
  if (v !== undefined && v !== "v1" && v !== "v2") return refusal("mpp/session-protocol");
  if (v === "v2" && (d["chainId"] === undefined || d["escrowContract"] === undefined)) {
    return refusal("mpp/chain-id-required");
  }
  if (d["chainId"] !== undefined && !isPositiveInt(d["chainId"])) return refusal("mpp/chain-id-required");
  if (!isAddress(d["escrowContract"])) return checksumRefusal(d["escrowContract"]) ?? refusal("mpp/escrow-malformed");
  if (d["operator"] !== undefined && !isAddress(d["operator"])) return checksumRefusal(d["operator"]) ?? refusal("mpp/request-malformed");
  if (!isAddress(r["currency"]) || !isAddress(r["recipient"])) {
    return checksumRefusal(r["currency"], r["recipient"]) ?? refusal("mpp/request-malformed");
  }
  return ["mpp/session/tempo"];
}

/**
 * `subscription` on `tempo`: an access key with an address and a key type Tempo defines; `subscriptionExpires` an RFC
 * 3339 date-time whose Unix second (a fraction dropped) is above 0, the key authorization's uint64 expiry, which Tempo
 * reads as no expiry at 0 and the draft requires explicit (draft-tempo-subscription-00: "the recurring authorization MUST have an explicit
 * expiry"; servers "MUST reject" a `subscriptionExpires` the expiry field cannot represent, which mppx's server does at
 * or before second 0); `chainId` a positive safe integer; `currency` and
 * `recipient` addresses and `amount` a decimal; and a period of 1 to 10^16 − 1 days or weeks that is below 2^64 seconds,
 * the key authorization's uint64 period. Else `mpp/request-malformed`.
 */
function subscriptionPairings(r: { [k: string]: Json }, d: { [k: string]: Json }): readonly MppPairingId[] | Refusal {
  const key = d["accessKey"];
  if (!isObject(key)) return refusal("mpp/access-key-malformed");
  if (!isAddress(key["accessKeyAddress"])) return checksumRefusal(key["accessKeyAddress"]) ?? refusal("mpp/access-key-malformed");
  if (key["keyType"] !== "p256" && key["keyType"] !== "secp256k1" && key["keyType"] !== "webAuthn") {
    return refusal("mpp/access-key-malformed");
  }
  const until = typeof r["subscriptionExpires"] === "string" ? unixOf(r["subscriptionExpires"]) : undefined;
  if (until === undefined || until <= 0) return refusal("mpp/request-malformed");
  if (!isPositiveInt(d["chainId"])) return refusal("mpp/chain-id-required");
  if (!isAddress(r["currency"]) || !isAddress(r["recipient"]) || !isDecimal(r["amount"])) {
    return checksumRefusal(r["currency"], r["recipient"]) ?? refusal("mpp/request-malformed");
  }
  if (r["periodUnit"] !== "day" && r["periodUnit"] !== "week") return refusal("mpp/request-malformed");
  if (typeof r["periodCount"] !== "string" || !/^[1-9][0-9]{0,15}$/.test(r["periodCount"])) {
    return refusal("mpp/request-malformed");
  }
  if (subscriptionPeriod(r) >= 1n << 64n) return refusal("mpp/request-malformed");
  return ["mpp/subscription/tempo"];
}

/** A Tempo subscription request's period in seconds: `periodCount` days or weeks, as `periodUnit` names. */
export function subscriptionPeriod(r: { [k: string]: Json }): bigint {
  return BigInt(r["periodCount"] as string) * (r["periodUnit"] === "week" ? 604_800n : 86_400n);
}

/** MPP Lightning's network names and the BOLT11 currency of each. */
const LN_CURRENCIES: { readonly [network: string]: string } = Object.freeze({ mainnet: "bc", signet: "tbs", regtest: "bcrt" });

/**
 * Lightning: the payment hash as 64 lowercase hex digits, in `methodDetails` (charge) or in `request` (session); the
 * request without a `description`; and `methodDetails.network`, when present, a network MPP Lightning defines, else
 * `ln/currency-network`. The invoice (`methodDetails.invoice`, or the session's `depositInvoice`), when present, is a
 * string that decodes strictly as BOLT11, its signature verified (`decodeBolt11`, else its refusal), with one `h` field
 * (else `mpp/carrier-not-challenge`, the code its comparison with H gives) and no `d` field (`ln/description-inline`),
 * whose payment hash is the request's (`ln/payment-hash-mismatch`), whose currency is the one `network` names, when it
 * names one (`ln/currency-network`), and whose expiry is no earlier than `expires`, when the challenge carries one
 * (`ln/expires-after-invoice`). The seller's node writes the invoice after the hash, so `pairingsOf` takes a challenge
 * without it; the pairing's filter (`checkedFor`, `pairingsOfPlaced`) refuses one without it that passes the checks
 * that do not read the invoice, `ln/invoice-malformed`. `amount` and `currency` are not read.
 */
function lightningPairings(pairing: "mpp/charge/lightning" | "mpp/session/lightning"): PairingCheck {
  const charge = pairing === "mpp/charge/lightning";
  return (r, d, c, carried) => {
    const hash = charge ? d["paymentHash"] : r["paymentHash"];
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) return refusal("ln/payment-hash-required");
    const invoice = charge ? d["invoice"] : r["depositInvoice"];
    if (invoice !== undefined && typeof invoice !== "string") return refusal("mpp/request-malformed");
    const network = d["network"];
    const currency = typeof network === "string" && Object.hasOwn(LN_CURRENCIES, network) ? LN_CURRENCIES[network] : undefined;
    if (invoice === undefined) {
      if (r["description"] !== undefined) return refusal("ln/description-present");
      if (network !== undefined && currency === undefined) return refusal("ln/currency-network");
      return carried ? refusal("ln/invoice-malformed") : [pairing];
    }
    const b = decodeInvoice(invoice);
    if (isRefusal(b)) return b;
    if (b.tags.filter((t) => t === FIELD.h).length !== 1) return refusal("mpp/carrier-not-challenge");
    if (b.tags.includes(FIELD.d)) return refusal("ln/description-inline");
    if (r["description"] !== undefined) return refusal("ln/description-present");
    if (hexOf(b.paymentHash) !== `0x${hash}`) return refusal("ln/payment-hash-mismatch");
    if (network !== undefined && currency !== b.currency) return refusal("ln/currency-network");
    const expires = c.expires === undefined ? undefined : unixOf(c.expires);
    if (expires !== undefined && expires > b.timestamp + b.expiry) return refusal("ln/expires-after-invoice");
    return [pairing];
  };
}

/** Each (intent, method) this entry point serves, and the check that names its pairings. */
const PAIRING_CHECKS: { readonly [intentAndMethod: string]: PairingCheck } = Object.freeze({
  "charge/evm": evmChargePairings,
  "charge/tempo": tempoChargePairings,
  "session/evm": evmSessionPairings,
  "session/tempo": tempoSessionPairings,
  "subscription/tempo": subscriptionPairings,
  "charge/lightning": lightningPairings("mpp/charge/lightning"),
  "session/lightning": lightningPairings("mpp/session/lightning"),
  "charge/solana": solanaChargePairings,
  "subscription/solana": solanaSubscriptionPairings,
  "session/solana": solanaSessionPairings,
  "charge/xrpl": xrplChargePairings,
  "charge/nearintents": nearIntentsChargePairings,
  "session/xrpl": xrplSessionPairings,
  "session/hedera": hederaSessionPairings,
  "charge/lcp": lcpChargePairings,
  "charge/card": cardChargePairings,
  "charge/stripe": stripeChargePairings,
  "subscription/stripe": stripeSubscriptionPairings,
  "charge/usdc": usdcChargePairings,
});

// ── The binding slot and the digest of what was issued.

/**
 * The binding slot: the distinct challenges among `options`, each with exactly MPP's bound members, as issued. A
 * challenge of a pairing whose quote or invoice the seller writes after H is bound as `unplacedChallenge` gives it.
 */
export function tie(options: readonly MppChallenge[]): ["mpp", { challenges: MppChallenge[] }] {
  const seen = new Set<string>();
  const challenges: MppChallenge[] = [];
  for (const given of Array.isArray(options) ? options : []) {
    if (!isObject(given)) continue;
    const o: object = isChallengeShape(given) ? unplacedChallenge(given) : given;
    const rebuilt: { [k: string]: string } = {};
    for (const k of BOUND) {
      const v = (o as { [k: string]: unknown })[k];
      if (typeof v === "string") rebuilt[k] = v;
    }
    const key = JSON.stringify(rebuilt);
    if (seen.has(key)) continue;
    seen.add(key);
    challenges.push(rebuilt as unknown as MppChallenge);
  }
  return ["mpp", { challenges }];
}

/**
 * The core's `digestJson` over the bound members of a challenge as issued or as echoed: `realm`, `method` and
 * `intent`; `request` decoded (`decodeObject`) with its carrier removed (`asIssued`), or its string where it does not
 * decode; `expires`, `digest` and `header` where present; and, where present, `opaque` decoded (`opaqueMembers`)
 * without the LCP members `legalContext`, `legalContextUrl` and `legalContextAgreementUrl`, left out where that leaves
 * it empty, or its string where it does not decode to a map of strings. An `opaque` that is the object of its members,
 * as a credential may echo it, is read by those members, as its base64url is. The `id` and `description` are not
 * hashed. A challenge of a pairing whose quote or invoice the seller writes after H is read as `unplacedChallenge`
 * gives it, so that the digest covers the members fixed at issue alone. A value that is not a challenge as a
 * credential may echo it (`MppEchoedChallenge`), an `opaque` object that is not a map of strings of at most 8 KiB as
 * RFC 8785 text among them, is `mpp/challenge-malformed`.
 */
export async function issuedDigest(given: MppEchoedChallenge): Promise<Hex | Refusal> {
  if (!isEchoedShape(given)) return refusal("mpp/challenge-malformed");
  const c = unplacedChallenge(asWire(given));
  const out: { [k: string]: Json } = { realm: c.realm, method: c.method, intent: c.intent };
  const request = decodeObject(c.request);
  out["request"] = request === undefined ? c.request : asIssued(c, request);
  if (c.expires !== undefined) out["expires"] = c.expires;
  if (c.digest !== undefined) out["digest"] = c.digest;
  if (c.header !== undefined) out["header"] = c.header;
  if (c.opaque !== undefined) {
    const map = opaqueMembers(c.opaque);
    if (map === undefined) out["opaque"] = c.opaque as Json;
    else {
      const seller = sellerMap(map);
      if (Object.keys(seller).length > 0) out["opaque"] = seller;
    }
  }
  return digestJson(out);
}

// ── What the seller writes after H.

/**
 * The intents and methods whose seller writes the quote or the invoice into the challenge after H, so that the ATR's
 * binding slot holds the challenge without it: NEAR Intents' charge, and Lightning's charge and session; and the Tempo
 * charge, whose split carrying H `placeSplit` writes after H (profile `mpp/charge/tempo/split-memo`, rule 1).
 */
const WRITTEN_AFTER_H: ReadonlySet<string> = new Set([
  "charge/nearintents",
  "charge/lightning",
  "session/lightning",
  "charge/tempo",
]);

/**
 * The request members of a NEAR Intents charge written after H, at the quote (draft-nearintents-charge-01, Shared
 * Fields and Method Details): the carrier `externalId`; the quote's `recipient`, `amount`, `methodDetails.minAmountIn`,
 * `methodDetails.depositMemo` and `methodDetails.timeEstimate`; and `methodDetails.refundTo`, which the server sets for
 * each payer before it asks for the quote. Every other member is the seller's own, fixed before any quote.
 */
const NEARINTENTS_QUOTE: readonly (readonly string[])[] = [
  ["externalId"],
  ["recipient"],
  ["amount"],
  ["methodDetails", "minAmountIn"],
  ["methodDetails", "depositMemo"],
  ["methodDetails", "timeEstimate"],
  ["methodDetails", "refundTo"],
];

/**
 * A challenge as its pairing's `unplaced` gives it, where the pairing's quote or invoice is written after H: its
 * request without the members written after H, re-encoded as base64url of the core's `canonicalJson`; for a NEAR
 * Intents charge, also without its `expires`, the quote's deadline, so that every quote for one H gives one challenge.
 * Any other challenge, and a value that is not a challenge, comes back as it is. `tie` and `issuedDigest` read every
 * challenge through it. The `unplaced` member of those pairings is this function over the challenge without its
 * `legalContextAgreement` (`withoutAgreement`), which stays in the digest.
 */
export function unplacedChallenge(c: MppChallenge): MppChallenge {
  if (!isChallengeShape(c) || !WRITTEN_AFTER_H.has(`${c.intent}/${c.method}`)) return c;
  if (c.intent === "charge" && c.method === "nearintents") return withoutQuote(c);
  return withoutCarrier(c);
}

/** A NEAR Intents charge without its `expires` and the request members `NEARINTENTS_QUOTE` names. */
function withoutQuote(c: MppChallenge): MppChallenge {
  const out: MppChallenge = { ...c };
  delete out.expires;
  const request = decodeObject(c.request);
  if (request === undefined) return out;
  const text = canonicalJson(NEARINTENTS_QUOTE.reduce((r, path) => without(r, path), request));
  return typeof text === "string" ? { ...out, request: toBase64Url(new TextEncoder().encode(text)) } : out;
}

// ── The position at issue.

/** The longest `opaque.legalContextPosition` text read: the JSON of the object, far below `opaque`'s own bound. */
const MAX_POSITION_TEXT = 256;

/**
 * The namespace of the network whose ledger a challenge's position at issue names a block of, by its method: `eip155`
 * for `evm` and `tempo`, `solana`, `xrpl` and `hedera` for those methods, the namespace of `methodDetails.network` for
 * `lcp`, and for `usdc` the ledger its `methodDetails.type` names (`eip155` for `evm` and `gateway`, `solana`, `stacks`);
 * none for a method whose pairings read no ledger, whose position then takes any hash that is a token
 * (`issuePositionIn`).
 */
function positionNamespace(method: string, details: { [k: string]: Json }): string {
  switch (method) {
    case "evm":
    case "tempo":
      return "eip155";
    case "solana":
    case "xrpl":
    case "hedera":
      return method;
    case "lcp":
      return typeof details["network"] === "string" ? namespaceOf(details["network"]) : "";
    case "usdc": {
      const type = details["type"];
      return type === "evm" || type === "gateway" ? "eip155" : type === "solana" || type === "stacks" ? type : "";
    }
    default:
      return "";
  }
}

/**
 * The one text of a position at issue in a challenge's `opaque`: what `JSON.stringify` writes of an object of `number`
 * and `hash`, in that order.
 */
function positionText(p: IssuePosition): string {
  return JSON.stringify({ number: p.number, hash: p.hash });
}

/**
 * The position at issue an `opaque` map states, for a challenge of `method` with `details`: undefined where the map
 * holds no `legalContextPosition`, the position where it holds the one text of one (`positionText`), and null where it
 * holds any other value. H binds the text, so a text of another form is refused: JSON leaves it to each parser which of
 * two members of one name it reads, so one such text could state two positions to two readers of one ATR.
 */
function positionIn(map: { [k: string]: string }, method: string, details: { [k: string]: Json }): IssuePosition | undefined | null {
  if (!Object.hasOwn(map, LEGAL_CONTEXT_POSITION)) return undefined;
  const text = map[LEGAL_CONTEXT_POSITION]!;
  if (text.length > MAX_POSITION_TEXT) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const stated = issuePositionIn(value, positionNamespace(method, details));
  return stated !== undefined && positionText(stated) === text ? stated : null;
}

/**
 * The position at issue an MPP challenge states (read-status rule 4): its `opaque`'s `legalContextPosition`, one string
 * holding the JSON text of an object of exactly `number`, the block's position in the pairing's own spelling as a
 * decimal string with no sign and no leading zero, and `hash`, that block's hash as the ledger the challenge pays on
 * writes it (`issuePositionIn`); `opaque` holds strings only, so the object rides as its text, in one form,
 * `{"number":"…","hash":"…"}`, what `JSON.stringify({ number, hash })` writes: no space, `number` first, no member named
 * twice or written with an escape. Undefined where the challenge states none. A challenge that is not one, or whose
 * `opaque` or `request` does not decode, is `mpp/challenge-malformed`, `mpp/opaque-malformed` or
 * `mpp/request-malformed`; a member that is present and is not such a text is `mpp/issue-position-malformed`. An
 * `opaque` echoed as the object of its members is read by those members. Every MPP
 * pairing's `reference` reads the position from the challenge it is given as the one the payment answers, the seller's,
 * through this one function, and `pairingsOf`, `advertise`, `place`, `build`, `bound` and `reference` refuse a challenge
 * whose member is malformed with `mpp/issue-position-malformed`.
 */
export function positionOf(challenge: unknown): IssuePosition | undefined | Refusal {
  if (!isEchoedShape(challenge)) return refusal("mpp/challenge-malformed");
  const map = challenge.opaque === undefined ? {} : opaqueMembers(challenge.opaque);
  if (map === undefined) return refusal("mpp/opaque-malformed");
  if (!Object.hasOwn(map, LEGAL_CONTEXT_POSITION)) return undefined;
  const request = decodeObject(challenge.request);
  const md = request?.["methodDetails"];
  if (request === undefined || (md !== undefined && !isObject(md))) return refusal("mpp/request-malformed");
  return positionIn(map, challenge.method, (md ?? {}) as { [k: string]: Json }) ?? refusal("mpp/issue-position-malformed");
}

/**
 * A copy of an MPP challenge whose `opaque` states `position` as its position at issue, `legalContextPosition` holding
 * the JSON text `{"number":"…","hash":"…"}`, every other member of `opaque` and of the challenge kept, `opaque` written
 * as base64url of its RFC 8785 form: the seller writes it before `tie`, so that the challenge the ATR's binding slot
 * holds states it, and `place` keeps it in the `opaque` it writes. `mpp/issue-position-malformed` where `position` is not one
 * in the spelling of the ledger the challenge pays on (`positionOf`); a challenge that is not one, or whose `opaque` does
 * not decode or would pass 8 KiB, is `mpp/challenge-malformed` or `mpp/opaque-malformed`.
 */
export function withPosition(challenge: MppChallenge, position: IssuePosition): MppChallenge | Refusal {
  if (!isChallengeShape(challenge)) return refusal("mpp/challenge-malformed");
  const present = challenge.opaque === undefined ? {} : decodeStringMap(challenge.opaque);
  if (present === undefined) return refusal("mpp/opaque-malformed");
  if (!isObject(position) || Object.keys(position).length !== 2) return refusal("mpp/issue-position-malformed");
  if (typeof position.number !== "string" || typeof position.hash !== "string") return refusal("mpp/issue-position-malformed");
  const text = canonicalJson({ ...present, [LEGAL_CONTEXT_POSITION]: positionText(position) });
  if (typeof text !== "string") return refusal("mpp/opaque-malformed");
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_CHALLENGE_MEMBER_BYTES) return refusal("mpp/opaque-malformed");
  const written: MppChallenge = { ...challenge, opaque: toBase64Url(bytes) };
  const read = positionOf(written);
  return read === undefined || isRefusal(read) ? refusal("mpp/issue-position-malformed") : written;
}

/**
 * The agreement an `opaque` map states, for a challenge of `method` with `details`: undefined where the map holds no
 * `legalContextAgreement`, the agreement where it holds the one text of one (`agreementText`), and null where it holds
 * any other value.
 */
function agreementIn(map: { [k: string]: string }, method: string, details: { [k: string]: Json }): StatedAgreement | undefined | null {
  if (!Object.hasOwn(map, LEGAL_CONTEXT_AGREEMENT)) return undefined;
  const text = map[LEGAL_CONTEXT_AGREEMENT]!;
  if (text.length > MAX_POSITION_TEXT) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const stated = statedAgreementIn(value, positionNamespace(method, details));
  return stated !== undefined && agreementText(stated) === text ? stated : null;
}

/**
 * The agreement an MPP challenge's payment follows, where the challenge states one (read-status rule 7): its `opaque`'s
 * `legalContextAgreement`, one string holding the JSON text of an object of exactly `transaction`, the agreement's
 * transaction on the challenge's own network in the spelling its reads name one by, or exactly `position`, the final
 * block of that network's ledger when an agreement on another network settled, `{ number, hash }` as the position at
 * issue is written (`statedAgreementIn`); in one form, `{"transaction":"…"}` or
 * `{"position":{"number":"…","hash":"…"}}`, what `JSON.stringify` writes: no space, `number` first, no member named
 * twice or written with an escape. Undefined where the challenge states none. A challenge that is not one, or whose
 * `opaque` or `request` does not decode, is `mpp/challenge-malformed`, `mpp/opaque-malformed` or
 * `mpp/request-malformed`; a member that is present and is not such a text is `mpp/agreement-malformed`. The `reference`
 * of every MPP pairing at coverage `none` that has a read takes the agreement from the challenge it is given as the one
 * the payment answers, the seller's, through this one function; a pairing at coverage `full` reads none. `pairingsOf`,
 * `advertise`, `place`, `build`, `bound` and `reference` refuse a challenge whose member is malformed with
 * `mpp/agreement-malformed`.
 */
export function agreementOf(challenge: unknown): StatedAgreement | undefined | Refusal {
  if (!isEchoedShape(challenge)) return refusal("mpp/challenge-malformed");
  const map = challenge.opaque === undefined ? {} : opaqueMembers(challenge.opaque);
  if (map === undefined) return refusal("mpp/opaque-malformed");
  if (!Object.hasOwn(map, LEGAL_CONTEXT_AGREEMENT)) return undefined;
  const request = decodeObject(challenge.request);
  const md = request?.["methodDetails"];
  if (request === undefined || (md !== undefined && !isObject(md))) return refusal("mpp/request-malformed");
  return agreementIn(map, challenge.method, (md ?? {}) as { [k: string]: Json }) ?? refusal("mpp/agreement-malformed");
}

/**
 * A copy of an MPP challenge whose `opaque` states `agreement` as the one its payment follows, `legalContextAgreement`
 * holding its one JSON text (`agreementOf`), every other member of `opaque` and of the challenge kept, `opaque` written
 * as base64url of its RFC 8785 form. The seller writes it once the agreement is recorded, after H and before `place`,
 * so the challenge the ATR's binding slot holds does not state it (`withoutAgreement`), and the digest the seller records
 * for the sale (`issuedDigest`) is that of the challenge that states it; and it states the same one in every challenge
 * of the sale that answers it, reproduced exactly. `mpp/agreement-malformed` where
 * `agreement` is not one in the spelling of the ledger the challenge pays on; a challenge that is not one, or whose
 * `opaque` does not decode or would pass 8 KiB, is `mpp/challenge-malformed` or `mpp/opaque-malformed`.
 */
export function withAgreement(challenge: MppChallenge, agreement: StatedAgreement): MppChallenge | Refusal {
  if (!isChallengeShape(challenge)) return refusal("mpp/challenge-malformed");
  const present = challenge.opaque === undefined ? {} : decodeStringMap(challenge.opaque);
  if (present === undefined) return refusal("mpp/opaque-malformed");
  const request = decodeObject(challenge.request);
  const md = request?.["methodDetails"];
  if (request === undefined || (md !== undefined && !isObject(md))) return refusal("mpp/request-malformed");
  const stated = statedAgreementIn(agreement, positionNamespace(challenge.method, (md ?? {}) as { [k: string]: Json }));
  if (stated === undefined) return refusal("mpp/agreement-malformed");
  const text = canonicalJson({ ...present, [LEGAL_CONTEXT_AGREEMENT]: agreementText(stated) });
  if (typeof text !== "string") return refusal("mpp/opaque-malformed");
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_CHALLENGE_MEMBER_BYTES) return refusal("mpp/opaque-malformed");
  return { ...challenge, opaque: toBase64Url(bytes) };
}

/**
 * A challenge as the ATR's binding slot holds it: its `opaque` without `legalContextAgreement`, which the seller writes
 * after the agreement and so after H, and no `opaque` where that leaves it empty. A challenge that states none, or a
 * value that is not a challenge, comes back as it is.
 */
export function withoutAgreement(challenge: MppChallenge): MppChallenge {
  if (!isChallengeShape(challenge) || challenge.opaque === undefined) return challenge;
  const map = decodeStringMap(challenge.opaque);
  if (map === undefined || !Object.hasOwn(map, LEGAL_CONTEXT_AGREEMENT)) return challenge;
  const { [LEGAL_CONTEXT_AGREEMENT]: _, ...rest } = map;
  const { opaque: __, ...base } = challenge;
  const text = Object.keys(rest).length === 0 ? undefined : canonicalJson(rest);
  return typeof text === "string" ? { ...base, opaque: toBase64Url(new TextEncoder().encode(text)) } : base;
}

// ── The seller's placement and the buyer's reading.

/**
 * A copy of `doc` in which the challenge whose bound members equal `option` carries the id derived from H at
 * `position` and an `opaque` holding the seller's map, the position at issue `legalContextPosition` and the agreement
 * `legalContextAgreement` among its members where the challenge states them (`positionOf`, `agreementOf`), plus `legalContext`, `legalContextUrl` and, when given,
 * `legalContextAgreementUrl`. A position at issue that is malformed is `mpp/issue-position-malformed`. The caller gives each challenge of a sale its own position, 0 to 31, the charge and
 * agreement challenges of the sale together; a Tempo subscription challenge takes `null`, its id being the bare
 * base64url of H. A position out of that range, a number for a Tempo subscription challenge or `null` for any other is
 * `mpp/challenge-malformed`, and a position whose id another challenge of `doc` already carries is
 * `mpp/position-taken`. A `doc` holding a challenge that carries a `refused` member is `mpp/challenge-malformed`, as one
 * holding a challenge without the required members is. `act` names what the challenge asks for: `payment`, the
 * default, or `agreement`; any other value is `mpp/input-malformed`. An agreement challenge states `expires`, else
 * `mpp/expires-required`: composed again for a re-challenge, it takes the position, and so the id, of the challenge it
 * replaces.
 */
export function place(
  doc: readonly MppChallenge[],
  h: AtrHash,
  link: string,
  option: MppChallenge,
  position: number | null,
  act: Act = "payment",
  agreementUrl?: string,
): MppChallenge[] | Refusal {
  if (
    !Array.isArray(doc) ||
    doc.length > MAX_CHALLENGES ||
    !doc.every(isChallengeShape) ||
    doc.some((c) => isObject(c) && carriesRefused(c))
  ) {
    return refusal("mpp/challenge-malformed");
  }
  const hash = normalHash(h);
  if (hash === null) return refusal("mpp/challenge-malformed");
  if (!isHttpsLink(link)) return refusal("mpp/link-not-https");
  if (link.length > MAX_LINK_LENGTH) return refusal("mpp/legal-context-malformed");
  const agreementFaulted = agreementUrlFault(agreementUrl);
  if (agreementFaulted?.fault === "link-not-https") return refusal("mpp/link-not-https");
  if (agreementFaulted !== undefined) return refusal("mpp/legal-context-malformed");
  if (act !== "payment" && act !== "agreement") return refusal("mpp/input-malformed");
  const checked = checkChallenge(option, false);
  if (isRefusal(checked)) return checked;
  if (act === "agreement" && checked.expires === undefined) return refusal("mpp/expires-required");
  const i = doc.findIndex((c) => sameBound(c, option));
  if (i === -1) return refusal("mpp/not-this-pairing");
  const target = doc[i]!;
  const subscription = option.intent === "subscription" && option.method === "tempo";
  if (subscription ? position !== null : !isPosition(position)) return refusal("mpp/challenge-malformed");
  if (subscription && doc.some((c, j) => j !== i && c.intent === "subscription" && c.method === "tempo")) {
    return refusal("mpp/witness-taken");
  }
  const present = target.opaque === undefined ? {} : decodeStringMap(target.opaque);
  if (present === undefined) return refusal("mpp/opaque-malformed");
  const lcp: { [k: string]: string } = { legalContext: toLcpString(hash), legalContextUrl: link };
  if (agreementUrl !== undefined) lcp["legalContextAgreementUrl"] = agreementUrl;
  for (const k of LCP_KEYS) {
    const had = present[k];
    if (had === undefined) continue;
    const same = k === "legalContext" ? fromLcpString(had) === hash : had === lcp[k];
    if (!same) return refusal("mpp/legal-context-conflict");
  }
  const text = canonicalJson({ ...sellerMap(present), ...lcp });
  if (typeof text !== "string") return refusal("mpp/opaque-malformed");
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_CHALLENGE_MEMBER_BYTES) return refusal("mpp/opaque-malformed");
  const id = subscription ? toBase64Url(toRawBytes(hash)) : `${toBase64Url(toRawBytes(hash))}.${position}`;
  if (doc.some((c, j) => j !== i && c.id === id)) return refusal("mpp/position-taken");
  const out = doc.map((c) => ({ ...c }));
  out[i] = { ...target, id, opaque: toBase64Url(bytes) };
  return out;
}

/**
 * `place`, given the act, then the request member `CARRIER` names for the option's intent and method set to the value
 * `carrier` computes from the member as issued (undefined when absent). The request is re-encoded as base64url of the
 * core's `canonicalJson`, at most 8 KiB.
 */
export function placeCarrier(
  doc: readonly MppChallenge[],
  h: AtrHash,
  link: string,
  option: MppChallenge,
  position: number | null,
  act: Act | undefined,
  carrier: (issued: Json | undefined) => string | Refusal,
  agreementUrl?: string,
): MppChallenge[] | Refusal {
  const placed = place(doc, h, link, option, position, act, agreementUrl);
  if (isRefusal(placed)) return placed;
  const i = doc.findIndex((c) => sameBound(c, option));
  const request = decodeObject(placed[i]!.request);
  if (request === undefined) return refusal("mpp/request-malformed");
  const path = carrierOf(option, request);
  if (path === null) return refusal("mpp/not-this-pairing");
  const value = carrier(memberAt(request, path));
  if (typeof value !== "string") return value;
  const text = canonicalJson(withMember(request, path, value));
  if (typeof text !== "string") return refusal("mpp/request-malformed");
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_CHALLENGE_MEMBER_BYTES) return refusal("mpp/request-malformed");
  placed[i] = { ...placed[i]!, request: toBase64Url(bytes) };
  return placed;
}

/**
 * The request member a challenge's intent and method carry H in, or null where none does; for `usdc`, the member its
 * decoded request's `methodDetails.type` names.
 */
export function carrierOf(c: MppChallenge, request: { [k: string]: Json }): readonly string[] | null {
  if (c.intent === "charge" && c.method === "usdc") {
    const md = request["methodDetails"];
    const type = isObject(md) ? md["type"] : undefined;
    return typeof type === "string" && Object.hasOwn(USDC_CARRIER, type) ? (USDC_CARRIER[type] ?? null) : null;
  }
  const byMethod = Object.hasOwn(CARRIER, c.intent) ? CARRIER[c.intent as MppIntent] : undefined;
  const path = byMethod !== undefined && Object.hasOwn(byMethod, c.method) ? byMethod[c.method as MppMethod] : null;
  return path ?? null;
}

/**
 * The challenge with its carrier removed from `request` (`asIssued`), re-encoded as base64url of the core's
 * `canonicalJson`. A challenge whose request holds no carrier is returned unchanged.
 */
export function withoutCarrier(c: MppChallenge): MppChallenge {
  if (!isChallengeShape(c)) return c;
  const request = decodeObject(c.request);
  if (request === undefined) return c;
  const issued = asIssued(c, request);
  if (issued === request) return c;
  const text = canonicalJson(issued);
  if (typeof text !== "string") return c;
  return { ...c, request: toBase64Url(new TextEncoder().encode(text)) };
}

/**
 * A decoded request as the seller issued it: the carrier member `carrierOf` names removed, with a `metadata` object that
 * removal empties removed too. The request itself is returned when it holds no carrier.
 */
function asIssued(c: MppChallenge, request: { [k: string]: Json }): { [k: string]: Json } {
  if (c.intent === "charge" && c.method === "tempo") return withoutSplitCarrier(c, request);
  const path = carrierOf(c, request);
  if (path === null || memberAt(request, path) === undefined) return request;
  return without(request, path);
}

/** The value at `path` in a decoded request, or undefined. */
export function memberAt(o: { [k: string]: Json }, path: readonly string[]): Json | undefined {
  let at: Json | undefined = o;
  for (const k of path) {
    if (!isObject(at) || !Object.hasOwn(at, k)) return undefined;
    at = (at as { [k: string]: Json })[k];
  }
  return at;
}

function withMember(o: { [k: string]: Json }, path: readonly string[], value: string): { [k: string]: Json } {
  const [head, ...rest] = path;
  if (head === undefined) return o;
  if (rest.length === 0) return { ...o, [head]: value };
  const inner = isObject(o[head]) ? (o[head] as { [k: string]: Json }) : {};
  return { ...o, [head]: withMember(inner, rest, value) };
}

/**
 * The buyer's reading: the challenges whose `opaque` carries an LCP hash and an `https` link and whose id derives from
 * that hash, in document order. `agreement` is their agreement URL when one is present. A link or agreement URL of at
 * most 2048 characters that parses as an absolute URL with a scheme other than `https` is `mpp/link-not-https`, and
 * any other value that is not a link is `mpp/legal-context-malformed`; with no challenge read, a link of another scheme
 * in any challenge gives `mpp/link-not-https`, else a malformed link gives `mpp/legal-context-malformed`.
 */
export function read(
  doc: readonly MppChallenge[],
): { h: AtrHash; link: string; agreement?: string; offer: { challenges: MppChallenge[] } } | Refusal {
  if (!Array.isArray(doc) || doc.length > MAX_CHALLENGES) return refusal("mpp/challenge-malformed");
  let h: AtrHash | undefined;
  let link: string | undefined;
  let agreement: string | undefined;
  const challenges: MppChallenge[] = [];
  let notHttps = false;
  let malformedLink = false;
  for (const c of doc) {
    if (!isChallengeShape(c) || c.opaque === undefined) continue;
    const map = decodeStringMap(c.opaque);
    if (map === undefined) continue;
    const lc = map["legalContext"] === undefined ? null : fromLcpString(map["legalContext"]);
    const url = map["legalContextUrl"];
    if (lc === null) continue;
    const fromId = challengeIdH(c);
    if (typeof fromId !== "string" || !hashEquals(fromId, lc)) continue;
    if (!isLink(url)) {
      if (isOtherSchemeLink(url)) notHttps = true;
      else malformedLink = true;
      continue;
    }
    if (h !== undefined && !hashEquals(h, lc)) return refusal("mpp/legal-context-conflict");
    if (link !== undefined && link !== url) return refusal("mpp/legal-context-conflict");
    const a = map["legalContextAgreementUrl"];
    if (a !== undefined) {
      if (!isLink(a)) {
        if (agreementFault(a).fault === "link-not-https") return refusal("mpp/link-not-https");
        return refusal("mpp/legal-context-malformed");
      }
      if (agreement !== undefined && agreement !== a) return refusal("mpp/legal-context-conflict");
      agreement = a;
    }
    h = lc;
    link = url;
    challenges.push(c);
  }
  if (h === undefined || link === undefined) {
    if (notHttps) return refusal("mpp/link-not-https");
    if (malformedLink) return refusal("mpp/legal-context-malformed");
    return refusal("mpp/no-legal-context");
  }
  return agreement === undefined ? { h, link, offer: { challenges } } : { h, link, agreement, offer: { challenges } };
}

// ── The echoed challenge.

/**
 * The key of the one member that holds what a seller's reader wrote onto a credential: `fetchPresented` writes the
 * credential with its read under this key, and `bound`, `reference` and `buildWithin` read a rail's read from this
 * member and from no other. A string-keyed member of any name, such as `landed` or `tables`, is never read as a read:
 * a credential carrying one gives the answer the same credential without it gives. The registered symbol
 * `Symbol.for("@integraledger/lcp/fetched")` is the same in every copy of the package in a process. No wire form
 * carries it: `JSON.parse` and `structuredClone` make no symbol-keyed member, and `JSON.stringify` and
 * `structuredClone` drop it, so the seller keeps the object `fetchPresented` returned, or a spread or `Object.assign`
 * copy of it, both of which copy the member. One symbol, exported from `@integraledger/lcp`, `@integraledger/lcp/mpp`
 * and `@integraledger/lcp/hedera`, the entry points whose pairings write it.
 */
export const FETCHED: unique symbol = Symbol.for("@integraledger/lcp/fetched");

/** The own member of `c` keyed by `FETCHED`, or undefined: what a reader wrote, never a string-keyed member. */
export function fetchedOf(c: object): unknown {
  return Object.hasOwn(c, FETCHED) ? (c as { [FETCHED]?: unknown })[FETCHED] : undefined;
}

/**
 * A credential's shape: an echoed challenge with an id (`MppEchoedChallenge`), an optional string `source`, and a
 * payload object. Any other value is `mpp/credential-malformed`, but that a credential whose only fault is an `opaque`
 * object that is not a map of strings of at most 8 KiB as RFC 8785 text (`opaqueMembers`) is `mpp/opaque-malformed`,
 * the code `challengeBound` gives the base64url of the same object.
 */
export function credentialOf(c: unknown): MppCredential | Refusal {
  return shapeGate(c, true, false);
}

/** The string member `field` of a credential whose payload `type` is `type`, or undefined for any other value. */
export function pushedField(presented: unknown, type: string, field: string): string | undefined {
  const c = credentialOf(presented);
  if (isRefusal(c) || c.payload["type"] !== type) return undefined;
  const v = c.payload[field];
  return typeof v === "string" ? v : undefined;
}

/**
 * The shape gate `challengeBound` applies before any other check: `credentialOf`'s shape, at most 64 KiB as JSON, and
 * at most 16 arrays and objects deep. Any other value is `mpp/credential-malformed`, but that one whose only fault is
 * an `opaque` object that is not a map of strings of at most 8 KiB is `mpp/opaque-malformed`, as `credentialOf` gives.
 */
export function credentialShape(c: unknown): MppCredential | Refusal {
  return shapeGate(c, true, true);
}

/**
 * The credential a `Payment` credential field value carries: `Payment`, matched without regard to case, one or more
 * spaces, then base64url without padding in its canonical form, of at most 65,536 bytes, that are well-formed UTF-8 of
 * a JSON object, held to `credentialShape`'s gate, which every MPP `bound` applies first. It reads a field's value,
 * not its name: the caller holds a credential to the field its challenge selected, `Authorization`, or
 * `Payment-Authorization` where the challenge carries `header`, and `issuedDigest` compares the `header` the
 * credential echoes with the one issued. Any other value is `mpp/credential-malformed`, but that a credential whose
 * only fault is an `opaque` object that is not a map of strings of at most 8 KiB as RFC 8785 text is
 * `mpp/opaque-malformed`, as `challengeBound` refuses the base64url of the same object; `problem` answers both 402
 * `malformed-credential`. Nothing else is read: H, the challenge's id and the payment are the reads of
 * `challengeBound`, `issuedDigest` and the pairing's `bound`.
 */
export function decodeCredential(fieldValue: string): MppCredential | Refusal {
  if (typeof fieldValue !== "string") return refusal("mpp/credential-malformed");
  const scheme = /^payment +/i.exec(fieldValue);
  if (scheme === null) return refusal("mpp/credential-malformed");
  const bytes = base64UrlBytes(fieldValue.slice(scheme[0].length), MAX_CREDENTIAL_BYTES);
  if (typeof bytes === "string") return refusal("mpp/credential-malformed");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return refusal("mpp/credential-malformed");
  }
  return credentialShape(parseJson(text));
}

/**
 * A credential as a `Payment` credential field value, which `decodeCredential` reads back: `Payment`, a space, then
 * base64url without padding of the UTF-8 of its JSON, in the form `mppx` 0.22.10's `Credential.serialize` writes:
 * `challenge`, its own members in their order but `meta`, which is left out, with `opaque` and then `request` last,
 * then `payload`, then `source` where the credential has one that is not empty, an empty `source` being left out. Each
 * other member is written as given: `request` stays the base64url the challenge carries, and a member whose value is
 * `undefined` is left out of the challenge. `opaque` is written as the base64url string the Payment scheme's credential
 * carries: the string the challenge carries, or for one that carries the object of its members, base64url of its RFC
 * 8785 form (`asWire`), the string `mppx` 0.22.10's `Credential.deserialize` normalizes that object to. The client
 * sends it in the field its challenge selects, `Authorization`, or `Payment-Authorization` where the challenge carries
 * `header`. A credential `credentialShape`'s gate refuses gets its refusal; one that is not then JSON (an `undefined`
 * inside the payload, a function, a `bigint`, a non-finite number, a lone surrogate or an instance of a class), and one
 * whose value `decodeCredential` refuses, over 65,536 bytes among them, is `mpp/credential-malformed`.
 */
export function encodeCredential(credential: MppCredential): string | Refusal {
  const c = credentialShape(credential);
  if (isRefusal(c)) return c;
  const challenge: { [k: string]: unknown } = {};
  const echoed = asWire(c.challenge) as unknown as { [k: string]: unknown };
  for (const k of Object.keys(echoed)) {
    if (k !== "opaque" && k !== "request" && k !== "meta" && echoed[k] !== undefined) challenge[k] = echoed[k];
  }
  if (echoed["opaque"] !== undefined) challenge["opaque"] = echoed["opaque"];
  challenge["request"] = echoed["request"];
  const wire: { [k: string]: unknown } = { challenge, payload: c.payload };
  if (c.source !== undefined && c.source !== "") wire["source"] = c.source;
  if (typeof canonicalJson(wire) !== "string") return refusal("mpp/credential-malformed");
  const value = `Payment ${toBase64Url(new TextEncoder().encode(JSON.stringify(wire)))}`;
  return isRefusal(decodeCredential(value)) ? refusal("mpp/credential-malformed") : value;
}

/**
 * `credentialOf`'s checks, in its order, with the size (`measure`) last but one: the shape, where an `opaque` object
 * may be any object; the string `source`; the size; and last an `opaque` object that is not a map of strings of at most
 * 8 KiB as RFC 8785 text (`opaqueMembers`), `mpp/opaque-malformed`. Without `bound`, as `issuedFor` reads an issued
 * challenge, which need not carry H, the challenge's id is not read.
 */
function shapeGate(c: unknown, bound: boolean, measure: boolean): MppCredential | Refusal {
  if (!isObject(c) || carriesRefused(c) || !isObject(c.challenge) || !isObject(c.payload)) {
    return refusal("mpp/credential-malformed");
  }
  const { challenge } = c;
  const opaque = isObject(challenge.opaque) ? undefined : challenge.opaque;
  if (!isEchoedShape({ ...challenge, opaque }) || (bound && typeof challenge.id !== "string")) {
    return refusal("mpp/credential-malformed");
  }
  if (c.source !== undefined && typeof c.source !== "string") return refusal("mpp/credential-malformed");
  if (measure && !jsonWithin(c, MAX_CREDENTIAL_BYTES)) return refusal("mpp/credential-malformed");
  return isEchoedShape(challenge) ? (c as unknown as MppCredential) : refusal("mpp/opaque-malformed");
}

/**
 * The `broadcaster` of an MPP pairing: `answer` reads a credential within `credentialShape`'s gate, which every MPP
 * `bound` applies first, and gives who broadcasts it, or `answer`'s refusal for a credential of a type or action the
 * pairing does not take. Any other credential gets the gate's refusal, as `bound` refuses it.
 */
export function mppBroadcaster(
  answer: (credential: MppCredential) => Broadcaster | Refusal,
): (presented: unknown) => Promise<Broadcaster | Refusal> {
  return broadcasterOf((presented) => {
    const c = credentialShape(presented);
    return isRefusal(c) ? c : answer(c);
  });
}

/**
 * The answer `types` names for a credential's payload `type`: the types the pairing takes, each with who broadcasts it.
 * A credential of any other type gets `notTaken`'s refusal, the one the pairing's `bound` gives it, `mpp/credential-type`
 * where none is given.
 */
export function byType(
  types: { readonly [type: string]: Broadcaster },
  notTaken: () => Refusal = () => refusal("mpp/credential-type"),
): (credential: MppCredential) => Broadcaster | Refusal {
  return (credential) => {
    const t = credential.payload["type"];
    return typeof t === "string" && Object.hasOwn(types, t) ? types[t]! : notTaken();
  };
}

/**
 * The `broadcaster` of an MPP session: `kind`, the session's `channel.kind`, decides which actions it takes, and
 * `answer` reads who broadcasts a credential of one of them. A credential whose action `kind` refuses
 * `mpp/session-action` gets `notTaken`'s refusal, the one the session's `bound` gives a credential that is not an
 * opening. `bound` reads no action but the opening, so `kind` is the reader of the rest: a credential `kind` refuses
 * for its own content, such as a close that lacks the member its mode requires, gets `kind`'s refusal. Where `kind`
 * refuses because `challenge`, its read of the echoed challenge, refuses, the challenge decides, and `answer` reads the
 * credential. `kind` refuses an opening for its action alone.
 */
export function sessionBroadcaster(
  kind: (credential: MppCredential) => unknown,
  answer: (credential: MppCredential) => Broadcaster | Refusal,
  notTaken: () => Refusal,
  challenge: (credential: MppCredential) => unknown = () => undefined,
): (presented: unknown) => Promise<Broadcaster | Refusal> {
  return mppBroadcaster((c) => {
    const k = kind(c);
    if (!isRefusal(k)) return answer(c);
    if (k.code === "mpp/session-action") return notTaken();
    return isRefusal(challenge(c)) ? answer(c) : k;
  });
}

/**
 * H from an echoed challenge: its id derives from H in the form its intent and method take and equals, whole, `recorded`,
 * the id the resource server recorded when it issued that challenge, else `mpp/id-not-ours`; its `opaque` names H; and
 * its `request` decodes. A `recorded` that is not an id in a form `challengeId` writes, or the bare base64url of H, is
 * `mpp/input-malformed`, before the credential is read.
 */
export function challengeBound(c: unknown, recorded: string): { h: AtrHash; request: { [k: string]: Json } } | Refusal {
  if (typeof recorded !== "string" || isRefusal(challengeH(recorded))) return refusal("mpp/input-malformed");
  const read = echoedRead(c, true, recorded);
  return isRefusal(read) ? read : { h: read.h!, request: read.request };
}

/**
 * The checks `challengeBound` makes, in its order, the first of them `credentialShape`'s gate. With `bound`, the
 * challenge has an id, the id derives from H, equals `recorded` where one is given, and `opaque` names H. Without it, as
 * `issuedFor` reads an issued challenge, which need not carry H, the id is not read and an `opaque` that is present must
 * decode as a map of strings.
 */
function echoedRead(
  c: unknown,
  bound: boolean,
  recorded?: string,
): { h: AtrHash | undefined; request: { [k: string]: Json } } | Refusal {
  const credential = shapeGate(c, bound, true);
  if (isRefusal(credential)) return credential;
  if (!hasHashableRealm(credential.challenge)) return refusal("mpp/challenge-malformed");
  let h: AtrHash | undefined;
  if (bound) {
    const fromId = challengeIdH(credential.challenge);
    if (typeof fromId !== "string") return fromId;
    if (recorded !== undefined && credential.challenge.id !== recorded) return refusal("mpp/id-not-ours");
    if (credential.challenge.opaque === undefined) return refusal("mpp/opaque-not-this-hash");
    const map = opaqueMembers(credential.challenge.opaque);
    if (map === undefined) return refusal("mpp/opaque-malformed");
    const lc = map["legalContext"] === undefined ? null : fromLcpString(map["legalContext"]);
    if (lc === null || !hashEquals(lc, fromId)) return refusal("mpp/opaque-not-this-hash");
    h = fromId;
  } else if (credential.challenge.opaque !== undefined && opaqueMembers(credential.challenge.opaque) === undefined) {
    return refusal("mpp/opaque-malformed");
  }
  const request = decodeObject(credential.challenge.request);
  if (request === undefined) return refusal("mpp/request-malformed");
  return { h, request };
}

/**
 * The credential a pairing's `complete` returns, measured as `bound` measures every credential before it reads it
 * (`echoedFor`): the whole credential, its echoed challenge included. One over the credential size bound, 64 KiB, or
 * nested more than 16 arrays and objects deep, is `mpp/credential-malformed`, the code `bound` gives it, so no
 * `complete` returns a credential `bound` refuses for its size, whatever the challenge's own size.
 */
export function measured<C extends MppCredential>(credential: C): C | Refusal {
  return jsonWithin(credential, MAX_CREDENTIAL_BYTES) ? credential : refusal("mpp/credential-malformed");
}

/**
 * A session pairing's `channel.kind`, given only a payment `measured` takes: one over the credential size bound, or
 * nested more than 16 arrays and objects deep, is `mpp/credential-malformed` before `kind` reads it, as `bound`
 * measures every credential before it reads it. So one rule covers every credential, in the channel or opening it.
 */
export function measuring<P, T>(kind: (presented: P) => T): (presented: P) => T | Refusal {
  return (presented) => (jsonWithin(presented, MAX_CREDENTIAL_BYTES) ? kind(presented) : refusal("mpp/credential-malformed"));
}

/** `measuring` for a session pairing's `channel.ref` and `channel.boundWithin`, which answer in a promise. */
export function measuringAsync<P, T>(read: (presented: P) => Promise<T>): (presented: P) => Promise<T | Refusal> {
  return async (presented) =>
    jsonWithin(presented, MAX_CREDENTIAL_BYTES) ? read(presented) : refusal("mpp/credential-malformed");
}

/**
 * An echoed challenge as a credential presents it, held to its pairing's filter (`checkedFor`): the request decoded,
 * and each pairing reads the request members its own read keys or derivation use.
 */
export interface Echoed {
  challenge: MppChallenge & { id: string };
  request: { [k: string]: Json };
  /** `methodDetails`; empty when the request has none. */
  details: { [k: string]: Json };
  /**
   * Unix seconds of `expires`; undefined when the challenge carries none; `mpp/expires-required`, the code `advertise`
   * gives, when it carries one that does not read as a date. A member that reads `expires` refuses with that code.
   */
  expires: number | undefined | Refusal;
}

/**
 * A challenge as placed, held to `pairing`'s filter: `pairingsOf`'s checks over it, with the LCP members `place` writes
 * allowed in `opaque` and the Lightning invoice required (`pairingsOfPlaced`), and `pairing` among the pairings they
 * name. A challenge they refuse gives their refusal, and one that does not offer `pairing` (another intent, method,
 * credential type, mode or `usdc` profile, or no `expires` where `pairing` needs it) is `mpp/not-this-pairing`, as
 * `advertise` and `build` answer for the same challenge. Each pairing's `build` takes the chosen challenge through this
 * one step (`chosenHeld`), its `bound` and `reference` the echoed one (`echoedFor`), and a session's `closeRef` the issued one
 * (`issuedFor`), so none of them takes a challenge `pairingsOf` would not name for that pairing, save the one `landed`
 * admits: with it, the filter names the forms by which a payment that already moved under the challenge is read
 * (`checkChallenge`), which the Tempo charge's push form reads.
 */
export function checkedFor(c: unknown, pairing: MppPairingId, landed = false): Checked | Refusal {
  const checked = checkChallenge(c, true, true, landed);
  if (isRefusal(checked)) return checked;
  return checked.pairings.includes(pairing) ? checked : refusal("mpp/not-this-pairing");
}

/**
 * An offer held to `pairing` before its `advertise` places it: `pairingsOf`'s checks over it, whose refusal it gives,
 * and `pairing` among the pairings they name, else `mpp/not-this-pairing`.
 */
export function offeredFor(offer: unknown, pairing: MppPairingId): Checked | Refusal {
  const checked = checkChallenge(offer, false);
  if (isRefusal(checked)) return checked;
  return checked.pairings.includes(pairing) ? checked : refusal("mpp/not-this-pairing");
}

/**
 * The echoed challenge of a credential for `pairing`: H from `echoedRead`'s checks, the ones `challengeBound` makes save
 * the recorded id, which this function is not given (the id derives from H and `opaque` names it); the challenge's
 * intent and method, which must be `pairing`'s; and the challenge held to `pairing`'s filter (`checkedFor`, with
 * `landed`), whose refusal it gives.
 */
export function echoedFor(
  c: unknown,
  pairing: MppPairingId,
  landed = false,
): { h: AtrHash; checked: Echoed; payload: { [k: string]: Json } } | Refusal {
  const held = heldFor(c, pairing, true, landed);
  if (isRefusal(held)) return held;
  const credential = c as MppCredential;
  const echoed = echoedOf(asWire(credential.challenge) as MppChallenge & { id: string }, held.request);
  if (isRefusal(echoed)) return echoed;
  return { h: held.h!, checked: echoed, payload: credential.payload };
}

/**
 * An issued challenge held for `pairing` as `echoedFor` holds an echoed one, with the code `bound` gives each fault:
 * the challenge's shape, and its size as the least credential echoing it, `{ challenge, payload: {} }`, has it
 * (`mpp/credential-malformed`); its realm; an `opaque` that is present decoding as a map of strings; its request; its
 * intent and method, which must be `pairing`'s (`mpp/not-this-pairing`); and `pairing`'s filter (`checkedFor`). Its id
 * and the LCP members of its `opaque`, which carry H, are not read: an issued challenge need not carry H. Each session
 * pairing's `closeRef` holds its challenge through this one step.
 */
export function issuedFor(challenge: unknown, pairing: MppPairingId): Checked | Refusal {
  const held = heldFor({ challenge, payload: {} }, pairing, false);
  return isRefusal(held) ? held : held.checked;
}

/**
 * `echoedRead`'s checks, then the challenge's intent and method, which must be `pairing`'s, and the challenge held to
 * `pairing`'s filter (`checkedFor`, with `landed`), whose refusal it gives.
 */
function heldFor(
  c: unknown,
  pairing: MppPairingId,
  bound: boolean,
  landed = false,
): { h: AtrHash | undefined; request: { [k: string]: Json }; checked: Checked } | Refusal {
  const read = echoedRead(c, bound);
  if (isRefusal(read)) return read;
  const challenge = asWire((c as MppCredential).challenge);
  const [, intent, method] = pairing.split("/");
  if (challenge.intent !== intent || challenge.method !== method) return refusal("mpp/not-this-pairing");
  const checked = checkedFor(challenge, pairing, landed);
  if (isRefusal(checked)) return checked;
  return { h: read.h, request: read.request, checked };
}

/**
 * The `Echoed` of a challenge and its decoded request. A `methodDetails` that is present and not an object is
 * `mpp/request-malformed`, the code `advertise` gives it; it is never read as empty.
 */
export function echoedOf(challenge: MppChallenge & { id: string }, request: { [k: string]: Json }): Echoed | Refusal {
  const md = request["methodDetails"];
  if (md !== undefined && !isObject(md)) return refusal("mpp/request-malformed");
  const details = (md ?? {}) as { [k: string]: Json };
  const at = typeof challenge.expires === "string" ? unixOf(challenge.expires) : undefined;
  const expires = challenge.expires === undefined ? undefined : (at ?? refusal("mpp/expires-required"));
  return { challenge, request, details, expires };
}

/** The request member `key` as an address, else `mpp/request-malformed`, or `eip155/address-checksum` where its checksum fails. */
export function requestAddress(e: Echoed, key: string): Hex | Refusal {
  const v = e.request[key];
  return isAddress(v) ? v : (checksumRefusal(v) ?? refusal("mpp/request-malformed"));
}

/** A chosen challenge as a `build` holds it: `Checked`, whose `challenge` is the snapshot `chosenHeld` holds. */
export type Chosen = Checked & { challenge: MppChallenge & { id: string } };

/**
 * The buyer's chosen challenge for `pairing` (`chosenHeld`), whose id derives from `h`, else `mpp/id-not-ours`. Every
 * fault in the challenge, a value that is not a challenge with a string id included, gives `bound`'s code.
 */
export function chosenFor(challenge: unknown, h: AtrHash, pairing: MppPairingId): Chosen | Refusal {
  const held = chosenHeld(challenge, pairing);
  if (isRefusal(held)) return held;
  if (typeof h !== "string" || !hashEquals(held.h, h)) return refusal("mpp/id-not-ours");
  return held.checked;
}

/** MPP's challenge members, which `isChallengeShape` reads. */
const CHALLENGE_MEMBERS: ReadonlySet<string> = new Set([
  "realm",
  "method",
  "intent",
  "request",
  "id",
  "expires",
  "digest",
  "description",
  "header",
  "opaque",
]);

/**
 * A plain copy of a challenge as its JSON form carries it: each own enumerable member among MPP's challenge members
 * (`realm`, `method`, `intent`, `request`, `id`, `expires`, `digest`, `description`, `header` and `opaque`) whose value
 * is not undefined, read once, in the challenge's own order. A member the challenge inherits, which `JSON.stringify`
 * does not write, is absent, and so is every other member. Undefined for a value that is not an object.
 */
export function challengeSnapshot(c: unknown): MppChallenge | undefined {
  if (!isObject(c)) return undefined;
  const own: { [k: string]: unknown } = {};
  for (const k of Object.keys(c)) {
    if (!CHALLENGE_MEMBERS.has(k)) continue;
    const v = c[k];
    if (v !== undefined) own[k] = v;
  }
  return own as unknown as MppChallenge;
}

/**
 * A chosen challenge, held for `pairing` as `bound` holds the challenge a credential echoes (`echoedFor`), read as
 * `bound` reads its JSON form: the snapshot `challengeSnapshot` takes of it, its own members only. That snapshot is held
 * with `bound`'s code for each fault, in `bound`'s order: a value that is not an object, its shape, with a string id,
 * and its size as the least credential echoing it, `{ challenge, payload: {} }`, has it (`mpp/credential-malformed`);
 * its realm; its id, which must derive from an H in the form its intent and method take (`mpp/id-not-ours`); its
 * `opaque`, which must be present and carry a `legalContext` naming that H (`mpp/opaque-not-this-hash`, or
 * `mpp/opaque-malformed` for one that is not a map of strings); its request; its intent and method, which must be
 * `pairing`'s; and `pairing`'s filter (`checkedFor`). It returns H and the checked snapshot. Each MPP `build` that takes
 * a chosen challenge holds it through this one step before it builds anything, reads the challenge only from the
 * snapshot, and puts the snapshot in the credential its `complete` returns: so no `complete` is handed a challenge
 * `bound` refuses, a member the challenge inherits counts as absent, and a change made to the caller's challenge after
 * `build` does not reach the credential.
 */
export function chosenHeld(challenge: unknown, pairing: MppPairingId): { h: AtrHash; checked: Chosen } | Refusal {
  const own = challengeSnapshot(challenge);
  if (own === undefined) return refusal("mpp/credential-malformed");
  const held = heldFor({ challenge: own, payload: {} }, pairing, true);
  return isRefusal(held) ? held : { h: held.h!, checked: held.checked as Chosen };
}

// ── The receipt.

/**
 * MPP's `Payment-Receipt` payload: `status` `success`, the payment `method`, the RFC 3339 `timestamp` of settlement and
 * the method's `reference`, such as a transaction hash. A method's specification may define other members.
 */
export type MppReceipt = {
  status: "success";
  method: string;
  timestamp: string;
  reference: string;
  [k: string]: Json | undefined;
};

/**
 * A receipt as a `Payment-Receipt` field value: `JSON.stringify` of the receipt, in its own member order, as UTF-8, in
 * base64url without padding, the form `mppx` 0.22.10's `Receipt.serialize` writes. A member whose value is `undefined`
 * is left out, as `JSON.stringify` leaves it out, and every other member is written as given. A receipt is issued on
 * success alone: one whose `status` is not `success`, whose `method` is not a method identifier (lowercase ASCII
 * letters), whose `timestamp` is not an RFC 3339 date-time or whose `reference` is not a string, one that carries a
 * `refused` member or an enumerable symbol-keyed member, and one that is not then a JSON object (no other `undefined`,
 * function, `bigint`, non-finite number, lone surrogate or instance of a class, and at most 64 levels deep) is
 * `mpp/receipt-malformed`.
 */
export function encodeReceipt(receipt: MppReceipt): string | Refusal {
  const written = receiptWritten(receipt);
  return isRefusal(written) ? written : toBase64Url(new TextEncoder().encode(JSON.stringify(written)));
}

/**
 * The receipt a `Payment-Receipt` field value carries, the inverse of `encodeReceipt`: base64url without padding in its
 * canonical form only, the form `mppx` 0.22.10's `Receipt.serialize` writes and the one `decodeCredential` reads (padded
 * base64 is refused), of at most 65,536 bytes (`MAX_HEADER_BYTES`, the bound lcp applies to a header field value),
 * measured before it decodes, of well-formed UTF-8 of one JSON object nested at most 64 levels deep, held to the
 * receipt `encodeReceipt` writes: `status` `success`, a `method` of lowercase ASCII letters, an RFC 3339 `timestamp`
 * and a string `reference`; every other member is kept as given. A value that does not decode so, a longer one among
 * them, and a receipt `encodeReceipt` refuses, is `mpp/receipt-malformed`. A buyer's client reads it from a successful
 * response; the receipt says what the seller reports, and nothing here reads the payment.
 */
export function decodeReceipt(fieldValue: string): MppReceipt | Refusal {
  if (typeof fieldValue !== "string") return refusal("mpp/receipt-malformed");
  const bytes = base64UrlBytes(fieldValue, MAX_HEADER_BYTES);
  if (typeof bytes === "string") return refusal("mpp/receipt-malformed");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return refusal("mpp/receipt-malformed");
  }
  const receipt = parseJson(text);
  if (!isObject(receipt) || isRefusal(receiptWritten(receipt as MppReceipt))) return refusal("mpp/receipt-malformed");
  return receipt as MppReceipt;
}

/** The receipt's members `encodeReceipt` writes, `undefined` ones left out, or `mpp/receipt-malformed`. */
function receiptWritten(receipt: MppReceipt): { [k: string]: unknown } | Refusal {
  if (!isObject(receipt) || carriesRefused(receipt)) return refusal("mpp/receipt-malformed");
  const proto = Object.getPrototypeOf(receipt);
  if (proto !== Object.prototype && proto !== null) return refusal("mpp/receipt-malformed");
  if (Object.getOwnPropertySymbols(receipt).some((s) => Object.prototype.propertyIsEnumerable.call(receipt, s))) {
    return refusal("mpp/receipt-malformed");
  }
  const written: { [k: string]: unknown } = {};
  for (const k of Object.keys(receipt)) {
    const v = receipt[k];
    if (v !== undefined) Object.defineProperty(written, k, { value: v, enumerable: true, writable: true, configurable: true });
  }
  if (written["status"] !== "success") return refusal("mpp/receipt-malformed");
  if (typeof written["method"] !== "string" || !/^[a-z]+$/.test(written["method"])) return refusal("mpp/receipt-malformed");
  if (typeof written["timestamp"] !== "string" || unixOf(written["timestamp"]) === undefined) {
    return refusal("mpp/receipt-malformed");
  }
  if (typeof written["reference"] !== "string") return refusal("mpp/receipt-malformed");
  if (typeof canonicalJson(written) !== "string") return refusal("mpp/receipt-malformed");
  return written;
}

// ── Problem types.

const MALFORMED = ["mpp/credential-malformed", "mpp/request-malformed", "mpp/opaque-malformed", "eip155/address-checksum"];
const INVALID_CHALLENGE = ["mpp/id-not-ours"];
/**
 * The codes of a call that cannot read the payment: a reader that is not for the network the challenge or reference
 * names, or a ref `recover` cannot read, and `bound` or `reference` on a push credential before `fetchPresented` has
 * read it.
 */
const CANNOT_READ = [
  "tempo/wrong-reader",
  "tempo/read-first",
  "svm/wrong-reader",
  "xrpl/wrong-reader",
  "hedera/wrong-reader",
  "svm/read-first",
  "xrpl/read-first",
  "hedera/read-first",
];

/**
 * The Payment scheme's problem type and HTTP status for a refusal code this package returns, from the scheme's Status
 * Codes and Error Codes tables, under `https://paymentauth.org/problems/`:
 * - 402 `malformed-credential`: `mpp/credential-malformed`, `mpp/request-malformed`, `mpp/opaque-malformed` and
 *   `eip155/address-checksum`;
 * - 402 `invalid-challenge`: `mpp/id-not-ours`;
 * - 500 `internal-payment-error`: a read to repeat, a code `readToRepeat` answers true for, so the seller asks again
 *   later: a reader that failed or answered out of its form (`<rail>/unreadable`), no landed transaction yet
 *   (`<rail>/not-found`), or a transaction not final yet, such as a revert above the reader's `finalized` mark
 *   (`tempo/not-final`) or one not in a validated ledger (`xrpl/not-validated`);
 * - 500 `internal-payment-error`: a call that cannot read the payment, which gives the same code until the seller
 *   changes the call: a reader that is not for the network the challenge or reference names, or a ref `recover`
 *   cannot read (`tempo/wrong-reader`, `svm/wrong-reader`, `xrpl/wrong-reader` and `hedera/wrong-reader`), and `bound`
 *   or `reference` on a push credential before `fetchPresented` has read it (`svm/read-first`, `xrpl/read-first`,
 *   `hedera/read-first` and `tempo/read-first`);
 * - 402 `verification-failed`: every other code this package returns;
 * - 500 `internal-payment-error`: a code this package does not return. The caller answers its own codes itself.
 *
 * The seller answers a 402 with a fresh challenge and a 500 with no challenge: a challenge goes out only with a 402.
 * Neither carries `Payment-Receipt`.
 */
export function problem(code: string): { status: 402 | 500; type: string } {
  if (!REFUSAL_CODES.has(code) || readToRepeat(code) || CANNOT_READ.includes(code)) {
    return { status: 500, type: `${PROBLEM_BASE}internal-payment-error` };
  }
  if (MALFORMED.includes(code)) return { status: 402, type: `${PROBLEM_BASE}malformed-credential` };
  if (INVALID_CHALLENGE.includes(code)) return { status: 402, type: `${PROBLEM_BASE}invalid-challenge` };
  return { status: 402, type: `${PROBLEM_BASE}verification-failed` };
}

// ── Helpers the pairings share.

const PKH_SOURCE = /^did:pkh:eip155:[1-9][0-9]{0,15}:(0x[0-9a-fA-F]{40})$/;

/** The account a `did:pkh:eip155:<chain>:<account>` source names, as written. */
function pkhAccount(source: unknown): string | undefined {
  return typeof source === "string" ? PKH_SOURCE.exec(source)?.[1] : undefined;
}

/**
 * The address of a `did:pkh:eip155:<chain>:<address>` source, lowercase, or undefined, an address whose letters mix
 * cases and are not its EIP-55 checksum among them (`isAddress`).
 */
export function didPkhAddress(source: unknown): Hex | undefined {
  const account = pkhAccount(source);
  return isAddress(account) ? (account.toLowerCase() as Hex) : undefined;
}

/** The refusal of a `did:pkh:eip155` source whose account's checksum fails, `eip155/address-checksum`; else undefined. */
export function sourceChecksum(source: unknown): Refusal | undefined {
  return checksumRefusal(pkhAccount(source));
}

/**
 * The payer's address a credential's `source` names (`didPkhAddress`). A `did:pkh:eip155` DID that names no address is
 * a malformed credential, `mpp/credential-malformed`, or `eip155/address-checksum` where the account's checksum fails,
 * and never a missing source, which any other `source` is: `mpp/source-required`.
 */
export function sourceAddress(source: unknown): Hex | Refusal {
  const named = didPkhAddress(source);
  if (named !== undefined) return named;
  if (typeof source !== "string" || !source.startsWith("did:pkh:eip155:")) return refusal("mpp/source-required");
  return sourceChecksum(source) ?? refusal("mpp/credential-malformed");
}

/** `0x` and an even number of hex digits, from `min` to `max` bytes. */
export function isHexBytes(s: unknown, min: number, max: number): s is Hex {
  if (typeof s !== "string" || s.length % 2 !== 0 || s.length > 2 + 2 * max || !/^0x[0-9a-fA-F]*$/.test(s)) return false;
  return (s.length - 2) / 2 >= min;
}

export function isObject(v: unknown): v is { [k: string]: unknown } {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function deepFreeze<T>(v: T): T {
  if (typeof v === "object" && v !== null) {
    for (const x of Object.values(v)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
}

/** RFC 3339 date-time to unix seconds, the fraction dropped. Seconds 60 and out-of-range fields are refused. */
export function unixOf(s: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/.exec(s);
  if (m === null) return undefined;
  const [y, mo, d, hh, mm, ss] = [1, 2, 3, 4, 5, 6].map((k) => Number(m[k]));
  if (mo! < 1 || mo! > 12 || hh! > 23 || mm! > 59 || ss! > 59) return undefined;
  const leap = (y! % 4 === 0 && y! % 100 !== 0) || y! % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo! - 1]!;
  if (d! < 1 || d! > days) return undefined;
  let offset = 0;
  if (m[7] === undefined) {
    const oh = Number(m[9]);
    const om = Number(m[10]);
    if (oh > 23 || om > 59) return undefined;
    offset = (m[8] === "-" ? -1 : 1) * (oh * 3600 + om * 60);
  }
  return civilDays(y!, mo!, d!) * 86400 + hh! * 3600 + mm! * 60 + ss! - offset;
}

/** Days from 1970-01-01 to the given civil date (proleptic Gregorian). */
function civilDays(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/**
 * A challenge as a credential may echo it (`MppEchoedChallenge`): `isChallengeShape`'s members, with `opaque` a string
 * or an object that `opaqueMembers` reads, each member a string, at most 8 KiB as RFC 8785 text.
 */
export function isEchoedShape(c: unknown): c is MppEchoedChallenge {
  if (!isObject(c)) return false;
  const opaque = c["opaque"];
  if (opaque === undefined || typeof opaque === "string") return isChallengeShape(c);
  return opaqueMembers(opaque) !== undefined && isChallengeShape({ ...c, opaque: undefined });
}

/**
 * An echoed challenge in the form a challenge carries on the wire: an `opaque` that is the object of its members is
 * written as base64url of its RFC 8785 form, as `mppx` 0.22.10's `Credential.deserialize` normalizes it, and any other
 * challenge comes back as it is. Every check of a credential's echoed challenge reads it in this form.
 */
export function asWire<C extends MppEchoedChallenge>(c: C): Omit<C, "opaque"> & MppChallenge {
  const members = isObject(c) && isObject(c.opaque) ? opaqueMembers(c.opaque) : undefined;
  const text = members === undefined ? undefined : canonicalJson(members);
  if (typeof text !== "string") return c as Omit<C, "opaque"> & MppChallenge;
  return { ...c, opaque: toBase64Url(new TextEncoder().encode(text)) };
}

/**
 * Whether a credential's echoed challenge is `option`, the challenge a pairing's `reference` is given as the one the
 * payment answers. Read in wire form (`asWire`), the echoed challenge has `option`'s `id` and each member MPP binds the
 * id to (`realm`, `method`, `intent`, `request`, `expires`, `digest`, `header` and `opaque`), one absent from either
 * being absent from both, with `request` and `opaque` compared by their decoded members, as `issuedDigest` decodes
 * them, so that the form an `opaque` is echoed in and the order of a request's members do not count. `description`,
 * which MPP binds to nothing, is not compared. An `option` that is not a challenge is `mpp/challenge-malformed`, as
 * `mppPayee` and `issuedDigest` refuse it; an echoed challenge that is not `option`, or that is no echoed challenge, or
 * whose `request` or `opaque` does not decode, is `mpp/challenge-not-option`.
 */
export function echoesOption(echoed: unknown, option: unknown): true | Refusal {
  if (!isChallengeShape(option)) return refusal("mpp/challenge-malformed");
  if (!isEchoedShape(echoed)) return refusal("mpp/challenge-not-option");
  const wire = asWire(echoed);
  if (wire.id !== option.id) return refusal("mpp/challenge-not-option");
  for (const k of BOUND) {
    const same =
      k === "request"
        ? sameDecoded(decodeObject(wire.request), decodeObject(option.request))
        : k === "opaque"
          ? wire.opaque === undefined
            ? option.opaque === undefined
            : option.opaque !== undefined && sameDecoded(decodeStringMap(wire.opaque), decodeStringMap(option.opaque))
          : wire[k] === option[k];
    if (!same) return refusal("mpp/challenge-not-option");
  }
  return true;
}

/** True where `a` and `b` both decoded and have one RFC 8785 form. */
function sameDecoded(a: { [k: string]: Json } | undefined, b: { [k: string]: Json } | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const x = canonicalJson(a);
  return typeof x === "string" && x === canonicalJson(b);
}

/** A challenge's shape: string `realm`, `method`, `intent` and `request`, and each other known member a string when present. */
export function isChallengeShape(c: unknown): c is MppChallenge {
  if (!isObject(c)) return false;
  for (const k of ["realm", "method", "intent", "request"]) if (typeof c[k] !== "string") return false;
  for (const k of ["id", "expires", "digest", "description", "header", "opaque"]) {
    if (c[k] !== undefined && typeof c[k] !== "string") return false;
  }
  return true;
}

/**
 * True when the challenge's `realm` is a well-formed string: the attribution memo, the challenge hash and `usdc`'s
 * derivations hash its UTF-8, which a string holding a lone surrogate does not have.
 */
function hasHashableRealm(c: { realm: string }): boolean {
  return c.realm.isWellFormed();
}

/** True when `a` and `b` agree on every bound member, comparing `opaque` by its seller map. */
export function sameBound(a: MppChallenge, b: MppChallenge): boolean {
  for (const k of BOUND) {
    if (k === "opaque") continue;
    if (a[k] !== b[k]) return false;
  }
  if (a.opaque === undefined && b.opaque === undefined) return true;
  const x = a.opaque === undefined ? {} : decodeStringMap(a.opaque);
  const y = b.opaque === undefined ? {} : decodeStringMap(b.opaque);
  if (x === undefined || y === undefined) return false;
  return canonicalJson(sellerMap(x)) === canonicalJson(sellerMap(y));
}

function sellerMap(m: { [k: string]: string }): { [k: string]: string } {
  return Object.fromEntries(Object.entries(m).filter(([k]) => !(LCP_KEYS as readonly string[]).includes(k)));
}

/** `o` without the member at `path`; a `metadata` object that removal leaves empty is removed too. */
function without(o: { [k: string]: Json }, path: readonly string[]): { [k: string]: Json } {
  const [head, ...rest] = path;
  if (head === undefined || !Object.hasOwn(o, head)) return o;
  if (rest.length === 0) return Object.fromEntries(Object.entries(o).filter(([k]) => k !== head));
  const inner = o[head];
  if (!isObject(inner)) return o;
  const reduced = without(inner as { [k: string]: Json }, rest);
  if (head === "metadata" && Object.keys(reduced).length === 0 && Object.keys(inner).length > 0) {
    return Object.fromEntries(Object.entries(o).filter(([k]) => k !== head));
  }
  return { ...o, [head]: reduced };
}

/**
 * True when `v` is a JSON-like value (bigints allowed) of at most `max` bytes as JSON with at most 16 arrays and objects
 * nested, the outermost counting 1, whatever the innermost holds: the depth `decodeObject` admits.
 */
function jsonWithin(v: unknown, max: number): boolean {
  let budget = max;
  // `d` is the number of arrays and objects around `x`.
  const walk = (x: unknown, d: number): boolean => {
    if (typeof x === "string") budget -= x.length + 2;
    else if (typeof x === "number" || typeof x === "bigint" || typeof x === "boolean" || x === null) budget -= 8;
    else if (typeof x === "object" && d + 1 > MAX_CHALLENGE_DEPTH) return false;
    else if (Array.isArray(x)) {
      budget -= 2;
      for (const y of x) if (!walk(y, d + 1)) return false;
    } else if (typeof x === "object") {
      budget -= 2;
      for (const [k, y] of Object.entries(x as object)) {
        budget -= k.length + 3;
        if (!walk(y, d + 1)) return false;
      }
    } else if (x !== undefined) return false;
    return budget >= 0;
  };
  return walk(v, 0);
}

/** An id's position: an integer from 0 to 31. */
function isPosition(p: unknown): p is number {
  return Number.isSafeInteger(p) && (p as number) >= 0 && (p as number) < MAX_CHALLENGES;
}

function isLink(s: unknown): s is string {
  return typeof s === "string" && s.length <= MAX_LINK_LENGTH && isHttpsLink(s);
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
}

function isDecimal(v: unknown): v is string {
  return typeof v === "string" && DECIMAL.test(v) && BigInt(v) < 1n << 256n;
}
