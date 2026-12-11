// Tempo's node reads a keychain signature of type 0x03 (V1) by the hardfork in force at the block that includes the
// transaction: before T1C the access key signs the transaction's sig_hash itself and the node takes the account the
// signature names as the sender; from T1C it refuses one, LegacyKeychainSignature (tempoxyz/tempo `tempo/v1.19.3`
// crates/primitives/src/transaction/tt_signature.rs:375-401, :963-977; crates/evm/src/handler.rs:1415-1426), T1C in
// force from its activation at the block's timestamp (crates/evm/src/lib.rs:270-272). lcp refused every 0x03 signature,
// so it read none of the transactions Tempo included with one before T1C: their sender, their value, the key a key
// authorization among them registered, or a push naming one. The `keychainByHardfork` rows of
// vectors/tempo-transactions.json are real transactions on either side of T1C, each read here as its block includes it,
// over the state and the block the chain served; control C-6 is one of them with its block's timestamp moved to T1C.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bytesOf, keccakHex, type Hex } from "../src/evm-abi.js";
import { ReaderError, type EvmLog } from "../src/evm.js";
import { readKeyAuthorization } from "../src/internal/key-authorization.js";
import { carriedKeyAuthorization, decodeEnvelope, tempoSignature, type Inclusion } from "../src/internal/tempo-envelope.js";
import { TEMPO_HARDFORKS } from "../src/internal/tempo-hardforks.js";
import { slotConsumer, type KeySlot } from "../src/internal/tempo-key-slot.js";
import { NONCE_PRECOMPILE, consumerOf, tempoValueOf, type TempoSearchReader, type TempoValue } from "../src/internal/tempo-nonce.js";
import { FETCHED } from "../src/mpp-challenge.js";
import { tempoSplitMemoPush } from "../src/mpp-tempo.js";
import { ACCOUNT_KEYCHAIN, expiringNonceHash } from "../src/tempo.js";
import { atIssue } from "./evm-blocks.js";
import { rowsOf } from "./rows.js";
import { UNSERVED_EVM } from "./unserved.js";

interface Mark {
  slot?: Hex;
  before: Hex;
  at: Hex;
}
interface Row {
  name: string;
  network: `eip155:${number}`;
  hash: Hex;
  raw: Hex;
  block: string;
  blockTimestamp: string;
  transactionIndex: number;
  node: {
    from: Hex;
    chainId: string;
    nonceKey: string;
    nonce: string;
    validBefore: string | null;
    feePayerSigned: boolean;
    signature: { version: "v1" | "v2"; inner: string; account: Hex; keyId: Hex };
    keyAuthorization: { keyId: Hex; chainId: string } | null;
    blockTimestamp: string;
  };
  receipt: { status: number; logs: EvmLog[] };
  blockTransactions: Hex[];
  preceding: Record<string, Hex>;
  precedingBodies: Record<string, { from: Hex; to: Hex | null; input: Hex }>;
  state: { transactionSlot?: Mark; replaySlot?: Mark; protocolNonce?: Mark; laneNonce?: Mark; getKey?: Mark };
}
interface Header {
  block: string;
  timestamp: string;
  hash: Hex;
}

const V = JSON.parse(readFileSync(new URL("../vectors/tempo-transactions.json", import.meta.url), "utf8")) as {
  keychainByHardfork: { t1c: Record<string, { activation: string; constantBlock: string; lastBefore: Header; first: Header }>; rows: Row[] };
  controls: { name: string; of: string; expect: Record<string, unknown> }[];
};
const ROWS = rowsOf(V.keychainByHardfork.rows, "tempo-transactions.json keychainByHardfork rows", { exact: 6 });
const row = (name: string): Row => ROWS.find((r) => r.name === name)!;
const C6 = rowsOf(V.controls, "tempo-transactions.json controls", { keep: ["C-6", (c) => c.name === "C-6"], leave: ["the others", (c) => c.name !== "C-6"] })[0]!;

