// The read kit's forms of the pairings that live on Tempo alone: `mpp/charge/tempo/split-memo` (pull and push),
// `mpp/session/tempo` and `mpp/subscription/tempo`. Each
// case of read-status.json is arranged on a constructed Tempo ledger (test/eip155-tempo-mpp-tempo-ledger.ts: blocks one
// second apart, the nonce precompile's state derived from the ledger's own signed transactions) and run through the
// pairing's own `status`, its answer put back in the case's terms. The transactions are `0x76` transactions signed here
// with Anvil's published development keys under one 2D nonce lane, so that the payer's transactions over one value can
// differ in what they pay; each is named, as a node names it, by keccak256 of its signed bytes, and the case's name for it
// is a label the case's answer is put back in (`TxNames`). A transaction of another kind is an EIP-1559 transaction
// signed here (`anotherType`), and one the read cannot decode a real Tempo transaction it cannot decode (`UNDECODABLE`),
// so that every transaction the ledger holds is bytes a chain holds. Only the cases the pairings' profiles state cannot
// arise, with the reason, are skipped (mpp-charge-tempo-split-memo.md rule 14, mpp-session-evm-tempo.md rule 8).
import { concat, keccak256, toHex, toRlp, type Hex as ViemHex } from "viem";
import { privateKeyToAccount, sign } from "viem/accounts";
import type { Hex } from "../../../src/evm-abi.js";
import { ReaderError, type EvmCursor, type EvmLog } from "../../../src/evm.js";
import { TRANSFER_TOPIC } from "../../../src/internal/evm.js";
import type { Act, ForeignItem, Moved } from "../../../src/internal/read.js";
import { tempoValueOf } from "../../../src/internal/tempo-nonce.js";
import { tempoSplitMemo, tempoSplitMemoPush, type TempoSplitRef } from "../../../src/mpp-tempo.js";
import { evmChannelId, sessionTempo, subscriptionTempo, type SessionRef } from "../../../src/mpp.js";
import { CHANNEL_OPENED_V1_TOPIC, KEY_AUTHORIZATION_WITNESS_TOPIC, OPEN_V1_SELECTOR, TRANSFER_WITH_MEMO_SELECTOR, TRANSFER_WITH_MEMO_TOPIC } from "../../../src/tempo.js";
import { atIssue, atIssueElsewhere, walkingReader } from "../../evm-blocks.js";
import { TxNames, txHashOf, type LedgerTx } from "../../eip155-tempo-mpp-ledger.js";
import { tempoLedgerReader, type TempoLedgerSpec } from "../../eip155-tempo-mpp-tempo-ledger.js";
import type { CaseAnswer, CaseMark, DeclaredForm, Inapplicable, ReadCase } from "../form.js";
import { answering, READ_STATUS } from "../harness.js";

// The published Anvil development keys #0, #1 and #2: the payer, the option's payee and another account.
const KEYS = {
  payer: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  payee: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  other: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
} as const;
const ADDRESS = {
  payer: privateKeyToAccount(KEYS.payer).address.toLowerCase() as Hex,
  payee: privateKeyToAccount(KEYS.payee).address.toLowerCase() as Hex,
  other: privateKeyToAccount(KEYS.other).address.toLowerCase() as Hex,
};
const ELSEWHERE = "0x4444444444444444444444444444444444444444" as Hex;
const FILLER = "0x5555555555555555555555555555555555555555" as Hex;
const H = "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" as Hex;
const H2 = "0x88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589" as Hex;
const CHAIN = 42431;
const NETWORK = `eip155:${CHAIN}` as const;
const TOKENS: Readonly<Record<string, Hex>> = {
  A: "0x20c0000000000000000000000000000000000000",
  B: "0x20c0000000000000000000000000000000000001",
};
/** The 2D nonce lane the payer signs under, and the nonce of the value the act takes. */
const LANE = 7n;
/** The final block, and the latest: beyond the read's sixteen pages where the case leaves the search open. */
const FINAL = 1000n;
/**
 * The headers a node serves a call where the case leaves the search open: 64 calls of the walk read 65,536 blocks, short
 * of the latest head, so the walk, the search a `failed` rests on, has range left too (eip155-block-walk rule 12).
 */
const SHORT_PAGE = 1024;
/** Block b's timestamp: one second a block. */
const T0 = 1_800_000_000n;
const timestamp = (b: bigint): bigint => T0 + b;

const word = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const uint = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const num = (n: bigint): ViemHex => (n === 0n ? "0x" : toHex(n));

/** Why a case cannot be made on this ledger; only a case the pairing's profile states cannot arise may be skipped. */
class Cannot extends Error {}

/** A signed `0x76` transaction: its calls, nonce `nonce` of 2D lane `lane`, and `validBefore`; `gas` tells two contents apart. */
export async function signed(key: Hex, calls: readonly [Hex, Hex][], lane: bigint, nonce: bigint, validBefore: bigint, gas = 200_000n): Promise<Hex> {
  const fields = [
    num(BigInt(CHAIN)), num(1n), num(2n), num(gas),
    calls.map(([to, data]) => [to, "0x", data]),
    [], num(lane), num(nonce), num(validBefore), "0x", "0x", "0x", [],
  ];
  const s = await sign({ hash: keccak256(concat(["0x76", toRlp(fields as never)])), privateKey: key });
  return concat(["0x76", toRlp([...fields, concat([s.r, s.s, toHex(Number(s.v), { size: 1 })])] as never)]) as Hex;
}

/**
 * The bytes a node holds for a transaction of another kind than the case's, the case's own: an EIP-1559 transaction the
 * account `key` signs, whose calldata is the transaction's name, so that two such transactions of one case are two
 * transactions, each named by the hash of its own bytes, and which holds no H, so that its receipt's transfer carrying H
 * makes it no act of the pairing's kind.
 */
export async function anotherType(key: Hex, name: string): Promise<Hex> {
  const data = toHex(new TextEncoder().encode(name));
  return (await privateKeyToAccount(key).signTransaction({ type: "eip1559", chainId: CHAIN, nonce: 0, to: ELSEWHERE, data, gas: 21_000n, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n })) as Hex;
}

/**
 * The bytes a node holds for a transaction the read cannot decode: real Tempo transactions, signed with a keychain
 * signature of type `0x03`, which Tempo's node took before T1C and refuses from it; the ledger's blocks are past T1C
 * (`T0`), and lcp, reading a transaction as its block includes it, refuses them there as the node does
 * (`tempo/tx-malformed`), reading each block's header to know it. Read from the public endpoints with
 * eth_getRawTransactionByHash on 2026-12-10: mainnet (eip155:4217)
 * 0x07b0cda086cd906d53c89b5d27f1dafd1f4de31f754d823bfe338f6e68a6e873, block 6195257, and Moderato (eip155:42431)
 * 0xe30cb18f5d8bcae5641d155029f7ae2fbe969ca3e6f9bf3384cfcac376f727ed, block 5355109. A case meets at most two such
 * items, the first served these bytes and the second those. The activation read of `mpp/subscription/tempo` decodes
 * both, reading only the envelope and its key authorization: its items are another type's transactions (`anotherType`).
 */
