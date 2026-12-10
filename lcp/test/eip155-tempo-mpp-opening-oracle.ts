// The oracle of the `stock` members of vectors/mpp-session-tempo.json and vectors/mpp-subscription-tempo.json: stock
// `mppx` 0.22.10's Tempo session and subscription clients (mppx/client `tempo.session`, `tempo.subscription`), on viem
// 2.58.10, paying challenges placed as the profile `mpp/session/evm-tempo` places them, signing with the published
// Anvil development key #0. Nothing reaches a network: the session client's viem client answers the JSON-RPC calls the
// client makes (chain id, the latest block, the priority fee, the gas estimate) with fixed values and refuses
// `eth_fillTransaction`, so viem fills the transaction from those calls, its fallback path: Tempo's node serves
// `eth_fillTransaction` (tempoxyz/tempo `tempo/v1.19.3` crates/node/tests/it/tempo_transaction/helpers.rs:1220-1225), and
// against it viem takes the node's fill, which may set the gas, the fees and the fee token otherwise; lcp's reads compare
// none of them with anything, reading what the sender signed as signed. The subscription client makes no call, and its
// transport answers none. The clock and every random byte are fixed while a
// client runs, so its output is reproducible.
//
// The stock session client opens a channel with a random salt: `resolveOpenSalt` draws 32 bytes (`Hex.random(32)`,
// mppx 0.22.10 src/tempo/session/client/ChannelOps.ts:135-137) for an account that is not a configurable account, and
// `createOpenPayload` takes no salt from the challenge (:372-397). The profile's client opens the channel whose salt is
// H. So the oracle serves the client's first random draw, which must be those 32 bytes, with H's bytes, and every other
// byte it draws as 0x11: the opening's random `validAfter` (8 bytes, `randomValidAfter`, :85-90) and viem's random
// expiring `nonce` (6 bytes). The draws are held to exactly those three, so a stock client that draws otherwise fails
// the oracle rather than signing another salt.
import { Credential } from "mppx";
import { tempo } from "mppx/client";
import { createClient, custom, fromRlp, keccak256, recoverAddress, sha256, toEventSelector, toRlp, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { tempoModerato } from "viem/chains";
import { Transaction } from "viem/tempo";
import { DEV_KEY, H, NOW } from "./eip155-tempo-mpp-split-oracle.js";

/** A challenge as lcp places it: its members as the `WWW-Authenticate` header carries them. */
export interface WireChallenge {
  readonly id: string;
  readonly realm: string;
  readonly method: string;
  readonly intent: string;
  readonly request: string;
  readonly expires?: string;
  readonly opaque?: string;
}

/**
 * The challenges' payee. It is an EIP-55 address: the stock clients refuse a mixed-case address whose checksum fails,
 * such as the hand-built rows' `fixed.recipient`, and sign nothing for it.
 */
const RECIPIENT = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
/** pathUSD, Tempo's TIP-20 at its fixed address. */
const CURRENCY = "0x20c0000000000000000000000000000000000000";
/** The TIP-20 channel reserve, the v2 escrow, as the challenge names it. */
const ESCROW = "0x4D50500000000000000000000000000000000000";
/** The account keychain precompile. */
const KEYCHAIN = "0xaaaaaaaa00000000000000000000000000000000";
/** Anvil's development key #1's address, the seller's access key the subscription challenge names. */
const ACCESS_KEY = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const LINK = "https://seller.example/atr";
/** The challenges' `expires`, five minutes after `NOW`. */
const EXPIRES = "2026-09-21T14:18:20Z";
const DEPOSIT = "10000000";
const CHAIN_ID = 42431;
const PAYER = privateKeyToAccount(DEV_KEY).address;
const CHANNEL_OPENED_V2 = toEventSelector("ChannelOpened(bytes32,address,address,address,address,address,bytes32,bytes32,uint96)");
const KEY_AUTHORIZATION_WITNESS = toEventSelector("KeyAuthorizationWitness(address,bytes32)");
const TRANSFER = toEventSelector("Transfer(address,address,uint256)");

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
const decode = (b64url: string): unknown => JSON.parse(Buffer.from(b64url, "base64url").toString("utf8"));
const jcs = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(jcs).join(",")}]`
    : typeof v === "object" && v !== null
      ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${jcs((v as Record<string, unknown>)[k])}`).join(",")}}`
      : JSON.stringify(v);

/**
 * The offer as the profile places it, built here from `mpp/charge` rules 1 and 2 and `mpp/session/evm-tempo` rule 1,
 * not by lcp: `opaque` the RFC 8785 map of `legalContext` and `legalContextUrl`, and the id the base64url of H's 32
 * bytes, followed by `.0`, the position, on a session, and alone on a subscription. The request is unchanged.
 */
function placedByProfile(o: WireChallenge): WireChallenge {
  const id = Buffer.from(H.slice(2), "hex").toString("base64url");
  return {
    ...o,
    id: o.intent === "subscription" ? id : `${id}.0`,
    opaque: Buffer.from(jcs({ legalContext: `lcp:sha256:${H}`, legalContextUrl: LINK })).toString("base64url"),
  };
}

/**
 * Runs `f` with `Date.now()` at `NOW`, the first random draw `first` where given, and every other random byte 0x11;
 * returns its result and the length of each draw.
 */
async function fixed<T>(first: Hex | undefined, f: () => Promise<T>): Promise<{ value: T; draws: number[] }> {
  const now = Date.now;
  const random = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  const draws: number[] = [];
  Date.now = () => NOW * 1000;
  globalThis.crypto.getRandomValues = (<A extends ArrayBufferView | null>(a: A): A => {
    if (a !== null) {
      const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      const served = first !== undefined && draws.length === 0 ? Buffer.from(first.slice(2), "hex") : undefined;
      draws.push(a.byteLength);
      if (served !== undefined && served.length === bytes.length) bytes.set(served);
      else bytes.fill(0x11);
    }
    return a;
  }) as typeof globalThis.crypto.getRandomValues;
  try {
    return { value: await f(), draws };
  } finally {
    Date.now = now;
    globalThis.crypto.getRandomValues = random;
  }
}

/** The JSON-RPC methods the session client calls, each answered with a fixed value; any other is an error. */
function sessionTransport(calls: string[]) {
  const request = async ({ method }: { method: string; params?: unknown }): Promise<unknown> => {
    calls.push(method);
    switch (method) {
      case "eth_chainId":
        return `0x${CHAIN_ID.toString(16)}`;
      case "eth_getBlockByNumber":
        return { number: "0x10", baseFeePerGas: "0x4a817c800", timestamp: `0x${NOW.toString(16)}`, transactions: [] };
      case "eth_maxPriorityFeePerGas":
        return "0x0";
      case "eth_estimateGas":
        return "0x30000";
      // The JSON-RPC error for a method not served (-32601), which viem reads as the method unsupported and fills the
      // transaction from the calls above, signing it for a fee payer to co-sign where it is sponsored. Tempo's node serves
      // the method; this is viem's fallback path.
      case "eth_fillTransaction":
        throw Object.assign(new Error("the method eth_fillTransaction does not exist"), { code: -32601 });
      default:
        throw new Error(`the oracle's transport answers no ${method}`);
    }
  };
  return createClient({ chain: tempoModerato, transport: custom({ request }) });
}