const lower = (a: string): Hex => a.toLowerCase() as Hex;
const wire = (r: Row): Uint8Array => bytesOf(r.raw)!;
const t1c = (r: Row): bigint => BigInt(V.keychainByHardfork.t1c[r.network]!.activation);
/** The block that includes the row, as the chain served it, or at `timestamp`. */
const at = (r: Row, timestamp = BigInt(r.blockTimestamp)): Inclusion => ({ network: r.network, timestamp });
/** The row's value as the node names it: its sender, nonce key, nonce and validBefore, and its own hash. */
const nodeValue = (r: Row): TempoValue => ({
  sender: lower(r.node.from),
  key: BigInt(r.node.nonceKey),
  nonce: BigInt(r.node.nonce),
  signed: expiringNonceHash(wire(r), r.node.from) as Hex,
  validBefore: r.node.validBefore === null ? null : BigInt(r.node.validBefore),
  transaction: lower(r.hash),
});

/**
 * A reader that answers only what the chain served for row `r`: its state at the block before and at its block, its
 * block's header, list and transactions, their signed bytes, and the bodies of those that are not Tempo transactions.
 * Anything else rejects, so a read the chain was not asked fails. `timestamp` serves the block's header with another
 * timestamp (control C-6).
 */
function served(r: Row, edit: { timestamp?: bigint } = {}): TempoSearchReader & { readonly asked: string[] } {
  const asked: string[] = [];
  const block = BigInt(r.block);
  const no = (what: string): never => {
    throw new ReaderError("transport", `not recorded: ${what}`);
  };
  const pick = (m: Mark | undefined, n: bigint, what: string): Hex => (m === undefined ? no(what) : n === block ? m.at : n === block - 1n ? m.before : no(`${what} at ${n}`));
  return {
    asked,
    ...UNSERVED_EVM,
    network: r.network,
    async storageAt(address, slot, n) {
      asked.push(`storageAt ${n}`);
      const m = [r.state.transactionSlot, r.state.replaySlot].find((s) => s?.slot !== undefined && lower(s.slot) === lower(slot));
      return lower(address) === NONCE_PRECOMPILE ? pick(m, n, `storageAt ${slot}`) : no(`storageAt ${address}`);
    },
    async nonceAt(account, n) {
      asked.push(`nonceAt ${n}`);
      return lower(account) === lower(r.node.from) ? BigInt(pick(r.state.protocolNonce, n, "nonceAt")) : no(`nonceAt ${account}`);
    },
    async call(to, _data, n) {
      asked.push(`call ${n}`);
      if (lower(to) === NONCE_PRECOMPILE) return pick(r.state.laneNonce, n, "getNonce");
      if (lower(to) === ACCOUNT_KEYCHAIN) return pick(r.state.getKey, n, "getKey");
      return no(`call ${to}`);
    },
    async blockTransactions(n) {
      asked.push(`blockTransactions ${n}`);
      return n === block ? r.blockTransactions : no(`blockTransactions ${n}`);
    },
    async raw(tx) {
      asked.push(`raw ${tx}`);
      return lower(tx) === lower(r.hash) ? r.raw : (r.preceding[tx] ?? r.preceding[lower(tx)] ?? no(`raw ${tx}`));
    },
    async receipt(tx) {
      asked.push(`receipt ${tx}`);
      return lower(tx) === lower(r.hash) ? { transactionHash: r.hash, status: r.receipt.status as 0 | 1, blockNumber: block, logs: r.receipt.logs } : no(`receipt ${tx}`);
    },
    async transaction(tx) {
      asked.push(`transaction ${tx}`);
      const body = r.precedingBodies[tx] ?? r.precedingBodies[lower(tx)];
      return body === undefined ? no(`transaction ${tx}`) : { hash: tx, ...body };
    },
    async blockNumber() {
      return no("blockNumber");
    },
    async block(n) {
      asked.push(`block ${n}`);
      return n === block ? { number: block, timestamp: edit.timestamp ?? BigInt(r.blockTimestamp), hash: atIssue(n).hash } : no(`block ${n}`);
    },
    async logs() {
      return no("logs");
    },
  };
}