export const UNDECODABLE: readonly Hex[] = [
  ("0x76f901d08210798085059682f000830d95b3f87ef87c9420c000000000000000000000b9537d11c60e8b5080b86495777d5900" +
    "0000000000000000000000b48141c3da5030def992bdc686f0e9a8729206b6000000000000000000000000000000000000000000" +
    "0000000000000000000bb8ef1ed71201546a07b8cebd18e742dc00000000000000000000259a908389dcafc0a0ffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffff8084699bf017808080c0f87bf780019416b6dfd660bf4fecc35eda" +
    "6d0720ef6bdf87447884699d4160dad99420c000000000000000000000b9537d11c60e8b50830493e0b841918d053bd840a6a898" +
    "dbad9267d7053487b32a637004550f969fdd87c5f3f9a708bc07d0632ae536e8b7d3d03b096e380ea53424f1f7738e79f201859f" +
    "dc65481cb89703ba9295b8570cd6eb834dc339dd56c8852d22d8660133f55e382c9c0f173f50e7892ee80359c0835af2a3113907" +
    "c93ee48e04bb2f00415651bac59f89a0a15681c563eb8d242258cf8f91efbe67cbaa8c9a158bf7378b24b3b45e6414e8a04ab7b4" +
    "9ccebb9dccd82a37b3791ee3d2a1e4d0190bd9e3e25e22de4ffbc9dfe7a5610a607659d0e32bec990985c392f5f9abb9aa2859e6" +
    "00") as Hex,
  ("0x76f9019782a5bf0285059682f002830514e4f87ef87c9420c000000000000000000000000000000000000080b86495777d5900" +
    "0000000000000000000000fa53e57b4ac7d5f18fae7c53ca792a04ae4c56a3000000000000000000000000000000000000000000" +
    "00000000000000000007d0ef1ed71201ae1006bb7b1c8ade1d260000000000000000000009390683572d98c0a0ffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffff80846994f5e78080f84380a0551a0684618692f1ad7e42b36ea494" +
    "7120c735e92d96224f08da97c2c351f166a045536e1b09ac9f1f54fa3a0f542c71f7c9a92df4789be29cffa5efa9d4430d79c0b8" +
    "9703e9204750e29dfc586fe93e61370791626e9d499401f9ef5b904f6d7ee08002366e8e039bcfeb09ddc93a9b835e41c6f6ab89" +
    "b070af682c7746c37d2ad7bb7678c06de101e59c382cff221dd2a2dd03d0fa27ff41162d4f9f8213e7f663ad9b5e9ae647a1dad7" +
    "ad81cf9b5a2ba3ce939cc7d7555af649f0dfcf63cd21be92de46c452de963b0fabb57c5a1d03333f84255039f181ae01") as Hex,
];
const undecodable = (i: number): Hex => {
  const raw = UNDECODABLE[i];
  if (raw === undefined) throw new Cannot("a case meets at most two items the read cannot decode");
  return raw;
};

const memoCall = (to: Hex, amount: bigint, memo: Hex): Hex =>
  `${TRANSFER_WITH_MEMO_SELECTOR}${word(to).slice(2)}${uint(amount).slice(2)}${memo.slice(2)}` as Hex;

type CaseSeen = ReadCase["facts"]["seen"][number];

/** The names, positions and marks of one case, and the ledger's spelling of each. */
class Mapping {
  readonly blocks = new Map<bigint, number>();
  readonly marks = new Map<string, CaseMark>();
  readonly names = new TxNames();
  /** The ledger's latest head, the head a read reaches: the case's `through`, where its facts give one. */
  latest: bigint | undefined;
  constructor(readonly c: ReadCase) {}
  name(hash: string): string {
    return this.names.nameOf(hash);
  }
  back(a: CaseAnswer): CaseAnswer {
    const out: Record<string, unknown> = { ...a };
    const named = "transaction" in a && a.transaction !== undefined ? a.transaction : undefined;
    if (named !== undefined) out["transaction"] = this.name(named);
    if ("position" in a && a.position !== undefined) out["position"] = this.blocks.get(a.position as unknown as bigint) ?? a.position;
    // The head a `failed` answer's absence is proven to, a final block: the lower of the walk's end, the ledger's latest
    // head, and its final head, is the case's `through`.
    const through = this.latest !== undefined && this.latest < FINAL ? this.latest : FINAL;
    if ("through" in a && a.through !== undefined && this.c.facts.through !== undefined && (a.through as unknown as bigint) === through) {
      out["through"] = this.c.facts.through;
    }
    if ("finality" in a && a.finality !== undefined) {
      // Tempo's one mark: a transaction above `finalized` is read at the latest head, the case's own mark below the final one.
      const f = a.finality as unknown as string;
      out["finality"] = f === "finalized" ? "final" : (named !== undefined ? this.marks.get(this.name(named)) : undefined) ?? "included";
    }
    if ("search" in a && a.search !== undefined) {
      out["search"] = this.blocks.get((a.search as unknown as EvmCursor).block) ?? this.c.facts.search.at;
    }
    if ("undecoded" in a && a.undecoded !== undefined) out["undecoded"] = a.undecoded.map((u) => this.name(u));
    if ("moved" in a && a.moved !== undefined) {
      const want = this.c.facts.seen.find((s) => s.moved !== undefined)?.moved?.[0];
      out["moved"] = a.moved.map((m: Moved) => ({
        asset: Object.keys(TOKENS).find((k) => TOKENS[k] === m.asset) ?? m.asset,
        amount: m.amount,
        to: m.to === ADDRESS.payee ? "payee" : m.to === ELSEWHERE ? "elsewhere" : m.to,
        ...(want !== undefined && "transaction" in want ? { transaction: this.name(m.transaction!), place: m.place } : {}),
      }));
    }
    out["foreign"] = a.foreign.map((f: ForeignItem<unknown>) => ({ transaction: this.name(f.transaction), reason: f.reason }));
    return out as unknown as CaseAnswer;
  }
}

/**
 * Whether a case is read from a position though it gives none: a case at coverage `full` whose search, read whole, proves
 * absence. Every case is read through a node that serves the block walk's members (the profile `eip155-block-walk`;
 * NETWORK is one it lists), and the walk runs only from the position at issue the reference states, as MPP states the
 * `finalized` block at issue, so such a case that gives none is read from block 0, below every block a case places (no
 * case places a transaction below block 10), the chain as it stood when H was made. Every other case is read as it is
 * given; one whose facts give no position (`start` `none`) is read with none, through the listing alone, which proves no
 * absence (read-status rule 28).
 */
const walks = (c: ReadCase): boolean => c.coverage === "full" && c.facts.search.proven === true && c.facts.start !== "none";

/**
 * The position at issue a case's reference states, as the challenge the payment answers states it: its block (block 0
 * where it walks and gives none) and that block's hash as the ledger writes it (`atIssue`). A case whose facts give
 * the position above the final head the reader serves (`start` `above-head`) gives it that far above the ledger's final
 * head, so that the reader has not reached it (read-status rule 28).
 */
function positionOf(c: ReadCase): { position?: { number: bigint; hash: Hex } } {
  const given = c.position === undefined || c.facts.start === "none" ? undefined : BigInt(c.position);
  const after = given !== undefined ? (c.facts.start === "above-head" ? FINAL + given : given) : walks(c) ? 0n : undefined;
  // A case whose reader serves the position's block under another hash than the position states gives it another.
  return after === undefined ? {} : { position: c.facts.start === "mismatch" ? atIssueElsewhere(after) : atIssue(after) };
}