/** The members viem 2.58.10's Tempo reader (`Transaction.deserialize`) gives of a signed transaction. */
function viemRead(wire: Hex): Record<string, unknown> {
  const t = Transaction.deserialize(wire as never) as unknown as {
    chainId: number;
    nonceKey: bigint;
    nonce: number;
    validBefore?: number;
    validAfter?: number;
    feeToken?: string;
    feePayerSignature?: unknown;
    calls: { to: string; data: string }[];
  };
  return {
    type: wire.slice(0, 4),
    chainId: t.chainId,
    nonceKey: String(t.nonceKey),
    nonce: String(t.nonce),
    validBefore: t.validBefore === undefined ? null : String(t.validBefore),
    validAfter: t.validAfter === undefined ? null : String(t.validAfter),
    feeToken: t.feeToken ?? null,
    calls: t.calls.map((c) => ({ to: c.to, data: c.data })),
  };
}

/**
 * What the stock session client gave for `placed`: its `Authorization` header value, the RPC methods it called and its
 * random draws. Its first draw, the opening's salt, is served as `salt`: H, the salt an H session's opening carries,
 * unless another is given.
 */
export async function sessionPays(placed: WireChallenge, salt: Hex = H): Promise<{ authorization: string; rpc: string[]; draws: number[] }> {
  const calls: string[] = [];
  const client = sessionTransport(calls);
  const method = tempo.session({ account: privateKeyToAccount(DEV_KEY), getClient: () => client } as never);
  const { value: header, draws } = await fixed(salt, () =>
    (method as unknown as { createCredential(p: unknown): Promise<string> }).createCredential({
      challenge: { ...placed, request: decode(placed.request) },
      context: { depositRaw: DEPOSIT },
    }),
  );
  if (draws.join() !== "32,8,6") throw new Error(`the stock session client drew ${draws.join()} bytes, not 32 (the salt), 8 and 6`);
  // The credential parses as mppx's own reader takes it.
  Credential.deserialize(String(header));
  return { authorization: String(header), rpc: [...new Set(calls)].sort(), draws };
}

