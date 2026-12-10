// Replays fixtures/svm-search-devnet.json: Solana devnet's answers to the calls the Solana search for H makes, and to
// those that show what a search read whole rests on. The search pages getSignaturesForAddress of the buyer's own account
// and takes a signature as a candidate only where the entry's memo, the node's rendering of the transaction's top-level
// Memo instructions, holds H's LCP string. A search read whole holds every act of the buyer that carries H only where
// that listing names each transaction the buyer signs, whoever pays its fee, whether the buyer signs it writable or
// read-only, whatever its message version and its result, and where that rendering names each top-level instruction of
// both Memo programs the read takes, v3 and v4. The recording shows each on the transactions it holds, which is what the
// search needs to meet every act of the buyer's that carries H. The listing proves no absence: a node can list less than
// the ledger holds and say nothing of it (read-status rule 25). The walk of the chain's blocks proves it: the buyer's
// failed payment, read at a head where fixtures/svm-walk-devnet.json holds the blocks above the position given, answers
// `failed`, `transaction-failed`. The reader answers as `SvmReader` documents (getTransaction's base64 wire, its loaded
// addresses, inner instructions and token balances; getSignaturesForAddress's entries; getBlock's blocks) from the
// recorded answers alone, refusing a request not recorded, and the last case checks that every recorded request was
// asked.
import { expect, it } from "vitest";
import { toLcpString } from "../src/index.js";
import { MEMO_V3, MEMO_V4, svmStatus } from "../src/svm.js";
import { keyString } from "../src/internal/svm.js";
import { F, at, MINT, answer, asked, decoded, landedAt, listing, readerFor, rendering, roles, unnamed, type Block } from "./svm-devnet-replay.js";
import { issuedAt } from "./svm-chain.js";
import { recordedAt } from "./svm-devnet-blocks.js";

it("the recording is Solana devnet's, served by solana-core 4.5.0-rc.1", () => {
  expect(F.network.startsWith("solana:")).toBe(true);
  expect(answer<string>("getGenesisHash", []).startsWith(F.network.slice("solana:".length))).toBe(true);
  expect(answer<Record<string, unknown>>("getVersion", [])["solana-core"]).toBe("4.5.0-rc.1");
});

it.each(F.reads.filter((r) => r.name === "sponsored"))(
  "the search alone finds the buyer's payment $transaction, listed under the buyer's account, which signed it read-only beside another account paying the fee: settled",
  async (r) => {
    const landed = landedAt(r.transaction);
    const tx = decoded(landed);
    const { version, signers, readOnly } = roles(tx);
    expect(landed.version).toBe(0);
    expect(version).toBe(0);
    expect(signers).toHaveLength(2);
    expect(signers[0]).not.toBe(F.buyer);
    expect(signers[1]).toBe(F.buyer);
    expect(readOnly).toEqual([F.buyer]);
    const ref = await unnamed(tx, r.payee);
    expect(ref.payer).toBe(F.buyer);
    expect(ref.transaction).toBeUndefined();
    expect(listing(F.buyer).find((e) => e.signature === r.transaction)).toEqual({
      err: null,
      memo: `[77] ${toLcpString(ref.h)}`,
      signature: r.transaction,
      slot: landed.slot,
    });
    const looked: string[] = [];
    // The reference states the read's position at issue, its blockhash constructed: no block at that slot is read.
    const status = await svmStatus({ ...ref, position: issuedAt(BigInt(r.after)) }, readerFor(looked), { act: "payment", finality: "finalized" });
    expect(status).toEqual({
      state: "settled",
      transaction: r.transaction,
      position: BigInt(landed.slot),
      finality: "finalized",
      presented: "yes",
      moved: [{ asset: MINT, amount: "48125", to: r.payee, transaction: r.transaction, place: 2 }],
      signer: F.buyer,
      foreign: [],
    });
    // The read looked up the one candidate the listing named, and nothing else.
    expect(looked).toEqual([r.transaction]);
  },
);