/** The query of a case: its act, the final mark, and its search; its position is the reference's (`positionOf`). */
function queryOf(c: ReadCase, act: Act, others: readonly unknown[]) {
  return {
    act,
    finality: "finalized" as const,
    ...(c.query.search === undefined ? {} : { search: { block: BigInt(c.query.search) } }),
    ...(others.length === 0 ? {} : { others }),
  };
}

/** The block of a transaction at `position` read at `mark`: at the position below the final head, above it otherwise. */
const blockOf = (position: number, mark: CaseMark): bigint => BigInt(position) + (mark === "final" ? 0n : FINAL);

/**
 * The validity bound a case's value takes: passed at the final head, passed at the latest head alone, or not passed. A
 * value that is unconsumed at the final mark and consumed at the latest head, with its validity passed, is made with the
 * bound between the two heads: on Tempo a value read past its bound is read at the last block below it, so both reads
 * would be one read at the final head.
 */
function boundOf(c: ReadCase, latest: bigint): bigint {
  const v = c.facts.value;
  if (v === undefined) return c.facts.seen.some((s) => s.consumed) ? timestamp(latest) + 1000n : timestamp(FINAL) - 100n;
  if (!v.lapsed) return timestamp(latest) + 1000n;
  if (v.mark !== "final" || (!v.consumed && v.head?.consumed === true)) return timestamp(FINAL) + 50n;
  return timestamp(FINAL) - 100n;
}

/** The case's facts as a split-memo payment on the ledger, the reference and the query, or why they cannot be. */
async function splitLedger(c: ReadCase, act: Act, push: boolean) {
  const f = c.facts;
  const m = new Mapping(c);
  if (f.value !== undefined && f.value.head === undefined && !f.value.lapsed && f.value.consumed === false) {
    throw new Cannot("the read reads the value at the latest head whenever it reads it at the final mark");
  }
  const whole = f.search.whole;
  const latest = whole ? 3000n : 200_000n;
  m.latest = latest;
  const validBefore = boundOf(c, latest);
  const txs: LedgerTx[] = [];
  let presented: { hash: Hex; raw: Hex } | undefined;
  let namedHash: Hex | undefined;
  const consumed: { value: NonNullable<ReturnType<typeof tempoValueOf>>; from: bigint }[] = [];
  for (const [i, s] of f.seen.entries()) {
    if (s.position === undefined) throw new Cannot("every transaction the search meets is in a block, so the read places it");
    const block = blockOf(s.position, s.mark);
    m.blocks.set(block, s.position);
    m.marks.set(s.transaction, s.mark);
    // A consumer another account signed is no case this ledger makes: on Tempo only the payer's own signed transaction
    // takes the payer's nonce, and the four cases that give one are stated as ones that cannot arise (`BOTH`), never
    // made as the payer's (read-status rule 28).
    if (s.consumed && s.party !== "payer") throw new Error(`${c.case}: a consumer another account signed is declared, never made`);
    const party = s.party;
    const moved = s.moved ?? [{ asset: "A", amount: "5", to: s.account === "payee" ? "payee" : "elsewhere" }];
    // An act that names no account is made as one that pays another (read-status rule 9 treats the two alike).
    const toOf = (to: string): Hex => (to === "payee" ? ADDRESS.payee : ELSEWHERE);
    const memo = s.carries ? H : H2;
    const calls: [Hex, Hex][] = moved.map((mv, k) => [TOKENS[mv.asset]!, memoCall(toOf(mv.to), BigInt(mv.amount), k === 0 ? memo : H2)]);
    // A transaction that does not take the value is signed on a lane of its own: a lane's nonces are taken in order.
    const lane = s.consumed ? LANE : LANE + 1n + BigInt(i);
    const gas = s.presented === "yes" ? 300_000n : 200_000n + BigInt(i);
    const raw = s.kind === "same" ? await signed(KEYS[party], calls, lane, 0n, validBefore, gas) : await anotherType(KEYS[party], s.transaction);
    // On push the credential names the payer's transaction over the value: its hash is its signed bytes' own.
    // Not one the case states is another payment than the one presented, nor one the caller gives as another act.
    const givenAsOther = (c.query.others ?? []).some((o) => "transaction" in o && o.transaction === s.transaction);
    const isNamed =
      push && (s.presented === "yes" || (s.consumed && s.presented === undefined && !givenAsOther && !f.seen.some((x) => x.presented === "yes")));
    const served = !(isNamed && s.result === "failed" && f.value === undefined);
    const hash = m.names.add(s.transaction, served ? raw : undefined);
    // The credential names one transaction: the first the case gives that is the payer's over the value, the act a read
    // finding more than one settles on (read-status rule 15).
    if (isNamed) namedHash ??= hash;
    if (s.presented === "yes") presented = { hash, raw };
    // The receipt's logs: each transfer from the payer at its place, and the transfer that carries H.
    const logs: EvmLog[] = [];
    if (s.result === "succeeded") {
      const places = moved.map((mv, k) => (typeof mv.place === "number" ? mv.place : k));
      const size = Math.max(...places) + 1;
      for (let p = 0; p < size; p++) logs.push({ address: FILLER, topics: [uint(BigInt(p))], data: "0x" });
      moved.forEach((mv, k) => {
        logs[places[k]!] = { address: TOKENS[mv.asset]!, topics: [TRANSFER_TOPIC, word(ADDRESS.payer), word(toOf(mv.to))], data: uint(BigInt(mv.amount)) };
      });
      const first = moved[0]!;
      logs.push({ address: TOKENS[first.asset]!, topics: [TRANSFER_WITH_MEMO_TOPIC, word(ADDRESS.payer), word(toOf(first.to)), memo], data: uint(BigInt(first.amount)) });
    }
    // A failed payment the credential names, on a case whose read holds no value: the endpoint returns no bytes for it.
    txs.push({ hash, block, status: s.result === "succeeded" ? 1 : 0, from: ADDRESS[party], to: TOKENS.A!, input: "0x", logs, ...(served ? { raw } : {}) });
  }
  // The payment presented, where no transaction of the case is it: the payer's, over the value, landed nowhere.
  if (presented === undefined) {
    const raw = await signed(KEYS.payer, [[TOKENS.A!, memoCall(ADDRESS.payee, 1n, H)]], LANE, 0n, validBefore, 400_000n);
    presented = { hash: keccak256(raw) as Hex, raw };
  }
  const value = tempoValueOf(Buffer.from(presented.raw.slice(2), "hex"))!;
  // The value's state where no transaction of the case takes it: consumed by a transaction the ledger does not hold.
  const v = f.value;
  if (v !== undefined && !f.seen.some((s) => s.consumed)) {
    if (v.consumed) consumed.push({ value, from: 1n });
    else if (v.head?.consumed === true) consumed.push({ value, from: FINAL + 10n });
  }
  for (const [i, u] of (f.undecoded ?? []).entries()) {
    if (u.at === undefined) throw new Cannot("every item the search meets is in a block, which places it");
    const block = BigInt(u.at);
    m.blocks.set(block, u.at);
    const log = { address: TOKENS.A!, topics: [TRANSFER_WITH_MEMO_TOPIC, word(ADDRESS.other), word(ADDRESS.payee), H] as Hex[], data: uint(1n) };
    const raw = undecodable(i);
    txs.push({ hash: m.names.add(u.transaction, raw), block, status: 1, from: ADDRESS.other, to: TOKENS.A!, input: "0x", logs: [{ ...log, topics: [log.topics[0]!, word(ADDRESS.payer), log.topics[2]!, H] }], raw });
  }
  // A search with range left gives its position, but where the position given is above the reader's final head, from
  // which the read makes no search.
  if (!whole && f.search.at === undefined && f.start !== "above-head") throw new Cannot("a search with range left gives its position");
  // On push the read holds the value only where the endpoint returns the named transaction's bytes: a value the case
  // gives is the named payment's, returned though it has not landed; a case with no value names one the endpoint lacks.
  const named = !push ? undefined : (namedHash ?? (v === undefined ? txHashOf("t-unknown") : presented.hash));
  const spec: TempoLedgerSpec = { network: NETWORK, heads: { latest, safe: FINAL, finalized: FINAL }, txs, timestamp, consumed };
  let network: string = NETWORK;
  if (f.unreadable === "chain-mismatch") network = "eip155:1";
  const base = tempoLedgerReader({ ...spec, network });
  // A range the endpoint refuses is halved, so a reader's bound is met where an answer exceeds it: the final head's.
  const listing = {
    ...base,
    async logs(filter: Parameters<typeof base.logs>[0]) {
      return base.logs(filter);
    },
    async block(at: "latest" | "safe" | "finalized" | bigint) {
      // A call the endpoint fails, made at the read of the final head, which every read makes first: through the block
      // walk's members a failed page of logs alone establishes nothing that stops the walk (eip155-block-walk rule 14).
      if (f.unreadable === "transport" && at === "finalized") throw new ReaderError("transport");
      if (f.unreadable === "too-large" && at === "finalized") throw new ReaderError("too-large", "answer past the reader's bound");
      if (f.unreadable === "unparseable" && at === "finalized") return { number: "x" } as never;
      if (typeof at === "bigint" && !f.history && at < latest) throw new ReaderError("transport", "no such block on this node");
      return base.block(at);
    },
    async storageAt(address: Hex, slot: Hex, block: bigint) {
      if (!f.history && block < latest) throw new ReaderError("transport", "no state for that block");
      return base.storageAt(address, slot, block);
    },
    async call(to: Hex, data: Hex, block: bigint) {
      if (!f.history && block < latest) throw new ReaderError("transport", "no state for that block");
      return base.call(to, data, block);
    },
    async raw(tx: Hex) {
      if (named !== undefined && namedHash === undefined && tx.toLowerCase() === presented!.hash.toLowerCase() && v !== undefined) return presented!.raw;
      return base.raw(tx);
    },
  };
  const reader = walkingReader(listing, { txs, latest, ...(whole ? {} : { page: SHORT_PAGE }) });
  const ref: TempoSplitRef = {
    network: NETWORK,
    payer: ADDRESS.payer,
    payee: ADDRESS.payee,
    currency: TOKENS.A!,
    h: H,
    validBefore: validBefore.toString(),
    nonce: { key: LANE.toString(), value: "0" },
    signed: value.signed,
    ...(named === undefined ? {} : { named }),
    ...positionOf(c),
  };
  const others = (c.query.others ?? []).map((o) => ("transaction" in o ? { transaction: m.names.hashOf(o.transaction) } : o));
  const query = queryOf(c, act, others);
  return { m, ref, reader, query };
}

