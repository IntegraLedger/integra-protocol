// A client retry under one H, through the Solana module's record as the core drives it: the module's `position` read
// at the claim, kept, and given back to each `read` as `from`. The payment presented is lcp's vector V2 of
// x402/exact/solana (vectors/x402-exact-solana.json), which never lands. Before the claim, another message of the same
// payer under the same H, its transfer to the same payee, landed at slot 1,010: V4's landed wire with its recent
// blockhash and its first signature changed, constructed, so that it is the client's first transaction, which the
// settler's answer never reached. The claim reads the node's finalized slot, 1,050, and lcp's read takes the position it
// is given as the caller's statement that no act asked about precedes it (read-status rule 4). So a position read at
// the claim, above an earlier act under the same H, made the read answer `failed` for a sale that was paid: where the
// listing lists the first transaction, `before-position`; where it leaves it out, the walk of the chain's blocks, which
// starts above the position, never reads it and proves the retry's window lapsed, `instrument-unused`. Every row is a
// constructed ledger the node below answers as the JSON-RPC methods document their results.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createKeyPairSignerFromPrivateKeyBytes, getBase58Decoder } from "@solana/kit";
import { decodeSvmTx } from "@integraledger/lcp/svm";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { toFacilitatorSvmSigner } from "@x402/svm";
import { afterEach, describe, expect, it } from "vitest";
import type { ChainRead, Module, X402Payment } from "../src/module.js";
import { solanaModules } from "../src/modules/solana/index.js";
import { stub, type Stub } from "./support.js";

const EXACT = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-solana.json", import.meta.url), "utf8"));
const DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" as const;
const PAYER = EXACT.fixed.payer as string;
const PAYEE = EXACT.fixed.payTo as string;
const MINT = EXACT.fixed.mint as string;
const MEMO = `[77] ${EXACT.fixed.L as string}`;
const CLAIM = 1_050;
const BASE = 1_060; // the block whose blockhash is the retry's

const b58 = getBase58Decoder();

/** The retry the client presents: V2, the payer's partially signed wire, never landed. */
const retry: X402Payment = (() => {
  const payload: PaymentPayload = { x402Version: 2, accepted: EXACT.V2.accepted as PaymentRequirements, payload: { transaction: EXACT.V2.wireBase64 } };
  return { payload, requirements: payload.accepted };
})();
const retryBlockhash = (() => {
  const tx = decodeSvmTx(new Uint8Array(Buffer.from(EXACT.V2.wireBase64, "base64")));
  if ("code" in tx) throw new Error(tx.code);
  return b58.decode(tx.blockhash);
})();

