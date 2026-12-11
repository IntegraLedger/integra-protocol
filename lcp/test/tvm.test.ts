// Runs the TON pairing's vector file through the tvm entry point. Every expected value is the file's, computed with
// pytoniq-core 0.2.0 and PyNaCl 1.6.2, except where a test names another source.
import { readFileSync } from "node:fs";
import { ed25519 } from "@noble/curves/ed25519.js";
import { Address, beginCell, type Builder, Cell, crc32c, Dictionary, loadCommonMessageInfoRelaxed, loadMessageRelaxed, loadStateInit, storeMessageRelaxed, storeStateInit } from "@ton/core";
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { counting } from "./fixtures/counting-reader.js";
import { rowsOf } from "./rows.js";
import { pairingOf } from "../src/index.js";
import { exactTvm, lcpComment, MAX_TVM_LISTED, tvmCarrier, tvmRequest, type TonTx, type TvmNetwork, type TvmReader, type TvmRef, type TvmSearch } from "../src/tvm.js";
import { ledgerReader, MASTERS, STRANGER, W5R1, type LedgerSpec, type LedgerTx } from "./tvm-ledger.js";
import { stockExact, stockOption } from "./stock-tvm.js";
import type { AtrHash } from "../src/core.js";
import type { PaymentRequired, PaymentRequirements } from "../src/x402.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-tvm.json", import.meta.url), "utf8"));
const H: AtrHash = V.fixed.H;
const O: PaymentRequirements = V.fixed.O;
const placed: PaymentRequirements = V.fixed.placed;
const seed = Uint8Array.from(Buffer.from(V.fixed.seedHex, "hex"));
const required: PaymentRequired = { x402Version: 2, resource: V.fixed.resource, accepts: [placed] };
const hashHex = (c: { hash(): Uint8Array }) => Buffer.from(c.hash()).toString("hex");
/** The request less its last 512 bits, the signature, with all its references: what the wallet's key signs. */
const unsignedOf = (c: Cell) => {
  const b = beginCell().storeBits(c.bits.substring(0, c.bits.length - 512));
  c.refs.forEach((r) => b.storeRef(r));
  return b.endCell();
};
/** The reference members a settlement message's own cells give, read with @ton/core: the signed hash, the sequence number and the state init's code hash. */
const keysOf = (root: Cell) => {
  const body = root.refs.at(-1)!;
  const init = root.refs.length === 2 ? loadStateInit(root.refs[0]!.beginParse()) : undefined;
  return {
    signedHash: `0x${hashHex(unsignedOf(body))}`,
    seqno: body.beginParse().skip(96).loadUint(32),
    ...(init?.code === undefined || init.code === null ? {} : { codeHash: `0x${hashHex(init.code)}` }),
  };
};
const affix = (h: string, a: { prefix: string; suffix: string }) => h.startsWith(a.prefix) && h.endsWith(a.suffix);
const choice = () => ({
  required,
  accepted: placed,
  wallet: V.fixed.wallet as string,
  walletId: V.fixed.walletId as number,
  seqno: V.fixed.seqno as number,
  jettonWallet: V.fixed.jettonWallet as string,
  attachNanotons: BigInt(V.fixed.attachNanotons),
  now: V.fixed.now as number,
});
const payment = (settlementBoc: string, accepted: PaymentRequirements = placed) => ({
  x402Version: 2,
  resource: V.fixed.resource,
  accepted,
  payload: { settlementBoc, asset: accepted.asset },
});
const signed = async () => {
  const u = await exactTvm.build(choice(), H);
  if ("refused" in u) throw new Error(u.code);
  const p = u.complete(ed25519.sign(u.request.hash, seed));
  if ("refused" in p) throw new Error(p.code);
  return p;
};

type Fixture = Omit<TonTx, "inBody"> & { inBody?: null };
/** A reader for recover: its one call, `byHash`, answers the row's body; the read's other calls fail. */
function readerFor(a: { inBodyHex?: string; byHash?: "reader-error" }): TvmReader {
  const none = async (): Promise<never> => {
    throw new ReaderError("transport");
  };
  return {
    network: V.V4.ref.network,
    byHash: async (h) => {
      if (a.byHash === "reader-error") throw new ReaderError("transport");
      if (a.inBodyHex === undefined) return null;
      return { hash: h, account: V.fixed.jettonWallet, aborted: false, finality: 2, outMsgs: [], inBody: Uint8Array.from(Buffer.from(a.inBodyHex, "hex")) };
    },
    byInBody: none,
    byInMessage: none,
    headUtime: none,
    indexed: none,
    walletState: none,
    transactions: none,
    jettonMaster: none,
    jettonWallet: none,
  };
}
const REF: TvmRef = V.V4.ref;
const Q = { act: "payment", finality: "finalized" } as const;
/** A search with range left, which the next call reads on from (read-status rule 13). */
const SEARCH = { state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] };
const UNPARSEABLE = { state: "unreadable", reason: "unparseable", foreign: [] };
/** The W5 wallet's transaction that took the request, settled at `finalized`. */


// A bag of cells written field by field in the layout TON's deserializer reads (ton-blockchain/ton crypto/vm/boc.cpp,
// BagOfCells::Info::parse_serialized_header and BagOfCells::deserialize), so that a test can give any field a value
// TON refuses. A cell is its two descriptor bytes, its stored hashes and depths when d1 says so, its data with the
// completion tag, and one index per reference. Cells are written parents first, and the CRC32C of every byte before
// it closes the bag.
type Written = { d1: number; d2: number; stored: Buffer; data: Buffer; refs: Written[] };
const u16 = (v: number) => Buffer.from([v >> 8, v & 255]);
function writtenOf(c: Cell, hashes = false, memo = new Map<string, Written>()): Written {
  const known = memo.get(hashHex(c));
  if (known !== undefined) return known;
  const n = c.bits.length;
  const data = Buffer.alloc(Math.ceil(n / 8));
  for (let i = 0; i < n; i++) if (c.bits.at(i)) data[i >> 3] = data[i >> 3]! | (0x80 >> (i & 7));
  if (n % 8 !== 0) data[n >> 3] = data[n >> 3]! | (0x80 >> (n & 7));
  // A cell stores the hash and depth of level 0 and of each level its mask sets, the hashes first.
  const levels = [0, 1, 2, 3].filter((l) => l === 0 || ((c.mask.value >> (l - 1)) & 1) === 1);
  const stored = Buffer.concat(hashes ? [...levels.map((l) => c.hash(l)), ...levels.map((l) => u16(c.depth(l)))] : []);
  const w: Written = {
    d1: c.refs.length + (c.isExotic ? 8 : 0) + (hashes ? 16 : 0) + c.mask.value * 32,
    d2: Math.floor(n / 8) + Math.ceil(n / 8),
    stored,
    data,
    refs: c.refs.map((r) => writtenOf(r, hashes, memo)),
  };
  memo.set(hashHex(c), w);
  return w;
}
const bigEndian = (v: number, size: number) => {
  const b = Buffer.alloc(size);
  for (let i = size - 1, x = v; i >= 0; i--, x = Math.floor(x / 256)) b[i] = x % 256;
  return b;
};
function bagOf(
  root: Written,
  h: { index?: boolean; cacheBits?: boolean; flipCache?: number; refSize?: number; offSize?: number; absent?: number; pastCells?: number[]; beforeCrc?: number[] } = {},
): string {
  const order: Written[] = [];
  const seen = new Set<Written>();
  const visit = (w: Written) => {
    if (seen.has(w)) return;
    seen.add(w);
    w.refs.forEach(visit);
    order.push(w);
  };
  visit(root);
  order.reverse();
  const at = new Map(order.map((w, i) => [w, i]));
  const refSize = h.refSize ?? 1;
  const offSize = h.offSize ?? 2;
  const named = order.map((w) => (w === root ? 1 : 0));
  const cells = order.map((w) => {
    const refs = w.refs.map((r) => {
      named[at.get(r)!]!++;
      return bigEndian(at.get(r)!, refSize);
    });
    return Buffer.concat([Buffer.from([w.d1, w.d2]), w.stored, w.data, ...refs]);
  });
  const past = Buffer.from(h.pastCells ?? []);
  const data = Buffer.concat([...cells, past]);
  const index: Buffer[] = [];
  let end = 0;
  for (let i = 0; h.index === true && i < cells.length; i++) {
    end += cells[i]!.length + (i === cells.length - 1 ? past.length : 0);
    const cached = named[i]! > 1 !== (h.flipCache === i);
    index.push(bigEndian(h.cacheBits === true ? end * 2 + (cached ? 1 : 0) : end, offSize));
  }
  const flags = (h.index === true ? 0x80 : 0) | 0x40 | (h.cacheBits === true ? 0x20 : 0) | refSize;
  const head = Buffer.concat([
    bigEndian(0xb5ee9c72, 4),
    Buffer.from([flags, offSize]),
    bigEndian(order.length, refSize),
    bigEndian(1, refSize),
    bigEndian(h.absent ?? 0, refSize),
    bigEndian(data.length, offSize),
    bigEndian(0, refSize),
  ]);
  const bag = Buffer.concat([head, ...index, data, Buffer.from(h.beforeCrc ?? [])]);
  return Buffer.concat([bag, crc32c(bag)]).toString("base64");
}

// The Jetton transfer at `path` under `root`, given a custom_payload, with every cell above it rebuilt. No read parses
// a custom_payload; the request's signature is left as it is, which bound does not verify.
const cellAt = (root: Cell, path: readonly number[]): Cell => path.reduce((c, i) => c.refs[i]!, root);
function replaced(c: Cell, path: readonly number[], to: Cell): Cell {
  if (path.length === 0) return to;
  const b = beginCell().storeBits(c.bits);
  c.refs.forEach((r, i) => b.storeRef(i === path[0] ? replaced(r, path.slice(1), to) : r));
  return b.endCell();
}
function paying(root: Cell, path: readonly number[], customPayload: Cell): Cell {
  const s = cellAt(root, path).beginParse();
  const op = s.loadUint(32);
  const queryId = s.loadUintBig(64);
  const amount = s.loadCoins();
  const destination = s.loadAddress();
  const response = s.loadMaybeAddress();
  if (s.loadMaybeRef() !== null) throw new Error("the transfer already carries a custom_payload");
  const forwardTon = s.loadCoins();
  if (!s.loadBit()) throw new Error("the forward payload is not a reference");
  const forward = s.loadRef();
  const transfer = beginCell()
    .storeUint(op, 32)
    .storeUint(queryId, 64)
    .storeCoins(amount)
    .storeAddress(destination)
    .storeAddress(response)
    .storeMaybeRef(customPayload)
    .storeCoins(forwardTon)
    .storeBit(1)
    .storeRef(forward)
    .endCell();
  return replaced(root, path, transfer);
}
const h32 = (k: number) => Buffer.alloc(32, k);
const leaf = beginCell().storeUint(0x5a, 8).endCell();
/** A pruned branch of `mask` (set bits running up from the lowest, which @ton/core builds), its hashes 0x11, 0x22 and 0x33 bytes. */
function prunedOf(mask: number, depth = 3): Cell {
  const count = [0, 1, 2].filter((i) => ((mask >> i) & 1) === 1).length;
  const b = beginCell().storeUint(1, 8).storeUint(mask, 8);
  for (let i = 0; i < count; i++) b.storeBuffer(h32(0x11 * (i + 1)));
  for (let i = 0; i < count; i++) b.storeUint(depth + i, 16);
  return b.endCell({ exotic: true });
}
const merkleProofOf = (child: Cell) =>
  beginCell().storeUint(3, 8).storeBuffer(child.hash(0)).storeUint(child.depth(0), 16).storeRef(child).endCell({ exotic: true });
/** `child` under an ordinary cell of one byte, then `n` Merkle proofs. */
const provenOf = (child: Cell, n: number) => {
  let c = beginCell().storeUint(0x5a, 8).storeRef(child).endCell();
  for (let i = 0; i < n; i++) c = merkleProofOf(c);
  return c;
};
const libraryOf = (refs: Cell[]) => {
  const b = beginCell().storeUint(2, 8).storeBuffer(h32(1));
  refs.forEach((r) => b.storeRef(r));
  return b.endCell({ exotic: true });
};