const STATED = (why: string, profile = "mpp-charge-tempo-split-memo.md, rule 14"): string =>
  `declared inapplicable to the read kit: ${why}; profile ${profile}`;

const PLACED = "by the case's words, on every pairing at coverage `full`, since every log and transaction the read meets is in a block, which places it";

/**
 * The four cases whose transaction that consumed the value at or before the position given is one another account
 * signed, which the answer names, as the transaction of `before-position` or as a foreign item `other-signer`: on Tempo
 * no account's transaction but the payer's own consumes the payer's single-use value, so another account's consumer
 * cannot arise, and none is made as the payer's (read-status rule 28). Each case is named by the opening words of its
 * text alone.
 */
const OTHERS_CONSUMER = [
  "a transaction at the position given counts as before it",
  "a transaction that consumed the value at or before the position given answers before-position",
  "a transaction that consumed the value at or before the position given, the search for H not read whole",
  "a transaction that consumed the value at or before the position given, the search for H read whole through a listing",
];

/**
 * The cases whose search, read whole through a listing, proves no absence, which cannot arise on the four pairings that
 * live on Tempo alone: Tempo and Moderato are networks the block walk covers from their first block, and from the
 * position at issue each read always walks.
 */
const LISTED = {
  lapsed: "the validity passed with the value unconsumed and the search for H read whole through a listing that proves no absence",
  ownFailed: "the payer's own transaction with a failed result that consumed the value, the search read whole through a listing that proves no absence",
  failedNoH: "a failed result that consumed the value, of a transaction of the payer's that carries no H, the search read whole through a listing that proves no absence",
} as const;
const WALKS_WHY =
  "by the case's words, on the four pairings that live on Tempo alone, since Tempo and Moderato are networks the block " +
  "walk covers from their first block, and from the position at issue the read always walks, the walk, read whole, " +
  "proving absence, so a search read whole through a listing that proves none cannot arise; a node that refuses the " +
  "walk's headers or blocks' receipts never finishes it and is never answered `absence-unproven`";

/** The cases whose name opens with `words`, on both acts, as one statement; a phrase no case opens with is a fault. */
function opening(words: string, stated: string): Inapplicable[] {
  const found = READ_STATUS.cases.filter((c) => c.case.startsWith(words)).map((c) => ({ case: c.case, stated }));
  if (found.length === 0) throw new Error(`no case of read-status.json opens with "${words}"`);
  return found;
}

/** Declared on both forms: the four pairings on Tempo alone; every pairing at coverage full; the split-memo charge. */
const BOTH: Inapplicable[] = [
  ...opening(
    "an act read at the finality asked for, below the final mark",
    STATED("on the four pairings that live on Tempo alone, since no finality below `finalized`, Tempo's one mark, is asked"),
  ),
  ...opening(
    "an act the read cannot place against the position given",
    STATED("by the case's words, on every pairing at coverage `full`, since every log and transaction the read meets is in a block, which places it"),
  ),
  ...opening(
    "an item the search could not decode that gives no position",
    STATED("by the case's words, on every pairing at coverage `full`, since every log and transaction the read meets is in a block, which places it"),
  ),
  ...opening(
    "a read that did not read the value at the latest head",
    STATED("on the split-memo charge, on pull and on push, since each reads the value at `latest` whenever it reads it at `finalized`"),
  ),
  ...opening(
    "a payment act carrying H that moved another asset and amount to the payee's account",
    STATED(
      "on the split-memo charge, on pull and on push, since what an act of this pairing moved always holds the transfer of " +
        "`currency` that carries H, held or not (rules 7 and 11), so no act of its kind moves another asset alone",
    ),
  ),
  ...[LISTED.lapsed, LISTED.ownFailed, LISTED.failedNoH].flatMap((words) => opening(words, STATED(WALKS_WHY))),
  ...OTHERS_CONSUMER.flatMap((words) =>
    opening(
      words,
      STATED(
        "by the case's words, on the split-memo charge, on pull and on push, since the transaction that consumed the value " +
          "is another account's, which the answer names, as the transaction of before-position or a foreign item, and on " +
          "Tempo only the payer's own signed transaction takes the payer's nonce (rule 8)",
      ),
    ),
  ),
];

const HOLDS = STATED("on the split-memo charge's pull, since the read holds what the payer signed, its transaction, and reads that value");