/** What the stock subscription client gave for `placed`: its `Authorization` header value. It makes no call and draws nothing. */
async function subscriptionPays(placed: WireChallenge): Promise<{ authorization: string }> {
  const calls: string[] = [];
  const request = async ({ method }: { method: string }): Promise<unknown> => {
    calls.push(method);
    throw new Error(`the oracle's transport answers no ${method}`);
  };
  const client = createClient({ chain: tempoModerato, transport: custom({ request }) });
  const method = tempo.subscription({ account: privateKeyToAccount(DEV_KEY), getClient: () => client } as never);
  const { value: header, draws } = await fixed(undefined, () =>
    (method as unknown as { createCredential(p: unknown): Promise<string> }).createCredential({
      challenge: { ...placed, request: decode(placed.request) },
      context: {},
    }),
  );
  if (calls.length > 0 || draws.length > 0) throw new Error(`the stock subscription client called ${calls.join()} and drew ${draws.join()}`);
  Credential.deserialize(String(header));
  return { authorization: String(header) };
}

const credentialOf = (authorization: string) =>
  decode(authorization.replace(/^Payment /, "")) as { challenge: unknown; payload: Record<string, unknown>; source?: string };

/** A v2 session offer, before H: the seller's challenge for a request of 100 base units, sponsored where `feePayer`. */
function sessionOffer(feePayer: boolean): WireChallenge {
  return {
    realm: "api.seller.example",
    method: "tempo",
    intent: "session",
    expires: EXPIRES,
    request: b64({
      amount: "100",
      currency: CURRENCY,
      methodDetails: { chainId: CHAIN_ID, escrowContract: ESCROW, ...(feePayer ? { feePayer: true } : {}), sessionProtocol: "v2" },
      recipient: RECIPIENT,
    }),
  } as WireChallenge;
}