/** Constructed: the client's first transaction, V4's landed wire with its blockhash and its first signature changed. */
const first = (() => {
  const wire = new Uint8Array(Buffer.from(EXACT.V4.landedWireBase64, "base64"));
  const tx = decodeSvmTx(wire);
  if ("code" in tx) throw new Error(tx.code);
  const out = Uint8Array.from(wire);
  out.set(new Uint8Array(32).fill(7), Buffer.from(out).indexOf(Buffer.from(tx.blockhash)));
  out[64] = out[64]! ^ 0xff;
  const keys = tx.keys.map((k) => b58.decode(k));
  const transfer = tx.instructions.find((ix) => keys[ix.program] === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" && ix.data[0] === 12)!;
  const [source, , destination] = transfer.accounts;
  const balances = [
    { accountIndex: source, mint: MINT, owner: PAYER, uiTokenAmount: { amount: "0", decimals: 6 } },
    { accountIndex: destination, mint: MINT, owner: PAYEE, uiTokenAmount: { amount: "1000", decimals: 6 } },
  ];
  return {
    signature: b58.decode(out.subarray(1, 65)),
    landed: {
      slot: 1_010,
      transaction: [Buffer.from(out).toString("base64"), "base64"],
      meta: { err: null, loadedAddresses: { writable: [], readonly: [] }, innerInstructions: [], preTokenBalances: balances, postTokenBalances: balances },
    },
  };
})();

/** A constructed blockhash, the SHA-256 of the slot's decimal digits, but the retry's at its base. */
const hashAt = (slot: number) => (slot === BASE ? retryBlockhash : b58.decode(createHash("sha256").update(String(slot)).digest()));

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/**
 * A node at `head` (its finalized and confirmed slot) whose chain holds a block at every slot from 990, the first
 * transaction in the block at 1,010; its listing of the payer's account holds that transaction where `listsFirst`, and
 * a transaction of the payer's with no memo at 900.
 */
async function nodeAt(clock: { head: number }, listsFirst: boolean): Promise<Stub> {
  const older = b58.decode(new Uint8Array(64).fill(3));
  const listing = [
    ...(listsFirst ? [{ signature: first.signature, slot: 1_010, err: null, memo: MEMO, blockTime: null, confirmationStatus: "finalized" }] : []),
    { signature: older, slot: 900, err: null, memo: null, blockTime: null, confirmationStatus: "finalized" },
  ];
  return stub((_path, body) => {
    const { id, method, params } = body as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "getSlot":
        return ok(clock.head);
      case "getSignaturesForAddress": {
        const [address, config] = params as [string, { before?: string }];
        if (address !== PAYER) return ok([]);
        const at = config.before === undefined ? 0 : listing.findIndex((e) => e.signature === config.before) + 1;
        return ok(listing.slice(at));
      }
      case "getTransaction":
        return ok(params[0] === first.signature ? first.landed : null);
      case "getBlock": {
        const slot = params[0] as number;
        if (slot < 990 || slot > clock.head) return { jsonrpc: "2.0", id, error: { code: -32004, message: `Block not available for slot ${slot}` } };
        return ok({
          parentSlot: slot - 1,
          previousBlockhash: hashAt(slot - 1),
          blockhash: hashAt(slot),
          transactions: slot === 1_010 ? [first.landed] : [],
        });
      }
      default:
        return { jsonrpc: "2.0", id, error: { code: -32601, message: method } };
    }
  });
}

async function exactOn(url: string): Promise<Module> {
  const key = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(Buffer.from(EXACT.fixed.feePayerSeed as string, "hex")));
  const modules = solanaModules({ network: DEVNET, node: url, signer: toFacilitatorSvmSigner(key, { defaultRpcUrl: url }) });
  return modules.find((m) => m.facilitator.scheme === "exact")!;
}

/**
 * The record as the core drives it for the retry: the module's position at the claim, where it gives one, then each read
 * given it as `from` and the search position the read before answered, until the read is final or gives none.
 */
async function claimAndRead(head: number, listsFirst: boolean): Promise<ChainRead> {
  const clock = { head: CLAIM };
  node = await nodeAt(clock, listsFirst);
  const module = await exactOn(node.url);
  const since = module.record.position === undefined ? undefined : await module.record.position(retry, { deadline: performance.now() + 10_000 });
  clock.head = head;
  let search: unknown;
  for (let i = 0; i < 40; i++) {
    const read = await module.record.read(retry, {
      deadline: performance.now() + 10_000,
      ...(search === undefined ? {} : { search }),
      ...(since === undefined ? {} : { from: since }),
    });
    search = (read.answer as { search?: unknown }).search;
    if (read.outcome === "final" || search === undefined) return read;
  }
  throw new Error("the read never ended");
}

describe("a client retry under one H whose first transaction landed before the claim: the settler never reports the paid sale failed", () => {
  it("the listing lists the first transaction: the read settles on it, the sale's payment under another message, never failed, before-position", async () => {
    const read = await claimAndRead(1_100, true);
    const a = read.answer as { state: string; reason?: string };
    expect({ outcome: read.outcome, state: a.state, reason: a.reason }).toEqual({ outcome: "final", state: "settled", reason: undefined });
    expect(read.answer).toMatchObject({ transaction: first.signature, presented: "no" });
  });

  it("the listing leaves the first transaction out: the read proves nothing, pending, absence-unproven, never failed, instrument-unused", async () => {
    const read = await claimAndRead(1_220, false);
    const a = read.answer as { state: string; reason?: string };
    expect({ outcome: read.outcome, state: a.state, reason: a.reason }).toEqual({ outcome: "live", state: "pending", reason: "absence-unproven" });
  });
});