/**
 * Declared on pull alone: the read always holds the value, so `not-found` and, so, *a read with no means to read the
 * single-use value*; *search-incomplete is answered before not-found* runs, a search not read whole answering it.
 */
const PULL_ONLY: Inapplicable[] = [
  ...answering("not-found", HOLDS),
  ...opening("a read with no means to read the single-use value", HOLDS),
];

/**
 * Declared on push alone: the read meets a failed result of the payer's only as the transaction the credential names,
 * and every transaction a block includes has consumed its own nonce whatever its calls' result, so a failed result the
 * read meets consumed the value.
 */
const PUSH_ONLY: Inapplicable[] = [
  ...opening(
    "a read with no means to read the single-use value that meets a failed result of the payer's",
    STATED(
      "on the split-memo charge's push, since the read meets a failed result of the payer's only as the transaction the " +
        "credential names, and every transaction a block includes consumed its nonce before its calls ran, whatever their " +
        "result (rule 8), so a failed result the read meets consumed the value",
    ),
  ),
];

function splitForm(subject: "mpp/charge/tempo/split-memo" | "mpp/charge/tempo/split-memo/push", inapplicable: Inapplicable[]): DeclaredForm {
  const push = subject.endsWith("/push");
  const codec = push ? tempoSplitMemoPush : tempoSplitMemo;
  return {
    form: {
      subject,
      // A search read to the latest head gives the block after the final head, from which the next call reads on.
      reached: true,
      // The read holds the block at the position to the hash the position states, before its search and before its walk.
      ties: true,
      arrange: (c, act) => {
        const declared = inapplicable.find((d) => d.case === c.case && (d.acts === undefined || d.acts.includes(act)));
        if (declared !== undefined) return { inapplicable: declared.stated };
        return {
          run: async () => {
            const { m, ref, reader, query } = await splitLedger(c, act, push);
            return m.back((await codec.status(ref as never, reader as never, query as never)) as never);
          },
        };
      },
    },
    inapplicable,
  };
}

// ── mpp/session/tempo: the opening, by the v1 escrow's ChannelOpened, the value by the opening's nonce.

const ESCROW = "0xe1c4d3dce17bc111181ddf716f75bae49e61a336" as Hex;
const ZERO = "0x0000000000000000000000000000000000000000" as Hex;
const CHANNEL = evmChannelId({ payer: ADDRESS.payer, payee: ADDRESS.payee, token: TOKENS.A!, salt: H, authorizedSigner: ZERO, escrow: ESCROW, chainId: CHAIN }) as Hex;
const openCall = (payee: Hex, token: Hex, deposit: bigint, salt: Hex): Hex =>
  `${OPEN_V1_SELECTOR}${word(payee).slice(2)}${word(token).slice(2)}${uint(deposit).slice(2)}${salt.slice(2)}${word(ZERO).slice(2)}` as Hex;

/** The case's facts as a Tempo session's opening on the ledger, or why they cannot be. */
async function sessionTempoLedger(c: ReadCase, act: Act) {
  const f = c.facts;
  const m = new Mapping(c);
  if (f.value !== undefined && f.value.head === undefined && !f.value.lapsed && f.value.consumed === false) {
    throw new Cannot("the read reads the value at the latest head whenever it reads it at the final mark");
  }
  const latest = f.search.whole ? 3000n : 200_000n;
  m.latest = latest;
  const validBefore = boundOf(c, latest);
  const txs: LedgerTx[] = [];
  const consumed: { value: NonNullable<ReturnType<typeof tempoValueOf>>; from: bigint }[] = [];
  let presented: Hex | undefined;
  let named: Hex | undefined;
  for (const [i, s] of f.seen.entries()) {
    if (s.position === undefined) throw new Cannot("every transaction the search meets is in a block, so the read places it");
    if (s.account === "none") throw new Cannot("every opening names its channel's payee");
    if ((s.moved?.length ?? 1) !== 1) throw new Cannot("an opening deposits once, recorded as one deposit");
    const block = blockOf(s.position, s.mark);
    m.blocks.set(block, s.position);
    m.marks.set(s.transaction, s.mark);
    // A consumer another account signed is no case this ledger makes: only the payer's own signed transaction takes the
    // opening's nonce, and the four cases that give one are declared (`SESSION_TEMPO`), never made as the payer's
    // (read-status rule 28).
    if (s.consumed && s.party !== "payer") throw new Error(`${c.case}: a consumer another account signed is declared, never made`);
    const party = s.party;
    const moved = s.moved?.[0];
    const token = TOKENS[moved?.asset ?? "A"]!;
    const payee = s.account === "payee" ? ADDRESS.payee : ELSEWHERE;
    const salt = s.carries ? H : H2;
    const deposit = BigInt(moved?.amount ?? "10000000");
    const lane = s.consumed ? LANE : LANE + 1n + BigInt(i);
    const gas = s.presented === "yes" ? 300_000n : 200_000n + BigInt(i);
    const raw = s.kind === "same" ? await signed(KEYS[party], [[ESCROW, openCall(payee, token, deposit, salt)]], lane, 0n, validBefore, gas) : await anotherType(KEYS[party], s.transaction);
    if (s.presented === "yes") presented = raw;
    // A reverted opening emits no event: the read meets it where it took the value, by the value's read. The escrow logs
    // as the payer the account that called it (`msg.sender`), so an opening another account sent that the search meets
    // is one it sent through the payer's account.
    const data = concat([word(token), word(ZERO), salt, uint(deposit)]) as Hex;
    const log = { address: ESCROW, topics: [CHANNEL_OPENED_V1_TOPIC, CHANNEL, word(ADDRESS.payer), word(payee)] as Hex[], data };
    // `presented` unshown: the node holds no signed bytes for the transaction.
    const shown = s.presented !== "unshown";
    const hash = m.names.add(s.transaction, shown ? raw : undefined);
    txs.push({ hash, block, status: s.result === "succeeded" ? 1 : 0, from: ADDRESS[party], to: ESCROW, input: "0x", logs: s.result === "succeeded" ? [log] : [], ...(shown ? { raw } : {}) });
  }
  presented ??= await signed(KEYS.payer, [[ESCROW, openCall(ADDRESS.payee, TOKENS.A!, 10_000_000n, H)]], LANE, 0n, validBefore, 400_000n);
  const value = tempoValueOf(Buffer.from(presented.slice(2), "hex"))!;
  const v = f.value;
  if (v !== undefined && !f.seen.some((s) => s.consumed)) {
    if (v.consumed) consumed.push({ value, from: 1n });
    else if (v.head?.consumed === true) consumed.push({ value, from: FINAL + 10n });
  }
  for (const [i, u] of (f.undecoded ?? []).entries()) {
    if (u.at === undefined) throw new Cannot("every item the search meets is in a block, which places it");
    const block = BigInt(u.at);
    m.blocks.set(block, u.at);
    const log = { address: ESCROW, topics: [CHANNEL_OPENED_V1_TOPIC, CHANNEL, word(ADDRESS.payer), word(ADDRESS.payee)] as Hex[], data: "0x" as Hex };
    const raw = undecodable(i);
    txs.push({ hash: m.names.add(u.transaction, raw), block, status: 1, from: ADDRESS.other, to: ESCROW, input: "0x", logs: [log], raw });
  }
  // A search with range left gives its position, but where the position given is above the reader's final head, from
  // which the read makes no search.
  if (!f.search.whole && f.search.at === undefined && f.start !== "above-head") throw new Cannot("a search with range left gives its position");
  // A case that gives no value and meets a failed result of the payer's is made with a reference that holds no nonce, so
  // that the read has no means to read the value, and that names the failed transaction: a reverted opening emits no
  // event, so a read without its value meets one only as the transaction its reference names. So is a case that gives
  // no value and no position (`start` `none`), a read with no means to read the value.
  const failedUnread = f.value === undefined ? f.seen.find((s) => s.result === "failed" && s.party === "payer") : undefined;
  if (failedUnread !== undefined) named ??= m.names.hashOf(failedUnread.transaction);
  const unread = failedUnread !== undefined || (f.value === undefined && f.start === "none");
  let network: string = NETWORK;
  if (f.unreadable === "too-large" || f.unreadable === "unparseable") named = txHashOf("t-named");
  if (f.unreadable === "chain-mismatch") network = "eip155:1";
  const base = tempoLedgerReader({ network, heads: { latest, safe: FINAL, finalized: FINAL }, txs, timestamp, consumed });
  const old = (block: bigint): void => {
    if (!f.history && block < latest) throw new ReaderError("transport", "no state for that block");
  };
  const listing = {
    ...base,
    async logs(filter: Parameters<typeof base.logs>[0]) {
      return base.logs(filter);
    },
    // A read that established nothing fails before the search reads anything: the final head, read first, is refused
    // as past the reader's bound or answered out of its form (read-status rule 19).
    async block(at: "latest" | "safe" | "finalized" | bigint) {
      // A call the endpoint fails, made at the read of the final head, which every read makes first: through the block
      // walk's members a failed page of logs alone establishes nothing that stops the walk (eip155-block-walk rule 14).
      if (f.unreadable === "transport" && at === "finalized") throw new ReaderError("transport");
      if (f.unreadable === "too-large" && at === "finalized") throw new ReaderError("too-large", "answer past the reader's bound");
      if (f.unreadable === "unparseable" && at === "finalized") return { number: "x" } as never;
      if (typeof at === "bigint") old(at);
      return base.block(at);
    },
    async storageAt(address: Hex, slot: Hex, block: bigint) {
      old(block);
      return base.storageAt(address, slot, block);
    },
    async call(to: Hex, data: Hex, block: bigint) {
      old(block);
      return base.call(to, data, block);
    },
  };
  const reader = walkingReader(listing, { txs, latest, ...(f.search.whole ? {} : { page: SHORT_PAGE }) });
  const ref: SessionRef = {
    network: NETWORK as SessionRef["network"],
    payee: ADDRESS.payee,
    opened: { address: ESCROW, version: "v1", channel: CHANNEL, h: H, chainId: CHAIN },
    payer: ADDRESS.payer,
    signed: value.signed,
    ...(unread ? {} : { nonce: { key: LANE.toString(), value: "0" } }),
    validBefore: validBefore.toString(),
    ...(named === undefined ? {} : { transaction: named }),
    ...positionOf(c),
  };
  const others = (c.query.others ?? []).map((o) => ("transaction" in o ? { transaction: m.names.hashOf(o.transaction) } : o));
  const query = queryOf(c, act, others);
  return { m, ref, reader, query };
}

