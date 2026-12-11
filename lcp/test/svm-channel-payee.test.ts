// Replays fixtures/svm-channel-opens-devnet.json: two payment-channel openings on Solana devnet whose `open` names the
// seller as its payee account and holds no distribution, read through the recorded JSON-RPC answers. The reader turns
// each answer into the shape `SvmReader` documents (getTransaction's base64 wire, its loaded addresses, inner
// instructions and token balances; getSignaturesForAddress's entries; isBlockhashValid's value and context slot).
import { readFileSync } from "node:fs";
import { base58 } from "@scure/base";
import { expect, it } from "vitest";
import type { AtrHash } from "../src/index.js";
import { svmChannelStatus, svmOpeningStatus } from "../src/svm.js";
import { svmReference, type SvmLanded, type SvmReader } from "../src/internal/svm-read.js";
import { decodeSvmTx, keyString, type SolanaNetwork } from "../src/internal/svm.js";
import { noBlocks } from "./svm-chain.js";

interface Call {
  request: { method: string; params: unknown[] };
  answer: unknown;
}
const F = JSON.parse(readFileSync(new URL("./fixtures/svm-channel-opens-devnet.json", import.meta.url), "utf8")) as {
  network: SolanaNetwork;
  payee: string;
  reads: { name: string; read: "svmChannelStatus" | "svmOpeningStatus"; transaction: string; h: AtrHash; after: string; hash: string; channel: string }[];
  calls: Call[];
};

/** getTransaction's result with encoding `base64`, in the members the read takes. */
interface RpcTransaction {
  slot: number;
  transaction: [string, "base64"];
  meta: {
    err: unknown;
    loadedAddresses?: { writable: string[]; readonly: string[] };
    innerInstructions?: { index: number; instructions: { programIdIndex: number; accounts: number[]; data: string }[] }[];
    preTokenBalances?: { accountIndex: number; mint: string; owner: string }[];
    postTokenBalances?: { accountIndex: number; mint: string; owner: string }[];
  };
}

function answer<T>(method: string, params: unknown[]): T {
  const key = JSON.stringify({ method, params });
  const found = F.calls.find((c) => JSON.stringify(c.request) === key);
  if (found === undefined) throw new Error(`no recorded answer: ${key}`);
  return found.answer as T;
}

const bytes = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

function landedOf(r: RpcTransaction): SvmLanded {
  const inner = (r.meta.innerInstructions ?? []).flatMap((g) =>
    g.instructions.map((ix) => ({ index: g.index, program: ix.programIdIndex, accounts: ix.accounts, data: base58.decode(ix.data) })),
  );
  const balances = (list: RpcTransaction["meta"]["preTokenBalances"]) => (list ?? []).map((b) => ({ account: b.accountIndex, mint: b.mint, owner: b.owner }));
  return {
    wire: bytes(r.transaction[0]),
    err: r.meta.err,
    slot: BigInt(r.slot),
    loaded: {
      writable: (r.meta.loadedAddresses?.writable ?? []).map((a) => base58.decode(a)),
      readonly: (r.meta.loadedAddresses?.readonly ?? []).map((a) => base58.decode(a)),
    },
    inner,
    pre: balances(r.meta.preTokenBalances),
    post: balances(r.meta.postTokenBalances),
  };
}

const reader: SvmReader = {
  network: F.network,
  async transaction(signature, commitment) {
    const r = answer<RpcTransaction | null>("getTransaction", [signature, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment }]);
    return r === null ? { notFound: true } : landedOf(r);
  },
  async signatures(address, { minContextSlot, ...page }) {
    const r = answer<{ signature: string; slot: number; memo: string | null }[]>("getSignaturesForAddress", [
      address,
      { ...page, ...(minContextSlot === undefined ? {} : { minContextSlot: Number(minContextSlot) }) },
    ]);
    return r.map((e) => ({ signature: e.signature, slot: BigInt(e.slot), memo: e.memo }));
  },
  async slot(commitment) {
    return BigInt(answer<number>("getSlot", [{ commitment }]));
  },
  block: noBlocks,
  async firstAvailableBlock() {
    return BigInt(answer<number>("getFirstAvailableBlock", []));
  },
  async account() {
    throw new Error("no account read is recorded");
  },
};

const READS = { svmChannelStatus, svmOpeningStatus };

/**
 * The keys a read's reference holds beside its transaction's, and `on` answering for them: the position at issue, and on
 * the stock session, read at coverage `none`, the same slot as the one its agreement settled by, which the read holds to
 * that slot's block.
 */
function from(r: { read: string; after: string; hash: string }, on: SvmReader): { ref: object; reader: SvmReader } {
  const position = { number: BigInt(r.after), hash: r.hash };
  if (r.read !== "svmOpeningStatus") return { ref: { position }, reader: on };
  const block = { slot: position.number, parent: position.number - 1n, previousBlockhash: position.hash, blockhash: position.hash, transactions: [] };
  return { ref: { position, agreement: { position } }, reader: { ...on, block: async (slot) => (slot === position.number ? block : on.block(slot)) } };
}

