// Real Tempo transactions (vectors/tempo-transactions.json) read by lcp's Tempo readers and held to what the node said
// of them: the hash, the sender and a keychain signature's access key, the nonce key, nonce and window, the expiring
// nonce's replay slot and its value at the block before and at the including block, a lane's and the protocol nonce's
// count, the channel a v2 opening's log names, and the key a key authorization registers. Then the walks that find the transaction that took a value or a key
// slot, run over the state the chain served; the constructed ledger's nonce precompile held to the chain's answers; and
// the file's controls, each one edit of a real row. Every expected value is the file's.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { toHex, toRlp, fromRlp, type Hex as ViemHex } from "viem";
import { privateKeyToAccount, sign } from "viem/accounts";
import { bytesOf, concat, hexOf, keccakHex, uintWord, type Hex } from "../src/evm-abi.js";
import { ReaderError, type EvmLog } from "../src/evm.js";
import { tempoSplitMemo, tempoSplitMemoPush, type TempoSplitRef } from "../src/mpp-tempo.js";
import { sessionTempo } from "../src/mpp-session.js";
import { isRefusal } from "../src/refusal.js";
import {
  ACCOUNT_KEYCHAIN,
  CHANNEL_OPENED_V2_TOPIC,
  TIP20_CHANNEL_RESERVE,
  TRANSFER_WITH_MEMO_SELECTOR,
  decodeTempoTx,
  expiringNonceHash,
  tempoChannelId,
  type TempoSearchReader,
} from "../src/tempo.js";
import { KEY_AUTHORIZED_TOPIC } from "../src/internal/tempo.js";
import { carriedKeyAuthorization, decodeEnvelope, keyAuthorizationSigner, senderSigned, tempoSender, tempoSignature } from "../src/internal/tempo-envelope.js";
import { readKeyAuthorization } from "../src/internal/key-authorization.js";
import { slotConsumedAt, slotConsumer, type KeySlot } from "../src/internal/tempo-key-slot.js";
import { EXPIRING_NONCE_KEY, NONCE_PRECOMPILE, consumerOf, sameValue, tempoValueOf, type TempoValue } from "../src/internal/tempo-nonce.js";
import { tempoLedgerReader } from "./eip155-tempo-mpp-tempo-ledger.js";
import type { LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { atIssue } from "./evm-blocks.js";
import { rowsOf } from "./rows.js";
import { UNSERVED_EVM } from "./unserved.js";

interface Row {
  name: string;
  network: `eip155:${number}`;
  hash: Hex;
  raw: Hex;
  block: string;
  blockTimestamp: string;
  transactionIndex: number;
  node: {
    type: string;
    chainId: string;
    from: Hex;
    nonceKey: string;
    nonce: string;
    validBefore: string | null;
    validAfter: string | null;
    feeToken: Hex | null;
    feePayerSigned: boolean;
    signature: { type: string; version?: string; inner?: string; account?: Hex; keyId?: Hex };
    keyAuthorization: { keyId: Hex; keyType: string; account: Hex | null } | null;
    calls: { to: Hex | null; value: string; input: Hex }[];
    attributionMemo: boolean;
  };
  receipt: { status: number; logs: EvmLog[] };
  blockTransactions: Hex[];
  preceding: Record<string, Hex>;
  precedingBodies: Record<string, { from: Hex; to: Hex | null; input: Hex }>;
  state: {
    replaySlot?: { block: string; slot: Hex; before: Hex; at: Hex };
    protocolNonce?: { block: string; before: Hex; at: Hex };
    laneNonce?: { block: string; before: Hex; at: Hex };
    getKey?: { block: string; before: Hex; at: Hex };
  };
}
interface Control {
  name: string;
  of: string;
  edit: string;
  rule: string;
  expect: Record<string, unknown>;
  /** The block after the row's, as the chain served it, where a control serves it. */
  served?: Served;
}
/** A block as the chain served it: its getKey answer, its transactions, their signed bytes, bodies and receipts. */
interface Served {
  block: string;
  blockTimestamp: string;
  blockTransactions: Hex[];
  getKey: Hex;
  raw: Record<string, Hex>;
  bodies: Record<string, { from: Hex; to: Hex | null; input: Hex }>;
  receipts: Record<string, { status: number; blockNumber: string; logs: EvmLog[] }>;
}

const V = JSON.parse(readFileSync(new URL("../vectors/tempo-transactions.json", import.meta.url), "utf8")) as {
  endpoints: Record<string, { clientVersion: string }>;
  rows: Row[];
  controls: Control[];
};
const ROWS = rowsOf(V.rows, "tempo-transactions.json rows", { exact: 34 });
const row = (name: string): Row => ROWS.find((r) => r.name === name)!;
const CONTROLS = rowsOf(V.controls, "tempo-transactions.json controls", { exact: 6 });
const control = (name: string): Control => CONTROLS.find((c) => c.name === name)!;

const lower = (a: string): Hex => a.toLowerCase() as Hex;
const word = (data: Hex, i: number): Hex => `0x${data.slice(2 + 64 * i, 2 + 64 * (i + 1))}`;
const addressOf = (w: Hex): Hex => `0x${w.slice(26)}`;
const wire = (r: Row): Uint8Array => bytesOf(r.raw)!;
const chainOf = (r: Row): number => Number(r.network.split(":")[1]);
const valueOf = (r: Row): TempoValue => {
  const v = tempoValueOf(wire(r));
  if (v === undefined) throw new Error(`${r.name}: tempoValueOf read nothing`);
  return v;
};
/** The opening's log: the TIP-20 channel reserve's `ChannelOpened`. */
const openedLog = (r: Row): EvmLog => r.receipt.logs.find((l) => lower(l.address) === TIP20_CHANNEL_RESERVE && l.topics[0] === CHANNEL_OPENED_V2_TOPIC)!;

/**
 * A reader that answers only what the chain served for row `r` (its state reads at the two blocks, its block's list,
 * its signed bytes and receipt, and the signed bytes of the transactions before it, with the node's body of those that
 * are not Tempo transactions), and rejects anything else, so a read that asks for something the chain was not asked
 * fails rather than meeting an invented answer.
 */
function servedReader(r: Row, edit: { getKeyAt?: Hex; next?: Served; rawAs?: Hex; heads?: true } = {}): TempoSearchReader & { readonly asked: string[] } {
  const asked: string[] = [];
  const block = BigInt(r.block);
  const no = (what: string): never => {
    throw new ReaderError("transport", `not recorded: ${what}`);
  };
  const pick = (p: { block: string; before: Hex; at: Hex } | undefined, at: bigint, what: string): Hex => {
    if (p === undefined) return no(what);
    if (at === BigInt(p.block)) return p.at;
    if (at === BigInt(p.block) - 1n) return p.before;
    return no(`${what} at ${at}`);
  };
  return {
    asked,
    ...UNSERVED_EVM,
    network: r.network,
    async storageAt(address, slot, at) {
      asked.push(`storageAt ${at}`);
      const s = r.state.replaySlot;
      if (s === undefined || lower(address) !== NONCE_PRECOMPILE || lower(slot) !== lower(s.slot)) return no(`storageAt ${slot}`);
      return pick(s, at, "storageAt");
    },
    async nonceAt(account, at) {
      asked.push(`nonceAt ${at}`);
      if (lower(account) !== lower(r.node.from)) return no(`nonceAt ${account}`);
      return BigInt(pick(r.state.protocolNonce, at, "nonceAt"));
    },
    async call(to, _data, at) {
      asked.push(`call ${at}`);
      if (lower(to) === NONCE_PRECOMPILE) return pick(r.state.laneNonce, at, "getNonce");
      if (lower(to) === ACCOUNT_KEYCHAIN) {
        const g = r.state.getKey;
        if (g !== undefined && edit.getKeyAt !== undefined && at === BigInt(g.block)) return edit.getKeyAt;
        if (edit.next !== undefined && at === BigInt(edit.next.block)) return edit.next.getKey;
        return pick(g, at, "getKey");
      }
      return no(`call ${to}`);
    },
    async blockTransactions(at) {
      asked.push(`blockTransactions ${at}`);
      if (edit.next !== undefined && at === BigInt(edit.next.block)) return edit.next.blockTransactions;
      return at === block ? r.blockTransactions : no(`blockTransactions ${at}`);
    },
    async raw(tx) {
      asked.push(`raw ${tx}`);
      if (lower(tx) === lower(r.hash)) return edit.rawAs ?? r.raw;
      return r.preceding[tx] ?? r.preceding[lower(tx)] ?? edit.next?.raw[tx] ?? edit.next?.raw[lower(tx)] ?? no(`raw ${tx}`);
    },
    async receipt(tx) {
      asked.push(`receipt ${tx}`);
      if (lower(tx) === lower(r.hash)) return { transactionHash: r.hash, status: r.receipt.status as 0 | 1, blockNumber: block, logs: r.receipt.logs };
      const n = edit.next?.receipts[tx] ?? edit.next?.receipts[lower(tx)];
      return n === undefined ? no(`receipt ${tx}`) : { transactionHash: tx, status: n.status as 0 | 1, blockNumber: BigInt(n.blockNumber), logs: n.logs };
    },
    async transaction(tx) {
      asked.push(`transaction ${tx}`);
      const body = r.precedingBodies[tx] ?? r.precedingBodies[lower(tx)] ?? edit.next?.bodies[tx] ?? edit.next?.bodies[lower(tx)];
      return body === undefined ? no(`transaction ${tx}`) : { hash: tx, ...body };
    },
    async blockNumber() {
      return no("blockNumber");
    },
    async block(at) {
      // With `heads`, the row's block is the finalized and the latest head, and the only block served.
      if (edit.heads === true && (at === "finalized" || at === "latest" || at === block)) return { number: block, timestamp: BigInt(r.blockTimestamp), hash: atIssue(block).hash };
      return no("block");
    },
    async logs() {
      return edit.heads === true ? [] : no("logs");
    },
  };
}

describe("vectors/tempo-transactions.json", () => {
  it("was read from endpoints running tempo/v1.19.3", () => {
    for (const e of Object.values(V.endpoints)) expect(e.clientVersion).toMatch(/^tempo\/v1\.19\.3-/);
  });

  for (const r of ROWS) {
    describe(`${r.name} (${r.network}, ${r.hash})`, () => {
      it("its signed bytes hash to the transaction's hash", () => {
        expect(keccakHex(wire(r))).toBe(lower(r.hash));
      });

      it("decodeTempoTx reads the chain id, the calls and validBefore the node names", () => {
        const tx = decodeTempoTx(wire(r));
        if (isRefusal(tx)) throw new Error(`refused: ${tx.code}`);
        expect(tx.chainId.toString()).toBe(r.node.chainId);
        expect(tx.calls.map((c) => ({ to: c.to === null ? null : lower(c.to), value: c.value.toString(), input: hexOf(c.input) }))).toEqual(
          r.node.calls.map((c) => ({ to: c.to === null ? null : lower(c.to), value: c.value, input: lower(c.input) })),
        );
        expect(tx.validBefore === null ? null : tx.validBefore.toString()).toBe(r.node.validBefore);
      });

      it("tempoSender reads the node's `from`, from the signature of the form the node names", () => {
        expect(tempoSender(wire(r))).toBe(lower(r.node.from));
        const items = decodeEnvelope(wire(r));
        if (isRefusal(items)) throw new Error(`refused: ${items.code}`);
        const sig = (items[items.length - 1] as { bytes: Uint8Array }).bytes;
        const form = { secp256k1: "secp256k1", p256: "p256", webAuthn: "webAuthn", keychain: "keychain", string: "configurable" }[r.node.signature.type];
        const byFirst = sig.length === 65 ? "secp256k1" : ({ 1: "p256", 2: "webAuthn", 4: "keychain", 5: "configurable" } as Record<number, string>)[sig[0]!];
        expect(byFirst).toBe(form);
        if (r.node.signature.type === "keychain") {
          expect(r.node.signature.version).toBe("v2");
          expect(hexOf(sig.subarray(1, 21))).toBe(lower(r.node.signature.account!));
          // The approval's form: the node serves a configurable account's 0x05 approval as a string.
          const approval = sig.subarray(21);
          const inner = approval.length === 65 ? "secp256k1" : ({ 1: "p256", 2: "webAuthn", 5: "string" } as Record<number, string>)[approval[0]!];
          expect(inner).toBe(r.node.signature.inner);
          // The access key the approval gives, as the node names it: a primitive approval's signer, or the delegate
          // configurable account whose owners approved.
          expect(tempoSignature(wire(r))).toEqual({ sender: lower(r.node.from), key: lower(r.node.signature.keyId!) });
        }
        // The fee payer's slot, item 11, is a signed list exactly where the node names a fee payer's signature.
        expect((items[11] as { kind: string }).kind === "list").toBe(r.node.feePayerSigned);
      });

      it("tempoValueOf reads the nonce key, the nonce, the sender and validBefore the node names", () => {
        const v = valueOf(r);
        expect([v.sender, v.key.toString(), v.nonce.toString(), v.validBefore === null ? null : v.validBefore.toString()]).toEqual([
          lower(r.node.from),
          r.node.nonceKey,
          r.node.nonce,
          r.node.validBefore,
        ]);
        expect(v.signed).toBe(expiringNonceHash(wire(r), r.node.from));
      });

      if (r.state.replaySlot !== undefined) {
        it("the expiring nonce: lcp's replay slot read 0 at the block before and the transaction's validBefore at its block", () => {
          const s = r.state.replaySlot!;
          const v = valueOf(r);
          expect(v.key).toBe(EXPIRING_NONCE_KEY);
          expect(keccakHex(concat([bytesOf(v.signed)!, uintWord(1n)]))).toBe(lower(s.slot));
          expect([BigInt(s.before), BigInt(s.at)]).toEqual([0n, BigInt(r.node.validBefore!)]);
          expect(s.block).toBe(r.block);
        });
      }
      if (r.state.protocolNonce !== undefined) {
        it("the protocol nonce: the sender's count read the signed nonce at the block before and one more at its block", () => {
          const s = r.state.protocolNonce!;
          expect(valueOf(r).key).toBe(0n);
          expect([BigInt(s.before), BigInt(s.at)]).toEqual([BigInt(r.node.nonce), BigInt(r.node.nonce) + 1n]);
        });
      }
      if (r.state.laneNonce !== undefined) {
        it("a 2D lane: getNonce(sender, key) read the signed nonce at the block before and one more at its block", () => {
          const s = r.state.laneNonce!;
          const v = valueOf(r);
          expect(v.key !== 0n && v.key !== EXPIRING_NONCE_KEY).toBe(true);
          expect([BigInt(s.before), BigInt(s.at)]).toEqual([v.nonce, v.nonce + 1n]);
        });
      }

      it("consumerOf, run on the state and the block the chain served, finds this transaction as the one that took its value", async () => {
        const reader = servedReader(r);
        const block = BigInt(r.block);
        const walked = await consumerOf(valueOf(r), reader, block);
        expect(walked).toEqual({
          walk: { of: "nonce", consumed: block, unconsumed: block - 1n, ...(r.transactionIndex === 0 ? {} : { tx: r.transactionIndex }) },
          transaction: lower(r.hash),
        });
      });

      if (openedLog(r) !== undefined) {
        it("a v2 opening: the ChannelOpened log names this transaction's expiring nonce hash, its sender as payer, and the channel id tempoChannelId computes", () => {
          const log = openedLog(r);
          const v = valueOf(r);
          expect(word(log.data, 4)).toBe(v.signed);
          expect(addressOf(log.topics[2]!)).toBe(v.sender);
          const id = tempoChannelId({
            payer: v.sender,
            payee: addressOf(log.topics[3]!),
            operator: addressOf(word(log.data, 0)),
            token: addressOf(word(log.data, 1)),
            authorizedSigner: addressOf(word(log.data, 2)),
            salt: word(log.data, 3),
            expiringNonceHash: v.signed,
            escrow: TIP20_CHANNEL_RESERVE,
            chainId: chainOf(r),
          });
          expect(id).toBe(log.topics[1]);
        });
      }

      if (r.node.keyAuthorization !== null) {
        it("a key authorization: lcp reads the key and the signing account the KeyAuthorized log names, and getKey reads it unregistered at the block before and registered at its block", async () => {
          const carried = carriedKeyAuthorization(wire(r));
          if (typeof carried !== "string") throw new Error("no key authorization read");
          const read = readKeyAuthorization(carried);
          if (isRefusal(read)) throw new Error(`refused: ${read.code}`);
          const account = keyAuthorizationSigner(bytesOf(carried)!);
          const logs = r.receipt.logs.filter((l) => lower(l.address) === ACCOUNT_KEYCHAIN && l.topics[0] === KEY_AUTHORIZED_TOPIC);
          expect(logs.map((l) => [addressOf(l.topics[1]!), addressOf(l.topics[2]!)])).toEqual([[account, lower(read.keyId)]]);
          expect(lower(read.keyId)).toBe(lower(r.node.keyAuthorization!.keyId));
          expect(account).toBe(lower(r.node.from));
          const slot: KeySlot = { account: account as Hex, keyId: read.keyId, expiry: read.expiry ?? null, witness: `0x${"00".repeat(32)}` };
          const reader = servedReader(r);
          const block = BigInt(r.block);
          expect([await slotConsumedAt(slot, reader, block - 1n), await slotConsumedAt(slot, reader, block)]).toEqual([false, true]);
          // The walk to the transaction that registered the key reads the block's transactions in order and finds this one.
          expect(await slotConsumer(slot, reader, block)).toEqual({
            walk: { of: "slot", consumed: block, unconsumed: block - 1n, ...(r.transactionIndex === 0 ? {} : { tx: r.transactionIndex }) },
            undecoded: [],
            transaction: lower(r.hash),
            sender: account,
          });
        });
      }
    });
  }

  it("covers every signature form lcp reads, sponsored and not, and the three kinds of nonce key", () => {
    const forms = new Set(ROWS.map((r) => `${r.node.signature.type}${r.node.signature.type === "keychain" ? `/${r.node.signature.inner}` : ""}`));
    expect([...forms].sort()).toEqual(["keychain/p256", "keychain/secp256k1", "keychain/string", "p256", "secp256k1", "string", "webAuthn"]);
    expect(new Set(ROWS.map((r) => r.node.feePayerSigned))).toEqual(new Set([true, false]));
    expect(new Set(ROWS.map((r) => (r.state.replaySlot ? "expiring" : r.state.protocolNonce ? "protocol" : "lane")))).toEqual(new Set(["expiring", "protocol", "lane"]));
    expect(new Set(ROWS.map((r) => r.network))).toEqual(new Set(["eip155:4217", "eip155:42431"]));
    // The opening and key-authorization checks above ran on the rows they name.
    expect(ROWS.filter((r) => openedLog(r) !== undefined).map((r) => r.name)).toEqual(["O-1", "O-2", "O-3", "O-4", "O-5", "O-6", "O-7", "O-8", "O-9", "V-1", "V-2", "V-3"]);
    expect(ROWS.filter((r) => r.node.keyAuthorization !== null).map((r) => r.name)).toEqual(["R-8", "R-12"]);
    // The expiring nonce with a zero nonce and with a random one, with and without validAfter: a random nonce with
    // validAfter is what stock mppx 0.22.10's session client signs for an opening on viem 2.58.10.
    const expiring = ROWS.filter((r) => r.state.replaySlot !== undefined);
    expect(new Set(expiring.map((r) => `${r.node.nonce === "0" ? "zero" : "random"} ${r.node.validAfter === null ? "-" : "validAfter"}`))).toEqual(
      new Set(["zero validAfter", "zero -", "random -", "random validAfter"]),
    );
  });
});

/** A ledger transaction of a real row: its real hash, block, result, sender, logs and signed bytes. */
const ledgerTx = (r: Row, raw: Hex = r.raw, hash: Hex = r.hash, logs: readonly EvmLog[] = r.receipt.logs): LedgerTx => ({
  hash,
  block: BigInt(r.block),
  status: r.receipt.status as 0 | 1,
  from: lower(r.node.from),
  to: r.node.calls[0]!.to,
  input: "0x",
  logs,
  raw,
});

describe("the constructed Tempo ledger's nonce precompile against the chain (test/eip155-tempo-mpp-tempo-ledger.ts)", () => {
  // A ledger holding each network's real transactions in their real blocks answers the replay slot of each exactly as
  // the chain did at the block before and at the including block, and the keychain's getKey reads each key slot as the
  // chain's answer read it: so a ledger cannot agree with lcp by its own construction alone.
  for (const network of ["eip155:4217", "eip155:42431"] as const) {
    it(`${network}: every real replay slot, and every key slot`, async () => {
      const rows = ROWS.filter((r) => r.network === network);
      const top = rows.reduce((m, r) => (BigInt(r.block) > m ? BigInt(r.block) : m), 0n);
      const reader = tempoLedgerReader({ network, heads: { latest: top, safe: top, finalized: top }, txs: rows.map((r) => ledgerTx(r)) });
      let slots = 0;
      for (const r of rows) {
        const s = r.state.replaySlot;
        if (s !== undefined) {
          const block = BigInt(r.block);
          expect([await reader.storageAt(NONCE_PRECOMPILE, s.slot, block - 1n), await reader.storageAt(NONCE_PRECOMPILE, s.slot, block)]).toEqual([
            lower(s.before),
            lower(s.at),
          ]);
          slots++;
        }
        const g = r.state.getKey;
        if (g !== undefined) {
          const carried = carriedKeyAuthorization(wire(r)) as Hex;
          const read = readKeyAuthorization(carried);
          if (isRefusal(read)) throw new Error("refused");
          const slot: KeySlot = { account: lower(r.node.from), keyId: read.keyId, expiry: null, witness: `0x${"00".repeat(32)}` };
          const chain = servedReader(r);
          const block = BigInt(r.block);
          for (const at of [block - 1n, block]) expect(await slotConsumedAt(slot, reader, at)).toBe(await slotConsumedAt(slot, chain, at));
        }
      }
      expect(slots).toBe(rows.filter((r) => r.state.replaySlot !== undefined).length);
      expect(slots).toBeGreaterThan(5);
    });
  }
});

// ── The controls: each one edit of a real row.

/** The split-memo reference of R-1's transfer, read from its signed bytes: R-1 carries MPP's attribution memo where an lcp payment carries H. */
function referenceOf(r: Row, raw: Hex = r.raw): TempoSplitRef {
  const v = tempoValueOf(bytesOf(raw)!)!;
  const call = r.node.calls[0]!;
  expect(call.input.slice(0, 10)).toBe(TRANSFER_WITH_MEMO_SELECTOR);
  return {
    network: r.network,
    payer: v.sender,
    payee: addressOf(word(`0x${call.input.slice(10)}`, 0)),
    currency: lower(call.to!),
    h: word(`0x${call.input.slice(10)}`, 2),
    validBefore: v.validBefore!.toString(),
    nonce: { key: v.key.toString(), value: v.nonce.toString() },
    signed: v.signed,
  };
}

/** A ledger of row `r`'s network around its block: two blocks a second from its timestamp, the heads 100 blocks on. */
function around(r: Row, txs: readonly LedgerTx[]) {
  const b = BigInt(r.block);
  const t = BigInt(r.blockTimestamp);
  const head = b + 100n;
  return tempoLedgerReader({ network: r.network, heads: { latest: head, safe: head, finalized: head }, txs, timestamp: (n) => t + (n - b) / 2n });
}
const aroundR1 = (txs: readonly LedgerTx[]) => around(row("R-1"), txs);
const fromBelow = (r: Row) => ({ act: "payment" as const, finality: "finalized" as const, search: { block: BigInt(r.block) - 10n } });
const fromBelowR1 = () => fromBelow(row("R-1"));

/**
 * `raw`'s envelope with item 7, the nonce, set to `nonce` where it is given, and the sender's signature made with `key`
 * over the form the sender signs (`senderSigned`), r ‖ s ‖ v with v 27 or 28 as R-1 carries it. Every other item is kept.
 */
async function resign(raw: Hex, key: Hex, nonce?: bigint): Promise<Hex> {
  const items = fromRlp(`0x${raw.slice(4)}` as ViemHex) as unknown as (ViemHex | ViemHex[])[];
  if (nonce !== undefined) items[7] = nonce === 0n ? "0x" : toHex(nonce);
  const decoded = decodeEnvelope(bytesOf(`0x76${toRlp(items as never).slice(2)}`)!);
  if (isRefusal(decoded)) throw new Error(`refused: ${decoded.code}`);
  const s = await sign({ hash: keccakHex(senderSigned(decoded)) as ViemHex, privateKey: key as ViemHex });
  items[items.length - 1] = `0x${s.r.slice(2).padStart(64, "0")}${s.s.slice(2).padStart(64, "0")}${(Number(s.yParity) + 27).toString(16)}` as ViemHex;
  return `0x76${toRlp(items as never).slice(2)}` as Hex;
}

/** Anvil's published development key #0. */
const DEV_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const DEV = lower(privateKeyToAccount(DEV_KEY).address);

describe("the controls (tempo-transactions.json `controls`)", () => {
  it("C-1: R-1 left out of its block, the heads past its validBefore: its value reads unconsumed below validBefore, and the read proves no absence", async () => {
    const c = control("C-1");
    expect(c.of).toBe("R-1");
    const r = row("R-1");
    const ref = referenceOf(r);
    // The row itself: the split-memo read settles on R-1, the payment presented, at its block.
    const landed = await tempoSplitMemo.status(ref, aroundR1([ledgerTx(r)]), fromBelowR1());
    expect(landed).toMatchObject({ state: "settled", transaction: lower(r.hash), position: BigInt(r.block), presented: "yes" });
    // The edit: the same ledger without R-1.
    const left = aroundR1([]);
    const last = BigInt(r.block) + 2n * (BigInt(r.node.validBefore!) - BigInt(r.blockTimestamp)) - 1n;
    expect(await left.storageAt(NONCE_PRECOMPILE, r.state.replaySlot!.slot, last)).toBe(hexOf(uintWord(0n)));
    expect(await tempoSplitMemo.status(ref, left, fromBelowR1())).toMatchObject(c.expect);
  });

  it("C-2: R-1's signed bytes served under R-4's hash: every read that fetches R-4 by its hash holds them to it, unparseable", async () => {
    const c = control("C-2");
    const [from, under] = [row(c.of), row("R-4")];
    expect([from.network, keccakHex(wire(from))]).toEqual([under.network, lower(from.hash)]);
    const served = servedReader(under, { rawAs: from.raw, heads: true });
    // The nonce walk, reading R-4's block for the transaction that took R-4's value.
    const block = BigInt(under.block);
    expect(await consumerOf(valueOf(under), served, block)).toEqual({
      walk: { of: "nonce", consumed: block, unconsumed: block - 1n, ...(under.transactionIndex === 0 ? {} : { tx: under.transactionIndex }) },
      why: c.expect["walk"],
    });
    // The split-memo read of a push naming R-4, its value read from the bytes served for it.
    const ref = { ...referenceOf(under), named: lower(under.hash) };
    const query = { act: "payment" as const, finality: "finalized" as const, search: { block } };
    expect(await tempoSplitMemoPush.status(ref, servedReader(under, { rawAs: from.raw, heads: true }), query)).toMatchObject(c.expect["status"] as object);
    // The same reads of R-4's own bytes: the walk finds R-4, and the read is not refused.
    expect((await consumerOf(valueOf(under), servedReader(under, { heads: true }), block)).transaction).toBe(lower(under.hash));
    expect(await tempoSplitMemoPush.status(ref, servedReader(under, { heads: true }), query)).not.toMatchObject({ state: "unreadable" });
  });

  it("C-3: R-5 signed again, and again with its nonce plus one: another expiring nonce hash, so an act under it is not the payment presented", async () => {
    const c = control("C-3");
    const r = row(c.of);
    // R-5 pays its own fee, so a chain could hold it signed again: no fee payer's signature commits to its sender.
    expect(r.node.feePayerSigned).toBe(false);
    // R-5 as development key #0 signs it, and the same with item 7 one more: the two differ in the nonce alone.
    const base = await resign(r.raw, DEV_KEY);
    const edited = await resign(r.raw, DEV_KEY, BigInt(r.node.nonce) + 1n);
    const a = tempoValueOf(bytesOf(base)!)!;
    const b = tempoValueOf(bytesOf(edited)!)!;
    expect([a.sender, b.sender]).toEqual([DEV, DEV]);
    expect(b.nonce - a.nonce).toBe(1n);
    expect(sameValue(a, b)).toBe(c.expect["sameValue"]);
    expect(a.signed).not.toBe(b.signed);
    // R-5's logs, with the payer the development key's account: the read of a reference presenting `base` settles on
    // the edited transaction, the payer's act carrying the memo under another value, not the payment presented.
    const payerTopic = `0x${lower(r.node.from).slice(2).padStart(64, "0")}`;
    const asDev = r.receipt.logs.map((l) => ({ ...l, topics: l.topics.map((t) => (lower(t) === payerTopic ? `0x${DEV.slice(2).padStart(64, "0")}` : t)) as Hex[] }));
    const ref = referenceOf(r, base);
    const at = (raw: Hex) => tempoSplitMemo.status(ref, around(r, [{ ...ledgerTx(r, raw, keccakHex(bytesOf(raw)!), asDev), from: DEV }]), fromBelow(r));
    expect(await at(base)).toMatchObject({ state: "settled", presented: "yes", transaction: keccakHex(bytesOf(base)!) });
    expect(await at(edited)).toMatchObject({ state: "settled", presented: c.expect["presented"], transaction: keccakHex(bytesOf(edited)!) });
  });

  it("C-4: O-1's opening credential with its descriptor naming R-9's expiring nonce hash is refused", async () => {
    const c = control("C-4");
    const r = row("O-1");
    const log = openedLog(r);
    const salt = word(log.data, 3);
    const payee = addressOf(log.topics[3]!);
    const token = addressOf(word(log.data, 1));
    const b64 = (s: string) => Buffer.from(s).toString("base64url");
    // The challenge as lcp places a v2 session for an ATR whose hash is O-1's salt (profile mpp-session-evm-tempo,
    // rules 1 and 2; mpp/charge rules 1 and 3): the id the hash's base64url and position 0, `opaque` naming it. The
    // credential is O-1's real transaction with the descriptor its log names; `bound` does not read the opening
    // voucher's signature, which it carries as zeros.
    const challenge = {
      realm: "api.seller.example",
      method: "tempo",
      intent: "session",
      request: b64(
        JSON.stringify({ amount: "1", currency: token, methodDetails: { chainId: chainOf(r), escrowContract: "0x4D50500000000000000000000000000000000000", sessionProtocol: "v2" }, recipient: payee }),
      ),
      expires: new Date(Number(r.node.validBefore!) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
      id: `${Buffer.from(salt.slice(2), "hex").toString("base64url")}.0`,
      opaque: b64(JSON.stringify({ legalContext: `lcp:sha256:${salt}`, legalContextUrl: "https://seller.example/atr" })),
    };
    const descriptor = {
      payer: addressOf(log.topics[2]!),
      payee,
      operator: addressOf(word(log.data, 0)),
      token,
      salt,
      authorizedSigner: addressOf(word(log.data, 2)),
      expiringNonceHash: word(log.data, 4),
    };
    const credential = (d: typeof descriptor) => ({
      challenge,
      payload: { action: "open", type: "transaction", channelId: log.topics[1], transaction: r.raw, authorizedSigner: descriptor.authorizedSigner, descriptor: d, cumulativeAmount: "1", signature: `0x${"00".repeat(65)}` },
    });
    expect(await sessionTempo.bound(credential(descriptor) as never)).toBe(salt);
    const other = valueOf(row("R-9")).signed;
    expect(await sessionTempo.bound(credential({ ...descriptor, expiringNonceHash: other }) as never)).toEqual({ refused: true, code: c.expect["code"] });
  });

  it("C-5: R-12's getKey at its block answered as at the block before, the block after as served: the walk closes there and names no transaction", async () => {
    const c = control("C-5");
    const r = row("R-12");
    const next = c.served!;
    const carried = carriedKeyAuthorization(wire(r)) as Hex;
    const read = readKeyAuthorization(carried);
    if (isRefusal(read)) throw new Error("refused");
    const slot: KeySlot = { account: lower(r.node.from), keyId: read.keyId, expiry: read.expiry ?? null, witness: `0x${"00".repeat(32)}` };
    const block = BigInt(r.block);
    expect(BigInt(next.block)).toBe(block + 1n);
    // The positive half is R-12's own key authorization check above: unedited, the walk finds R-12 in its block.
    // The edit: the slot reads unconsumed at R-12's block, so the first block it reads consumed at is the block after,
    // whose transactions, none the account's, register no key. The walk reads them whole and names none.
    const edited = servedReader(r, { getKeyAt: r.state.getKey!.before, next });
    const walked = await slotConsumer(slot, edited, block + 1n);
    expect(walked).toEqual({
      walk: { of: "slot", consumed: BigInt((c.expect["walk"] as { consumed: string }).consumed), unconsumed: BigInt((c.expect["walk"] as { unconsumed: string }).unconsumed), tx: (c.expect["walk"] as { tx: number }).tx },
      undecoded: c.expect["undecoded"],
    });
    expect(walked.walk.tx).toBe(next.blockTransactions.length);
    expect(edited.asked.filter((a) => a.startsWith("raw ")).map((a) => a.slice(4))).toEqual(next.blockTransactions);
  });
});