const SESSION_HOLDS = STATED(
  "on `session/tempo`, `not-found`, since the read holds what the payer signed, its opening's transaction, and reads that value",
  "mpp-session-evm-tempo.md, rule 8",
);
const SESSION_ONE_DEPOSIT = STATED(
  "by the case's words, on `session/tempo` and `session/evm`, since an opening moves one deposit, from the payer to the escrow, and names its channel's `payee`",
  "mpp-session-evm-tempo.md, rule 8",
);

/**
 * `mpp/session/tempo`'s declarations, as the profile mpp-session-evm-tempo.md rule 8 states
 * them. *A read with no means to read the single-use value* and *search-incomplete is answered before not-found* run,
 * through a reference that holds no nonce: such a read answers no `failed` (read-status rule 23), and a search not read
 * whole answers `search-incomplete`.
 */
const SESSION_TEMPO: Inapplicable[] = [
  ...answering("not-found", SESSION_HOLDS),
  ...opening(
    "an act read at the finality asked for, below the final mark",
    STATED("on the four pairings that live on Tempo alone, since no finality below `finalized`, Tempo's one mark, is asked", "mpp-session-evm-tempo.md, rule 8"),
  ),
  ...opening("an act the read cannot place against the position given", STATED(PLACED, "mpp-session-evm-tempo.md, rule 8")),
  ...opening("an item the search could not decode that gives no position", STATED(PLACED, "mpp-session-evm-tempo.md, rule 8")),
  ...opening(
    "a read that did not read the value at the latest head",
    STATED("on `session/tempo`, since it reads the value at `latest` whenever it reads it at `finalized`", "mpp-session-evm-tempo.md, rule 8"),
  ),
  ...[LISTED.lapsed, LISTED.ownFailed, LISTED.failedNoH].flatMap((words) => opening(words, STATED(WALKS_WHY, "mpp-session-evm-tempo.md, rule 8"))),
  ...opening("each transfer of what moved is named by its transaction and its place", SESSION_ONE_DEPOSIT),
  ...opening("an act carrying H that names no account", SESSION_ONE_DEPOSIT),
  ...OTHERS_CONSUMER.flatMap((words) =>
    opening(
      words,
      STATED(
        "by the case's words, on `session/tempo`, since the transaction that consumed the value is another account's, " +
          "which the answer names, as the transaction of before-position or a foreign item, and the opening's value is " +
          "its transaction's nonce, which only the payer's own signed transaction takes",
        "mpp-session-evm-tempo.md, rule 8",
      ),
    ),
  ),
].filter((d, i, all) => all.findIndex((x) => x.case === d.case && JSON.stringify(x.acts) === JSON.stringify(d.acts)) === i);

const sessionTempoForm: DeclaredForm = {
  form: {
    subject: "mpp/session/tempo",
    // A search read to the latest head gives the block after the final head, from which the next call reads on.
    reached: true,
    // The read holds the block at the position to the hash the position states, before its search and before its walk.
    ties: true,
    arrange: (c, act) => {
      const declared = SESSION_TEMPO.find((d) => d.case === c.case && (d.acts === undefined || d.acts.includes(act)));
      if (declared !== undefined) return { inapplicable: declared.stated };
      return {
        run: async () => {
          const { m, ref, reader, query } = await sessionTempoLedger(c, act);
          return m.back((await sessionTempo.status(ref as never, reader as never, query as never)) as never);
        },
      };
    },
  },
  inapplicable: SESSION_TEMPO,
};

// ── mpp/subscription/tempo: the activation, by the account keychain's KeyAuthorizationWitness carrying H.

const KEYCHAIN = "0xaaaaaaaa00000000000000000000000000000000" as Hex;
/** The access key the challenge issues, and another key. */
const ACCESS_KEY = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as Hex;
const OTHER_KEY = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc" as Hex;

/** A key authorization in the RLP items `toRlp` writes: its token, key, recipients, expiry and witness. */
export function keyAuthorizationItems(token: Hex, keyId: Hex, recipients: readonly Hex[], expiry: bigint, witness: Hex): unknown[] {
  return [num(BigInt(CHAIN)), "0x", keyId, num(expiry), [[token, num(10_000_000n), num(2_592_000n)]], [[token, [[TRANSFER_WITH_MEMO_SELECTOR, [...recipients]]]]], witness];
}

