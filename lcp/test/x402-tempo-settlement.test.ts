// x402/exact/eip155/tempo-settlement against x402-exact-eip155-tempo-settlement.json, whose oracles are mppx 0.22.10's
// own nonce function and x402 `exact` client, viem, and two transactions as public nodes answer them: one payment
// through Tempo's facilitator on Base mainnet, and its payout on Tempo mainnet. Every expected value is the file's; mppx's
// outputs are made again here, so the file is held to mppx as well as lcp to the file.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hashTypedData, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ReaderError, type EvmLog, type EvmReader, type Hex } from "../src/evm.js";
import { isRefusal, pairingOf, type AtrHash } from "../src/index.js";
import {
  exactEip3009,
  exactErc7710,
  exactPermit2,
  exactTempoSettlement,
  pairingOfPayment,
  tempoSettlementNonce,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
  type TempoPayout,
  type TempoPayoutQuery,
  type TempoSettlementPayment,
  type TempoSettlementRef,
} from "../src/x402.js";
import type { EvmStatus } from "../src/evm.js";
import { readerOf, topicOf, wordOf, type Chain } from "./evm-chain.js";
import { rowsOf } from "./rows.js";
import { UNSERVED_EVM } from "./unserved.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-eip155-tempo-settlement.json", import.meta.url), "utf8"));
const F = V.fixed;
const H: AtrHash = F.H;
const O: PaymentRequirements = F.O;
const ID = "x402/exact/eip155/tempo-settlement";
const account = privateKeyToAccount(F.payerKey);

// mppx exports no path to these two modules, so each is loaded by its file in lcp's installed copy.
const dist = dirname(createRequire(import.meta.url).resolve("mppx"));
const load = (file: string): Promise<unknown> => import(pathToFileURL(join(dist, "x402", file)).href);
const mppxNonce = (await load("internal/TempoSettlement.js")) as { nonce(p: { chainId: number; recipient: string; salt: string }): string };
const mppxClient = (await load("client/Exact.js")) as { createCredential(p: unknown): Promise<string> };

const docOf = (o: PaymentRequirements): PaymentRequired => ({ x402Version: 2, resource: F.resource, accepts: [o], extensions: F.extensions });
const bareOf = (o: PaymentRequirements): PaymentRequired => ({ x402Version: 2, resource: F.resource, accepts: [o] });

/** The value at a JSON Pointer (RFC 6901) into the file. */
const at = (pointer: string): unknown =>
  pointer
    .split("/")
    .slice(1)
    .reduce((o, k) => (o as Record<string, unknown>)[k], V as unknown);

/** A copy of `v` with each dotted path set to its value, or removed where the value is null. */
function withSet<T>(v: T, set: Record<string, unknown>): T {
  const copy = structuredClone(v) as Record<string, unknown>;
  for (const [path, value] of Object.entries(set)) {
    const keys = path.split(".");
    let o = copy;
    for (const k of keys.slice(0, -1)) o = o[k] as Record<string, unknown>;
    if (value === null) delete o[keys[keys.length - 1]!];
    else o[keys[keys.length - 1]!] = value;
  }
  return copy as T;
}

/** A refusal's code, or the value. */
const codeOf = (v: unknown): unknown => (isRefusal(v) ? v.code : v);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("nonce: what nonce-v1 makes of the chain, the seller's address and the salt", () => {
  it.each(rowsOf<{ case: string; network: string; tempoSettlement: Hex; salt: AtrHash; expect: string }>(V.nonce, "nonce", { exact: 5 }).map((r) => [r.case, r] as const))(
    "%s",
    (_, row) => {
      expect(mppxNonce.nonce({ chainId: Number(row.network.slice("eip155:".length)), recipient: row.tempoSettlement, salt: row.salt })).toBe(row.expect);
      expect(tempoSettlementNonce(row.network, row.tempoSettlement, row.salt)).toBe(row.expect);
    },
  );

  it("no two of them are one nonce", () => {
    expect(new Set(V.nonce.map((r: { expect: string }) => r.expect)).size).toBe(V.nonce.length);
  });

  it("a network, an address or a salt that is not one is refused", () => {
    expect(codeOf(tempoSettlementNonce("base", F.O.extra.tempoSettlement, H))).toBe("evm/network-malformed");
    expect(codeOf(tempoSettlementNonce("eip155:8453", "0x12", H))).toBe("evm/field-malformed");
    expect(codeOf(tempoSettlementNonce("eip155:8453", F.O.extra.tempoSettlement, "0x12" as AtrHash))).toBe("evm/field-malformed");
  });
});