describe("x402-exact-tvm.json", () => {
  it("V1: the carrier comment and its BoC", () => {
    const c = lcpComment(H);
    if ("refused" in c) throw new Error(c.code);
    // The interface: "No function throws"; a value that is not a hash is x402's `payload-malformed`, as in `build`.
    for (const bad of ["0x12", H.slice(2)] as unknown as AtrHash[]) {
      expect(lcpComment(bad)).toEqual({ refused: true, code: "x402/payload-malformed" });
    }
    expect(c.bits.length).toBe(V.V1.expectCommentBits);
    expect(hashHex(c)).toBe(V.V1.expectCommentHash);
    const doc = exactTvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [O] }, H, V.fixed.link, O);
    if ("refused" in doc) throw new Error(doc.code);
    expect(doc.accepts[0]!.extra!["forwardPayload"]).toBe(V.V1.expectBoc);
    expect(doc.accepts[0]).toEqual(placed);
    expect(exactTvm.unplaced(doc.accepts[0]!)).toEqual(O);
    expect(doc.extensions?.["legalContext"]?.info).toEqual({ type: "sha256", value: H, legalContextUrl: V.fixed.link });
    const r = exactTvm.read(doc);
    if ("refused" in r) throw new Error(r.code);
    expect({ h: r.h, link: r.link, options: r.offer.options }).toEqual({ h: H, link: V.fixed.link, options: [placed] });
  });

  // expectSettlementBoc is pytoniq-core's settlement tree (V2's case); its body less the signature is the request whose
  // representation hash is expectRequestHash.
  it("V2: the request carries the W5 request its hash is over, and tvmRequest reads it to V2's members", async () => {
    const u = await exactTvm.build(choice(), H);
    if ("refused" in u) throw new Error(u.code);
    const oracle = unsignedOf(Cell.fromBase64(V.V2.expectSettlementBoc).refs.at(-1)!);
    expect(Cell.fromBase64(u.request.signedBoc).equals(oracle)).toBe(true);
    const r = tvmRequest(u.request.signedBoc, placed.network as TvmNetwork);
    if ("refused" in r) throw new Error(r.code);
    expect(Buffer.from(r.hash).toString("hex")).toBe(V.V2.expectRequestHash);
    expect(r).toMatchObject({
      walletId: V.fixed.walletId,
      validUntil: V.V3.expectReference.validUntil,
      seqno: V.fixed.seqno,
      jettonWallet: V.V3.expectReference.jettonWallet,
      attachNanotons: BigInt(V.fixed.attachNanotons),
      extraCurrencies: [],
      amount: placed.amount,
      payTo: placed.payTo,
      responseDestination: null,
      forwardTonAmount: "0",
      h: V.V3.expectBound,
    });
    expect("stateInit" in r || "customPayload" in r).toBe(false);
  });

  // The stock facilitator refuses a valid_until past its own clock plus maxTimeoutSeconds
  // (invalid_exact_tvm_payload_valid_until_too_far); the stock client signs now plus maxTimeoutSeconds less 5 above
  // 10 seconds, else half of it rounded up (@x402/tvm 2.30.0 and 2.31.0). build signs what the stock client signs, so a
  // buyer clock up to 5 seconds ahead of the facilitator's is still taken. The expected valid_until is the stock
  // client's own, read from the payment it writes for the same option at the same clock (V6's provider answers).
  it("build signs valid_until as the stock client does: now plus maxTimeoutSeconds less 5, or half of 10 or less rounded up", async () => {
    const at = async (maxTimeoutSeconds: number, now: number) => {
      const option = { ...placed, maxTimeoutSeconds };
      const u = await exactTvm.build({ ...choice(), required: { ...required, accepts: [option] }, accepted: option, now }, H);
      if ("refused" in u) throw new Error(u.code);
      const r = tvmRequest(u.request.signedBoc, placed.network as TvmNetwork);
      if ("refused" in r) throw new Error(r.code);
      return r.validUntil;
    };
    const now = V.fixed.now as number;
    const stockClient = async (t: number) => {
      const { out } = await stockExact(V.fixed.seedHex, { ...V.V6.presented.accepted, maxTimeoutSeconds: t }, now, V.V6.ton);
      const root = Cell.fromBase64((out.payload as { settlementBoc: string }).settlementBoc);
      return root.refs.at(-1)!.beginParse().skip(32 + 32).loadUint(32);
    };
    for (const t of [60, 300, 11, 10, 9, 2, 1]) expect([t, await at(t, now)]).toEqual([t, await stockClient(t)]);
    // Within the facilitator's bound (its clock plus maxTimeoutSeconds) for a buyer clock 5 seconds ahead of it, and
    // still in the future at its own clock; the vector's fixed now is 5 seconds on, so V2's signed bytes are unchanged.
    expect(await at(60, now)).toBeLessThanOrEqual(now - 5 + 60);
    expect(await at(1, now)).toBeGreaterThan(now);
    expect(await at(60, now)).toBe(V.V3.expectReference.validUntil);
  });

  it("V2: build gives the vector's cells, request hash and settlement root", async () => {
    const u = await exactTvm.build(choice(), H);
    if ("refused" in u) throw new Error(u.code);
    expect(u.request.kind).toBe("ton-w5");
    expect(Buffer.from(u.request.hash).toString("hex")).toBe(V.V2.expectRequestHash);
    const sig = ed25519.sign(u.request.hash, seed);
    expect(affix(Buffer.from(sig).toString("hex"), V.V2.expectSignature)).toBe(true);
    expect(ed25519.verify(sig, u.request.hash, Buffer.from(V.fixed.publicKey, "hex"))).toBe(true);
    const p = u.complete(sig);
    if ("refused" in p) throw new Error(p.code);
    const root = Cell.fromBoc(Buffer.from(p.payload.settlementBoc, "base64"))[0]!;
    expect(hashHex(root)).toBe(V.V2.expectSettlementRootHash);
    // The whole BoC is held byte for byte to expectSettlementBoc, pytoniq-core's serialization of the settlement tree
    // (V2's case); @ton/core reads it to the same root and writes it again, without an index and with CRC-32C, unchanged.
    const pytoniq = Cell.fromBase64(V.V2.expectSettlementBoc);
    expect(hashHex(pytoniq)).toBe(V.V2.expectSettlementRootHash);
    expect(pytoniq.toBoc({ idx: false, crc32: true }).toString("base64")).toBe(V.V2.expectSettlementBoc);
    expect(p.payload.settlementBoc).toBe(V.V2.expectSettlementBoc);
    const actions = root.refs[0]!.refs[0]!;
    const out = actions.refs[1]!;
    const body = out.refs[0]!;
    expect(affix(hashHex(actions), V.V2.expectActionsHash)).toBe(true);
    expect(affix(hashHex(out), V.V2.expectOutMessageHash)).toBe(true);
    expect(body.bits.length).toBe(V.V2.expectTransferBodyBits);
    expect(hashHex(body)).toBe(V.V2.expectTransferBodyHash);
    expect(p.payload.asset).toBe(placed.asset);
    expect(p.accepted).toEqual(placed);
  });

  it("V2b: an undeployed wallet's base64 state init rides as the message's init; bound still gives H", async () => {
    const W = V.V2b;
    const u = await exactTvm.build({ ...choice(), wallet: W.wallet, seqno: W.seqno, stateInit: W.stateInit }, H);
    if ("refused" in u) throw new Error(u.code);
    expect(Buffer.from(u.request.hash).toString("hex")).toBe(W.expectRequestHash);
    const sig = ed25519.sign(u.request.hash, seed);
    expect(Buffer.from(sig).toString("hex")).toBe(W.expectSignature);
    const p = u.complete(sig);
    if ("refused" in p) throw new Error(p.code);
    const root = Cell.fromBoc(Buffer.from(p.payload.settlementBoc, "base64"))[0]!;
    expect(hashHex(root)).toBe(W.expectSettlementRootHash);
    expect(hashHex(root.refs[0]!)).toBe(W.expectStateInitHash);
    expect(await exactTvm.bound(p)).toBe(H);
    const ref = await exactTvm.reference(p, O);
    if ("refused" in ref) throw new Error(ref.code);
    expect(ref.transferBodyHash).toBe(`0x${W.expectTransferBodyHash}`);
    expect(ref.requestBodyHash).toBe(`0x${W.expectRequestBodyHash}`);
    expect(ref.wallet).toBe(W.wallet);
    const asCell = await exactTvm.build({ ...choice(), wallet: W.wallet, seqno: W.seqno, stateInit: Cell.fromBase64(W.stateInit) }, H);
    if ("refused" in asCell) throw new Error(asCell.code);
    expect(Buffer.from(asCell.request.hash).toString("hex")).toBe(W.expectRequestHash);
    for (const row of rowsOf(W.refusals, "x402-exact-tvm.json V2b.refusals")) {
      expect([row.case, await exactTvm.build({ ...choice(), stateInit: row.stateInit }, H)]).toEqual([
        row.case,
        { refused: true, code: row.expect },
      ]);
    }
  });

  // From global version 15, TON deploys no account from a state init whose libraries dictionary is not empty
  // (ton-blockchain/ton crypto/block/transaction.cpp, unpack_msg_state, "libraries are not null"; doc/GlobalVersions.md,
  // version 15), so build refuses such a state init, as a base64 BoC and as a cell. A wallet already deployed ignores its
  // message's state init, so whether TON deploys the wallet is chain state, and bound reads a settlement message
  // carrying one: V2b's, with this row's state init as its init and the row's wallet, the init's hash, as its
  // destination. The row is the file's (pytoniq-core 0.2.0).
  it("V2b: build refuses a state init that holds libraries, and bound reads a settlement message carrying one", async () => {
    const R = V.V2b.nonCanonicalLibraries;
    const given = Cell.fromBase64(R.stateInit);
    expect(`0:${hashHex(given)}`).toBe(R.wallet);
    for (const stateInit of [R.stateInit, given]) {
      expect(await exactTvm.build({ ...choice(), wallet: R.wallet, seqno: V.V2b.seqno, stateInit }, H)).toEqual({ refused: true, code: R.expect });
    }
    const u = await exactTvm.build({ ...choice(), wallet: V.V2b.wallet, seqno: V.V2b.seqno, stateInit: V.V2b.stateInit }, H);
    if ("refused" in u) throw new Error(u.code);
    const p = u.complete(ed25519.sign(u.request.hash, seed));
    if ("refused" in p) throw new Error(p.code);
    // V2b's message with its destination and its init's cell replaced: its four flag bits, its source, the row's
    // wallet, then the rest of its info and its init and body bits as they are.
    const v2b = Cell.fromBase64(p.payload.settlementBoc);
    const s = v2b.beginParse();
    const flags = s.loadBits(4);
    const src = s.loadMaybeAddress();
    s.loadAddress();
    const rest = s.loadBits(s.remainingBits);
    const carryingInit = (init: Cell, wallet: string) =>
      beginCell().storeBits(flags).storeAddress(src).storeAddress(Address.parseRaw(wallet)).storeBits(rest).storeRef(init).storeRef(v2b.refs[1]!).endCell();
    expect(carryingInit(v2b.refs[0]!, V.V2b.wallet).equals(v2b)).toBe(true);
    const carrying = carryingInit(given, R.wallet);
    const b64 = carrying.toBoc({ idx: false, crc32: true }).toString("base64");
    expect(await exactTvm.bound(payment(b64))).toBe(H);
    const ref = await exactTvm.reference(payment(b64), O);
    if ("refused" in ref) throw new Error(ref.code);
    expect([ref.wallet, ref.requestBodyHash]).toEqual([R.wallet, `0x${V.V2b.expectRequestBodyHash}`]);
  });

  // From global version 10, TON deploys no account whose state init's fixed_prefix_length is above ConfigParam 43's
  // max_acc_fixed_prefix_length, 8 in the mainnet configuration @ton/sandbox 0.45.0 ships (ton-blockchain/ton
  // crypto/block/transaction.cpp at ed629c4, prepare_compute_phase, "too big fixed prefix length"). TON's emulator (ton
  // 8e6f091) deploys the payer's W5 wallet from V2b's code and data with a fixed prefix length of 8, its address the
  // init's hash, and sends the Jetton transfer; with 9 it skips the compute phase as a bad state and sends nothing.
  // build refuses such a state init. A wallet already deployed ignores its message's state init, so bound reads a
  // settlement message carrying one.
  it("V2b: build takes a state init whose fixed prefix length is at most the configuration's 8", async () => {
    const { code, data } = loadStateInit(Cell.fromBase64(V.V2b.stateInit).beginParse());
    const initOf = (prefix: number | null) =>
      (prefix === null ? beginCell().storeBit(0) : beginCell().storeBit(1).storeUint(prefix, 5)).storeBit(0).storeMaybeRef(code).storeMaybeRef(data).storeBit(0).endCell();
    const built = async (prefix: number | null, form: "cell" | "boc") => {
      const init = initOf(prefix);
      const stateInit = form === "cell" ? init : init.toBoc({ idx: false, crc32: true }).toString("base64");
      return exactTvm.build({ ...choice(), wallet: `0:${hashHex(init)}`, seqno: V.V2b.seqno, stateInit }, H);
    };
    for (const prefix of [null, 1, 8]) {
      for (const form of ["cell", "boc"] as const) {
        const u = await built(prefix, form);
        expect([prefix, form, "refused" in u ? u : "built"]).toEqual([prefix, form, "built"]);
      }
    }
    for (const prefix of [9, 30, 31]) {
      for (const form of ["cell", "boc"] as const) {
        expect([prefix, form, await built(prefix, form)]).toEqual([prefix, form, { refused: true, code: "x402/option-malformed" }]);
      }
    }
    const u = await built(8, "cell");
    if ("refused" in u) throw new Error(u.code);
    const p = u.complete(ed25519.sign(u.request.hash, seed));
    if ("refused" in p) throw new Error(p.code);
    const carrying = replaced(Cell.fromBase64(p.payload.settlementBoc), [0], initOf(9)).toBoc({ idx: false, crc32: true }).toString("base64");
    expect(await exactTvm.bound(payment(carrying))).toBe(H);
  });

  // TON deploys an account from a message's state init only when the init's representation hash is the account's
  // address, the first fixed_prefix_length bits aside, which may differ; the workchain is not part of the hash
  // (ton-blockchain/ton crypto/block/transaction.cpp at 8e6f091, check_in_msg_state_hash, "in_msg_state hash
  // mismatch"). TON's emulator (@ton/sandbox 0.45.0) deploys the published W5 code from such a state init and runs the
  // request for each wallet build takes here, and skips the compute phase as a bad state, sending nothing, for each
  // wallet build refuses (agreedRefusals rows 99 and 100). A wallet already deployed ignores its message's state init,
  // so bound reads a settlement message whose init does not hash to its destination.
  it("V2b: build takes a state init only for the wallet its hash names, the bits of its fixed prefix aside", async () => {
    const { code, data } = loadStateInit(Cell.fromBase64(V.V2b.stateInit).beginParse());
    const initOf = (prefix: number | null) =>
      (prefix === null ? beginCell().storeBit(0) : beginCell().storeBit(1).storeUint(prefix, 5)).storeBit(0).storeMaybeRef(code).storeMaybeRef(data).storeBit(0).endCell();
    const flipped = (hash: Uint8Array, bits: readonly number[]) => {
      const b = Buffer.from(hash);
      for (const i of bits) b[i >> 3] = b[i >> 3]! ^ (0x80 >> (i & 7));
      return b.toString("hex");
    };
    const cases: [string, number | null, string, boolean][] = [];
    for (const prefix of [null, 1, 8]) {
      const d = prefix ?? 0;
      const hash = initOf(prefix).hash();
      cases.push(
        [`fixed prefix ${prefix}: the init's hash`, prefix, `0:${flipped(hash, [])}`, true],
        [`fixed prefix ${prefix}: the init's hash on workchain -1`, prefix, `-1:${flipped(hash, [])}`, true],
        [`fixed prefix ${prefix}: its last bit flipped`, prefix, `0:${flipped(hash, [255])}`, false],
        [`fixed prefix ${prefix}: bit ${d}, the first past the fixed prefix, flipped`, prefix, `0:${flipped(hash, [d])}`, false],
        [`fixed prefix ${prefix}: another address`, prefix, V.fixed.wallet, false],
      );
      if (d > 0) {
        const inside = Array.from({ length: d }, (_, i) => i);
        cases.push([`fixed prefix ${prefix}: its first ${d} bits, the fixed prefix, flipped`, prefix, `0:${flipped(hash, inside)}`, true]);
      }
    }
    const got: unknown[] = [];
    const want: unknown[] = [];
    for (const [name, prefix, wallet, builds] of rowsOf(cases, "the wallets given with each state init", { exact: 17 })) {
      const init = initOf(prefix);
      for (const stateInit of [init, init.toBoc({ idx: false, crc32: true }).toString("base64")]) {
        const u = await exactTvm.build({ ...choice(), wallet, seqno: V.V2b.seqno, stateInit }, H);
        got.push([name, typeof stateInit, "refused" in u ? u : "built"]);
        want.push([name, typeof stateInit, builds ? "built" : { refused: true, code: "x402/option-malformed" }]);
      }
    }
    expect(got).toEqual(want);
    // V2b's settlement message with its destination's last bit flipped: its four flag bits, its source, that wallet,
    // then the rest of its info and its init and body as they are.
    const u = await exactTvm.build({ ...choice(), wallet: V.V2b.wallet, seqno: V.V2b.seqno, stateInit: V.V2b.stateInit }, H);
    if ("refused" in u) throw new Error(u.code);
    const p = u.complete(ed25519.sign(u.request.hash, seed));
    if ("refused" in p) throw new Error(p.code);
    const v2b = Cell.fromBase64(p.payload.settlementBoc);
    const s = v2b.beginParse();
    const flags = s.loadBits(4);
    const src = s.loadMaybeAddress();
    s.loadAddress();
    const rest = s.loadBits(s.remainingBits);
    const other = `0:${flipped(Buffer.from(V.V2b.expectStateInitHash, "hex"), [255])}`;
    const moved = beginCell().storeBits(flags).storeAddress(src).storeAddress(Address.parseRaw(other)).storeBits(rest).storeRef(v2b.refs[0]!).storeRef(v2b.refs[1]!).endCell();
    const b64 = moved.toBoc({ idx: false, crc32: true }).toString("base64");
    expect(await exactTvm.bound(payment(b64))).toBe(H);
    const ref = await exactTvm.reference(payment(b64), O);
    if ("refused" in ref) throw new Error(ref.code);
    expect([ref.wallet, ref.requestBodyHash]).toEqual([other, `0x${V.V2b.expectRequestBodyHash}`]);
  });

  // TL-B's MessageRelaxed: `init:(Maybe (Either StateInit ^StateInit))`, then the body. Read past the message's info,
  // the init is present as a reference, and that cell's hash is the address the wallet derives from its state init
  // (the file's `wallet`, computed with pytoniq-core 0.2.0 as x402's Python SDK 2.25.0 derives it), which is the
  // message's destination.
  it("V2b: the settlement message's init hashes to the address its state init derives", async () => {
    for (const row of [V.V2b]) {
      const u = await exactTvm.build({ ...choice(), wallet: row.wallet, seqno: V.V2b.seqno, stateInit: row.stateInit }, H);
      if ("refused" in u) throw new Error(u.code);
      const p = u.complete(ed25519.sign(u.request.hash, seed));
      if ("refused" in p) throw new Error(p.code);
      const s = Cell.fromBase64(p.payload.settlementBoc).beginParse();
      const info = loadCommonMessageInfoRelaxed(s);
      expect([s.loadBit(), s.loadBit()]).toEqual([true, true]);
      const init = s.loadRef();
      expect(`0:${hashHex(init)}`).toBe(row.wallet);
      expect(info.type === "internal" && info.dest.toRawString()).toBe(row.wallet);
    }
  });

  // TON reads an inbound message's `^StateInit` with `t_StateInitWithLibs.validate_ref` (ton-blockchain/ton
  // crypto/block/transaction.cpp, unpack_input_msg), and TLB::validate_ref_internal (crypto/tl/tlblib.cpp) accepts a
  // cell only when it is ordinary and read to its end (`cs.empty_ext()`), for the state init and for each cell of its
  // `library:(HashmapE 256 SimpleLib)` (crypto/block/block.tlb). Each state init below is V2b's, or V2b's code and data
  // with a libraries dictionary written cell by cell. V2b's builds and rides as given. Each change is
  // x402/option-malformed, as a cell and as a base64 BoC, and so is each well-formed libraries dictionary, since from
  // global version 15 TON deploys no account from a state init that holds one (crypto/block/transaction.cpp,
  // unpack_msg_state).
  it("V2b: build takes only a state init TON deploys a wallet from: one StateInitWithLibs without libraries", async () => {
    const { code, data } = loadStateInit(Cell.fromBase64(V.V2b.stateInit).beginParse());
    const v2b = Cell.fromBase64(V.V2b.stateInit);
    const key = code!.hash();
    const lib = (b: Builder) => b.storeBit(0).storeRef(code!);
    const leaf = (n: number, edit: (b: Builder) => Builder = (b) => b) =>
      edit(lib(beginCell().storeUint(0b10, 2).storeUint(n, 9).storeBuffer(key))).endCell();
    // A fork at the root: a zero-length label, then two edges whose 255-bit labels end the key past its first bit.
    const fork = (edit: (b: Builder) => Builder = (b) => b) => {
      const half = lib(beginCell().storeUint(0b10, 2).storeUint(255, 8).storeUint(key[0]! & 0x7f, 7).storeBuffer(key.subarray(1))).endCell();
      return edit(beginCell().storeUint(0b10, 2).storeUint(0, 9).storeRef(half).storeRef(half)).endCell();
    };
    const init = (dict: Cell | null, edit: (b: Builder) => Builder = (b) => b) =>
      edit(beginCell().storeBit(0).storeBit(0).storeMaybeRef(code).storeMaybeRef(data).storeMaybeRef(dict)).endCell();
    const library = beginCell().storeUint(2, 8).storeBuffer(Buffer.alloc(32, 1)).endCell({ exotic: true });
    const good = [v2b];
    const bad: [string, Cell][] = [
      ["a well-formed libraries leaf", init(leaf(256))],
      ["a well-formed libraries fork", init(fork())],
      ["a bit after the fields", init(null, (b) => b.storeBit(1))],
      ["a reference after the fields", init(null, (b) => b.storeRef(beginCell().endCell()))],
      ["fixed_prefix_length cut short", beginCell().storeBit(1).storeUint(0, 3).endCell()],
      ["a libraries leaf with a bit after its SimpleLib", init(leaf(256, (b) => b.storeBit(1)))],
      ["a libraries leaf with a reference after its SimpleLib", init(leaf(256, (b) => b.storeRef(beginCell().endCell())))],
      ["a libraries fork with a bit after its two edges", init(fork((b) => b.storeBit(1)))],
      ["a libraries label longer than its key", init(leaf(257))],
      ["a libraries cell that is exotic", init(library)],
      ["a state init cell that is exotic", library],
    ];
    for (const given of good) {
      const u = await exactTvm.build({ ...choice(), wallet: `0:${hashHex(given)}`, stateInit: given }, H);
      if ("refused" in u) throw new Error(u.code);
      const p = u.complete(ed25519.sign(u.request.hash, seed));
      if ("refused" in p) throw new Error(p.code);
      expect(Cell.fromBase64(p.payload.settlementBoc).refs[0]!.equals(given)).toBe(true);
    }
    for (const [name, given] of bad) {
      for (const stateInit of [given, given.toBoc({ idx: false, crc32: true }).toString("base64")]) {
        expect([name, await exactTvm.build({ ...choice(), wallet: `0:${hashHex(given)}`, stateInit }, H)]).toEqual([name, { refused: true, code: "x402/option-malformed" }]);
      }
    }
  });

  // TON validates a message's state init with `validate_ref` at its default bound of 1,024 cells
  // (ton-blockchain/ton crypto/tl/tlblib.hpp, default_validate_max_cells; crypto/tl/tlblib.cpp, validate_ref_internal,
  // which counts every cell it reads, the state init's first): a dictionary cell counts each time a path reaches it.
  // A libraries dictionary whose forks each reference one child cell twice holds 2^f entries in f + 1 cells, and TON
  // reads 2^(f+1) - 1 of them; the dictionary @ton/core writes for the keys 0 to 511 has 1,023 cells on its paths, and
  // the one for 0 to 512 has 1,025. From global version 15, TON deploys no account from a state init that holds
  // libraries (crypto/block/transaction.cpp, unpack_msg_state), so build refuses each of these, within the 1,024 reads
  // (9 levels, 512 entries) and past them (10 and 30 levels, 513 entries). A settlement message carrying the 9-level
  // dictionary binds, and one carrying the 10-level dictionary is refused (the test of a message's state init below).
  it("V2b: build refuses a state init that holds libraries, within TON's 1,024 reads and past them", async () => {
    const { code, data } = loadStateInit(Cell.fromBase64(V.V2b.stateInit).beginParse());
    const init = (dict: Cell) => beginCell().storeBit(0).storeBit(0).storeMaybeRef(code).storeMaybeRef(data).storeMaybeRef(dict).endCell();
    const width = (n: number) => Math.ceil(Math.log2(n + 1));
    const shared = (forks: number) => {
      let node = beginCell().storeUint(0b10, 2).storeBit(0).storeRef(code!).endCell();
      for (let n = 1; n < forks; n++) node = beginCell().storeUint(0b10, 2).storeUint(0, width(n)).storeRef(node).storeRef(node).endCell();
      return init(beginCell().storeUint(0b11, 2).storeBit(0).storeUint(256 - forks, width(256)).storeRef(node).storeRef(node).endCell());
    };
    const plain = (entries: number) => {
      const d = Dictionary.empty(Dictionary.Keys.BigUint(256), {
        serialize: (v: Cell, b: Builder) => b.storeBit(0).storeRef(v),
        parse: (s) => s.loadRef(),
      });
      for (let i = 0; i < entries; i++) d.set(BigInt(i), code!);
      return init(beginCell().storeDictDirect(d).endCell());
    };
    const malformed = { refused: true, code: "x402/option-malformed" };
    const cases = [
      ["9 levels of shared forks", shared(9)],
      ["10 levels of shared forks", shared(10)],
      ["30 levels of shared forks", shared(30)],
      ["512 plain entries", plain(512)],
      ["513 plain entries", plain(513)],
    ] as const;
    for (const [name, given] of cases) {
      expect([name, await exactTvm.build({ ...choice(), wallet: `0:${hashHex(given)}`, stateInit: given }, H)]).toEqual([name, malformed]);
    }
  });

  it("V3: bound and reference, and each refusal", async () => {
    const p = await signed();
    expect(await exactTvm.bound(p)).toBe(V.V3.expectBound);
    const ref = await exactTvm.reference(p, O);
    expect(ref).toEqual(V.V3.expectReference);
    expect(JSON.parse(JSON.stringify(ref))).toEqual(ref);
    const c = tvmCarrier(p.payload.settlementBoc, REF.network);
    if ("refused" in c) throw new Error(c.code);
    expect(c.h).toBe(H);
    for (const row of rowsOf(V.V3.refusals, "x402-exact-tvm.json V3.refusals")) {
      expect([row.case, await exactTvm.bound(payment(row.settlementBoc, row.accepted))]).toEqual([
        row.case,
        { refused: true, code: row.expect },
      ]);
    }
  });

  // TEP-74's text comment is 32 zero bits, then the text's UTF-8. The V3 refusal whose comment begins with a byte-order
  // mark is V2's settlement, read with @ton/core 0.63.1, with V1's comment cell replaced by one of 0x00000000, EF BB BF
  // (U+FEFF in UTF-8) and H's LCP string, signed with fixed.seedHex; its option's forwardPayload holds the same cell.
  it("V3: the refusal whose comment begins with a byte-order mark is V2's settlement with only its comment changed", async () => {
    const row = V.V3.refusals.find((r: { case: string }) => r.case.startsWith("a comment of 0x00000000, a byte-order mark"));
    const led = Cell.fromBase64(row.accepted.extra.forwardPayload);
    const s = led.beginParse();
    expect([s.loadUint(32), led.refs.length]).toEqual([0, 0]);
    expect(s.loadBuffer(s.remainingBits / 8).toString("hex")).toBe(`efbbbf${Buffer.from(`lcp:sha256:${H}`, "utf8").toString("hex")}`);
    const withRefs = (b: Builder, refs: Cell[]) => (refs.forEach((r) => b.storeRef(r)), b);
    const swap = (c: Cell, from: Cell, to: Cell): Cell =>
      c.equals(from) ? to : withRefs(beginCell().storeBits(c.bits), c.refs.map((r) => swap(r, from, to))).endCell();
    const unsigned = (c: Cell) => withRefs(beginCell().storeBits(c.bits.substring(0, c.bits.length - 512)), c.refs).endCell();
    const root = Cell.fromBase64(row.settlementBoc);
    const v2 = Cell.fromBase64((await signed()).payload.settlementBoc);
    expect(root.bits.equals(v2.bits)).toBe(true);
    const request = unsigned(root.refs.at(-1)!);
    expect(request.equals(swap(unsigned(v2.refs.at(-1)!), Cell.fromBase64(V.V1.expectBoc), led))).toBe(true);
    const signature = root.refs.at(-1)!.beginParse().skip(request.bits.length).loadBuffer(64);
    expect(ed25519.verify(signature, request.hash(), ed25519.getPublicKey(seed))).toBe(true);
    expect({ ...row.accepted, extra: { ...row.accepted.extra, forwardPayload: undefined } }).toEqual({
      ...placed,
      extra: { ...placed.extra, forwardPayload: undefined },
    });
  });

  // bound and reference hold the echoed option to the filter read applies. An option whose amount is not a Jetton
  // amount or whose timeout is not a positive integer (x402's PaymentRequirements: `amount` a string of atomic units,
  // `maxTimeoutSeconds` a number of seconds; build writes both into the request) is one pairingOf, read and build
  // refuse, so bound and reference refuse V2's payment under it with `tvm/option-malformed`, the code advertise and
  // build give, while under the placed option they give the file's H (FIPS 180-2's "abc") and V3's keys.
  it("V3: bound and reference refuse V2's payment under an option read does not offer", async () => {
    const p = await signed();
    expect(await exactTvm.bound({ ...p, accepted: placed })).toBe(V.V3.expectBound);
    expect(await exactTvm.reference({ ...p, accepted: placed }, O)).toEqual(V.V3.expectReference);
    const doc = exactTvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [O] }, H, V.fixed.link, O);
    if ("refused" in doc) throw new Error(doc.code);
    const { maxTimeoutSeconds: _timeout, ...untimed } = placed;
    const echoed = [
      { ...placed, amount: "abc" },
      { ...placed, amount: "1e3" },
      { ...placed, maxTimeoutSeconds: 0 },
      untimed as unknown as PaymentRequirements,
    ];
    for (const accepted of echoed) {
      expect(await exactTvm.bound({ ...p, accepted })).toEqual({ refused: true, code: "tvm/option-malformed" });
      expect(await exactTvm.reference({ ...p, accepted }, O)).toEqual({ refused: true, code: "tvm/option-malformed" });
      expect(pairingOf(accepted)).toBeUndefined();
      expect(exactTvm.read({ ...doc, accepts: [accepted] })).toEqual({ refused: true, code: "x402/no-payable-option" });
      const built = await exactTvm.build({ ...choice(), required: { ...required, accepts: [accepted] }, accepted }, H);
      expect(built).toEqual({ refused: true, code: "tvm/option-malformed" });
    }
    const unsponsored = { ...placed, extra: { ...placed.extra, areFeesSponsored: false } };
    expect(await exactTvm.bound({ ...p, accepted: unsponsored })).toEqual({ refused: true, code: "tvm/option-malformed" });
    expect(await exactTvm.reference({ ...p, accepted: unsponsored }, O)).toEqual({ refused: true, code: "tvm/option-malformed" });
  });

  // `unplaced` drops `extra.forwardPayload` alone, so the position at issue is compared as every other member is.
  it("issued: reference gives the position the option states, never the accepted's, and refuses a changed or malformed one", async () => {
    type Stated = { number: string; hash: string } | null;
    const stating = (o: PaymentRequirements, p: Stated): PaymentRequirements =>
      p === null ? o : { ...o, extra: { ...o.extra, legalContextPosition: p } };
    const p = await signed();
    const rows: { case: string; option: Stated; accepted: Stated; expect: Stated | string }[] = V.issued.rows;
    for (const row of rowsOf(rows, "x402-exact-tvm.json issued", { exact: 8 })) {
      const want =
        typeof row.expect === "string"
          ? { refused: true, code: row.expect }
          : { ...V.V3.expectReference, ...(row.expect === null ? {} : { position: { number: BigInt(row.expect.number), hash: row.expect.hash } }) };
      expect(await exactTvm.reference({ ...p, accepted: stating(placed, row.accepted) }, stating(O, row.option)), row.case).toEqual(want);
    }
  });

  // The entry point's interface: "No function throws". An exotic cell (TVM's library cell: type 2, then a 256-bit
  // hash) is not an ordinary cell, so each cell the read parses refuses one with the code of the check that reads it:
  // the settlement message, its body reference (TON's action phase reads a referenced body as an ordinary cell) and an
  // exotic action list `tvm/boc-malformed`, the action list's `prev`, which must be empty, `tvm/actions`, the outgoing
  // message and its Jetton transfer body `tvm/not-jetton-transfer`, and the comment `tvm/payload-not-lcp`.
  it("V3: an exotic cell the read parses is refused by the check that reads it, never a throw", async () => {
    const p = await signed();
    const root = Cell.fromBoc(Buffer.from(p.payload.settlementBoc, "base64"))[0]!;
    const library = beginCell().storeUint(2, 8).storeBuffer(Buffer.alloc(32, 1)).endCell({ exotic: true });
    const swap = (c: Cell, path: readonly number[]): Cell => {
      if (path.length === 0) return library;
      const b = beginCell().storeBits(c.bits);
      c.refs.forEach((r, i) => b.storeRef(i === path[0] ? swap(r, path.slice(1)) : r));
      return b.endCell();
    };
    const transfer = root.refs[0]!.refs[0]!.refs[1]!.refs[0]!;
    const comment = transfer.refs.findIndex((r) => r.bits.length === 32 + 8 * 77);
    for (const [path, code] of [
      [[], "tvm/boc-malformed"],
      [[0], "tvm/boc-malformed"],
      [[0, 0], "tvm/boc-malformed"],
      [[0, 0, 0], "tvm/actions"],
      [[0, 0, 1], "tvm/not-jetton-transfer"],
      [[0, 0, 1, 0], "tvm/not-jetton-transfer"],
      [[0, 0, 1, 0, comment], "tvm/payload-not-lcp"],
    ] as const) {
      const boc = swap(root, path).toBoc({ idx: false, crc32: true }).toString("base64");
      expect([path, await exactTvm.bound(payment(boc, p.accepted))]).toEqual([path, { refused: true, code }]);
    }
  });

  // W5 runs an internal message's body as a signed request when it begins with internal_signed (0x73696e74) and holds
  // at least 640 bits: the body's last 512 bits are the signature, and the rest, with all its references, is the signed
  // part, from which W5 reads the wallet id, valid_until, seqno, the action list's Maybe ^Cell and has_other_actions,
  // and nothing after has_other_actions 0 (ton-blockchain/wallet-contract-v5 contracts/wallet_v5.fc, recv_internal,
  // process_signed_request and process_actions). Each body here is V2's request written again with @ton/core 0.63.1,
  // signed with fixed.seedHex over its signed part, in V2's settlement. A form W5 sends the transfer from binds H, its
  // requestBodyHash the whole body's hash. A form W5 sends nothing from is refused. A signed part that ends before
  // has_other_actions is tvm/not-w5-signed, with an action list or without one, and two such forms are refused whatever
  // the signature's bits. TON's emulator (@ton/sandbox 0.45.0) running the published W5 code gives the same verdict on
  // each form: the V3b rows and agreedRefusals rows 84 to 98 and 101.
  it("the W5 request is read as W5's internal_signed path reads it, and nothing after has_other_actions 0 is read", async () => {
    const p = await signed();
    const root = Cell.fromBase64(p.payload.settlementBoc);
    const v2 = root.refs[0]!;
    const actions = v2.refs[0]!;
    const cell = (bits: string, refs: Cell[] = []) => {
      const b = beginCell();
      for (const bit of bits) b.storeBit(bit === "1");
      refs.forEach((r) => b.storeRef(r));
      return b.endCell();
    };
    const head = (op: number) => {
      const b = beginCell().storeUint(op, 32).storeUint(V.fixed.walletId, 32).storeUint(V.V3.expectReference.validUntil, 32);
      const s = b.storeUint(V.fixed.seqno, 32).endCell().bits;
      return Array.from({ length: s.length }, (_, i) => (s.at(i) ? "1" : "0")).join("");
    };
    const signedBody = (signedPart: Cell, signature?: Buffer) => {
      const b = beginCell().storeBits(signedPart.bits).storeBuffer(signature ?? Buffer.from(ed25519.sign(signedPart.hash(), seed)));
      signedPart.refs.forEach((r) => b.storeRef(r));
      return b.endCell();
    };
    // The op, wallet id, valid_until and seqno, then `fields` (default: the Maybe bit 1 and has_other_actions 0) and
    // `refs` (default: V2's action list), signed.
    const request = (o: { op?: number; fields?: string; refs?: Cell[]; signature?: Buffer } = {}) =>
      signedBody(cell(head(o.op ?? 0x73696e74) + (o.fields ?? "10"), o.refs ?? [actions]), o.signature);
    expect(request().equals(v2)).toBe(true);
    const settle = (body: Cell) => replaced(root, [0], body).toBoc({ idx: false, crc32: true }).toString("base64");
    const zeros = Buffer.alloc(64, 0);
    const ones = Buffer.alloc(64, 0xff);
    const library = libraryOf([]);
    const sends: [string, Cell][] = [
      ["one bit 1 after has_other_actions 0", request({ fields: "101" })],
      ["one bit 0 after has_other_actions 0", request({ fields: "100" })],
      ["64 bits after has_other_actions 0", request({ fields: `10${"01".repeat(32)}` })],
      ["one more reference after the action list", request({ refs: [actions, cell("")] })],
      ["three more references after the action list", request({ refs: [actions, cell(""), cell("1"), cell("01", [cell("")])] })],
      ["a library cell as one more reference after the action list", request({ refs: [actions, library] })],
      ["four bits and one more reference after has_other_actions 0", request({ fields: "100110", refs: [actions, cell("")] })],
    ];
    const v2Bits = head(0x73696e74) + "10";
    const nothing: [string, Cell, string][] = [
      ["a body of 16 bits", cell("0111001101101001", [actions]), "tvm/not-w5-signed"],
      ["op signed_external", request({ op: 0x7369676e }), "tvm/not-w5-signed"],
      ["op extension_action", request({ op: 0x6578746e }), "tvm/not-w5-signed"],
      ["a body of 639 bits", cell((v2Bits + "0".repeat(512)).slice(0, 639), [actions]), "tvm/not-w5-signed"],
      ["a body of 630 bits whose bits after seqno read as an empty list", cell((head(0x73696e74) + "00").padEnd(630, "0")), "tvm/not-w5-signed"],
      ["a body of 640 bits, signed", request({ fields: "" }), "tvm/not-w5-signed"],
      ["a body of 640 bits, its signature 64 zero bytes", request({ fields: "", signature: zeros }), "tvm/not-w5-signed"],
      ["a body of 640 bits, its signature 64 bytes 0xff", request({ fields: "", signature: ones }), "tvm/not-w5-signed"],
      ["the Maybe bit 1 and no reference", request({ refs: [] }), "tvm/not-w5-signed"],
      ["no has_other_actions bit, signed", request({ fields: "1" }), "tvm/not-w5-signed"],
      ["no has_other_actions bit, its signature 64 zero bytes", request({ fields: "1", signature: zeros }), "tvm/not-w5-signed"],
      ["no has_other_actions bit, its signature 64 bytes 0xff", request({ fields: "1", signature: ones }), "tvm/not-w5-signed"],
      ["the Maybe bit 0 and no has_other_actions bit", request({ fields: "0", refs: [] }), "tvm/not-w5-signed"],
      ["the Maybe bit 0: no action list", request({ fields: "00", refs: [] }), "tvm/actions"],
      ["has_other_actions 1 and nothing after", request({ fields: "11" }), "tvm/actions"],
    ];
    const got: unknown[] = [];
    const want: unknown[] = [];
    for (const [form, body] of sends) {
      const boc = settle(body);
      const c = tvmCarrier(boc, REF.network);
      const requestBodyHash = `0x${hashHex(body)}`;
      got.push([form, await exactTvm.bound(payment(boc)), await exactTvm.reference(payment(boc), O), "refused" in c ? c : [c.h, c.requestBodyHash]]);
      want.push([form, H, { ...V.V3.expectReference, requestBodyHash, signedHash: `0x${hashHex(unsignedOf(body))}` }, [H, requestBodyHash]]);
    }
    for (const [form, body, code] of nothing) {
      const boc = settle(body);
      got.push([form, await exactTvm.bound(payment(boc)), tvmCarrier(boc, REF.network)]);
      want.push([form, { refused: true, code }, { refused: true, code }]);
    }
    expect(rowsOf(got, "the forms above", { exact: 22 })).toEqual(want);
  });

  it("V5: advertise places H's comment in the stock server's one-zero-bit forward payload, and refuses every other", () => {
    const offer: PaymentRequirements = V.V5.placeholder.offered;
    expect(Cell.fromBase64(offer.extra!["forwardPayload"] as string).equals(beginCell().storeBit(0).endCell())).toBe(true);
    const placed5 = exactTvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [offer] }, H, V.fixed.link, offer);
    if ("refused" in placed5) throw new Error(placed5.code);
    expect(placed5.accepts).toEqual([V.V5.placeholder.expectPlaced]);
    expect(exactTvm.unplaced(offer)).toEqual(exactTvm.unplaced(V.V5.placeholder.expectPlaced));
    for (const row of rowsOf(V.V5.occupied, "x402-exact-tvm.json V5.occupied")) {
      const o = { ...offer, extra: { ...offer.extra, forwardPayload: row.forwardPayload } };
      const got = exactTvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [o] }, H, V.fixed.link, o);
      expect([row.case, "refused" in got ? got.code : got.accepts[0]]).toEqual([
        row.case,
        row.expect === "placed" ? V.V5.placeholder.expectPlaced : row.expect,
      ]);
    }
  });

  it("V5: build refuses an attached value above the stock settler's cap, and the action's send mode other than 1 or 3", async () => {
    for (const row of rowsOf(V.V5.cap, "x402-exact-tvm.json V5.cap")) {
      const accepted = row.forwardTonAmount === undefined ? placed : { ...placed, extra: { ...placed.extra, forwardTonAmount: row.forwardTonAmount } };
      const got = await exactTvm.build({ ...choice(), required: { ...required, accepts: [accepted] }, accepted, attachNanotons: BigInt(row.attachNanotons) }, H);
      const answer = "refused" in got ? got.code : "built";
      expect([row.attachNanotons, row.forwardTonAmount, answer]).toEqual([row.attachNanotons, row.forwardTonAmount, row.expect]);
      if (row.expectRequestHash !== undefined && !("refused" in got)) expect(Buffer.from(got.request.hash).toString("hex")).toBe(row.expectRequestHash);
    }
    for (const row of rowsOf(V.V5.sendModes, "x402-exact-tvm.json V5.sendModes")) {
      const p = payment(row.settlementBoc);
      const want = row.expect === "bound" ? H : { refused: true, code: row.expect };
      expect([row.mode, await exactTvm.bound(p), tvmCarrier(row.settlementBoc, REF.network)]).toEqual([
        row.mode,
        want,
        row.expect === "bound" ? expect.objectContaining({ h: H }) : want,
      ]);
    }
  });

  it("the floor, an amount of \"0\", is offered, built as a Jetton transfer of zero and bound (profile rule 8)", async () => {
    const offer = { ...O, amount: "0" };
    const doc = exactTvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [offer] }, H, V.fixed.link, offer);
    if ("refused" in doc) throw new Error(doc.code);
    const zero = { ...placed, amount: "0" };
    expect(doc.accepts).toEqual([zero]);
    expect(exactTvm.read(doc)).toEqual(expect.objectContaining({ h: H, offer: expect.objectContaining({ options: [zero] }) }));
    const u = await exactTvm.build({ ...choice(), required: doc, accepted: zero }, H);
    if ("refused" in u) throw new Error(u.code);
    const p = u.complete(ed25519.sign(u.request.hash, seed));
    if ("refused" in p) throw new Error(p.code);
    const out = Cell.fromBase64(p.payload.settlementBoc).refs.at(-1)!.refs[0]!.refs[1]!.beginParse();
    loadCommonMessageInfoRelaxed(out);
    out.skip(1);
    const transfer = out.loadBit() ? out.loadRef().beginParse() : out;
    expect([transfer.loadUint(32), transfer.skip(64).loadCoins()]).toEqual([0x0f8a7ea5, 0n]);
    expect(await exactTvm.bound(p)).toBe(H);
    expect(await exactTvm.reference(p, { ...O, amount: "0" })).toEqual(expect.objectContaining({ h: H, payee: O.payTo }));
  });

  it("V6: the stock client's payment from the stock server's option, H placed, binds H and gives the keys its cells hold", async () => {
    const v = V.V6;
    const offered = await stockOption(O, O.network);
    expect(offered).toEqual(V.V5.placeholder.offered);
    const doc = exactTvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [offered as PaymentRequirements] }, H, V.fixed.link, offered as PaymentRequirements);
    if ("refused" in doc) throw new Error(doc.code);
    expect(doc.accepts).toEqual([v.presented.accepted]);
    const { out, asked } = await stockExact(V.fixed.seedHex, v.presented.accepted, v.now, v.ton);
    expect(asked).toEqual(v.expectAsked);
    expect(out).toEqual({ x402Version: 2, payload: v.presented.payload });

    // The layout, read with @ton/core: the settlement message, the request it carries, its one action and that
    // action's message.
    const root = Cell.fromBase64(v.presented.payload.settlementBoc);
    const rs = root.beginParse();
    const info = loadCommonMessageInfoRelaxed(rs);
    if (info.type !== "internal") throw new Error(info.type);
    const [stateInit, requestByReference] = [rs.loadBit(), rs.loadBit()];
    const request = root.refs.at(-1)!;
    const rq = request.beginParse().skip(32 + 32);
    const [validUntil, seqno] = [rq.loadUint(32), rq.loadUint(32)];
    const action = request.refs[0]!.beginParse();
    expect([action.loadUint(32), action.loadRef().bits.length]).toEqual([0x0ec3c86d, 0]);
    const sendMode = action.loadUint(8);
    const out1 = request.refs[0]!.refs[1]!;
    const ms = out1.beginParse();
    const outInfo = loadCommonMessageInfoRelaxed(ms);
    if (outInfo.type !== "internal") throw new Error(outInfo.type);
    expect(ms.loadBit()).toBe(false);
    const transferInline = !ms.loadBit();
    const transfer = transferInline ? ms.asCell() : ms.loadRef();
    expect({
      wallet: info.dest.toRawString(),
      settlementBounce: info.bounce,
      settlementValue: String(info.value.coins),
      stateInit,
      requestByReference,
      sendMode,
      outBounce: outInfo.bounce,
      attachNanotons: String(outInfo.value.coins),
      transferInline,
    }).toEqual(v.expectLayout);
    const fees = v.ton.fees;
    expect(BigInt(v.expectLayout.attachNanotons)).toBe(7_100_000n + BigInt(fees.sourceFwd) + BigInt(fees.sourceCompute) + BigInt(fees.receiverCompute));
    const unsigned = unsignedOf(request);
    const signature = request.bits.substring(request.bits.length - 512, 512);
    expect(ed25519.verify(Uint8Array.from(Buffer.from(signature.toString(), "hex")), unsigned.hash(), Buffer.from(V.fixed.publicKey, "hex"))).toBe(true);
    expect({
      transferBodyHash: `0x${hashHex(transfer)}`,
      jettonWallet: outInfo.dest.toRawString(),
      requestBodyHash: `0x${hashHex(request)}`,
      signedHash: `0x${hashHex(unsigned)}`,
      wallet: info.dest.toRawString(),
      validUntil,
      seqno,
    }).toEqual({
      transferBodyHash: v.expectReference.transferBodyHash,
      jettonWallet: v.ton.jettonWallet,
      requestBodyHash: v.expectReference.requestBodyHash,
      signedHash: v.expectReference.signedHash,
      wallet: v.expectReference.wallet,
      validUntil: v.now + V.fixed.O.maxTimeoutSeconds - 5,
      seqno: v.ton.seqno,
    });
    expect(v.expectReference.transferBodyHash).toBe(V.V3.expectReference.transferBodyHash);

    expect(await exactTvm.bound(v.presented)).toBe(v.expectBound);
    expect(await exactTvm.reference(v.presented, offered as PaymentRequirements)).toEqual(v.expectReference);
    expect(tvmCarrier(v.presented.payload.settlementBoc, v.expectReference.network)).toEqual(expect.objectContaining({ h: v.expectBound }));
  });

  it("V2b: the reference of an undeployed wallet's payment names its state init's code hash", async () => {
    const u = await exactTvm.build({ ...choice(), wallet: V.V2b.wallet, seqno: V.V2b.seqno, stateInit: V.V2b.stateInit }, H);
    if ("refused" in u) throw new Error(u.code);
    const p = u.complete(ed25519.sign(u.request.hash, seed));
    if ("refused" in p) throw new Error(p.code);
    expect(await exactTvm.reference(p, O)).toEqual(V.V2b.expectReference);
  });

  it("V3b: a W5 request with bits or references after has_other_actions 0 binds H, its keys the vector's", async () => {
    for (const row of rowsOf(V.V3b.rows, "x402-exact-tvm.json V3b.rows", { exact: 6 })) {
      const pay = payment(row.settlementBoc);
      const c = tvmCarrier(row.settlementBoc, row.expectReference.network);
      expect([row.case, await exactTvm.bound(pay), await exactTvm.reference(pay, O)]).toEqual([row.case, row.expectBound, row.expectReference]);
      expect([row.case, "refused" in c ? c : [c.h, c.requestBodyHash, c.wallet, c.validUntil]]).toEqual([
        row.case,
        [row.expectBound, row.expectReference.requestBodyHash, row.expectReference.wallet, row.expectReference.validUntil],
      ]);
    }
  });

  // Each form is one TON's bag-of-cells deserialization refuses (ton-blockchain/ton crypto/vm/boc.cpp and
  // crypto/vm/cells/DataCell.cpp, at the function each names), written into V2's settlement and into its Jetton transfer
  // body. bound and tvmCarrier read the settlement and recover reads the body, and each refuses every form with
  // tvm/boc-malformed, while the same writer's bytes without a form bind H. TON's emulator (@ton/sandbox 0.45.0)
  // refuses each form's settlement with "Can't deserialize message boc".
  it("a settlement BoC TON's deserialization refuses is tvm/boc-malformed at bound and tvmCarrier, and its body tvm/unreadable at recover", async () => {
    const settlement = Cell.fromBase64((await signed()).payload.settlementBoc);
    const transferAt = [0, 0, 1, 0] as const;
    const body = cellAt(settlement, transferAt);
    const comment = Cell.fromBase64(V.V1.expectBoc);
    const withComment = (root: Cell, edit: (w: Written) => void) => {
      const memo = new Map<string, Written>();
      const w = writtenOf(root, false, memo);
      edit(memo.get(hashHex(comment))!);
      return bagOf(w);
    };
    const placeholder = beginCell().storeUint(0xc0ffee, 24).endCell();
    const forms: [string, (root: Cell, at: readonly number[]) => string][] = [
      // DataCell.cpp, CellChecker: a library cell is 264 bits with no reference.
      ["a library cell with a reference", (r, at) => bagOf(writtenOf(paying(r, at, libraryOf([leaf]))))],
      // CellChecker: a pruned branch's second byte is its level mask, from 1 to 7, and it is (2 + 34 × the mask's set
      // bits) × 8 bits long. @ton/core reads a 280-bit pruned branch (type, hash, depth) as one of mask 1.
      [
        "a pruned branch of 280 bits",
        (r, at) => bagOf(writtenOf(paying(r, at, merkleProofOf(beginCell().storeUint(1, 8).storeBuffer(h32(0x11)).storeUint(3, 16).endCell({ exotic: true }))))),
      ],
      // boc.cpp, CellSerializationInfo::create_data_cell: the level mask d1 gives is the one TON computes.
      ["a descriptor level mask of 1 on a cell of level 0", (r) => withComment(r, (w) => (w.d1 |= 0x20))],
      // create_data_cell: each stored hash and depth is the one TON computes.
      [
        "a stored representation hash with one bit flipped",
        (r) =>
          withComment(r, (w) => {
            const hash = Buffer.from(comment.hash());
            hash[0] = hash[0]! ^ 1;
            w.d1 |= 0x10;
            w.stored = Buffer.concat([hash, u16(0)]);
          }),
      ],
      // CellSerializationInfo::get_bits: a partial last byte holds a data bit before its completion tag.
      [
        "a padded last byte of 0x80",
        (r) =>
          withComment(r, (w) => {
            w.d2 += 1;
            w.data = Buffer.concat([w.data, Buffer.from([0x80])]);
          }),
      ],
      // BagOfCells::deserialize_cell: an index entry ends where its cell ends.
      ["an index entry one byte past its cell", (r) => bagOf(writtenOf(r), { index: true, pastCells: [0] })],
      // BagOfCells::deserialize: a cache bit is set exactly when two or more references, the root's counted, name the cell.
      ["a cache bit set on a cell named once", (r) => bagOf(writtenOf(r), { index: true, cacheBits: true, flipCache: 0 })],
      // std_boc_deserialize: the root is of level 0.
      ["a root of level 1", (r, at) => bagOf(writtenOf(paying(r, at, prunedOf(1))))],
      // CellChecker and CellTraits::max_depth: a cell's depth at each level is at most 1,024.
      ["a pruned branch whose stored depth is 1,025", (r, at) => bagOf(writtenOf(paying(r, at, merkleProofOf(prunedOf(1, 1025)))))],
      // CellSerializationInfo::init: a cell has at most four references.
      [
        "a library cell written with five references",
        (r, at) => {
          const memo = new Map<string, Written>();
          const w = writtenOf(paying(r, at, placeholder), false, memo);
          Object.assign(memo.get(hashHex(placeholder))!, {
            d1: 5 + 8,
            d2: 66,
            data: Buffer.concat([Buffer.from([2]), h32(1)]),
            refs: Array.from({ length: 5 }, () => writtenOf(leaf)),
          });
          return bagOf(w);
        },
      ],
      // BagOfCells::Info::parse_serialized_header: references of 1 to 4 bytes, offsets of 1 to 8, no more absent cells
      // than cells, and cache bits only with an index.
      ["references of 5 bytes", (r) => bagOf(writtenOf(r), { refSize: 5 })],
      ["offsets of 9 bytes", (r) => bagOf(writtenOf(r), { offSize: 9 })],
      ["255 absent cells", (r) => bagOf(writtenOf(r), { absent: 255 })],
      ["cache bits with no index", (r) => bagOf(writtenOf(r), { cacheBits: true })],
      // BagOfCells::deserialize: with no index, the cells fill the data the header counts.
      ["a data size one byte past the cells, with no index", (r) => bagOf(writtenOf(r), { pastCells: [0] })],
    ];
    const recovered = (boc: string) =>
      exactTvm.recover({ network: REF.network, tx: "x", option: O }, readerFor({ inBodyHex: Buffer.from(boc, "base64").toString("hex") }));
    expect(await exactTvm.bound(payment(bagOf(writtenOf(settlement))))).toBe(H);
    expect(await recovered(bagOf(writtenOf(body)))).toBe(H);
    const malformed = { refused: true, code: "tvm/boc-malformed" };
    // recover reads the body from the reader, so a body TON would not deserialize is an answer out of the reader's form.
    const unreadable = { refused: true, code: "tvm/unreadable" };
    for (const [name, form] of rowsOf(forms, "the forms TON's deserialization refuses", { exact: 15 })) {
      const boc = form(settlement, transferAt);
      expect([name, await exactTvm.bound(payment(boc))]).toEqual([name, malformed]);
      expect([name, tvmCarrier(boc, REF.network)]).toEqual([name, malformed]);
      expect([name, await recovered(form(body, []))]).toEqual([name, unreadable]);
    }
  });

  // TON takes a bag's CRC32C from the input's last four bytes and reads the cells to the data size its header gives
  // (ton-blockchain/ton crypto/vm/boc.cpp, BagOfCells::deserialize), so a byte between the cells and the CRC32C is
  // read past. TON's emulator (@ton/sandbox 0.45.0) deserializes such a settlement, and lcp reads it as V2's.
  it("a settlement BoC with a byte between its cells and its CRC32C reads as V2's", async () => {
    const settlement = Cell.fromBase64((await signed()).payload.settlementBoc);
    const boc = bagOf(writtenOf(settlement), { beforeCrc: [0] });
    expect(await exactTvm.bound(payment(boc))).toBe(H);
    expect(await exactTvm.reference(payment(boc), O)).toEqual(V.V3.expectReference);
    const c = tvmCarrier(boc, REF.network);
    if ("refused" in c) throw new Error(c.code);
    expect([c.h, c.requestBodyHash]).toEqual([H, V.V3.expectReference.requestBodyHash]);
    const body = bagOf(writtenOf(cellAt(settlement, [0, 0, 1, 0])), { beforeCrc: [0] });
    const reader = readerFor({ inBodyHex: Buffer.from(body, "base64").toString("hex") });
    expect(await exactTvm.recover({ network: REF.network, tx: "x", option: O }, reader)).toBe(H);
  });

  // A pruned branch's level mask need not set its bits from the lowest up: under two Merkle proofs, one of mask 2 is a
  // cell TON reads and sends (fixtures/tvm-pruned-branch-mask-2.json gives how TON runs it). bound binds that
  // settlement, and reference gives the hashes TON's HASHCU gives. For masks 1, 3 and 7, which @ton/core builds, the
  // Jetton transfer body is written with each cell's hashes and depths at every level as @ton/core computes them,
  // and the read checks each against its own as TON does (CellSerializationInfo::create_data_cell): recover reads it.
  // For masks 1 and 3, whose settlement has at most two Merkle levels, reference gives @ton/core's hashes too.
  it("a pruned branch of each level mask is hashed as TON hashes it", async () => {
    const F = JSON.parse(readFileSync(new URL("./fixtures/tvm-pruned-branch-mask-2.json", import.meta.url), "utf8"));
    expect(await exactTvm.bound(payment(F.settlementBoc))).toBe(H);
    // @ton/core 0.63.1 cannot read a pruned branch of level mask 2, so the signed hash is the read's own, and the code
    // hash is the published W5R1 code's (w5r1-code.json), whose state init the fixture carries.
    const fixtureRef = await exactTvm.reference(payment(F.settlementBoc), O);
    expect(fixtureRef).toEqual({
      ...V.V3.expectReference,
      signedHash: (fixtureRef as TvmRef).signedHash,
      seqno: 0,
      codeHash: "0x20834b7b72b112147e1b2fb457b84e74d1a30f04f737d4f62a668e9552d2b72f",
      requestBodyHash: F.expectRequestBodyHash,
      transferBodyHash: F.expectTransferBodyHash,
      wallet: F.wallet,
      validUntil: F.validUntil,
    });
    const settlement = Cell.fromBase64((await signed()).payload.settlementBoc);
    const transferAt = [0, 0, 1, 0] as const;
    for (const [mask, proofs] of [[1, 1], [3, 2], [7, 3]] as const) {
      const root = paying(settlement, transferAt, provenOf(prunedOf(mask), proofs));
      const transfer = cellAt(root, transferAt);
      const reader = readerFor({ inBodyHex: Buffer.from(bagOf(writtenOf(transfer, true)), "base64").toString("hex") });
      expect([mask, await exactTvm.recover({ network: REF.network, tx: "x", option: O }, reader)]).toEqual([mask, H]);
      if (proofs > 2) continue;
      const ref = await exactTvm.reference(payment(root.toBoc({ idx: false, crc32: true }).toString("base64")), O);
      expect([mask, ref]).toEqual([mask, { ...V.V3.expectReference, ...keysOf(root), requestBodyHash: `0x${hashHex(root.refs[0]!)}`, transferBodyHash: `0x${hashHex(transfer)}` }]);
    }
  });

  // A wallet deployed from a code library carries a library cell as its state init's code. The state init rides
  // outside the signed request, and no read parses its code, so the payment is V2's: its request hash is V2's and
  // bound and reference give V3's values (pytoniq-core 0.2.0 and PyNaCl 1.6.2, as the file records).
  // Each read of a base64 BoC holds it to TON's deserialization: advertise's and the carriers' `extra.forwardPayload`,
  // and build's state init. Each form below leaves the root the cell that read expects, V1's comment or V2b's state
  // init, so only the bytes' form is refused: advertise answers tvm/carrier-occupied, bound and reference
  // tvm/carrier-mismatch, and build tvm/boc-malformed.
  it("every read of a base64 BoC refuses the forms TON's deserialization refuses", async () => {
    const comment = Cell.fromBase64(V.V1.expectBoc);
    const init = Cell.fromBase64(V.V2b.stateInit);
    const atRoot = (root: Cell, edit: (w: Written) => void, h: Parameters<typeof bagOf>[1] = {}) => {
      const w = writtenOf(root);
      edit(w);
      return bagOf(w, h);
    };
    const forms: [string, (root: Cell) => string][] = [
      ["a descriptor level mask of 1 on a cell of level 0", (r) => atRoot(r, (w) => (w.d1 |= 0x20))],
      [
        "a stored representation hash with one bit flipped",
        (r) =>
          atRoot(r, (w) => {
            const hash = Buffer.from(r.hash());
            hash[0] = hash[0]! ^ 1;
            w.d1 |= 0x10;
            w.stored = Buffer.concat([hash, u16(r.depth())]);
          }),
      ],
      ["an index entry one byte past its cell", (r) => atRoot(r, () => {}, { index: true, pastCells: [0] })],
      ["a cache bit set on a cell named once", (r) => atRoot(r, () => {}, { index: true, cacheBits: true, flipCache: 0 })],
      ["references of 5 bytes", (r) => atRoot(r, () => {}, { refSize: 5 })],
      ["offsets of 9 bytes", (r) => atRoot(r, () => {}, { offSize: 9 })],
      ["255 absent cells", (r) => atRoot(r, () => {}, { absent: 255 })],
      ["cache bits with no index", (r) => atRoot(r, () => {}, { cacheBits: true })],
      ["a data size one byte past the cells, with no index", (r) => atRoot(r, () => {}, { pastCells: [0] })],
    ];
    const p = await signed();
    const offered = (boc: string) => ({ ...O, extra: { ...O.extra, forwardPayload: boc } });
    const accepted = (boc: string) => ({ ...placed, extra: { ...placed.extra, forwardPayload: boc } });
    const doc = (o: PaymentRequirements): PaymentRequired => ({ x402Version: 2, resource: V.fixed.resource, accepts: [o] });
    expect(exactTvm.advertise(doc(offered(bagOf(writtenOf(comment)))), H, V.fixed.link, offered(bagOf(writtenOf(comment))))).not.toHaveProperty("refused");
    expect(await exactTvm.bound({ ...p, accepted: accepted(bagOf(writtenOf(comment))) })).toBe(H);
    expect(await exactTvm.build({ ...choice(), wallet: V.V2b.wallet, stateInit: bagOf(writtenOf(init)) }, H)).not.toHaveProperty("refused");
    for (const [name, form] of rowsOf(forms, "the forms TON's deserialization refuses at a root the read expects", { exact: 9 })) {
      const payload = form(comment);
      expect([name, exactTvm.advertise(doc(offered(payload)), H, V.fixed.link, offered(payload))]).toEqual([name, { refused: true, code: "tvm/carrier-occupied" }]);
      const mismatch = { refused: true, code: "tvm/carrier-mismatch" };
      expect([name, await exactTvm.bound({ ...p, accepted: accepted(payload) })]).toEqual([name, mismatch]);
      expect([name, await exactTvm.reference({ ...p, accepted: accepted(payload) }, O)]).toEqual([name, mismatch]);
      expect([name, await exactTvm.build({ ...choice(), wallet: V.V2b.wallet, stateInit: form(init) }, H)]).toEqual([name, { refused: true, code: "tvm/boc-malformed" }]);
    }
  });

  // A message is read as TON's action phase sends it (ton-blockchain/ton crypto/block/transaction.cpp at ed629c4,
  // try_action_send_msg; the configuration is mainnet's, as @ton/sandbox 0.45.0 ships it): the relayer's sends the
  // settlement message, and the W5 wallet's sends the outgoing one. Each case is V2's settlement with one field of one
  // message written bit by bit. A form TON refuses to send is tvm/boc-malformed on the settlement message and
  // tvm/not-jetton-transfer on the outgoing one; a form TON sends binds H, and reference names the address TON sends to.
  // TON's emulator (ton 8e6f091, whose address and message rules equal ed629c4's) gives the same verdict on each case's
  // own bytes, the probe's raw-bit messages. The action phase validates the value's Grams, and from global version 12
  // extra_flags, as a VarUInteger 16 in its shortest form (crypto/block/block-parse.cpp, VarUInteger::validate_skip): a
  // length whose first byte is zero is refused, while fwd_fee is not read from global version 8.
  it("a message is read as TON's action phase sends it: its addresses, value, extra currencies, extra_flags and body", async () => {
    const settlement = Cell.fromBase64((await signed()).payload.settlementBoc);
    const request = settlement.refs[0]!;
    const transfer = cellAt(settlement, [0, 0, 1, 0]);
    const wallet: string = V.fixed.wallet;
    const jetton: string = V.fixed.jettonWallet;
    const other = `0:${"12".repeat(32)}`;
    type Writes = (b: Builder) => Builder;
    const hashOf = (raw: string) => Buffer.from(raw.slice(raw.indexOf(":") + 1), "hex");
    const wcOf = (raw: string) => Number(raw.slice(0, raw.indexOf(":")));
    const anycast = (b: Builder, any: boolean) => (any ? b.storeBit(1).storeUint(1, 5).storeBit(0) : b.storeBit(0));
    const none: Writes = (b) => b.storeUint(0, 2);
    const extern: Writes = (b) => b.storeUint(1, 2).storeUint(8, 9).storeUint(0xff, 8);
    const std = (raw: string, any = false): Writes => (b) => anycast(b.storeUint(2, 2), any).storeInt(wcOf(raw), 8).storeBuffer(hashOf(raw));
    const addrVar = (raw: string, len = 256, any = false): Writes => (b) => {
      anycast(b.storeUint(3, 2), any).storeUint(len, 9).storeInt(wcOf(raw), 32);
      const bits = BigInt(`0x${hashOf(raw).toString("hex")}`);
      return len <= 256 ? b.storeUint(bits >> BigInt(256 - len), len) : b.storeUint(bits, 256).storeUint(0, len - 256);
    };
    // A VarUInteger 16 (block.tlb's Grams and extra_flags) written with its value in `bytes` bytes, the leading ones zero.
    const wide = (value: bigint, bytes: number): Writes => (b) => b.storeUint(bytes, 4).storeUint(value, bytes * 8);
    const grams = (v: bigint | number | Writes): Writes => (typeof v === "function" ? v : (b) => b.storeCoins(v));
    const message = (k: { src?: Writes; dest: Writes; value?: bigint | Writes; bounce?: boolean; extra?: Cell; flags?: number | Writes; fwd?: Writes; init?: Cell; inline?: boolean; body: Cell; tail?: boolean }) => {
      const b = beginCell().storeBit(0).storeBit(1).storeBit(k.bounce ?? false).storeBit(0);
      grams(k.value ?? 0n)(k.dest((k.src ?? none)(b))).storeMaybeRef(k.extra ?? null);
      grams(k.fwd ?? 0)(grams(k.flags ?? 0)(b)).storeUint(0, 64).storeUint(0, 32);
      if (k.init === undefined) b.storeBit(0);
      else if (k.inline === true) b.storeBit(1).storeBit(0).storeSlice(k.init.beginParse());
      else b.storeBit(1).storeBit(1).storeRef(k.init);
      b.storeBit(1).storeRef(k.body);
      return (k.tail === true ? b.storeBit(1) : b).endCell();
    };
    const root = (k: Partial<Parameters<typeof message>[0]>) => message({ dest: std(wallet), body: request, ...k });
    const out = (k: Partial<Parameters<typeof message>[0]>) =>
      replaced(settlement, [0, 0, 1], message({ dest: std(jetton), value: BigInt(V.fixed.attachNanotons), bounce: true, body: transfer, ...k }));
    // A library cell (exotic type 2 and a 256-bit hash): TL-B validation reads a referenced body as an ordinary cell.
    const library = beginCell().storeUint(2, 8).storeBuffer(h32(1)).endCell({ exotic: true });
    // A HashmapE 32 (VarUInteger 32) root of one leaf: key 1, value 5.
    const currency = beginCell().storeUint(0b10, 2).storeUint(32, 6).storeUint(1, 32).storeUint(1, 5).storeUint(5, 8).endCell();
    const at = (wc: number, raw: string) => `${wc}:${raw.slice(raw.indexOf(":") + 1)}`;
    const bound = async (c: Cell) => exactTvm.bound(payment(c.toBoc({ idx: false, crc32: true }).toString("base64")));
    const sends: [string, Cell, { wallet: string; jettonWallet: string }][] = [
      ["V2's settlement, written here", root({}), { wallet, jettonWallet: jetton }],
      ["the settlement's src, an addr_std on workchain 0 (TON sends it when that account relays it)", root({ src: std(other) }), { wallet, jettonWallet: jetton }],
      ["the settlement's dest, an addr_var of 256 bits on workchain 0", root({ dest: addrVar(wallet) }), { wallet, jettonWallet: jetton }],
      ["the settlement's dest on the masterchain", root({ dest: std(at(-1, wallet)) }), { wallet: at(-1, wallet), jettonWallet: jetton }],
      ["the settlement's extra_flags of 3", root({ flags: 3 }), { wallet, jettonWallet: jetton }],
      ["the settlement's fwd_fee of 0 in one byte (TON reads no fwd_fee from global version 8)", root({ fwd: wide(0n, 1) }), { wallet, jettonWallet: jetton }],
      ["the outgoing fwd_fee of 0 in one byte", out({ fwd: wide(0n, 1) }), { wallet, jettonWallet: jetton }],
      ["the outgoing src, the W5 wallet's own addr_std", out({ src: std(wallet) }), { wallet, jettonWallet: jetton }],
      ["the outgoing dest, an addr_var of 256 bits on workchain 0", out({ dest: addrVar(jetton) }), { wallet, jettonWallet: jetton }],
    ];
    for (const [name, c, keys] of sends) {
      expect([name, await bound(c)]).toEqual([name, H]);
      const ref = await exactTvm.reference(payment(c.toBoc({ idx: false, crc32: true }).toString("base64")), O);
      expect([name, ref]).toEqual([name, { ...V.V3.expectReference, ...keys, requestBodyHash: (ref as TvmRef).requestBodyHash, signedHash: (ref as TvmRef).signedHash }]);
    }
    const malformed = { refused: true, code: "tvm/boc-malformed" };
    const notTransfer = { refused: true, code: "tvm/not-jetton-transfer" };
    const refused: [string, Cell, unknown][] = [
      ["the settlement's src, an addr_extern (35)", root({ src: extern }), malformed],
      ["the settlement's src, an addr_var (35)", root({ src: addrVar(other) }), malformed],
      ["the settlement's src, an addr_std with anycast (35)", root({ src: std(other, true) }), malformed],
      ["the settlement's src, an addr_std on workchain 1 (35)", root({ src: std(at(1, other)) }), malformed],
      ["the settlement's dest, an addr_var of 256 bits with anycast (36)", root({ dest: addrVar(wallet, 256, true) }), malformed],
      ["the settlement's dest, an addr_var of 255 bits (36)", root({ dest: addrVar(wallet, 255) }), malformed],
      ["the settlement's dest, an addr_var of 256 bits on workchain 128 (36)", root({ dest: addrVar(at(128, wallet)) }), malformed],
      ["the settlement's dest, an addr_std on workchain 1 (36)", root({ dest: std(at(1, wallet)) }), malformed],
      ["the settlement's dest, an addr_std with anycast (36)", root({ dest: std(wallet, true) }), malformed],
      ["the settlement's extra currencies, one entry (44)", root({ extra: currency }), malformed],
      ["the settlement's extra_flags of 4 (45)", root({ flags: 4 }), malformed],
      ["the settlement's value of 0 in one byte (34)", root({ value: wide(0n, 1) }), malformed],
      ["the settlement's extra_flags of 0 in one byte (45)", root({ flags: wide(0n, 1) }), malformed],
      ["the settlement's extra_flags of 3 in two bytes (45)", root({ flags: wide(3n, 2) }), malformed],
      ["the settlement's body reference, then one bit (TL-B)", root({ tail: true }), malformed],
      ["the settlement's body reference, a library cell (TL-B, 34)", root({ body: library }), malformed],
      ["the outgoing src, another account's addr_std (35)", out({ src: std(other) }), notTransfer],
      ["the outgoing src, the W5 wallet's address as an addr_var (35)", out({ src: addrVar(wallet) }), notTransfer],
      ["the outgoing dest, an addr_std with anycast (36)", out({ dest: std(jetton, true) }), notTransfer],
      ["the outgoing dest, an addr_std on workchain 1 (36)", out({ dest: std(at(1, jetton)) }), notTransfer],
      ["the outgoing dest, an addr_var of 264 bits (36)", out({ dest: addrVar(jetton, 264) }), notTransfer],
      ["the outgoing extra currencies, one entry (44)", out({ extra: currency }), notTransfer],
      ["the outgoing extra_flags of 4 (45)", out({ flags: 4 }), notTransfer],
      ["the outgoing value with a leading zero byte (34)", out({ value: wide(BigInt(V.fixed.attachNanotons), 8) }), notTransfer],
      ["the outgoing extra_flags of 0 in one byte (45, skipped under mode 3)", out({ flags: wide(0n, 1) }), notTransfer],
      ["the outgoing body reference, then one bit (TL-B)", out({ tail: true }), notTransfer],
      ["the outgoing body reference, a library cell (TL-B, 34)", out({ body: library }), notTransfer],
    ];
    for (const [name, c, want] of rowsOf(refused, "the message forms TON's action phase refuses to send", { exact: 27 })) {
      expect([name, await bound(c)]).toEqual([name, want]);
      expect([name, tvmCarrier(c.toBoc({ idx: false, crc32: true }).toString("base64"), REF.network)]).toEqual([name, want]);
    }
  });

  // TON validates a sent message's state init as one StateInitWithLibs within 1,024 cell reads
  // (block::tlb::validate_message_relaxed_libs), and a dictionary edge's label is at most its key's bits (TL-B's
  // `hm_edge {n = (~m) + l}`), for every dictionary the message holds; it refuses a message whose init and body nest
  // Merkle proofs or updates three deep (max_allowed_merkle_depth, transaction.cpp:2894, result 40). Each placement:
  // the settlement's init by reference and inline, the outgoing message's init, the extra currencies, and a
  // custom_payload. The emulator refuses each to send (result 34, or 40 for Merkle depth), and sends the 9-level
  // dictionary and two Merkle levels.
  it("a message's state init, dictionaries and Merkle depth are read as TON validates them, on both messages", async () => {
    const settlement = Cell.fromBase64((await signed()).payload.settlementBoc);
    const v2b = Cell.fromBase64(V.V2b.stateInit);
    const { code, data } = loadStateInit(v2b.beginParse());
    const withLibraries = (dict: Cell) => beginCell().storeBit(0).storeBit(0).storeMaybeRef(code).storeMaybeRef(data).storeMaybeRef(dict).endCell();
    const width = (n: number) => Math.ceil(Math.log2(n + 1));
    const shared = (forks: number) => {
      let node = beginCell().storeUint(0b10, 2).storeBit(0).storeRef(code!).endCell();
      for (let n = 1; n < forks; n++) node = beginCell().storeUint(0b10, 2).storeUint(0, width(n)).storeRef(node).storeRef(node).endCell();
      return beginCell().storeUint(0b11, 2).storeBit(0).storeUint(256 - forks, width(256)).storeRef(node).storeRef(node).endCell();
    };
    const library = libraryOf([]);
    // A fork whose hml_long label, of `l` bits, is longer than its key of `n` bits, over two library cells: @ton/core
    // reads past it, and TON's TL-B refuses it.
    const longLabel = (n: number, l: number) => {
      const b = beginCell().storeUint(0b10, 2).storeUint(l, width(n));
      for (let i = 0; i < l; i++) b.storeBit(0);
      return b.storeRef(library).storeRef(library).endCell();
    };
    // An hml_same leaf of `n` bits holding a SimpleLib, and a fork of label 0 (hml_short) over two edges.
    const libLeaf = (n: number) => beginCell().storeUint(0b11, 2).storeBit(1).storeUint(n, width(n)).storeBit(1).storeRef(leaf).endCell();
    const fork = (a: Cell, b: Cell) => beginCell().storeUint(0, 2).storeRef(a).storeRef(b).endCell();
    const rootWith = (edit: (b: Builder) => Builder) => {
      const s = settlement.beginParse();
      // V2's settlement ends with its init's `nothing$0` and its body's `right$1`.
      const b = beginCell().storeBits(s.loadBits(s.remainingBits - 2));
      return edit(b).endCell();
    };
    const request = settlement.refs[0]!;
    const initRef = (init: Cell) => rootWith((b) => b.storeBit(1).storeBit(1).storeRef(init).storeBit(1).storeRef(request));
    const initInline = (init: Cell) => rootWith((b) => b.storeBit(1).storeBit(0).storeSlice(init.beginParse()).storeBit(1).storeRef(request));
    const outInit = (init: Cell) => {
      const out = cellAt(settlement, [0, 0, 1]);
      const s = out.beginParse();
      const b = beginCell().storeBits(s.loadBits(s.remainingBits - 2));
      return replaced(settlement, [0, 0, 1], b.storeBit(1).storeBit(1).storeRef(init).storeBit(1).storeRef(out.refs[0]!).endCell());
    };
    const extraCurrencies = (dict: Cell) => {
      const s = settlement.beginParse();
      const head = s.loadBits(4 + 2 + 267);
      s.loadCoins();
      s.loadBit();
      return beginCell().storeBits(head).storeCoins(0).storeBit(1).storeRef(dict).storeBits(s.loadBits(s.remainingBits)).storeRef(request).endCell();
    };
    const outExtra = (dict: Cell) => {
      const out = cellAt(settlement, [0, 0, 1]);
      const s = out.beginParse();
      const head = s.loadBits(4 + 2 + 267);
      const value = s.loadCoins();
      s.loadBit();
      const rebuilt = beginCell().storeBits(head).storeCoins(value).storeBit(1).storeRef(dict).storeBits(s.loadBits(s.remainingBits)).storeRef(out.refs[0]!);
      return replaced(settlement, [0, 0, 1], rebuilt.endCell());
    };
    const proven = (n: number) => provenOf(leaf, n);
    const malformed = { refused: true, code: "tvm/boc-malformed" };
    const notTransfer = { refused: true, code: "tvm/not-jetton-transfer" };
    const read = async (c: Cell) => {
      const p = payment(c.toBoc({ idx: false, crc32: true }).toString("base64"));
      return [await exactTvm.bound(p), await exactTvm.reference(p, O)];
    };
    for (const [name, c] of [
      ["9 levels of shared forks, by reference", initRef(withLibraries(shared(9)))],
      ["9 levels of shared forks, inline", initInline(withLibraries(shared(9)))],
      ["two Merkle levels in a custom_payload", paying(settlement, [0, 0, 1, 0], proven(2))],
    ] as const) {
      expect([name, (await read(c))[0]]).toEqual([name, H]);
    }
    for (const [name, c, want] of rowsOf(
      [
        ["10 levels of shared forks, by reference", initRef(withLibraries(shared(10))), malformed],
        ["10 levels of shared forks, inline", initInline(withLibraries(shared(10))), malformed],
        ["10 levels of shared forks, the outgoing init", outInit(withLibraries(shared(10))), notTransfer],
        ["a libraries label of 257 bits at key length 256", initRef(withLibraries(longLabel(256, 257))), malformed],
        ["a libraries label of 257 bits at key length 256, inline", initInline(withLibraries(longLabel(256, 257))), malformed],
        ["a libraries label of 255 bits at key length 254", initRef(withLibraries(fork(fork(longLabel(254, 255), libLeaf(254)), libLeaf(255)))), malformed],
        ["a libraries label of 257 bits, the outgoing init", outInit(withLibraries(longLabel(256, 257))), notTransfer],
        ["an extra-currency label of 40 bits at key length 32", extraCurrencies(longLabel(32, 40)), malformed],
        ["an extra-currency label of 40 bits at key length 32, the outgoing message", outExtra(longLabel(32, 40)), notTransfer],
        ["a libraries label of 255 bits at key length 254, a right grandchild", initRef(withLibraries(fork(libLeaf(255), fork(libLeaf(254), longLabel(254, 255))))), malformed],
        ["three Merkle levels in a custom_payload", paying(settlement, [0, 0, 1, 0], proven(3)), malformed],
        ["three Merkle levels in the settlement's init code", initRef(beginCell().storeBit(0).storeBit(0).storeMaybeRef(proven(3)).storeMaybeRef(data).storeBit(0).endCell()), malformed],
        ["three Merkle levels in the outgoing init code", outInit(beginCell().storeBit(0).storeBit(0).storeMaybeRef(proven(3)).storeBit(0).storeBit(0).endCell()), malformed],
      ] as const,
      "the state inits, dictionaries and Merkle depths TON refuses to send",
      { exact: 13 },
    )) {
      expect([name, await read(c)]).toEqual([name, [want, want]]);
    }
    for (const [name, levels, builds] of [
      ["two Merkle levels", 2, true],
      ["three Merkle levels", 3, false],
    ] as const) {
      const given = beginCell().storeBit(0).storeBit(0).storeMaybeRef(proven(levels)).storeMaybeRef(data).storeBit(0).endCell();
      const built = await exactTvm.build({ ...choice(), wallet: `0:${hashHex(given)}`, stateInit: given }, H);
      expect([name, "refused" in built ? built : "built"]).toEqual([name, builds ? "built" : { refused: true, code: "x402/option-malformed" }]);
    }
  });

  // As deep as the BoC's 32-level bound admits at each placement (30 levels inline, 29 by reference, 26 in the outgoing
  // message, over a library root of depth 0): TON's validation stops at its 1,024th read, and so does this read, for a
  // dictionary @ton/core's parseDict would walk on each of its 2^levels paths. No time bound is set here.
  it("a state init of shared forks as deep as the BoC's bounds admit is refused on both messages", async () => {
    const settlement = Cell.fromBase64((await signed()).payload.settlementBoc);
    const width = (n: number) => Math.ceil(Math.log2(n + 1));
    const init = (forks: number) => {
      let node = beginCell().storeUint(0b10, 2).storeBit(0).storeRef(leaf).endCell();
      for (let n = 1; n < forks; n++) node = beginCell().storeUint(0b10, 2).storeUint(0, width(n)).storeRef(node).storeRef(node).endCell();
      const dict = beginCell().storeUint(0b11, 2).storeBit(0).storeUint(256 - forks, width(256)).storeRef(node).storeRef(node).endCell();
      return beginCell().storeBit(0).storeBit(0).storeBit(0).storeBit(0).storeMaybeRef(dict).endCell();
    };
    const s = settlement.beginParse();
    const head = s.loadBits(s.remainingBits - 2);
    const request = settlement.refs[0]!;
    const out = cellAt(settlement, [0, 0, 1]);
    const o = out.beginParse();
    const outHead = o.loadBits(o.remainingBits - 2);
    for (const [name, c, code] of [
      ["the settlement's init, inline, 30 levels", beginCell().storeBits(head).storeBit(1).storeBit(0).storeSlice(init(30).beginParse()).storeBit(1).storeRef(request).endCell(), "tvm/boc-malformed"],
      ["the settlement's init, by reference, 29 levels", beginCell().storeBits(head).storeBit(1).storeBit(1).storeRef(init(29)).storeBit(1).storeRef(request).endCell(), "tvm/boc-malformed"],
      [
        "the outgoing init, 26 levels",
        replaced(settlement, [0, 0, 1], beginCell().storeBits(outHead).storeBit(1).storeBit(1).storeRef(init(26)).storeBit(1).storeRef(out.refs[0]!).endCell()),
        "tvm/not-jetton-transfer",
      ],
    ] as const) {
      expect([name, c.depth()]).toEqual([name, 32]);
      const p = payment(c.toBoc({ idx: false, crc32: true }).toString("base64"));
      expect([name, await exactTvm.bound(p), await exactTvm.reference(p, O)]).toEqual([name, { refused: true, code }, { refused: true, code }]);
    }
    expect(await exactTvm.build({ ...choice(), wallet: `0:${hashHex(init(30))}`, stateInit: init(30) }, H)).toEqual({ refused: true, code: "x402/option-malformed" });
  });

  // TON's action phase sends a message only with a mode of +1, +2, +32, +64 and +128, +16 set aside as bounce-on-fail,
  // never +64 with +128 (ton-blockchain/ton crypto/block/transaction.cpp at ed629c4, try_action_send_msg): any other
  // mode fails the action phase (result 34), or skips the message under +2 from global version 13. SENDS is the 48 modes
  // with which TON's emulator (ton 8e6f091, whose mode checks equal ed629c4's, at mainnet's configuration as
  // @ton/sandbox 0.45.0 ships it) sends the Jetton transfer from a funded W5 wallet that deploys from the settlement's
  // state init, each mode written into the action as raw bits; it sends nothing with each of the other 208. Each case
  // here is V2's settlement with only the action's mode changed: a mode TON sends with binds H, and any other is
  // tvm/not-jetton-transfer at bound, reference and tvmCarrier.
  // x402's TON scheme admits modes 1 (PAY_FEES_SEPARATELY) and 3 (with IGNORE_ERRORS) for the request's one action
  // (specs/schemes/exact/scheme_exact_ton.md:170 at x402-foundation/x402@88b66dd4), as the stock settler's codec does
  // (@x402/tvm 2.30.0, src/exact/codec.ts:66-72, which refuses any other as invalid actions): every other mode, whether
  // or not TON's action phase sends with it, is tvm/actions at bound, reference and tvmCarrier.
  it("the W5 action's send mode is 1 or 3, the scheme's two", async () => {
    const settlement = Cell.fromBase64((await signed()).payload.settlementBoc);
    const actions = cellAt(settlement, [0, 0]);
    // action_send_msg#0ec3c86d mode:(## 8) out_msg:^(MessageRelaxed Any), behind an empty prev (block.tlb).
    const withMode = (mode: number) =>
      replaced(settlement, [0, 0], beginCell().storeRef(actions.refs[0]!).storeUint(0x0ec3c86d, 32).storeUint(mode, 8).storeRef(actions.refs[1]!).endCell());
    const refused = { refused: true, code: "tvm/actions" };
    const admitted: number[] = [];
    for (let mode = 0; mode < 256; mode++) {
      const boc = withMode(mode).toBoc({ idx: false, crc32: true }).toString("base64");
      const p = payment(boc);
      if (mode === 1 || mode === 3) {
        admitted.push(mode);
        expect([mode, await exactTvm.bound(p)]).toEqual([mode, H]);
        const ref = await exactTvm.reference(p, O);
        expect([mode, "refused" in ref ? ref : ref.jettonWallet]).toEqual([mode, V.fixed.jettonWallet]);
      } else {
        expect([mode, await exactTvm.bound(p), await exactTvm.reference(p, O), tvmCarrier(boc, REF.network)]).toEqual([mode, refused, refused, refused]);
      }
    }
    expect(admitted).toEqual([1, 3]);
  });

  // The message to the Jetton wallet is internal and bounceable: the stock codec refuses one that is not under the error
  // it gives a wrong mode (@x402/tvm 2.30.0 src/exact/codec.ts:61), lcp's tvm/actions. The control re-stores the
  // message with bounce set, which binds as V2's, so the refusal is the bounce bit's alone.
  it("the W5 action's message is bounceable, as the stock codec requires", async () => {
    const settlement = Cell.fromBase64((await signed()).payload.settlementBoc);
    const actions = cellAt(settlement, [0, 0]);
    const msg = loadMessageRelaxed(actions.refs[1]!.beginParse());
    const info = msg.info;
    if (info.type !== "internal") throw new Error("V2's action sends no internal message");
    const withBounce = (bounce: boolean) => {
      const out = beginCell().store(storeMessageRelaxed({ ...msg, info: { ...info, bounce } })).endCell();
      const list = beginCell().storeRef(actions.refs[0]!).storeUint(0x0ec3c86d, 32).storeUint(3, 8).storeRef(out).endCell();
      return replaced(settlement, [0, 0], list).toBoc({ idx: false, crc32: true }).toString("base64");
    };
    expect(await exactTvm.bound(payment(withBounce(true)))).toEqual(H);
    const refused = { refused: true, code: "tvm/actions" };
    const boc = withBounce(false);
    expect([await exactTvm.bound(payment(boc)), await exactTvm.reference(payment(boc), O), tvmCarrier(boc, REF.network)]).toEqual([refused, refused, refused]);
  });

  // x402's scheme_exact_ton.md names two networks, tvm:-239 (mainnet) and tvm:-3 (testnet), and the messages are read at
  // the configuration of the option's network. Any other tvm: network is tvm/network-malformed wherever the option
  // filter runs, and read finds no option it serves (x402/no-payable-option); a testnet option reads V2's settlement as
  // a mainnet one does.
  it("the option's network, and the network tvmCarrier reads at, is one of the two the pairing serves", async () => {
    const malformed = { refused: true, code: "tvm/network-malformed" };
    const boc = (await signed()).payload.settlementBoc;
    const advertised = exactTvm.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [O] }, H, V.fixed.link, O);
    if ("refused" in advertised) throw new Error(advertised.code);
    for (const network of ["tvm:-1", "tvm:0", "tvm:698", "tvm:-2390"]) {
      const option = { ...placed, network };
      const doc: PaymentRequired = { x402Version: 2, resource: V.fixed.resource, accepts: [option] };
      expect([network, pairingOf(option)]).toEqual([network, undefined]);
      const offer = { ...O, network };
      expect([network, exactTvm.advertise({ ...doc, accepts: [offer] }, H, V.fixed.link, offer)]).toEqual([network, malformed]);
      const read = exactTvm.read({ ...advertised, accepts: advertised.accepts.map((a) => ({ ...a, network })) });
      expect([network, read]).toEqual([network, { refused: true, code: "x402/no-payable-option" }]);
      expect([network, await exactTvm.build({ ...choice(), required: doc, accepted: option }, H)]).toEqual([network, malformed]);
      expect([network, await exactTvm.bound(payment(boc, option)), await exactTvm.reference(payment(boc, option), O)]).toEqual([network, malformed, malformed]);
      expect([network, tvmCarrier(boc, network as TvmNetwork)]).toEqual([network, malformed]);
    }
    expect(tvmCarrier(boc, "eip155:1" as TvmNetwork)).toEqual(malformed);
    const testnet = { ...placed, network: "tvm:-3" };
    expect(pairingOf(testnet)).toBe("x402/exact/tvm");
    const u = await exactTvm.build({ ...choice(), required: { ...required, accepts: [testnet] }, accepted: testnet }, H);
    if ("refused" in u) throw new Error(u.code);
    expect(Buffer.from(u.request.hash).toString("hex")).toBe(V.V2.expectRequestHash);
    expect(await exactTvm.bound(payment(boc, testnet))).toBe(H);
    expect(await exactTvm.reference(payment(boc, testnet), testnet)).toEqual({ ...V.V3.expectReference, network: "tvm:-3" });
    expect(await exactTvm.reference(payment(boc, testnet), O)).toEqual({ refused: true, code: "x402/accepted-not-option" });
    const carried = (network: TvmNetwork) => {
      const c = tvmCarrier(boc, network);
      if ("refused" in c) throw new Error(c.code);
      const { payload, ...keys } = c;
      return { ...keys, payload: hashHex(payload) };
    };
    expect(carried("tvm:-3")).toEqual(carried("tvm:-239"));
    expect(carried("tvm:-3")).toMatchObject({ h: H, requestBodyHash: V.V3.expectReference.requestBodyHash });
  });

  it("V2b: a state init whose code is a library cell, as a cell or a base64 BoC, binds as V2's payment", async () => {
    const library = beginCell().storeUint(2, 8).storeBuffer(Buffer.alloc(32, 1)).endCell({ exotic: true });
    const { data } = loadStateInit(Cell.fromBase64(V.V2b.stateInit).beginParse());
    const init = beginCell().store(storeStateInit({ code: library, data })).endCell();
    const wallet = `0:${hashHex(init)}`;
    for (const stateInit of [init, init.toBoc({ idx: false, crc32: true }).toString("base64")]) {
      const u = await exactTvm.build({ ...choice(), wallet, stateInit }, H);
      if ("refused" in u) throw new Error(u.code);
      expect(Buffer.from(u.request.hash).toString("hex")).toBe(V.V2.expectRequestHash);
      const p = u.complete(ed25519.sign(u.request.hash, seed));
      if ("refused" in p) throw new Error(p.code);
      const root = Cell.fromBoc(Buffer.from(p.payload.settlementBoc, "base64"))[0]!;
      expect(root.refs.some((r) => r.refs.some((c) => c.isExotic))).toBe(true);
      expect(await exactTvm.bound(p)).toBe(V.V3.expectBound);
      expect(await exactTvm.reference(p, O)).toEqual({ ...V.V3.expectReference, ...keysOf(root), wallet });
    }
  });

  it("V4: recover on reader fixtures", async () => {
    for (const row of rowsOf(V.V4.recover, "x402-exact-tvm.json V4.recover")) {
      const got = await exactTvm.recover({ network: REF.network, tx: row.transaction, option: O }, readerFor(row));
      expect([row.case, got]).toEqual([row.case, row.expect]);
    }
  });

  // The payer Jetton wallet runs a TEP-74 transfer on the internal message that carries it, whose body is the transfer
  // (TEP-74, "transfer"). A transaction with no inbound message body is not that transfer, and a later read of it gives
  // the same answer: recover refuses it as it refuses a body that is not a Jetton transfer.
  it("V4: recover refuses a transaction with no inbound body tvm/not-jetton-transfer", async () => {
    const landed = V.V4.recover[0];
    const reader = (inBody: Uint8Array | null): TvmReader => ({
      ...readerFor(landed),
      byHash: async (h) => ({ hash: h, account: V.fixed.jettonWallet, aborted: false, finality: 2, outMsgs: [], inBody }),
    });
    const ref = { network: REF.network, tx: landed.transaction, option: O };
    expect(await exactTvm.recover(ref, reader(Uint8Array.from(Buffer.from(landed.inBodyHex, "hex"))))).toBe(landed.expect);
    expect(await exactTvm.recover(ref, reader(null))).toEqual({ refused: true, code: "tvm/not-jetton-transfer" });
  });

  // TonTx's inBody is the inbound message body as a bag of cells, which TON's serialization opens with the magic
  // b5ee9c72 and a root (TL-B serialized_boc). Bytes that are not one are an answer out of the reader's documented form,
  // which recover refuses tvm/unreadable, a read to repeat, as it refuses a transaction that is not well formed.
  it("V4: recover refuses an inbound body that is not a bag of cells tvm/unreadable", async () => {
    const landed = V.V4.recover[0];
    const reader = (inBody: Uint8Array): TvmReader => ({
      ...readerFor(landed),
      byHash: async (h) => ({ hash: h, account: V.fixed.jettonWallet, aborted: false, finality: 2, outMsgs: [], inBody }),
    });
    const ref = { network: REF.network, tx: landed.transaction, option: O };
    const boc = Buffer.from(landed.inBodyHex, "hex");
    expect(boc.subarray(0, 4).toString("hex")).toBe("b5ee9c72");
    const notBoc = [
      new Uint8Array(0),
      Uint8Array.of(1, 2, 3),
      Uint8Array.from(boc.subarray(0, boc.length - 1)),
      Uint8Array.from([0, ...boc.subarray(1)]),
    ];
    for (const inBody of rowsOf(notBoc, "inbound bodies that are not a bag of cells", { exact: 4 })) {
      expect([inBody.length, await exactTvm.recover(ref, reader(inBody))]).toEqual([
        inBody.length,
        { refused: true, code: "tvm/unreadable" },
      ]);
    }
  });
});