it("the buyer's failed payment is listed under its account with its memo, and the walk of the blocks above the position proves no other act: failed, transaction-failed", async () => {
  const r = F.reads.find((x) => x.name === "failed")!;
  const landed = landedAt(r.transaction);
  const tx = decoded(landed);
  const { version, signers, readOnly } = roles(tx);
  expect(landed.meta.err).toEqual({ InsufficientFundsForRent: { account_index: 2 } });
  expect(version).toBe(0);
  expect(signers).toHaveLength(2);
  const ref = await unnamed(tx, r.payee);
  expect(signers[1]).toBe(ref.payer);
  expect(readOnly).toEqual([]);
  expect(listing(ref.payer).find((e) => e.signature === r.transaction)).toEqual({
    err: landed.meta.err,
    memo: `[77] ${toLcpString(ref.h)}`,
    signature: r.transaction,
    slot: landed.slot,
  });
  // Read at the head 530,741,893, the payment's own block, with the position its parent, 530,741,892: the listing meets
  // the failed payment, the one candidate it names, and the walk reads the block above the position, which holds it and
  // no other act of the buyer's carrying H, a retry under another blockhash among them (read-status rules 7, 24, 25).
  const looked: string[] = [];
  const stated = { ...ref, position: recordedAt(530_741_892n) };
  const status = await svmStatus(stated, at(readerFor(looked), 530_741_893n), { act: "payment", finality: "finalized" });
  expect(looked).toEqual([r.transaction]);
  expect(status).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: r.transaction, position: 530_741_893n, moved: [], foreign: [] });
});

it.each([...F.reads.map((r) => r.transaction), ...F.rendered])(
  "each recorded listing of a signer names %s, with its result and its top-level Memo instructions rendered as [length] text",
  (signature) => {
    const landed = landedAt(signature);
    const tx = decoded(landed);
    const memo = rendering(tx);
    expect(memo).not.toBeNull();
    const under = roles(tx).signers.filter((s) => F.listed.includes(s));
    expect(under.length).toBeGreaterThan(0);
    for (const signer of under) {
      expect(listing(signer).find((e) => e.signature === signature), signer).toEqual({ err: landed.meta.err, memo, signature, slot: landed.slot });
    }
  },
);

it("the listed transactions span the three message versions, both Memo programs, both results, and a signer that pays the fee, one that signs writable and one read-only beside it", () => {
  const seen = { versions: new Set<string>(), programs: new Set<string>(), failed: 0, succeeded: 0, roles: new Set<string>() };
  for (const signature of [...F.reads.map((r) => r.transaction), ...F.rendered]) {
    const landed = landedAt(signature);
    const tx = decoded(landed);
    const { version, signers, readOnly } = roles(tx);
    seen.versions.add(String(version));
    for (const ix of tx.instructions) {
      const program = keyString(tx.keys[ix.program]!);
      if (program === MEMO_V3 || program === MEMO_V4) seen.programs.add(program);
    }
    if (landed.meta.err === null) seen.succeeded++;
    else seen.failed++;
    signers.forEach((s, i) => {
      if (!F.listed.includes(s)) return;
      seen.roles.add(i === 0 ? "fee payer" : readOnly.includes(s) ? "read-only" : "writable");
    });
  }
  expect([...seen.versions].sort()).toEqual(["0", "1", "legacy"]);
  expect([...seen.programs].sort()).toEqual([MEMO_V4, MEMO_V3].sort());
  expect(seen).toMatchObject({ failed: 2, succeeded: 3 });
  expect([...seen.roles].sort()).toEqual(["fee payer", "read-only", "writable"]);
});

it.each(F.blocks)("each transaction of block %i that the buyer signs is listed under the buyer's account, and the listing names no other there", (slot) => {
  const block = answer<Block>("getBlock", [
    slot,
    { encoding: "json", transactionDetails: "accounts", maxSupportedTransactionVersion: 1, rewards: false, commitment: "finalized" },
  ]);
  const signed = block.transactions
    .filter((t) => t.transaction.accountKeys.some((k) => k.pubkey === F.buyer && k.signer))
    .map((t) => t.transaction.signatures[0]);
  expect(signed).toHaveLength(1);
  expect(listing(F.buyer).filter((e) => e.slot === slot).map((e) => e.signature)).toEqual(signed);
});

it("every recorded request is one a case above asked", () => {
  expect([...asked].sort((a, b) => a - b)).toEqual(F.calls.map((_, i) => i));
});