describe("client: mppx's own x402 exact client, its clock and its random bytes given", () => {
  const rows = rowsOf<{ case: string; random: Hex; digest: Hex; payment?: PaymentPayload; payload?: TempoSettlementPayment["payload"] }>(V.client, "client", { exact: 2 }).map((r) => ({
    ...r,
    payment: r.payment ?? ({ ...V.client[0].payment, payload: r.payload } as PaymentPayload),
  }));

  it.each(rows.map((r) => [r.case, r] as const))("%s: mppx makes the file's payment", async (_, row) => {
    vi.useFakeTimers({ now: F.now * 1000 });
    vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(((a: Uint8Array) => {
      a.set(Uint8Array.from(Buffer.from(row.random.slice(2), "hex")));
      return a;
    }) as never);
    const header = await mppxClient.createCredential({ challenge: { request: { ...O, resource: F.resource, extensions: F.extensions } }, config: { account } });
    expect(JSON.parse(Buffer.from(header, "base64").toString())).toEqual(row.payment);
  });

  it("build, with H, makes the payment mppx's client makes with H for its random bytes: the same digest, signature and payload", async () => {
    const row = rows[0]!;
    const unsigned = await exactTempoSettlement.build({ required: docOf(O), accepted: O, from: F.payer, now: F.now }, H);
    if (isRefusal(unsigned)) throw new Error(unsigned.code);
    const typed = unsigned.typedData as never;
    expect(hashTypedData(typed)).toBe(row.digest);
    const paid = unsigned.complete(await account.signTypedData(typed));
    expect(paid).toEqual(row.payment);
    expect(await exactTempoSettlement.bound(paid as TempoSettlementPayment)).toBe(H);
    expect(await exactTempoSettlement.authorizer(paid)).toBe(F.payer.toLowerCase());
    expect(pairingOfPayment(paid as PaymentPayload)).toBe(ID);
  });

  it.each(rowsOf<{ case: string; set: Record<string, unknown>; expect: string }>(V.build, "build", { exact: 1 }).map((r) => [r.case, r] as const))("build refuses %s", async (_, row) => {
    expect(codeOf(await exactTempoSettlement.build({ required: docOf(O), accepted: O, from: F.payer, now: F.now, ...row.set } as never, H))).toBe(row.expect);
  });
});

describe("filter: which pairing takes an option that names a settlement on Tempo", () => {
  const PAIRINGS = { [ID]: exactTempoSettlement, [exactEip3009.id]: exactEip3009, [exactPermit2.id]: exactPermit2, [exactErc7710.id]: exactErc7710 } as const;
  it.each(rowsOf<{ case: string; option: PaymentRequirements; expect: Record<string, string> }>(V.filter, "filter", { exact: 10 }).map((r) => [r.case, r] as const))(
    "%s",
    async (_, row) => {
      expect(Object.keys(row.expect).sort()).toEqual(Object.keys(PAIRINGS).sort());
      for (const [id, want] of Object.entries(row.expect)) {
        const binding = PAIRINGS[id as keyof typeof PAIRINGS] as unknown as {
          advertise(d: unknown, h: string, l: string, o: unknown): unknown;
          read(d: unknown): unknown;
          build(c: unknown, h: string): Promise<unknown>;
        };
        const placed = binding.advertise(bareOf(row.option), H, F.link, row.option);
        const read = binding.read(docOf(row.option));
        const built = await binding.build({ required: docOf(row.option), accepted: row.option, from: F.payer, now: F.now }, H);
        if (want === "offered") expect([id, ...[placed, read, built].map((x) => isRefusal(x))]).toEqual([id, false, false, false]);
        else expect([id, ...[placed, read, built].map(codeOf)]).toEqual([id, want, "x402/no-payable-option", want]);
      }
      const named = Object.entries(row.expect).find(([, w]) => w === "offered")?.[0];
      expect(pairingOf(row.option)).toBe(named);
    },
  );
});