// The read on a constructed ledger (tvm-ledger.ts): the read kit's x402/exact/tvm form runs every case of
// read-status.json through it; these hold what is TON's own. VU is the request's validUntil; the expiry read decides once
// the stated finalized block is more than 60 seconds past it, and, until a run shows that the index lists whole, its
// list read to its end proves no absence, so no answer is failed, before-position among them, and where one would be
// the answer is absence-unproven (profile x402-exact-tvm, rule 6).
describe("x402/exact/tvm status on a constructed ledger", () => {
  const VU = REF.validUntil;
  const W5: LedgerSpec["wallet"] = { status: "active", code: "w5", seqno: REF.seqno + 1 };
  const statedAt = (utime: number): LedgerSpec["indexed"] => ({ first: 1n, last: 50n, utime });
  const settledOn = (spec: Partial<LedgerSpec>, txs: LedgerTx[]) =>
    exactTvm.status(REF, ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, ...spec, txs }), Q);

  it("settles on the request found by its body hash, presented, with what moved named by its transfer message", async () => {
    const got = await settledOn({}, [{ hash: "w5", form: "request", amount: "10000" }]);
    expect(got).toMatchObject({ state: "settled", transaction: "w5", finality: "finalized", position: 10n, presented: "yes", signer: REF.wallet });
    expect((got as { moved: unknown }).moved).toEqual([{ asset: MASTERS.A, amount: "10000", to: `0:${"33".repeat(32)}`, transaction: "w5", place: "w5:t0" }]);
  });

  it("settles on another request at the signed number carrying H, which is not the payment presented", async () => {
    const got = await settledOn({}, [{ hash: "w5b", form: "run", seqno: REF.seqno }]);
    expect(got).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
  });

  it("names the payee's W5 wallet's run, and an extension's actions, by the account that signed them", async () => {
    const payeeWallet = { ...REF, payee: REF.wallet };
    const reader = ledgerReader({ ref: payeeWallet, head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs: [{ hash: "w5", form: "request" }] });
    // The payee's own run consumed the number and is not the act: a foreign item, payee-signed, and the consumer of a
    // value whose search, read whole, proves no absence (read-status rules 21 and 25): absence-unproven, never failed.
    expect(await exactTvm.status(payeeWallet, reader, Q)).toMatchObject({ state: "pending", reason: "absence-unproven", foreign: [{ transaction: "w5", reason: "payee-signed" }] });
    const ext = await settledOn({}, [
      { hash: "x2", form: "extension", source: STRANGER, mc: 12n },
      { hash: "x1", form: "extension", source: REF.payee, mc: 11n },
    ]);
    expect(ext).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(ext.foreign.map((f) => [f.transaction, f.reason, f.signer])).toEqual([
      ["x1", "payee-signed", REF.payee],
      ["x2", "other-signer", STRANGER],
    ]);
  });

  it("answers no failed while the index is not shown to list whole, before-position among them: absence-unproven where the list was read to its end, through any reader", async () => {
    // The lapse, the number unconsumed, the list read to its end finding nothing: the search proves no absence
    // (profile x402-exact-tvm, rule 6, *Not yet shown*; read-status rule 25).
    const expired = { head: VU + 100, indexed: statedAt(VU + 100), wallet: { ...W5, seqno: REF.seqno } };
    expect(await settledOn(expired, [])).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
    // A reader that states it lists whole is taken at nothing: the read reads no such statement.
    const stating = { ...ledgerReader({ head: VU + 100, indexed: statedAt(VU + 100), wallet: { ...W5, seqno: REF.seqno }, txs: [] }), listsWhole: true };
    expect(await exactTvm.status(REF, stating as TvmReader, Q)).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
    // An undeployed wallet is W5 by the code hash of the state init its payment carries; without one it gets no
    // expiry read, and the lookup by the request's body hash, read whole, finds nothing: with no position given, the
    // absence it would state as not-found is unproven (read-status rule 18).
    const uninit = { ...expired, wallet: { status: "uninit" as const, code: null, seqno: null } };
    expect(await settledOn(uninit, [])).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
    const deploying: TvmRef = { ...REF, codeHash: W5R1 as NonNullable<TvmRef["codeHash"]> };
    const reader = ledgerReader({ ...uninit, ref: deploying, txs: [] });
    expect(await exactTvm.status(deploying, reader, Q)).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
  });

  it("reads past the run whose transfer is not yet taken, the search not whole, and reads an aborted request as one not seen", async () => {
    // The run's transfer is in flight, which ends the search after the list (profile x402-exact-tvm, rule 6): the call
    // moved the search on, so the answer is search-incomplete (read-status rule 19), and the list, read to its end, gives
    // the position it reached, the wallet's last transaction; the request found by its body hash is found again by that
    // lookup, so `again` holds nothing.
    const at = { hash: "w5", lt: "1000" };
    // Read to its end, the list leaves no range: the run in flight holds every absence until the index records the
    // delivery, a later state of the index, so the answer states no range left (read-status rules 13 and 19). With the
    // list held at its bound, a run in flight it read first leaves range left.
    expect(await settledOn({}, [{ hash: "w5", form: "request", delivery: "untaken", mc: 12n }])).toEqual({ ...SEARCH, rangeLeft: false, search: { top: at } });
    const bounded = Array.from({ length: MAX_TVM_LISTED + 1 }, (_, i): LedgerTx => ({ hash: `in${i}`, form: "incoming", mc: BigInt(400 - i) }));
    const flying: LedgerTx = { hash: "r", form: "run", seqno: REF.seqno, delivery: "untaken", mc: 500n };
    expect(await settledOn({}, [flying, ...bounded])).toMatchObject({ ...SEARCH, rangeLeft: true });
    // The aborted request consumed nothing, and the number reads unconsumed only on the index's word, which proves no
    // absence: the list read to its end answers absence-unproven, never instrument-live (profile x402-exact-tvm, rule 6;
    // read-status rules 22 and 25).
    expect(await settledOn({ wallet: { ...W5, seqno: REF.seqno } }, [{ hash: "w5", form: "aborted" }])).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { top: at }, foreign: [] });
  });

  it("reads a frozen account's number as not passed, and is unreadable on a rejection of kind too-large and a reader for another network", async () => {
    // A frozen account runs no request until a message restores its state (profile x402-exact-tvm, rule 6); its number,
    // not passed, is read so only on the index's word, which proves no absence: absence-unproven, never instrument-live.
    const frozen = { status: "frozen" as const, code: "w5" as const, seqno: null };
    expect(await settledOn({ wallet: frozen }, [])).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
    const expired = { head: VU + 100, indexed: statedAt(VU + 100), wallet: frozen };
    expect(await settledOn(expired, [])).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
    expect(await settledOn({ head: "too-large" }, [])).toEqual({ state: "unreadable", reason: "too-large", foreign: [] });
    expect(await settledOn({ head: "reject" }, [])).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(await settledOn({ network: "tvm:-3" }, [])).toEqual({ state: "unreadable", reason: "chain-mismatch", foreign: [] });
  });

  it("takes an other act given by its reference: a run with its signed hash is never settled on", async () => {
    const other = { ...REF, requestBodyHash: `0x${"00".repeat(32)}`, signedHash: REF.signedHash };
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs: [{ hash: "w5", form: "request" }] });
    const got = await exactTvm.status(REF, reader, { ...Q, others: [{ ref: other as TvmRef }] });
    // The given run consumed the number; the list, read to its end, proves no absence: absence-unproven, never failed.
    expect(got).toMatchObject({ state: "pending", reason: "absence-unproven", foreign: [{ transaction: "w5", reason: "given" }] });
  });

  it("holds the list at its bound, and a lookup by body hash counts only the payer's W5 wallet", async () => {
    const incoming = Array.from({ length: MAX_TVM_LISTED + 1 }, (_, i): LedgerTx => ({ hash: `in${i}`, form: "incoming", mc: BigInt(400 - i) }));
    const next = { hash: `in${MAX_TVM_LISTED}`, lt: String(1000 - MAX_TVM_LISTED) };
    expect(await settledOn({}, incoming)).toEqual({ ...SEARCH, search: { top: { hash: "in0", lt: "1000" }, next } });
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs: [] });
    // The request's body, which the index's run on another account took, as the run on the payer's wallet would.
    const body = (await ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs: [{ hash: "w5", form: "request" }] }).byInBody(REF.requestBodyHash))[0]!.inBody;
    const moved: TvmReader = { ...reader, byInBody: async () => [{ hash: "elsewhere", account: `0:${"77".repeat(32)}`, aborted: false, finality: 2, inBody: body, outMsgs: [{ hash: "j", opcode: 0x0f8a7ea5 }] }] };
    // The number read consumed, its consumer not found, the list read to its end: no range left (read-status rule 23).
    expect(await exactTvm.status(REF, moved, Q)).toEqual({ ...SEARCH, rangeLeft: false });
  });

  // An other act given by a reference that holds no signedHash is matched by its request's body hash, so its run is never
  // settled on.
  it("takes an other act given by a reference with no signed hash by its request's body hash", async () => {
    const txs: LedgerTx[] = [{ hash: "w5b", form: "run", seqno: REF.seqno }];
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs });
    const listed = await reader.transactions(REF.wallet, { hash: "w5b", lt: "1000" }, 1);
    const bodyHash = `0x${Cell.fromBoc(Buffer.from(listed[0]!.inBody!))[0]!.hash().toString("hex")}`;
    const { signedHash: _s, ...noSigned } = REF;
    expect(await exactTvm.status(REF, reader, Q)).toMatchObject({ state: "settled", transaction: "w5b" });
    const got = await exactTvm.status(REF, reader, { ...Q, others: [{ ref: { ...noSigned, requestBodyHash: bodyHash } as TvmRef }] });
    expect(got).toMatchObject({ state: "pending", reason: "absence-unproven", foreign: [{ transaction: "w5b", reason: "given" }] });
  });

  // A transaction whose account is not a raw address is out of the reader's form: unparseable, never a throw.
  it("is unparseable on a listed transaction whose account is not a raw address", async () => {
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs: [{ hash: "w5", form: "request" }] });
    const odd: TvmReader = { ...reader, byInBody: async (b) => (await reader.byInBody(b)).map((t) => ({ ...t, account: "x" })) };
    expect(await exactTvm.status(REF, odd, Q)).toEqual(UNPARSEABLE);
  });

  // A wallet with more transactions since the issue position than one read lists: the read returns where it stopped,
  // the next read reads on from there, then lists what landed above it, so the search reaches every transaction.
  it("resumes the list from the search position returned, reading on from it before what landed above it", async () => {
    const many = (extra: LedgerTx[]): LedgerTx[] => [
      ...extra,
      ...Array.from({ length: 300 }, (_, i): LedgerTx => ({ hash: `in${i}`, form: "incoming", mc: BigInt(400 - i), lt: String(5000 - i) })),
      { hash: "w5b", form: "run", seqno: REF.seqno, mc: 90n, lt: "4000" },
    ];
    const first = await settledOn({}, many([]));
    expect(first).toEqual({ ...SEARCH, search: { top: { hash: "in0", lt: "5000" }, next: { hash: `in${MAX_TVM_LISTED}`, lt: String(5000 - MAX_TVM_LISTED) } } });
    const search = (first as { search: TvmSearch }).search;
    const landed: LedgerTx[] = [{ hash: "new0", form: "incoming", mc: 500n, lt: "6000" }];
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs: many(landed) });
    const { reader: counted, calls } = counting(reader);
    expect(await exactTvm.status(REF, counted, { ...Q, search })).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
    // One page from the old next, then one above the old top: none of the 256 read before is read again.
    expect(calls.filter((c) => c === "transactions").length).toBe(2);
  });

  it("keeps each page as it is read: an index that serves one page a call still moves the search on", async () => {
    // The read answered `unreadable` where a later page failed, so a caller resuming listed the same page again, and an
    // index that serves fewer pages a call than the list needs, as a rate limit makes it, never reached the act.
    const txs: LedgerTx[] = [
      { hash: "in0", form: "incoming", mc: 400n, lt: "5000" },
      { hash: "in1", form: "incoming", mc: 399n, lt: "4999" },
      { hash: "w5b", form: "run", seqno: REF.seqno, mc: 90n, lt: "4000" },
    ];
    const onePage = (): TvmReader => {
      const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs });
      let served = false;
      return {
        ...reader,
        transactions: async (account, from) => {
          if (served) throw new ReaderError("transport", "rate limited");
          served = true;
          return reader.transactions(account, from, 2);
        },
      };
    };
    const first = await exactTvm.status(REF, onePage(), Q);
    expect(first).toEqual({ ...SEARCH, search: { top: { hash: "in0", lt: "5000" }, next: { hash: "w5b", lt: "4000" } } });
    const search = (first as { search: TvmSearch }).search;
    expect(await exactTvm.status(REF, onePage(), { ...Q, search })).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
  });

  // The read listed what landed above the given `top` first, and where that held, by a page the index failed or by the
  // list's bound, gave back the position it was given: an index that serves fewer pages a call than the transactions
  // above `top` fill, or more of them than one call lists, never moved the search on.
  it("moves the search on where the transactions above its top fill more pages than the index serves a call", async () => {
    const txs: LedgerTx[] = [
      ...[0, 1, 2, 3].map((i): LedgerTx => ({ hash: `n${i}`, form: "incoming", mc: BigInt(500 - i), lt: String(6000 - i) })),
      { hash: "w5b", form: "run", seqno: REF.seqno, mc: 450n, lt: "5900" },
      { hash: "old0", form: "incoming", mc: 400n, lt: "5000" },
    ];
    const onePage = (): TvmReader => {
      const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs });
      let served = false;
      return {
        ...reader,
        transactions: async (account, from) => {
          if (served) throw new ReaderError("transport", "rate limited");
          served = true;
          return reader.transactions(account, from, 2);
        },
      };
    };
    const old0 = { hash: "old0", lt: "5000" };
    let search: TvmSearch = { top: old0, next: old0 };
    const positions: TvmSearch[] = [];
    for (let call = 0; call < 4; call++) {
      const got = await exactTvm.status(REF, onePage(), { ...Q, search });
      if (got.state !== "pending") break;
      search = (got as { search: TvmSearch }).search;
      positions.push(search);
    }
    const top = { hash: "n0", lt: "6000" };
    expect(positions).toEqual([
      // The index failed the page of the newest transaction, which no call has read yet, finalized or not.
      { top: old0 },
      { top, next: { hash: "n2", lt: "5998" }, until: old0 },
      { top, next: { hash: "w5b", lt: "5900" }, until: old0 },
    ]);
    expect(await exactTvm.status(REF, onePage(), { ...Q, search })).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
  });

  it("moves the search on where more transactions landed above its top than one read lists", async () => {
    const txs: LedgerTx[] = [
      ...Array.from({ length: 300 }, (_, i): LedgerTx => ({ hash: `new${i}`, form: "incoming", mc: BigInt(800 - i), lt: String(6000 - i) })),
      { hash: "w5b", form: "run", seqno: REF.seqno, mc: 450n, lt: "5600" },
      { hash: "old0", form: "incoming", mc: 400n, lt: "5000" },
    ];
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs });
    const old0 = { hash: "old0", lt: "5000" };
    // The given position's part read whole, old0 alone, then MAX_TVM_LISTED less one above it.
    const first = await exactTvm.status(REF, reader, { ...Q, search: { top: old0, next: old0 } });
    const held = { top: { hash: "new0", lt: "6000" }, next: { hash: `new${MAX_TVM_LISTED - 1}`, lt: String(6000 - (MAX_TVM_LISTED - 1)) }, until: old0 };
    expect(first).toEqual({ ...SEARCH, search: held });
    expect(await exactTvm.status(REF, reader, { ...Q, search: held })).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
  });

  it("keeps the pages read where a lookup that follows a listed run fails: the next call reads that run again", async () => {
    // The read answered `unreadable` where the index failed a lookup that follows a run the list named, discarding the
    // pages read, so an index whose rate limit fails that lookup never moved the search on.
    const txs: LedgerTx[] = [
      { hash: "in0", form: "incoming", mc: 400n, lt: "5000" },
      { hash: "w5b", form: "run", seqno: REF.seqno, mc: 90n, lt: "4000" },
    ];
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs });
    const failing: TvmReader = {
      ...reader,
      byInMessage: async () => {
        throw new ReaderError("transport", "rate limited");
      },
    };
    const first = await exactTvm.status(REF, failing, Q);
    expect(first).toEqual({ ...SEARCH, search: { top: { hash: "in0", lt: "5000" }, next: { hash: "w5b", lt: "4000" } } });
    const search = (first as { search: TvmSearch }).search;
    expect(await exactTvm.status(REF, reader, { ...Q, search })).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
  });

  // A reader whose list serves pages of two, and answers its second page as `second` does.
  const pagedThen = (txs: LedgerTx[], second: () => Promise<unknown>): TvmReader => {
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs });
    let pages = 0;
    return { ...reader, transactions: async (account, from) => (++pages === 2 ? (second() as never) : reader.transactions(account, from, 2)) };
  };
  const outOfForm = async () => [{ hash: "x", account: "not an account" }];

  it("answers the act found on an early page where a later page is out of the reader's form", async () => {
    // The read answered `unreadable`, `unparseable`, hiding the act its first page had read.
    const txs: LedgerTx[] = [
      { hash: "in0", form: "incoming", mc: 400n, lt: "5000" },
      { hash: "w5b", form: "run", seqno: REF.seqno, mc: 90n, lt: "4999" },
      { hash: "in2", form: "incoming", mc: 80n, lt: "4998" },
    ];
    expect(await exactTvm.status(REF, pagedThen(txs, outOfForm), Q)).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
  });

  it("holds the search where a page after the first is out of the reader's form, as where the index fails it", async () => {
    // The read answered `unreadable`, `unparseable`, discarding the page read, where a rejected page held the search.
    const txs: LedgerTx[] = [
      { hash: "in0", form: "incoming", mc: 400n, lt: "5000" },
      { hash: "in1", form: "incoming", mc: 399n, lt: "4999" },
      { hash: "w5b", form: "run", seqno: REF.seqno, mc: 90n, lt: "4000" },
    ];
    const first = await exactTvm.status(REF, pagedThen(txs, outOfForm), Q);
    expect(first).toEqual({ ...SEARCH, search: { top: { hash: "in0", lt: "5000" }, next: { hash: "w5b", lt: "4000" } } });
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs });
    const search = (first as { search: TvmSearch }).search;
    expect(await exactTvm.status(REF, reader, { ...Q, search })).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
  });

  it("holds the search where a lookup that follows a listed run is out of the reader's form, as where the index fails it", async () => {
    // The read answered `unreadable`, `unparseable`, discarding the pages read, where a rejected lookup held the search.
    const txs: LedgerTx[] = [
      { hash: "in0", form: "incoming", mc: 400n, lt: "5000" },
      { hash: "w5b", form: "run", seqno: REF.seqno, mc: 90n, lt: "4000" },
    ];
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs });
    const odd: TvmReader = { ...reader, jettonMaster: async () => "not an account" };
    expect(await exactTvm.status(REF, odd, Q)).toEqual({ ...SEARCH, search: { top: { hash: "in0", lt: "5000" }, next: { hash: "w5b", lt: "4000" } } });
  });

  it("is unreadable where a lookup that follows the run it read first fails, which no call would pass", async () => {
    // The read held the search at the position it started from, so a lookup the index failed on every call answered
    // `pending` forever, the fault never surfacing; with a search position, the same.
    const w5b = { hash: "w5b", lt: "4000" };
    const txs: LedgerTx[] = [
      { hash: "w5b", form: "run", seqno: REF.seqno, mc: 90n, lt: "4000" },
      { hash: "in1", form: "incoming", mc: 80n, lt: "3999" },
    ];
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs });
    const failing: TvmReader = {
      ...reader,
      byInMessage: async () => {
        throw new ReaderError("transport", "failed");
      },
    };
    const transport = { state: "unreadable", reason: "transport", foreign: [] };
    expect(await exactTvm.status(REF, failing, Q)).toEqual(transport);
    expect(await exactTvm.status(REF, failing, { ...Q, search: { top: w5b, next: w5b } })).toEqual(transport);
  });

  it("is unreadable where a lookup fails at the place a call begins, a run whose transfer is in flight read past before it", async () => {
    // The read gave a reason only for a read that failed at the first place it read, so a run held there, its transfer
    // not yet taken, before a lookup the index failed on every call answered `pending` at the position the call started
    // from, call after call, the fault never surfacing. The run no longer holds the list: the call reads past it, which
    // the position carries in `again`, to the lookup that fails, where the search ends having moved on; the call that
    // begins there is unreadable, on every call alike (read-status rule 19), by the first read that ended it in the order
    // it made them: the run, read again first by its link and still in flight, history-gap.
    const w5b = { hash: "w5b", lt: "5000" };
    const x1 = { hash: "x1", lt: "4000" };
    const txs: LedgerTx[] = [
      { hash: "w5b", form: "run", seqno: REF.seqno, delivery: "untaken", mc: 95n, lt: "5000" },
      { hash: "x1", form: "extension", source: STRANGER, mc: 90n, lt: "4000" },
    ];
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs });
    const failing: TvmReader = {
      ...reader,
      byInMessage: async (msgHash) => {
        if (msgHash.startsWith("x1:")) throw new ReaderError("transport", "failed");
        return reader.byInMessage(msgHash);
      },
    };
    const gap = { state: "unreadable", reason: "history-gap", foreign: [] };
    const first = await exactTvm.status(REF, failing, Q);
    expect(first).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { top: w5b, next: x1, again: [w5b] }, foreign: [] });
    const search = (first as { search: TvmSearch }).search;
    expect(await exactTvm.status(REF, failing, { ...Q, search })).toEqual(gap);
    expect(await exactTvm.status(REF, failing, { ...Q, search })).toEqual(gap);
    // The lookup answered, the list is read to its end, and the run in flight alone keeps the search from being whole,
    // the call having moved on.
    expect(await exactTvm.status(REF, reader, Q)).toMatchObject({ state: "pending", reason: "search-incomplete", search: { top: w5b, again: [w5b] } });
  });

  it("reads the request found by its body hash before the search: its lookups are not the search, and its act answers", async () => {
    // A lookup that follows the request, failed after a page was read, held the search where nothing gave it a place,
    // so a fault there answered `pending` forever; and the request read, a first page the index failed hid it.
    const txs: LedgerTx[] = [
      { hash: "in0", form: "incoming", mc: 400n, lt: "5000" },
      { hash: "w5", form: "request", mc: 90n, lt: "4000", unlisted: true },
    ];
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs });
    const failing: TvmReader = {
      ...reader,
      byInMessage: async () => {
        throw new ReaderError("transport", "failed");
      },
    };
    expect(await exactTvm.status(REF, failing, Q)).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    const noList: TvmReader = {
      ...reader,
      transactions: async () => {
        throw new ReaderError("transport", "failed");
      },
    };
    expect(await exactTvm.status(REF, noList, Q)).toMatchObject({ state: "settled", transaction: "w5", presented: "yes" });
  });

  it("reads a body of W5's signed op shorter than a signed request as no request, which anyone can send the wallet", async () => {
    // W5 takes such a body as a plain transfer and runs nothing (wallet_v5.fc, `recv_internal`), yet the read named it
    // an item the search could not decode, which held the search there on every call.
    const expired = { head: VU + 100, indexed: statedAt(VU + 100), wallet: { ...W5, seqno: REF.seqno } };
    const reader = ledgerReader({ ...expired, txs: [{ hash: "s1", form: "incoming", mc: 80n, lt: "3999" }] });
    const short = Uint8Array.from(beginCell().storeUint(0x73696e74, 32).storeUint(V.fixed.walletId, 32).endCell().toBoc({ idx: false, crc32: true }));
    const sent: TvmReader = {
      ...reader,
      transactions: async (account, from, limit) => (await reader.transactions(account, from, limit)).map((t) => (t.hash === "s1" ? { ...t, inBody: short } : t)),
    };
    expect(await exactTvm.status(REF, sent, Q)).toEqual(await exactTvm.status(REF, reader, Q));
  });

  it("reads a listed request as large as a message TON carries, past the bounds on a payment presented", async () => {
    // The read took at most 8 KiB and 512 cells of a listed transaction's body, so a request W5 runs, whose message
    // TON bounds at 8,192 cells below its root, was an item the search could not decode, holding it there for good.
    let chain = beginCell().storeUint(0, 8).endCell();
    for (let i = 1; i < 600; i++) chain = beginCell().storeUint(i, 32).storeBuffer(Buffer.alloc(16, i & 255)).storeRef(chain).endCell();
    const request = beginCell()
      .storeUint(0x73696e74, 32)
      .storeUint(V.fixed.walletId, 32)
      .storeUint(REF.validUntil, 32)
      .storeUint(REF.seqno, 32)
      .storeBit(1)
      .storeRef(chain)
      .storeBit(0)
      .storeBuffer(Buffer.alloc(64))
      .endCell();
    const body = Uint8Array.from(request.toBoc({ idx: false, crc32: true }));
    expect(body.length).toBeGreaterThan(8192);
    const reader = ledgerReader({ head: VU - 100, indexed: statedAt(VU - 100), wallet: W5, txs: [{ hash: "w5b", form: "run", seqno: REF.seqno, mc: 90n }] });
    const large: TvmReader = {
      ...reader,
      transactions: async (account, from, limit) => (await reader.transactions(account, from, limit)).map((t) => (t.hash === "w5b" ? { ...t, inBody: body } : t)),
    };
    expect(await exactTvm.status(REF, large, Q)).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
  });

  it("refuses a ref or a query it cannot read, with nothing read", async () => {
    for (const requestBodyHash of [undefined, REF.requestBodyHash.slice(2), "0x34", `0X${REF.requestBodyHash.slice(2)}`]) {
      const { reader, calls } = counting(ledgerReader({ head: VU, indexed: null, wallet: W5, txs: [] }));
      expect(await exactTvm.status({ ...REF, requestBodyHash } as TvmRef, reader, Q)).toEqual(UNPARSEABLE);
      expect(calls).toEqual([]);
    }
    const reader = ledgerReader({ head: VU, indexed: null, wallet: W5, txs: [] });
    expect(await exactTvm.status(REF, reader, { ...Q, search: 5 } as never)).toEqual(UNPARSEABLE);
    const link = { hash: "in0", lt: "1000" };
    const malformed = [
      { top: link, next: { hash: "x", lt: "01" } },
      { top: { hash: "", lt: "1" }, next: link },
      { top: link, until: link },
      { top: link, again: link },
      { top: link, again: [{ hash: "x", lt: "1.5" }] },
    ];
    for (const search of malformed) expect(await exactTvm.status(REF, reader, { ...Q, search } as never)).toEqual(UNPARSEABLE);
    // A position read to its end names its top: an index whose wallet has no transaction does not hold it (read-status
    // rule 19).
    expect(await exactTvm.status(REF, reader, { ...Q, search: { top: link } })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    // A position at issue whose seqno is not a bigint is not the form `reference` writes.
    expect(await exactTvm.status({ ...REF, position: { number: 5, hash: "ERERERERERERERERERERERERERERERERERERERERERE=" } } as never, reader, Q)).toEqual(UNPARSEABLE);
  });

});