it.each(F.reads)("an open naming the payee as its payee account, with no distribution, is the sale: $name", async (r) => {
  const landed = answer<RpcTransaction>("getTransaction", [r.transaction, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "finalized" }]);
  const tx = decodeSvmTx(bytes(landed.transaction[0]));
  if ("code" in tx) throw new Error(tx.code);
  const keys = await svmReference(F.network, tx);
  if ("code" in keys) throw new Error(keys.code);
  const at = from(r, reader);
  const status = await READS[r.read]({ ...keys, h: r.h, payee: F.payee, ...at.ref }, at.reader, { act: "payment", finality: "finalized" });
  expect(status).toMatchObject({
    state: "settled",
    transaction: r.transaction,
    presented: "yes",
    moved: [{ to: F.payee, contract: r.channel, beneficiary: F.payee, transaction: r.transaction, place: 0 }],
  });
});

// ── the program's distribution, and openings beside other payment-channels instructions ─────────────────────────
// Each case rewrites a recorded opening's wire with another deposit or distribution, a payee account repointed at the
// buyer (account 0), or another payment-channels instruction appended. The read takes only the discriminators, the
// open's accounts and its data, so the shapes need not be ones the program would land (it refuses a payee equal to the
// payer, a recipient at 0 bps, and a real request_close names the channel). The read takes the rewritten wire as
// landed. The program pays each listed recipient its bps and the payee account the remainder of 10,000 bps the list
// leaves (`payment-channels` `helpers/distribution.rs` `payee_bps`): the opening pays the option's payee where it gives
// the payee a share above zero bps, whatever the deposit, and what moved is the deposit, one entry into the channel.

const THIRD = base58.encode(new Uint8Array(32).fill(7));

function cu16(b: Uint8Array, at: number): [number, number] {
  let v = 0;
  let s = 0;
  for (;;) {
    const x = b[at++]!;
    v |= (x & 0x7f) << s;
    if (!(x & 0x80)) return [v, at];
    s += 7;
  }
}
function enc16(v: number): number[] {
  const o: number[] = [];
  for (;;) {
    const x = v & 0x7f;
    v >>= 7;
    if (v === 0) return [...o, x];
    o.push(x | 0x80);
  }
}

interface Variant {
  /** The open's distribution, by recipient and bps; the recorded opens hold none. */
  recipients?: readonly [string, number][];
  /** Repoint the open's payee account (account 2) at its payer (account 0), a key of the buyer's. */
  payeeIsBuyer?: true;
  /** The open's deposit, in place of the recorded one. */
  deposit?: bigint;
  /** Payment-channels instructions appended after the open: their data, with the open's own first `n` accounts. */
  append?: readonly { data: number[]; accounts: number }[];
}

/** The wire with its one `open` rewritten, and the instructions appended, as `Variant` says. */
function rewrite(wire: Uint8Array, v: Variant): Uint8Array {
  let [nsig, at] = cu16(wire, 0);
  at += 64 * nsig;
  if (wire[at]! & 0x80) at += 1;
  at += 3;
  let nkeys: number;
  [nkeys, at] = cu16(wire, at);
  at += 32 * nkeys + 32;
  const head = wire.subarray(0, at);
  let nix: number;
  [nix, at] = cu16(wire, at);
  const ixs: { program: number; accounts: number[]; data: number[] }[] = [];
  for (let i = 0; i < nix; i++) {
    const program = wire[at++]!;
    let na: number;
    [na, at] = cu16(wire, at);
    const accounts = [...wire.subarray(at, at + na)];
    at += na;
    let nd: number;
    [nd, at] = cu16(wire, at);
    ixs.push({ program, accounts, data: [...wire.subarray(at, at + nd)] });
    at += nd;
  }
  const tail = wire.subarray(at);
  const open = ixs.find((ix) => ix.data[0] === 1 && ix.data.length === 33);
  if (open === undefined) throw new Error("no open with an empty distribution");
  const recipients = v.recipients ?? [];
  const data = new Uint8Array(33 + 34 * recipients.length);
  data.set(open.data);
  const view = new DataView(data.buffer);
  view.setUint32(29, recipients.length, true);
  if (v.deposit !== undefined) view.setBigUint64(9, v.deposit, true);
  recipients.forEach(([r, bps], i) => {
    data.set(base58.decode(r), 33 + 34 * i);
    view.setUint16(65 + 34 * i, bps, true);
  });
  const appended = (v.append ?? []).map((a) => ({ program: open.program, accounts: open.accounts.slice(0, a.accounts), data: a.data }));
  open.data = [...data];
  if (v.payeeIsBuyer) open.accounts[2] = open.accounts[0]!;
  const all = [...ixs, ...appended];
  return Uint8Array.from([
    ...head,
    ...enc16(all.length),
    ...all.flatMap((ix) => [ix.program, ...enc16(ix.accounts.length), ...ix.accounts, ...enc16(ix.data.length), ...ix.data]),
    ...tail,
  ]);
}