describe("bound and reference", () => {
  it.each(rowsOf<{ case: string; payment: string; set: Record<string, unknown>; expect: string }>(V.bound, "bound", { exact: 9 }).map((r) => [r.case, r] as const))("%s", async (_, row) => {
    const presented = withSet(at(row.payment), row.set);
    expect(codeOf(await exactTempoSettlement.bound(presented))).toBe(row.expect);
    const ref = await exactTempoSettlement.reference(presented, (presented as PaymentPayload).accepted);
    expect(isRefusal(ref) ? ref.code : ref.h).toBe(row.expect);
  });

  it("reference gives the read keys of the payment, and the option's payee", async () => {
    expect(await exactTempoSettlement.reference(at(V.reference.payment), O)).toEqual(V.reference.expectRef);
  });

  it.each(rowsOf<{ case: string; option: PaymentRequirements; expect: string }>(V.reference.refusals, "reference.refusals", { exact: 2 }).map((r) => [r.case, r] as const))("reference refuses where %s", async (_, row) => {
    expect(codeOf(await exactTempoSettlement.reference(at(V.reference.payment), row.option))).toBe(row.expect);
  });

  // The pairing's payment is no agreement (the profile's rule 9): asked for one, each member refuses it.
  it("refuses the act agreement: build, bound and reference x402/nonce-not-agreement, status unreadable", async () => {
    const payment = at(V.reference.payment);
    expect(codeOf(await exactTempoSettlement.build({ required: docOf(O), accepted: O, from: F.payer, now: F.now }, H, "agreement"))).toBe("x402/nonce-not-agreement");
    expect(codeOf(await exactTempoSettlement.bound(payment, { act: "agreement", h: H }))).toBe("x402/nonce-not-agreement");
    expect(codeOf(await exactTempoSettlement.reference(payment, O, { act: "agreement", h: H }))).toBe("x402/nonce-not-agreement");
    const reader = { network: "eip155:8453", block: () => Promise.reject(new Error("no read is made")) } as never;
    expect(await exactTempoSettlement.status(V.reference.expectRef, reader, { act: "agreement", finality: "finalized" })).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

// ── The live run, through readers that answer what the public nodes answered.

type Recorded = {
  network: `eip155:${string}`;
  heads: Record<"finalized" | "safe" | "latest", { number: string; timestamp: string; hash: Hex }>;
  position?: { number: string; timestamp: string; hash: Hex };
  block?: { number: string; timestamp: string; hash: Hex };
  times?: { number: string; timestamp: string; hash: Hex }[];
  receipt: { transactionHash: Hex; status: 0 | 1; blockNumber: string; blockHash: Hex; transactionIndex: number; logs: EvmLog[] };
  authorizationState?: string;
};

/** A reader of a recorded network, with the calls it answered; a call the recording does not hold rejects. */
function recordedReader(r: Recorded): EvmReader & { readonly asked: string[] } {
  const asked: string[] = [];
  const big = (b: { number: string; timestamp: string; hash: Hex }) => ({ number: BigInt(b.number), timestamp: BigInt(b.timestamp), hash: b.hash });
  const blocks = new Map([r.position, r.block, ...(r.times ?? [])].flatMap((b) => (b === undefined ? [] : [[b.number, big(b)] as const])));
  const is = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  return {
    asked,
    ...UNSERVED_EVM,
    network: r.network,
    receipt: async (tx) => (asked.push(`receipt ${tx}`), is(tx, r.receipt.transactionHash) ? { ...r.receipt, blockNumber: BigInt(r.receipt.blockNumber) } : null),
    blockNumber: async (tag) => BigInt(r.heads[tag].number),
    transaction: async () => Promise.reject(new ReaderError("transport", "the recording holds no body")),
    call: async (to, data, block) => {
      asked.push(`call ${block}`);
      if (r.authorizationState === undefined || !data.startsWith("0xe94a0102")) throw new ReaderError("transport", "no such call");
      return wordOf(BigInt(r.authorizationState));
    },
    logs: async (f) => {
      asked.push(`logs ${f.fromBlock}-${f.toBlock}`);
      const number = BigInt(r.receipt.blockNumber);
      if (number < f.fromBlock || number > f.toBlock) return [];
      return r.receipt.logs.flatMap((l, i) =>
        (f.address === undefined || is(f.address, l.address)) && f.topics.length <= l.topics.length && f.topics.every((t, k) => t === null || is(t, l.topics[k]!))
          ? [{ ...l, transactionHash: r.receipt.transactionHash, blockNumber: number, logIndex: i }]
          : [],
      );
    },
    block: async (n) => {
      asked.push(`block ${n}`);
      if (typeof n !== "bigint") return big(r.heads[n]);
      const b = blocks.get(n.toString());
      if (b === undefined) throw new Error(`the recording holds no block ${n}`);
      return b;
    },
  };
}

const L = V.live;
const inJson = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
const query = { act: "payment", finality: "finalized" } as const;

describe("live: one payment through Tempo's facilitator on Base mainnet, and its payout on Tempo mainnet", () => {
  const read = async (payout: Partial<TempoPayoutQuery> = {}) => {
    const ref = await exactTempoSettlement.reference(L.payment, L.payment.accepted);
    if (isRefusal(ref)) throw new Error(ref.code);
    const base = recordedReader(L.base);
    const tempo = recordedReader(L.tempo);
    const answer = await exactTempoSettlement.status(ref, base, query);
    const asked = { ...L.settled.extensions.tempoSettlement, settlement: L.settled.transaction, reader: tempo, ...payout } as TempoPayoutQuery;
    return { ref, answer, base, tempo, payout: await exactTempoSettlement.payout(ref, answer, base, asked) };
  };

  it("its payment carries the run's H, as the salt of its nonce, which the transaction's AuthorizationUsed carries", async () => {
    expect(await exactTempoSettlement.bound(L.payment)).toBe(L.expectBound);
    expect(L.base.receipt.logs[0].topics[2]).toBe(L.expectRecover);
    expect(tempoSettlementNonce(L.base.network, L.payment.accepted.extra.tempoSettlement, L.expectBound)).toBe(L.expectRecover);
    const recovered = await exactTempoSettlement.recover({ network: L.base.network, tx: L.settled.transaction, option: L.payment.accepted }, recordedReader(L.base));
    expect(recovered).toBe(L.expectRecover);
  });

  it("its option's position at issue is the block Base holds at that number", () => {
    expect(L.payment.accepted.extra.legalContextPosition).toEqual({ number: L.base.position.number, hash: L.base.position.hash });
  });

  it("status settles on the Base transaction, reading nothing on Tempo; payout, a call of its own, finds the Tempo transaction", async () => {
    expect(keccak256(toBytes(L.settled.extensions.tempoSettlement.payoutId))).toBe(L.payoutMemo);
    expect(L.tempo.receipt.logs[L.payout.moved.place].topics[3]).toBe(L.payoutMemo);
    const { answer, payout, tempo } = await read();
    expect(inJson(answer)).toEqual(L.status);
    expect(inJson(payout)).toEqual(L.payout);
    // The search began at Tempo's first block at or after 600 seconds before the payment's time, not at the chain's first.
    const began = BigInt(tempo.asked.find((a) => a.startsWith("logs "))!.slice("logs ".length).split("-")[0]!);
    const times = (n: bigint) => L.tempo.times.find((b: { number: string }) => b.number === n.toString()).timestamp;
    expect(Number(times(began))).toBeGreaterThanOrEqual(Number(L.base.block.timestamp) - 600);
    expect(Number(times(began - 1n))).toBeLessThan(Number(L.base.block.timestamp) - 600);
  });

  it.each([
    ["another payout id", { payoutId: "x402pay_00000000000000000000000000000000" }, { state: "not-found", rangeLeft: false }],
    ["another amount", { amount: "10001" }, { state: "not-found", rangeLeft: false }],
    ["another token", { token: "0x20c0000000000000000000000000000000000000" }, { state: "not-found", rangeLeft: false }],
    ["another sale's settle response, naming another Base transaction", { settlement: `0x${"11".repeat(32)}` }, { state: "mismatch", member: "settlement" }],
    ["a settle response that pays another address", { to: "0x00000000000000000000000000000000000000de" }, { state: "mismatch", member: "to" }],
    ["another Tempo network than the reader's", { network: "eip155:42431" }, { state: "unreadable", reason: "chain-mismatch" }],
    ["a reader whose every call fails", { reader: { network: "eip155:4217", block: () => Promise.reject(new ReaderError("timeout")), logs: () => Promise.reject(new ReaderError("timeout")) } as never }, { state: "unreadable", reason: "transport" }],
    ["a reader whose network throws", { reader: Object.defineProperty({ block: () => 0, logs: () => 0 }, "network", { get: () => { throw new Error("no network"); } }) as never }, { state: "unreadable", reason: "transport" }],
    ["no reader", { reader: undefined as never }, { state: "unreadable", reason: "transport" }],
    ["a payout id that is no string", { payoutId: 7 as never }, { state: "unreadable", reason: "unparseable" }],
  ] as const)("%s: the payout is stated as read, and the payment's answer is the same", async (_, payout, want) => {
    const { answer, payout: got } = await read(payout as Partial<TempoPayoutQuery>);
    expect(inJson(answer)).toEqual(L.status);
    expect(got).toMatchObject(want);
  });

  it("a search position made for another payout is unparseable", async () => {
    const { payout } = await read({ search: { memo: keccak256(toBytes("x402pay_another")), from: 0n } });
    expect(payout).toEqual({ state: "unreadable", reason: "unparseable" });
  });

  it("payout reads beside an answer that names no payment to the payee nothing: the payer's cancellation below the mark", async () => {
    const { ref, base } = await read();
    const cancellation = { state: "pending", reason: "below-mark", rangeLeft: false, transaction: L.settled.transaction, position: BigInt(L.base.block.number), moved: [], foreign: [] } as EvmStatus;
    const tempo = recordedReader(L.tempo);
    const asked = { ...L.settled.extensions.tempoSettlement, settlement: L.settled.transaction, reader: tempo } as TempoPayoutQuery;
    expect(await exactTempoSettlement.payout(ref, cancellation, base, asked)).toEqual({ state: "no-payment" });
    expect(await exactTempoSettlement.payout(ref, { state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] }, base, asked)).toEqual({ state: "no-payment" });
    expect(tempo.asked).toEqual([]);
  });
});

// ── A constructed ledger: which payment is this one, and the payout's search across calls.

const USED = keccak256(toBytes("AuthorizationUsed(address,bytes32)"));
const MEMO_TOPIC = keccak256(toBytes("TransferWithMemo(address,address,uint256,bytes32)"));
const TRANSFER = keccak256(toBytes("Transfer(address,address,uint256)"));
const hashOf = (s: string): Hex => keccak256(toBytes(s));

describe("the payments to one deposit address", () => {
  const base = (nonce: Hex, used: Hex | undefined): Chain => ({
    network: "eip155:8453",
    heads: { finalized: 1_000n, safe: 1_010n, latest: 1_020n },
    time: (b) => BigInt(F.now) + b / 100n,
    txs: [
      {
        hash: hashOf("a payment"),
        block: 900n,
        status: 1,
        logs: [
          { address: O.asset as Hex, topics: [USED, topicOf(F.payer), nonce], data: "0x" },
          { address: O.asset as Hex, topics: [TRANSFER, topicOf(F.payer), topicOf(O.payTo)], data: wordOf(10_000n) },
        ],
      },
    ],
    call: (_to, data) => wordOf(used !== undefined && data.slice(-64) === used.slice(2) ? 1n : 0n),
  });

  it.each(
    rowsOf<{ case: string; network: string; expect: Hex }>(V.nonce, "nonce", {
      keep: ["the fixed payment's nonce, and another salt's and another seller's on its chain", (r) => r.network === "eip155:8453" && !r.case.startsWith("the live run")],
      leave: ["another chain's, and the live run's", (r) => r.network !== "eip155:8453" || r.case.startsWith("the live run")],
    }).map((r) => [r.case, r] as const),
  )("%s: the payer's transfer of the amount there is the payment only under its own nonce", async (_, row) => {
    const ref = { ...V.reference.expectRef } as TempoSettlementRef;
    const own = row.expect === V.nonce[0].expect;
    const answer = await exactTempoSettlement.status(ref, readerOf(base(row.expect, row.expect)), query);
    expect(answer).toMatchObject(own ? { state: "settled", transaction: hashOf("a payment"), presented: "yes" } : { state: "pending", reason: "instrument-live" });
  });

  it("the read finds the payment by the nonce H and the address make, never by the nonce the reference says was presented", async () => {
    const own = V.nonce[0].expect as Hex;
    const ref = { ...V.reference.expectRef, presented: { ...V.reference.expectRef.presented, nonce: V.nonce[1].expect } } as TempoSettlementRef;
    expect(await exactTempoSettlement.status(ref, readerOf(base(own, own)), query)).toMatchObject({ state: "settled", transaction: hashOf("a payment"), presented: "no" });
  });

  it("a reference with no seller's address is unparseable, with nothing read", async () => {
    const { tempoSettlement: _, ...ref } = V.reference.expectRef;
    const reader = readerOf(base(V.nonce[0].expect, undefined));
    expect(await exactTempoSettlement.status(ref as never, reader, query)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(reader.asked).toEqual([]);
  });
});

describe("the payout's search across calls", () => {
  const PAID_AT = 900n;
  const T0 = 1_800_000_000n;
  const baseChain: Chain = {
    network: "eip155:8453",
    heads: { finalized: 1_000n, safe: 1_010n, latest: 1_020n },
    time: (b) => T0 + b * 2n,
    txs: [
      {
        hash: hashOf("the payment"),
        block: PAID_AT,
        status: 1,
        logs: [
          { address: O.asset as Hex, topics: [USED, topicOf(F.payer), V.nonce[0].expect], data: "0x" },
          { address: O.asset as Hex, topics: [TRANSFER, topicOf(F.payer), topicOf(O.payTo)], data: wordOf(10_000n) },
        ],
      },
    ],
    call: () => wordOf(1n),
  };
  const TOKEN = "0x20c0000000000000000000006a37da5c996874be" as Hex;
  const SENDER = "0x4345401a3475bbf6397ed65c11ca77d35fe7cc97" as Hex;
  const payoutId = "x402pay_constructed";
  /** Two blocks a second, so that the payment's time is block 3,600 and the search begins at 2,400, and the payout at `at`. */
  const tempoChain = (at: bigint, latest: bigint): Chain => ({
    network: "eip155:4217",
    heads: { finalized: latest, safe: latest, latest },
    time: (b) => T0 + b / 2n,
    txs: [
      {
        hash: hashOf("the payout"),
        block: at,
        status: 1,
        logs: [
          { address: TOKEN, topics: [TRANSFER, topicOf(SENDER), topicOf(O.extra!["tempoSettlement"] as string)], data: wordOf(10_000n) },
          { address: TOKEN, topics: [MEMO_TOPIC, topicOf(SENDER), topicOf(O.extra!["tempoSettlement"] as string), hashOf(payoutId)], data: wordOf(10_000n) },
        ],
      },
    ],
  });
  const ref = { ...V.reference.expectRef } as TempoSettlementRef;
  const payoutOf = async (reader: EvmReader, search?: TempoPayoutQuery["search"], finality: "finalized" | "latest" = "finalized"): Promise<TempoPayout> => {
    const base = readerOf(baseChain);
    const answer = await exactTempoSettlement.status(ref, base, { act: "payment", finality });
    expect(answer).toMatchObject({ transaction: hashOf("the payment") });
    const to = O.extra!["tempoSettlement"] as string;
    return exactTempoSettlement.payout(ref, answer, base, {
      payoutId,
      network: "eip155:4217",
      token: TOKEN,
      amount: "10000",
      to,
      settlement: hashOf("the payment"),
      reader,
      ...(search === undefined ? {} : { search }),
    });
  };

  it("a payout far above the payment is found by the calls that follow, each from the position the last answered", async () => {
    const chain = tempoChain(203_700n, 300_000n);
    let search: TempoPayoutQuery["search"];
    const states: string[] = [];
    for (let i = 0; i < 4; i++) {
      const reader = readerOf(chain);
      const p = await payoutOf(reader, search);
      states.push(`${p.state} ${reader.asked.find((a) => a.startsWith("logs"))!.split(" ")[2]}`);
      if (p.state === "found") {
        expect(p).toMatchObject({ transaction: hashOf("the payout"), position: 203_700n, finality: "finalized", from: SENDER, moved: { asset: TOKEN, amount: "10000", place: 1 } });
        break;
      }
      if (p.state !== "not-found") throw new Error(p.state);
      expect(p.rangeLeft).toBe(true);
      search = p.search;
    }
    expect(states).toEqual(["not-found 2400-12399", "not-found 82400-92399", "found 162400-172399"]);
  });

  it("one not made yet is not-found with no range left, and the next call reads on from the head", async () => {
    const first = await payoutOf(readerOf(tempoChain(20_000n, 10_000n)));
    expect(first).toEqual({ state: "not-found", rangeLeft: false, search: { memo: hashOf(payoutId), from: 10_001n } });
    const later = readerOf(tempoChain(20_000n, 30_000n));
    expect(await payoutOf(later, (first as { search: NonNullable<TempoPayoutQuery["search"]> }).search)).toMatchObject({ state: "found", position: 20_000n });
    // It asks no block's time again: where it begins is settled.
    expect(later.asked.filter((a) => /^block \d/.test(a))).toEqual([]);
  });

  it("a node that serves a few calls and then refuses, as a rate limit does, moves the search on at every call", async () => {
    const chain = tempoChain(203_700n, 300_000n);
    let search: TempoPayoutQuery["search"];
    let calls = 0;
    for (; calls < 100; calls++) {
      let left = 6;
      const inner = readerOf(chain);
      const spend = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => (...a: A): Promise<R> => (left-- > 0 ? f(...a) : Promise.reject(new ReaderError("transport", "rate limited")));
      const p = await payoutOf({ ...inner, block: spend(inner.block!), logs: spend(inner.logs!), receipt: spend(inner.receipt) }, search);
      if (p.state === "found") break;
      if (p.state !== "not-found" && p.state !== "unreadable") throw new Error(p.state);
      expect(p.search).toBeDefined();
      expect(inJson(p.search)).not.toEqual(inJson(search ?? null));
      search = p.search;
    }
    expect(calls).toBeLessThan(100);
  });

  it("a node that holds only the latest blocks serves a read made soon after the payment", async () => {
    const chain: Chain = { ...tempoChain(3_700n, 4_000n), lowest: 1_900n };
    expect(await payoutOf(readerOf(chain))).toMatchObject({ state: "found", position: 3_700n });
  });

  it("a payout in a block whose time is below the payment's, by the two chains' clocks, is found", async () => {
    expect(await payoutOf(readerOf(tempoChain(3_590n, 4_000n)))).toMatchObject({ state: "found", position: 3_590n });
  });

  it("a node that holds no block below 2,000 serves the search from 2,400 on", async () => {
    expect(await payoutOf(readerOf({ ...tempoChain(3_700n, 11_000n), lowest: 2_000n }))).toMatchObject({ state: "found", position: 3_700n });
  });

  it("a node that holds every header and no logs below 3,000 begins at 3,000 and states that it did", async () => {
    const chain = tempoChain(3_700n, 11_000n);
    const pruned = (r: EvmReader): EvmReader => ({
      ...r,
      logs: (f) => (f.fromBlock < 3_000n ? Promise.reject(new ReaderError("history")) : r.logs!(f)),
    });
    expect(await payoutOf(pruned(readerOf(chain)))).toMatchObject({ state: "found", position: 3_700n });
    const unpaid = await payoutOf(pruned(readerOf({ ...chain, txs: [] })));
    expect(unpaid).toMatchObject({ state: "not-found", rangeLeft: false, unheld: true });
  });

  it("a transfer with the payout's memo to another address is not the payout, even from a node that answers beside its filter", async () => {
    const chain = tempoChain(3_700n, 4_000n);
    const other = { ...chain.txs[0]!, logs: chain.txs[0]!.logs.map((l) => ({ ...l, topics: l.topics.map((t, i) => (i === 2 ? topicOf(F.otherSeller) : t)) })) };
    const inner = readerOf({ ...chain, txs: [other] });
    // A node that reads no recipient from the filter answers every transfer with the memo.
    const loose: EvmReader = { ...inner, logs: (f) => inner.logs!({ ...f, topics: f.topics.map((t, i) => (i === 2 ? null : t)) }) };
    expect(await payoutOf(loose)).toMatchObject({ state: "not-found" });
  });

  it("beside a payment below the final mark it reads, and states a payout above Tempo's final block at its mark", async () => {
    const above = { ...baseChain, heads: { finalized: 800n, safe: 850n, latest: 1_020n } };
    const base = readerOf(above);
    const answer = await exactTempoSettlement.status(ref, base, query);
    expect(answer).toMatchObject({ state: "pending", reason: "below-mark", transaction: hashOf("the payment") });
    const chain = { ...tempoChain(3_700n, 4_000n), heads: { finalized: 3_600n, safe: 3_650n, latest: 4_000n } };
    const to = O.extra!["tempoSettlement"] as string;
    const p = await exactTempoSettlement.payout(ref, answer, base, { payoutId, network: "eip155:4217", token: TOKEN, amount: "10000", to, settlement: hashOf("the payment"), reader: readerOf(chain) });
    expect(p).toMatchObject({ state: "found", position: 3_700n, finality: "latest" });
  });

  it("a transfer whose receipt states another result, or names another transaction, is unreadable, unparseable", async () => {
    const inner = readerOf(tempoChain(3_700n, 4_000n));
    const failed: EvmReader = { ...inner, receipt: async (tx) => ({ ...(await inner.receipt(tx))!, status: 0 }) };
    expect(await payoutOf(failed)).toMatchObject({ state: "unreadable", reason: "unparseable", search: { from: 3_700n } });
    const another: EvmReader = { ...inner, receipt: async (tx) => ({ ...(await inner.receipt(tx))!, transactionHash: hashOf("another") }) };
    expect(await payoutOf(another)).toMatchObject({ state: "unreadable", reason: "unparseable" });
  });

  it("of two transfers with the memo, the first the ledger holds is the payout, in whatever order the node lists them", async () => {
    const chain = tempoChain(3_800n, 4_000n);
    const earlier = { ...chain.txs[0]!, hash: hashOf("the earlier payout"), block: 3_700n };
    const inner = readerOf({ ...chain, txs: [...chain.txs, earlier] });
    const reversed: EvmReader = { ...inner, logs: async (f) => [...(await inner.logs!(f))].reverse() };
    expect(await payoutOf(reversed)).toMatchObject({ state: "found", transaction: hashOf("the earlier payout"), position: 3_700n });
  });

  it("the span a node answers is carried, and the next call's first page asks twice it, no more", async () => {
    const chain = { ...tempoChain(203_700n, 300_000n), maxRange: 2_000n };
    const first = readerOf(chain);
    const p = await payoutOf(first);
    if (p.state !== "not-found") throw new Error(p.state);
    expect(p.search.span).toBe(1_250n);
    const next = readerOf(chain);
    await payoutOf(next, p.search);
    const asked = next.asked.find((a) => a.startsWith("logs "))!.split(" ")[2]!.split("-").map(BigInt);
    expect(asked[1]! - asked[0]! + 1n).toBe(2_500n);
  });
});