describe("x402-exact-tvm.json, its refusals", () => {
  it("refusal codes left to the implementation", async () => {
    for (const row of rowsOf(V.agreedRefusals.rows, "x402-exact-tvm.json agreedRefusals.rows", {
      keep: ["the rows this test runs at advertise, build, complete, bound or recover", (r) => !r.expect.endsWith("/peer-missing")],
      leave: ["the peer-missing row, which ton-near-peer-missing.test.ts runs with @ton/core absent", (r) => r.expect.endsWith("/peer-missing")],
    })) {
      const want = { refused: true, code: row.expect };
      if (row.option !== undefined) {
        const doc: PaymentRequired = { x402Version: 2, resource: V.fixed.resource, accepts: [row.option] };
        expect([row.case, exactTvm.advertise(doc, H, V.fixed.link, row.option)]).toEqual([row.case, want]);
        expect(pairingOf(row.option)).toBeUndefined();
      } else if (row.advertiseOption !== undefined) {
        const doc: PaymentRequired = { x402Version: 2, resource: V.fixed.resource, accepts: [row.advertiseOption] };
        expect([row.case, exactTvm.advertise(doc, H, V.fixed.link, row.advertiseOption)]).toEqual([row.case, want]);
      } else if (row.attachNanotons !== undefined) {
        expect(await exactTvm.build({ ...choice(), attachNanotons: BigInt(row.attachNanotons) }, H)).toEqual(want);
      } else if (row.wallet !== undefined) {
        expect(await exactTvm.build({ ...choice(), wallet: row.wallet }, H)).toEqual(want);
        expect(await exactTvm.build({ ...choice(), jettonWallet: row.wallet }, H)).toEqual(want);
        expect(await exactTvm.build({ ...choice(), walletId: 2 ** 32 }, H)).toEqual(want);
        expect(await exactTvm.build({ ...choice(), seqno: -1 }, H)).toEqual(want);
        expect(await exactTvm.build({ ...choice(), now: 1.5 }, H)).toEqual(want);
      } else if (row.stateInit !== undefined) {
        const wallet = row.stateInitWallet ?? `0:${hashHex(Cell.fromBase64(row.stateInit))}`;
        expect([row.case, await exactTvm.build({ ...choice(), wallet, stateInit: row.stateInit }, H)]).toEqual([row.case, want]);
        expect([row.case, await exactTvm.build({ ...choice(), wallet, stateInit: Cell.fromBase64(row.stateInit) }, H)]).toEqual([row.case, want]);
      } else if (row.signatureBytes !== undefined) {
        const u = await exactTvm.build(choice(), H);
        if ("refused" in u) throw new Error(u.code);
        expect(u.complete(new Uint8Array(row.signatureBytes))).toEqual(want);
      } else if (row.settlementBoc !== undefined) {
        expect([row.case, await exactTvm.bound(payment(row.settlementBoc))]).toEqual([row.case, want]);
      } else if (row.case.startsWith("recover when the reader fails")) {
        expect(await exactTvm.recover({ network: REF.network, tx: "x", option: O }, readerFor({ byHash: "reader-error" }))).toEqual(want);
      } else {
        throw new Error(`no runner for ${row.case}`);
      }
    }
  });

  // TL-B's addr_std (block.tlb): `workchain_id:int8`, so a raw `workchain:hex` address whose workchain is outside
  // [-128, 127] is not one an addr_std can hold. Every raw address the pairing reads is held to it: the option filter's
  // asset, payTo and responseDestination (`tvm/option-malformed`, wherever the filter runs), build's wallet and
  // jettonWallet (`x402/option-malformed`), and status's reference (pending `unreadable`, with nothing read). build's
  // wallet and jettonWallet are also held to the workchains TON's configuration holds, -1 and 0, which build: -128 and
  // 127 fit int8 and are refused there, since TON's action phase sends to no workchain its configuration lacks.
  it("a raw address whose workchain is outside int8 is refused at every read, never a throw", async () => {
    const hex = (raw: string) => raw.slice(raw.indexOf(":") + 1);
    const outside = ["128", "-129", "9999999999", "-9999999999"];
    for (const wc of outside) {
      const malformed = { refused: true, code: "tvm/option-malformed" };
      for (const field of ["asset", "payTo", "responseDestination"] as const) {
        const at = (o: PaymentRequirements): PaymentRequirements =>
          field === "responseDestination"
            ? { ...o, extra: { ...o.extra, responseDestination: `${wc}:${hex(o.payTo)}` } }
            : { ...o, [field]: `${wc}:${hex(o[field])}` };
        const offered = at(O);
        const doc: PaymentRequired = { x402Version: 2, resource: V.fixed.resource, accepts: [offered] };
        expect([wc, field, exactTvm.advertise(doc, H, V.fixed.link, offered)]).toEqual([wc, field, malformed]);
        expect([wc, field, pairingOf(offered)]).toEqual([wc, field, undefined]);
        const accepted = at(placed);
        const built = await exactTvm.build({ ...choice(), required: { ...required, accepts: [accepted] }, accepted }, H);
        expect([wc, field, built]).toEqual([wc, field, malformed]);
        const p = await signed();
        expect([wc, field, await exactTvm.bound({ ...p, accepted })]).toEqual([wc, field, malformed]);
        expect([wc, field, await exactTvm.reference({ ...p, accepted }, O)]).toEqual([wc, field, malformed]);
      }
      for (const field of ["wallet", "jettonWallet"] as const) {
        const built = await exactTvm.build({ ...choice(), [field]: `${wc}:${hex(V.fixed[field])}` }, H);
        expect([wc, field, built]).toEqual([wc, field, { refused: true, code: "x402/option-malformed" }]);
        const { reader, calls } = counting(ledgerReader({ head: REF.validUntil, indexed: null, wallet: { status: "active", code: "w5", seqno: 5 }, txs: [] }));
        const ref = { ...REF, [field]: `${wc}:${hex(REF[field])}` };
        expect([wc, field, await exactTvm.status(ref, reader, Q)]).toEqual([wc, field, UNPARSEABLE]);
        expect(calls).toEqual([]);
      }
    }
    for (const wc of ["-128", "127"]) {
      for (const field of ["wallet", "jettonWallet"] as const) {
        const built = await exactTvm.build({ ...choice(), [field]: `${wc}:${hex(V.fixed[field])}` }, H);
        expect([wc, field, built]).toEqual([wc, field, { refused: true, code: "x402/option-malformed" }]);
      }
    }
    for (const wc of ["-1", "0"]) {
      const u = await exactTvm.build({ ...choice(), wallet: `${wc}:${hex(V.fixed.wallet)}`, jettonWallet: `${wc}:${hex(V.fixed.jettonWallet)}` }, H);
      if ("refused" in u) throw new Error(u.code);
      const p = u.complete(new Uint8Array(64));
      if ("refused" in p) throw new Error(p.code);
      const ref = await exactTvm.reference(p, O);
      expect(ref).toMatchObject({ wallet: `${wc}:${hex(V.fixed.wallet)}`, jettonWallet: `${wc}:${hex(V.fixed.jettonWallet)}` });
    }
  });

  it("build refuses an option whose forward payload is not the hash's comment", async () => {
    expect(await exactTvm.build({ ...choice(), required: { ...required, accepts: [O] }, accepted: O }, H)).toEqual({
      refused: true,
      code: "tvm/carrier-mismatch",
    });
    expect(exactTvm.data.coverage).toBe("full");
    expect(exactTvm.data.carrier.member).toEqual(["extra", "forwardPayload"]);
  });
});