describe("vectors/tempo-transactions.json `keychainByHardfork`: a keychain signature read by the hardfork in force at its block", () => {
  it("T1C's first block on each chain is the first whose timestamp reaches T1C's activation, which lcp holds", () => {
    for (const [network, t] of Object.entries(V.keychainByHardfork.t1c)) {
      expect(BigInt(t.activation)).toBe(TEMPO_HARDFORKS[network]!.t1c);
      expect([BigInt(t.lastBefore.timestamp) < BigInt(t.activation), BigInt(t.first.timestamp) >= BigInt(t.activation)]).toEqual([true, true]);
      expect(BigInt(t.first.block)).toBe(BigInt(t.lastBefore.block) + 1n);
    }
    // On mainnet Tempo's constant names the block after the first one whose timestamp is T1C's.
    expect(V.keychainByHardfork.t1c["eip155:4217"]!.constantBlock).toBe("8967991");
    expect(V.keychainByHardfork.t1c["eip155:4217"]!.first.block).toBe("8967990");
  });

  for (const r of ROWS) {
    const v1 = r.node.signature.version === "v1";
    describe(`${r.name} (${r.network}, ${r.hash}, keychain ${r.node.signature.version}, ${v1 ? "before" : "after"} T1C)`, () => {
      it("its signed bytes hash to its name, its block is the node's, and its signature is the version the node names", () => {
        expect(keccakHex(wire(r))).toBe(lower(r.hash));
        expect(r.node.blockTimestamp).toBe(r.blockTimestamp);
        expect(BigInt(r.blockTimestamp) < t1c(r)).toBe(v1);
        const items = decodeEnvelope(wire(r));
        if (!Array.isArray(items)) throw new Error("the envelope does not decode");
        expect((items.at(-1) as { bytes: Uint8Array }).bytes[0]).toBe(v1 ? 0x03 : 0x04);
      });

      it("tempoSignature reads, as its block includes it, the node's sender and access key", () => {
        expect(tempoSignature(wire(r), at(r))).toEqual({ sender: lower(r.node.from), key: lower(r.node.signature.keyId) });
        expect(lower(r.node.signature.account)).toBe(lower(r.node.from));
      });

      if (v1) {
        it("presented with no block, or in a block from T1C, it is refused as Tempo's node refuses it there; a second before T1C it reads", () => {
          const refused = { refused: true, code: "tempo/tx-malformed" };
          expect(tempoSignature(wire(r))).toEqual(refused);
          expect(tempoSignature(wire(r), at(r, t1c(r)))).toEqual(refused);
          expect(tempoSignature(wire(r), at(r, t1c(r) - 1n))).toEqual({ sender: lower(r.node.from), key: lower(r.node.signature.keyId) });
          // A chain whose schedule lcp does not hold is read as one on which T1C is in force from its first block.
          expect(tempoSignature(wire(r), { network: "eip155:1337", timestamp: BigInt(r.blockTimestamp) })).toEqual(refused);
        });
      } else {
        it("a V2 signature reads at any block, as no chain includes one before T1C", () => {
          expect(tempoSignature(wire(r))).toEqual({ sender: lower(r.node.from), key: lower(r.node.signature.keyId) });
        });
      }

      it("tempoValueOf reads, as its block includes it, the nonce key, the nonce, the sender and validBefore the node names", () => {
        const { transaction: _, ...value } = nodeValue(r);
        expect(tempoValueOf(wire(r), at(r))).toEqual(value);
      });

      it("consumerOf, on the state and the block the chain served, finds this transaction as the one that took its value", async () => {
        const reader = served(r);
        const block = BigInt(r.block);
        expect(await consumerOf(nodeValue(r), reader, block)).toEqual({
          walk: { of: "nonce", consumed: block, unconsumed: block - 1n, ...(r.transactionIndex === 0 ? {} : { tx: r.transactionIndex }) },
          transaction: lower(r.hash),
        });
      });

      if (r.node.keyAuthorization !== null) {
        it("slotConsumer, on the getKey answers and the block the chain served, finds this transaction as the one that registered its key", async () => {
          const carried = carriedKeyAuthorization(wire(r));
          if (typeof carried !== "string") throw new Error("no key authorization read");
          const read = readKeyAuthorization(carried);
          if ("refused" in read) throw new Error(`refused: ${read.code}`);
          expect([lower(read.keyId), read.chainId.toString()]).toEqual([lower(r.node.keyAuthorization!.keyId), r.node.keyAuthorization!.chainId]);
          const slot: KeySlot = { account: lower(r.node.from), keyId: read.keyId, expiry: read.expiry ?? null, witness: `0x${"00".repeat(32)}` };
          const block = BigInt(r.block);
          expect(await slotConsumer(slot, served(r), block)).toEqual({
            walk: { of: "slot", consumed: block, unconsumed: block - 1n, ...(r.transactionIndex === 0 ? {} : { tx: r.transactionIndex }) },
            undecoded: [],
            transaction: lower(r.hash),
            sender: lower(r.node.from),
          });
        });
      }
    });
  }

  it("W-3 and W-5: one account's one access key, recovered over sig_hash itself under V1 before T1C and over V2's digest after", () => {
    const [w3, w5] = [row("W-3"), row("W-5")];
    expect([w3.node.signature.inner, w5.node.signature.inner]).toEqual(["secp256k1", "secp256k1"]);
    const read = tempoSignature(wire(w3), at(w3));
    expect(read).toEqual({ sender: lower(w3.node.from), key: lower(w3.node.signature.keyId) });
    expect(tempoSignature(wire(w5), at(w5))).toEqual(read);
    expect([lower(w5.node.from), lower(w5.node.signature.keyId)]).toEqual([lower(w3.node.from), lower(w3.node.signature.keyId)]);
  });

  describe("mpp/charge/tempo/split-memo/push names W-4, a V1 transaction the chain included", () => {
    const SPLIT = JSON.parse(readFileSync(new URL("../vectors/mpp-charge-tempo-split-memo.json", import.meta.url), "utf8"));
    const credential = JSON.parse(Buffer.from(SPLIT.push.authorization.replace(/^Payment /, ""), "base64url").toString("utf8"));
    const w4 = row("W-4");
    const naming = { ...credential, payload: { type: "hash", hash: w4.hash } };

    it("fetchPresented reads its block's timestamp, and bound reads its sender as that block does: it carries no transfer with this challenge's H", async () => {
      const reader = served(w4);
      const fetched = await tempoSplitMemoPush.fetchPresented(naming, reader);
      if ("refused" in fetched) throw new Error(`refused: ${(fetched as { code: string }).code}`);
      expect(await tempoSplitMemoPush.bound(fetched)).toEqual({ refused: true, code: "tempo/memo-not-bound" });
      expect((fetched as unknown as Record<symbol, { timestamp?: bigint }>)[FETCHED]!.timestamp).toBe(BigInt(w4.blockTimestamp));
      expect(reader.asked).toContain(`block ${w4.block}`);
    });

    it(`control ${C6.name}: the same block served at T1C's activation, ${C6.of}'s signature is refused as Tempo's node refuses it there`, async () => {
      expect(C6.of).toBe("W-4");
      const fetched = await tempoSplitMemoPush.fetchPresented(naming, served(w4, { timestamp: t1c(w4) }));
      if ("refused" in fetched) throw new Error(`refused: ${(fetched as { code: string }).code}`);
      expect(await tempoSplitMemoPush.bound(fetched)).toEqual(C6.expect);
    });
  });
});