/** The read of the recorded opening `r` with its wire rewritten as `v` says, in both lookups. */
async function readAs(r: (typeof F.reads)[number], v: Variant) {
  const landedTx = answer<RpcTransaction>("getTransaction", [r.transaction, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "finalized" }]);
  const wire = rewrite(bytes(landedTx.transaction[0]), v);
  const rewritten: SvmReader = {
    ...reader,
    async transaction(signature, commitment) {
      const got = await reader.transaction(signature, commitment);
      return signature === r.transaction && "wire" in got ? { ...got, wire } : got;
    },
  };
  const tx = decodeSvmTx(wire);
  if ("code" in tx) throw new Error(tx.code);
  const keys = await svmReference(F.network, tx);
  if ("code" in keys) throw new Error(keys.code);
  const at = from(r, rewritten);
  const status = await READS[r.read]({ ...keys, h: r.h, payee: F.payee, ...at.ref }, at.reader, { act: "payment", finality: "finalized" });
  const buyer = keyString(tx.keys[tx.instructions.find((ix) => ix.data[0] === 1)!.accounts[0]!]!);
  return { status, buyer, keys };
}

/** The recorded open's deposit. */
function depositOf(r: (typeof F.reads)[number]): bigint {
  const landedTx = answer<RpcTransaction>("getTransaction", [r.transaction, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "finalized" }]);
  const tx = decodeSvmTx(bytes(landedTx.transaction[0]));
  if ("code" in tx) throw new Error(tx.code);
  const d = tx.instructions.find((ix) => ix.data[0] === 1)!.data;
  return new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(9, true);
}

/** The one entry of what moved: the deposit `amount` into the channel, its beneficiary `to`. */
const into = (r: (typeof F.reads)[number], to: string, amount: bigint) => ({ to, beneficiary: to, amount: amount.toString(), contract: r.channel, transaction: r.transaction, place: 0 });

const named = (status: unknown) => JSON.stringify(status, (_, x) => (typeof x === "bigint" ? x.toString() : x));

it.each(F.reads)("an open whose list takes all 10,000 bps for another account gives the payee seat no share, and is no payment to the payee; its twin, a list leaving a remainder, pays it: $name", async (r) => {
  const d = depositOf(r);
  const none = await readAs(r, { recipients: [[THIRD, 10_000]] });
  expect(none.status.state).not.toBe("settled");
  expect(named(none.status)).not.toContain(`"to":"${F.payee}"`);
  const half = await readAs(r, { recipients: [[THIRD, 5_000]] });
  expect(half.status).toMatchObject({ state: "settled", transaction: r.transaction, moved: [into(r, F.payee, d)] });
  expect(half.status).toHaveProperty("moved.length", 1);
  // A remainder of 1 bps is a share above zero, whatever the deposit: no arithmetic on it.
  const dust = await readAs(r, { deposit: 5n, recipients: [[THIRD, 9_999]] });
  expect(dust.status).toMatchObject({ state: "settled", moved: [into(r, F.payee, 5n)] });
});

it.each(F.reads)("a payee listed above zero bps is paid, the deposit recorded whole as one entry, at any deposit; listed at zero bps it is not: $name", async (r) => {
  const d = depositOf(r);
  // The payee account a key of the buyer's, the payee listed at 1 bps and a third account the rest: the same answer at a
  // deposit of 9,999 and of 10,000.
  for (const deposit of [9_999n, 10_000n]) {
    const listed = await readAs(r, { payeeIsBuyer: true, deposit, recipients: [[F.payee, 1], [THIRD, 9_999]] });
    expect(listed.status).toMatchObject({ state: "settled", moved: [into(r, F.payee, deposit)] });
    expect(listed.status).toHaveProperty("moved.length", 1);
  }
  // The x402 stock shape: the payee account another's, the list the payee's whole.
  const stock = await readAs(r, { payeeIsBuyer: true, recipients: [[F.payee, 10_000]] });
  expect(stock.status).toMatchObject({ state: "settled", moved: [into(r, F.payee, d)] });
  // Listed at 0 bps beside a third account at 10,000: the open gives the payee no share.
  const zero = await readAs(r, { payeeIsBuyer: true, recipients: [[F.payee, 0], [THIRD, 10_000]] });
  expect(zero.status.state).not.toBe("settled");
  expect(named(zero.status)).not.toContain(`"to":"${F.payee}"`);
});

it.each(F.reads)("an open beside a request_close, or a second open, is no opening: $name", async (r) => {
  const requestClose = await readAs(r, { append: [{ data: [5], accounts: 2 }] });
  expect(requestClose.status.state).not.toBe("settled");
  const twoOpens = await readAs(r, { append: [{ data: [1, ...new Uint8Array(32)], accounts: 6 }] });
  expect(twoOpens.status.state).not.toBe("settled");
});