/** The `stock` member of vectors/mpp-session-tempo.json, as the oracle writes it. */
export async function sessionStock(): Promise<Record<string, unknown>> {
  const forms: Record<string, unknown> = {};
  for (const [name, feePayer] of [
    ["payerPays", false],
    ["sponsored", true],
  ] as const) {
    const offer = sessionOffer(feePayer);
    const placed = placedByProfile(offer);
    const paid = await sessionPays(placed);
    const payload = credentialOf(paid.authorization).payload as {
      channelId: Hex;
      transaction: Hex;
      descriptor: Record<string, Hex>;
    };
    const read = viemRead(payload.transaction);
    forms[name] = {
      offer,
      placed,
      context: { depositRaw: DEPOSIT },
      rpc: paid.rpc,
      authorization: paid.authorization,
      viem: read,
      expect: {
        bound: H,
        reference: {
          network: `eip155:${CHAIN_ID}`,
          payee: RECIPIENT,
          payer: PAYER.toLowerCase(),
          search: { address: ESCROW, topics: [CHANNEL_OPENED_V2, payload.channelId] },
          opened: { address: ESCROW, version: "v2", channel: payload.channelId, h: H, chainId: CHAIN_ID },
          signed: payload.descriptor["expiringNonceHash"],
          nonce: { key: read["nonceKey"], value: read["nonce"] },
          settleBy: read["validBefore"],
          validBefore: read["validBefore"],
        },
      },
    };
  }
  return {
    about:
      "Constructed, never on chain: the v2 openings stock mppx 0.22.10's Tempo session client signs, its random salt " +
      "served as H. The stock client never opens a channel whose salt is H: it draws the salt at random and takes none " +
      "from the challenge, so lcp reads none of its own openings as an H session; an H session's opening carries H as " +
      "its salt, as the profile's client (`build`) signs it. Oracle: stock mppx 0.22.10's Tempo session client (mppx/client tempo.session, " +
      "automatic open, context {depositRaw}) on viem 2.58.10, paying each placed challenge with the published Anvil " +
      "development key #0 (fixed.payerKey) at the fixed clock fixed.now, through a transport that answers the calls `rpc` " +
      "names and refuses eth_fillTransaction (-32601), so viem fills the transaction from them, its fallback path: Tempo's " +
      "node serves eth_fillTransaction (tempoxyz/tempo tempo/v1.19.3 crates/node/tests/it/tempo_transaction/helpers.rs:1220-1225), " +
      "and against it viem takes the node's fill, which may set the gas, the fees and the fee token otherwise, none of which " +
      "lcp's read compares with anything " +
      "(test/eip155-tempo-mpp-opening-oracle.ts, which writes this member whole). The stock client draws its open salt at " +
      "random (mppx 0.22.10 src/tempo/session/client/ChannelOps.ts:135-137, resolveOpenSalt: 32 random bytes for an account " +
      "that is not a configurable account) and takes none from the challenge, so the oracle serves the client's first random " +
      "draw, those 32 bytes, as H's bytes, and every other byte drawn as 0x11: the opening's random validAfter (8 bytes, " +
      "randomValidAfter) and viem's random expiring nonce (6 bytes, 0x111111111111); the oracle refuses any other sequence " +
      "of draws. The signed transaction is the current form: an expiring nonce with viem's random 48-bit nonce, mppx's " +
      "random past validAfter, and validBefore 270 seconds after the clock, viem's default; payerPays signs pathUSD as the " +
      "fee token in a 0x76 transaction, and sponsored, its challenge naming feePayer true, is the 0x78 envelope for the fee " +
      "payer with no fee token and the sender in the fee payer's slot. The payee is an EIP-55 address, since the stock " +
      "client signs nothing for fixed.recipient, whose mixed case fails its checksum. `authorization` is the Authorization " +
      "header value the client returned, its credential the base64url JSON after \"Payment \", whose payload carries mppx's " +
      "own channelId and descriptor; `viem` is viem 2.58.10's Tempo reader of the signed transaction. `placed` is the " +
      "profile's rule 1 applied by that module, not by lcp. `expect` is bound's H and reference's keys, built from mppx's " +
      "channelId and descriptor, viem's reading and the ChannelOpened topic viem computes from constants.CHANNEL_OPENED_V2; " +
      "the payee and the escrow as the challenge spells them, the payer in lower case.",
    fixed: { H, now: NOW, link: LINK, payer: PAYER, recipient: RECIPIENT, escrow: ESCROW, deposit: DEPOSIT },
    ...forms,
  };
}