/** The key authorization `items` signed by `key` over keccak-256 of its bytes, as the RLP items and as its signed bytes. */
export async function signedKeyAuthorization(key: Hex, items: unknown[]): Promise<{ item: unknown[]; bytes: Hex }> {
  const s = await sign({ hash: keccak256(toRlp(items as never)), privateKey: key });
  const item = [items, concat([s.r, s.s, toHex(Number(s.v), { size: 1 })])];
  return { item, bytes: toRlp(item as never) as Hex };
}

/** A signed `0x76` transaction carrying a key authorization, item 13, before the sender's signature, with `calls`. */
export async function activationTx(key: Hex, keyAuthorization: unknown[] | undefined, gas: bigint, calls: readonly [Hex, Hex][] = []): Promise<Hex> {
  const fields = [
    num(BigInt(CHAIN)), num(1n), num(2n), num(gas), calls.map(([to, data]) => [to, "0x", data]), [], num(LANE), "0x", "0x", "0x", "0x", "0x", [],
    ...(keyAuthorization === undefined ? [] : [keyAuthorization]),
  ];
  const s = await sign({ hash: keccak256(concat(["0x76", toRlp(fields as never)])), privateKey: key });
  return concat(["0x76", toRlp([...fields, concat([s.r, s.s, toHex(Number(s.v), { size: 1 })])] as never)]) as Hex;
}

/** `authorizeAdminKey(keyId, secp256k1, witness)`: a keychain call that authorizes `keyId` for the caller. */
const authorizeCall = (keyId: Hex, witness: Hex): Hex => `0x9a424307${word(keyId).slice(2)}${uint(0n).slice(2)}${witness.slice(2)}` as Hex;

/** The case's facts as a subscription's activation on the ledger, or why they cannot be. */
async function activationLedger(c: ReadCase, act: Act) {
  const f = c.facts;
  const m = new Mapping(c);
  const v = f.value;
  if (v !== undefined && v.head === undefined && !v.lapsed && !v.consumed) throw new Cannot("the read reads the slot at `latest` whenever it reads it at `finalized`");
  const latest = f.search.whole ? 3000n : 200_000n;
  m.latest = latest;
  // The bound: passed at the final head, at the latest head alone, or not signed. A case that gives no value is made
  // with the bound passed and the slot unconsumed where no transaction of it registers the key, so that the slot's read
  // decides nothing the case does not state.
  const expiry =
    v === undefined
      ? f.seen.some((s) => s.consumed) ? undefined : timestamp(FINAL) - 100n
      : !v.lapsed ? undefined : v.mark === "final" ? timestamp(FINAL) - 100n : timestamp(FINAL) + 50n;
  const txs: LedgerTx[] = [];
  const keys: { account: Hex; keyId: Hex; from: bigint }[] = [];
  let signed: Hex | undefined;
  const witness = (account: Hex): EvmLog => ({ address: KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_TOPIC, word(account), H], data: "0x" });
  for (const [i, s] of f.seen.entries()) {
    if (s.position === undefined) throw new Cannot("every transaction the search meets is in a block, so the read places it");
    const block = blockOf(s.position, s.mark);
    m.blocks.set(block, s.position);
    m.marks.set(s.transaction, s.mark);
    // A consumer another account signed is no case this ledger makes: only the account's own transaction registers a
    // key in its keychain or burns its witness, and the four cases that give one are declared (`SUBSCRIPTION`), never
    // made as the payer's (read-status rule 28).
    if (s.consumed && s.party !== "payer") throw new Error(`${c.case}: a consumer another account signed is declared, never made`);
    const party = s.party;
    const recipients = s.account === "payee" ? [ADDRESS.payee] : s.account === "other" ? [ELSEWHERE] : [ADDRESS.payee, ELSEWHERE];
    // An act of the pairing's kind carries a key authorization: for the issued key where it consumed the slot, and for
    // another key where it did not, the payer's activation under another single-use value (read-status rules 7 and 15).
    // One of another kind carries none: a consumer of another kind registers the key by its own keychain call, which a
    // revert undoes.
    const byCall = s.consumed && s.kind === "other";
    if (byCall && s.result === "failed") throw new Cannot("a reverted keychain call registers no key");
    const keyId = s.consumed || party !== "payer" ? ACCESS_KEY : OTHER_KEY;
    const items = keyAuthorizationItems(TOKENS.A!, keyId, recipients, 1_900_000_000n + BigInt(i), s.carries ? H : H2);
    const ka = await signedKeyAuthorization(KEYS[party], items);
    // The key authorization presented: the case's, where it states one, else the payer's own act's.
    if (s.presented === "yes" || (s.presented === undefined && signed === undefined && party === "payer" && s.kind === "same")) {
      signed = keccak256(ka.bytes) as Hex;
    }
    if (s.presented === "no") signed = keccak256((await signedKeyAuthorization(KEYS[party], keyAuthorizationItems(TOKENS.A!, ACCESS_KEY, recipients, 1_950_000_000n, H))).bytes) as Hex;
    // The log's place in the receipt is the place each transfer names; the others hold the witness and fillers.
    const transfers = (s.moved ?? []).map((mv, j) => ({ mv, place: typeof mv.place === "number" ? mv.place : j + 1 }));
    const logs: EvmLog[] = [];
    const size = Math.max(1, ...transfers.map((t) => t.place + 1));
    for (let p = 0; p < size; p++) logs.push({ address: FILLER, topics: [H2], data: "0x" });
    const free = logs.findIndex((_, p) => !transfers.some((t) => t.place === p));
    if (s.carries) logs[free === -1 ? logs.length : free] = witness(ADDRESS[party]);
    for (const { mv, place } of transfers) {
      const to = mv.to === "payee" ? ADDRESS.payee : ELSEWHERE;
      logs[place] = { address: TOKENS[mv.asset]!, topics: [TRANSFER_TOPIC, word(ADDRESS[party]), word(to)], data: uint(BigInt(mv.amount)) };
    }
    const calls: [Hex, Hex][] = byCall ? [[KEYCHAIN, authorizeCall(ACCESS_KEY, H2)]] : [];
    if (byCall) keys.push({ account: ADDRESS.payer, keyId: ACCESS_KEY, from: block });
    const raw = await activationTx(KEYS[party], s.kind === "same" ? ka.item : undefined, 200_000n + BigInt(i), calls);
    // A reverted activation's receipt holds its witness log, as the recorded Moderato receipt in
    // test/fixtures/tempo-access-key.json does, in its block's receipts as by its hash; the ledger's log search returns no
    // reverted receipt's logs, so the listing meets a reverted activation by the key slot alone, and the walk in its block.
    txs.push({ hash: m.names.add(s.transaction, raw), block, status: s.result === "succeeded" ? 1 : 0, from: ADDRESS[party], to: null, input: "0x", logs, raw });
  }
  // The slot's state where no transaction of the case registers it: registered by a transaction the read cannot find.
  if (v !== undefined && !f.seen.some((s) => s.consumed)) {
    if (v.consumed) keys.push({ account: ADDRESS.payer, keyId: ACCESS_KEY, from: 1n });
    else if (v.head?.consumed === true) keys.push({ account: ADDRESS.payer, keyId: ACCESS_KEY, from: FINAL + 10n });
  }
  // With no act of the payer's, the key authorization presented is one that never landed.
  signed ??= keccak256(
    (await signedKeyAuthorization(KEYS.payer, keyAuthorizationItems(TOKENS.A!, ACCESS_KEY, [ADDRESS.payee], 1_950_000_000n, H))).bytes,
  ) as Hex;
  for (const u of f.undecoded ?? []) {
    if (u.at === undefined) throw new Cannot("every item the search meets is in a block, which places it");
    const block = BigInt(u.at);
    m.blocks.set(block, u.at);
    // The activation read decodes a Tempo transaction's envelope and key authorization only, whatever signs it, so the
    // transaction it cannot decode is one of another type: an EIP-1559 transaction the other account signs.
    const raw = await anotherType(KEYS.other, u.transaction);
    txs.push({ hash: m.names.add(u.transaction, raw), block, status: 1, from: ADDRESS.other, to: null, input: "0x", logs: [witness(ADDRESS.other)], raw });
  }
  // A search with range left gives its position, but where the position given is above the reader's final head, from
  // which the read makes no search.
  if (!f.search.whole && f.search.at === undefined && f.start !== "above-head") throw new Cannot("a search with range left gives its position");
  let named: Hex | undefined;
  if (f.unreadable === "too-large" || f.unreadable === "unparseable") named = txHashOf("t-named");
  const network = f.unreadable === "chain-mismatch" ? "eip155:1" : NETWORK;
  const base = tempoLedgerReader({ network, heads: { latest, safe: FINAL, finalized: FINAL }, txs, timestamp, keys });
  const old = (block: bigint): void => {
    if (!f.history && block < latest) throw new ReaderError("transport", "no state for that block");
  };
  const listing = {
    ...base,
    async logs(filter: Parameters<typeof base.logs>[0]) {
      return base.logs(filter);
    },
    // A read that established nothing fails before the search reads anything: the final head, read first, is refused
    // as past the reader's bound or answered out of its form (read-status rule 19).
    async block(at: "latest" | "safe" | "finalized" | bigint) {
      // A call the endpoint fails, made at the read of the final head, which every read makes first: through the block
      // walk's members a failed page of logs alone establishes nothing that stops the walk (eip155-block-walk rule 14).
      if (f.unreadable === "transport" && at === "finalized") throw new ReaderError("transport");
      if (f.unreadable === "too-large" && at === "finalized") throw new ReaderError("too-large", "answer past the reader's bound");
      if (f.unreadable === "unparseable" && at === "finalized") return { number: "x" } as never;
      if (typeof at === "bigint") old(at);
      return base.block(at);
    },
    async call(to: Hex, data: Hex, block: bigint) {
      old(block);
      return base.call(to, data, block);
    },
  };
  const reader = walkingReader(listing, { txs, latest, keepsFailedLogs: true, ...(f.search.whole ? {} : { page: SHORT_PAGE }) });
  const ref: SessionRef = {
    network: NETWORK as SessionRef["network"],
    payee: ADDRESS.payee,
    bindingLog: { address: KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS_TOPIC, index: 2, value: H as never },
    accessKey: { keyId: ACCESS_KEY, token: TOKENS.A!, to: H, ...(expiry === undefined ? {} : { expiry: expiry.toString() }) },
    payer: ADDRESS.payer,
    signed,
    ...(named === undefined ? {} : { transaction: named }),
    ...positionOf(c),
  };
  const others = (c.query.others ?? []).map((o) => ("transaction" in o ? { transaction: m.names.hashOf(o.transaction) } : o));
  const query = queryOf(c, act, others);
  return { m, ref, reader, query };
}