// Buyer row B2's option with one fault the filter reads without @ton/core. ton-near-peer-missing.test.ts gives the same
// three options the same codes without the peer.
describe("an option's fault that needs no peer, with @ton/core", () => {
  it("read gives x402/no-payable-option and advertise tvm/option-malformed", () => {
    const [b2] = rowsOf(V.buyer.rows as { name: string; input: { doc: { accepts: { extra: object }[] } } }[], "x402-exact-tvm.json buyer.rows", {
      exact: 1,
      keep: ["row B2, whose document carries a placed TON option", (r) => r.name === "B2"],
      leave: ["every other row", (r) => r.name !== "B2"],
    });
    const doc = b2!.input.doc;
    const O = doc.accepts[0]!;
    const faults = [{ ...O, amount: "x" }, { ...O, maxTimeoutSeconds: 0 }, { ...O, extra: { ...O.extra, areFeesSponsored: false } }];
    for (const bad of rowsOf(faults, "the three faults", { exact: 3 })) {
      expect(exactTvm.read({ ...doc, accepts: [bad] } as never)).toEqual({ refused: true, code: "x402/no-payable-option" });
      const issued = { x402Version: 2 as const, resource: V.fixed.resource, accepts: [bad] };
      expect(exactTvm.advertise(issued as never, V.fixed.H, V.fixed.link, bad as never)).toEqual({ refused: true, code: "tvm/option-malformed" });
    }
  });
});