/** The `stock` member of vectors/mpp-subscription-tempo.json, as the oracle writes it. */
export async function subscriptionStock(): Promise<Record<string, unknown>> {
  const offer = {
    realm: "api.seller.example",
    method: "tempo",
    intent: "subscription",
    expires: EXPIRES,
    request: b64({
      amount: "10000000",
      currency: CURRENCY,
      methodDetails: { accessKey: { accessKeyAddress: ACCESS_KEY, keyType: "secp256k1" }, chainId: CHAIN_ID },
      periodCount: "30",
      periodUnit: "day",
      recipient: RECIPIENT,
      subscriptionExpires: "2026-12-20T00:00:00Z",
    }),
  } as WireChallenge;
  const placed = placedByProfile(offer);
  const paid = await subscriptionPays(placed);
  const credential = credentialOf(paid.authorization);
  const signed = credential.payload["signature"] as Hex;
  // The key authorization as RLP: [[chainId, keyType, keyId, expiry, limits, allowedCalls, witness], signature].
  const [auth, signature] = fromRlp(signed) as [Hex[], Hex];
  const digest = keccak256(toRlp(auth as never));
  const signer = await recoverAddress({ hash: digest, signature });
  if (signer !== PAYER) throw new Error(`the key authorization recovers to ${signer}, not the payer`);
  const item = (h: Hex | Hex[] | undefined): string => (typeof h === "string" ? BigInt(h === "0x" ? 0 : h).toString() : "");
  const to = sha256(RECIPIENT as Hex);
  return {
    about:
      "The stock client's key authorization. Oracle: stock mppx 0.22.10's Tempo subscription client (mppx/client " +
      "tempo.subscription) on viem 2.58.10, paying the placed challenge with the published Anvil development key #0 " +
      "(fixed.payerKey) at the fixed clock fixed.now; it signs the key authorization locally (mppx 0.22.10 " +
      "src/tempo/subscription/KeyAuthorization.ts, signSubscriptionKeyAuthorization), makes no JSON-RPC call and draws no " +
      "random byte, and the oracle refuses any (test/eip155-tempo-mpp-opening-oracle.ts, which writes this member whole). " +
      "Its witness is the challenge id's 32 bytes, H, as the profile places the id. The payee is an EIP-55 address, since the " +
      "stock client signs nothing for fixed.recipient, whose mixed case fails its checksum. `authorization` is the " +
      "Authorization header value the client returned, its credential the base64url JSON after \"Payment \". `keyAuthorization` " +
      "is its signature decoded with viem's RLP reader: its items, `digest` keccak-256 over the RLP of the unsigned items, " +
      "which the signature recovers to fixed.payer, and `signed` keccak-256 over the signed bytes whole. `expect` is bound's H " +
      "and reference's keys, built from those, the topics viem computes from the event signatures, and the transfer digest " +
      "SHA-256 over the recipient's 20 bytes; the payee as the challenge spells it, the payer in lower case.",
    fixed: { H, now: NOW, link: LINK, payer: PAYER, recipient: RECIPIENT, accessKey: ACCESS_KEY },
    offer,
    placed,
    authorization: paid.authorization,
    keyAuthorization: {
      chainId: item(auth[0]),
      keyType: item(auth[1]),
      keyId: auth[2],
      expiry: item(auth[3]),
      witness: auth[6],
      items: auth.length,
      digest,
      signed: keccak256(signed),
    },
    expect: {
      bound: H,
      reference: {
        network: `eip155:${CHAIN_ID}`,
        payee: RECIPIENT,
        payer: PAYER.toLowerCase(),
        bindingLog: { address: KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS, index: 2, value: H },
        transferLog: { address: CURRENCY, topic0: TRANSFER, identity: "to", digest: to },
        search: { address: KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS, null, H] },
        accessKey: { keyId: auth[2], token: CURRENCY, to, expiry: item(auth[3]) },
        signed: keccak256(signed),
      },
    },
  };
}

/**
 * `text`, a vector file whose last member is `member`, written as the oracle writes it: one-space JSON at the file's
 * depth. Where the file has no such member it is appended as the last; every byte before it is kept.
 */
export function withMember(text: string, member: string, value: unknown): string {
  const block = `${JSON.stringify(value, null, 1).split("\n").join("\n ")}`;
  const at = text.indexOf(`,\n "${member}": `);
  const head = at === -1 ? text.slice(0, text.lastIndexOf("\n}")) : text.slice(0, at);
  return `${head},\n "${member}": ${block}\n}\n`;
}