const SUBSCRIPTION_HOLDS = STATED(
  "on `subscription/tempo`, since its read holds its single-use value, the key slot the presented key authorization " +
    "names, and reads it at `finalized` and at `latest`",
  "mpp-session-evm-tempo.md, rule 8",
);

/** `mpp/subscription/tempo`'s declarations, as the profile mpp-session-evm-tempo.md rule 8 states them. */
const SUBSCRIPTION: Inapplicable[] = [
  ...answering("not-found", SUBSCRIPTION_HOLDS),
  ...opening("a read with no means to read the single-use value", SUBSCRIPTION_HOLDS),
  ...opening("a read that did not read the value at the latest head", SUBSCRIPTION_HOLDS),
  ...opening(
    "an act read at the finality asked for, below the final mark",
    STATED("on the four pairings that live on Tempo alone, since no finality below `finalized`, Tempo's one mark, is asked", "mpp-session-evm-tempo.md, rule 8"),
  ),
  ...opening("an act the read cannot place against the position given", STATED(PLACED, "mpp-session-evm-tempo.md, rule 8")),
  ...opening("an item the search could not decode that gives no position", STATED(PLACED, "mpp-session-evm-tempo.md, rule 8")),
  // The payer's own failed result, read whole through a listing, arises here: a reverted activation is answered
  // `absence-unproven`, beside which the walk proves no absence (below).
  ...[LISTED.lapsed, LISTED.failedNoH].flatMap((words) => opening(words, STATED(WALKS_WHY, "mpp-session-evm-tempo.md, rule 8"))),
  ...[
    "the payer's own transaction with a failed result that consumed the value: transaction-failed",
    "a failed result that left the value unconsumed, its validity passed and the search read whole: instrument-unused",
  ].flatMap((words) =>
    opening(
      words,
      STATED(
        "on `subscription/tempo`, since a reverted activation is never answered `failed`: the kit's reader gives a reverted " +
          "activation's receipt the keychain's witness log in its block's receipts, as Tempo keeps it, and no key log, so " +
          "the walk holds the witness to a root, and the read answers the act asked about but for its result `pending`, " +
          "`absence-unproven`, beside which the walk proves no absence; it reads one as landed, `settled`, only where the " +
          "walk holds its witness and key logs to a root and its key reads in force",
        "mpp-session-evm-tempo.md, rule 8",
      ),
    ),
  ),
  ...OTHERS_CONSUMER.flatMap((words) =>
    opening(
      words,
      STATED(
        "by the case's words, on `subscription/tempo`, since the transaction that consumed the value is another " +
          "account's, which the answer names, as the transaction of before-position or a foreign item, and only the " +
          "payer's account's own transaction registers a key in its keychain or burns its witness",
        "mpp-session-evm-tempo.md, rule 8",
      ),
    ),
  ),
];

/** `mpp/subscription/tempo`'s form: each activation arranged on the keychain's ledger and read by its own `status`. */
const subscriptionForm: DeclaredForm = {
  form: {
    subject: "mpp/subscription/tempo",
    // A search read to the latest head gives the block after the final head, from which the next call reads on.
    reached: true,
    // The read holds the block at the position to the hash the position states, before its search and before its walk.
    ties: true,
    arrange: (c, act) => {
      const declared = SUBSCRIPTION.find((d) => d.case === c.case && (d.acts === undefined || d.acts.includes(act)));
      if (declared !== undefined) return { inapplicable: declared.stated };
      return {
        run: async () => {
          const { m, ref, reader, query } = await activationLedger(c, act);
          return m.back((await subscriptionTempo.status(ref as never, reader as never, query as never)) as never);
        },
      };
    },
  },
  inapplicable: SUBSCRIPTION,
};

export const forms: readonly DeclaredForm[] = [
  splitForm("mpp/charge/tempo/split-memo", [...BOTH, ...PULL_ONLY]),
  splitForm("mpp/charge/tempo/split-memo/push", [...BOTH, ...PUSH_ONLY]),
  sessionTempoForm,
  subscriptionForm,
];

export { Cannot, type CaseSeen };
