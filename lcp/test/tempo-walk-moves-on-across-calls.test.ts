// mpp/charge/tempo/split-memo (profile rule 10; read-status rule 19): a node that serves fewer reads a call than the
// search needs, as a rate limit makes it, still moves the search on across calls. The value reads consumed and the
// search, read to the head, meets nothing that took it, so the read walks down from the head to the block that consumed
// it and through that block's transactions: the walk keeps its progress in the search position (`EvmCursor.walk`), so a
// node serving too few reads a call for the pages and the whole walk moves it on call by call to the transaction, which
// the read then answers. On a constructed Tempo ledger (test/eip155-tempo-mpp-tempo-ledger.ts); the payment is stock
// `mppx` 0.17.6's, signed through the vectors' oracle (test/eip155-tempo-mpp-split-oracle.ts) with Anvil's published
// development key #0 as the payer, reverted, so that it logs nothing the search meets.
import { keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm-abi.js";
import { ReaderError } from "../src/evm.js";
import type { EvmCursor } from "../src/internal/evm.js";
import type { StatusAnswer } from "../src/internal/read.js";
import { tempoSplitMemo, type TempoSplitRef } from "../src/mpp-tempo.js";
import type { TempoSearchReader } from "../src/tempo.js";
import { tempoLedgerReader } from "./eip155-tempo-mpp-tempo-ledger.js";
import { DEV_KEY, H, mppxPays, NOW, type WireChallenge } from "./eip155-tempo-mpp-split-oracle.js";

const PAYEE_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
const PAYER = privateKeyToAccount(DEV_KEY).address;
const PAYEE = privateKeyToAccount(PAYEE_KEY).address;
const CURRENCY = "0x20c0000000000000000000000000000000000000" as const;
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
type Answer = StatusAnswer<bigint, string, EvmCursor>;

/** A Tempo pull charge challenge to the payee, as lcp's `advertise` places it. */
function placed(): WireChallenge {
  const offer = {
    realm: "api.seller.example",
    method: "tempo",
    intent: "charge",
    expires: "2026-09-21T14:18:20Z",
    request: b64({ amount: "10000", currency: CURRENCY, recipient: PAYEE, methodDetails: { chainId: 42431, feePayer: false, supportedModes: ["pull"] } }),
  } as WireChallenge;
  const out = tempoSplitMemo.advertise([offer] as never, H as never, "https://seller.example/atr", offer as never, 0);
  if (!Array.isArray(out)) throw new Error(`advertise refused: ${JSON.stringify(out)}`);
  return out[0] as unknown as WireChallenge;
}

/** The reader's reads, each counted: past the `k`th of a call, the node refuses every read, as a rate limit does. */
function limited(base: TempoSearchReader, k: number): TempoSearchReader & { readonly served: () => number; readonly refused: () => number } {
  let served = 0;
  let refused = 0;
  const wrap =
    <A extends unknown[], R>(f: (...a: A) => Promise<R>) =>
    async (...a: A): Promise<R> => {
      if (served >= k) {
        refused++;
        throw new ReaderError("transport", "rate limited");
      }
      served++;
      return f(...a);
    };
  return {
    ...base,
    block: wrap(base.block.bind(base)),
    logs: wrap(base.logs.bind(base)),
    receipt: wrap(base.receipt.bind(base)),
    transaction: wrap(base.transaction.bind(base)),
    raw: wrap(base.raw.bind(base)),
    call: wrap(base.call.bind(base)),
    storageAt: wrap(base.storageAt.bind(base)),
    nonceAt: wrap(base.nonceAt.bind(base)),
    blockTransactions: wrap(base.blockTransactions.bind(base)),
    served: () => served,
    refused: () => refused,
  };
}

describe("mpp/charge/tempo/split-memo: a node that serves too few reads a call for the search and the walk to the value's consumer", () => {
  it("moves the walk on call by call to the transaction that consumed the value, and answers it as one call reading everything would", async () => {
    const paid = await mppxPays(placed(), "pull", NOW, DEV_KEY);
    const ref = await tempoSplitMemo.reference(paid.credential as never, placed() as never);
    if ("refused" in ref) throw new Error(ref.code);
    const raw = paid.credential.payload["signature"] as Hex;
    // The payment reverted at block 300 of a chain whose head is block 5,000: it logs nothing, and its nonce is taken.
    const spec = {
      network: "eip155:42431",
      heads: { latest: 5_000n, safe: 5_000n, finalized: 5_000n },
      txs: [{ hash: keccak256(raw), block: 300n, status: 0 as const, from: PAYER, to: CURRENCY, input: "0x" as Hex, logs: [], raw }],
    };
    const query = { act: "payment", finality: "finalized" } as const;

    // One call through a node that serves every read: the walk reads down from the head to block 300 and finds the
    // payment there. Reverted, it would answer transaction-failed; its search proving no absence, absence-unproven.
    const whole = tempoLedgerReader(spec);
    const control = await tempoSplitMemo.status(ref as TempoSplitRef, whole, query);
    expect(control).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { block: 5_001n, found: keccak256(raw) }, foreign: [] });
    const needed = whole.calls.length;

    // A node that serves twelve reads a call, about a third of what the control's call made: the heads, the history and
    // the value take about five of them, the first call's pages some more, and each call reads a few blocks of the walk
    // before the node refuses the rest. Each call resumes the walk from the position the last answered.
    const k = 12;
    expect(needed).toBeGreaterThan(2 * k);
    const answers: Answer[] = [];
    let search: EvmCursor | undefined;
    let refusals = 0;
    for (let call = 0; call < 40; call++) {
      const reader = limited(tempoLedgerReader(spec), k);
      const a = (await tempoSplitMemo.status(ref as TempoSplitRef, reader, search === undefined ? query : { ...query, search })) as Answer;
      refusals += reader.refused();
      answers.push(a);
      if (a.state !== "pending" || a.reason !== "search-incomplete") break;
      search = a.search;
    }
    // More than one call, each before the last refused on a read and moved the walk on, and the last answered as the
    // control did.
    expect(answers.length).toBeGreaterThan(3);
    expect(refusals).toBeGreaterThan(0);
    expect(answers.at(-1)).toEqual(control);
    const walks = answers.slice(0, -1).map((a) => (a as { search: EvmCursor }).search.walk);
    expect(walks.every((w) => w !== undefined && w.of === "nonce")).toBe(true);
    for (let i = 1; i < walks.length; i++) {
      const [before, after] = [walks[i - 1]!, walks[i]!];
      const narrower =
        after.consumed < before.consumed ||
        (after.consumed === before.consumed && (after.unconsumed ?? -1n) > (before.unconsumed ?? -1n)) ||
        (after.consumed === before.consumed && after.unconsumed === before.unconsumed && (after.tx ?? 0) > (before.tx ?? 0));
      expect(narrower, `the walk moved on from call ${i - 1} to call ${i}`).toBe(true);
    }
  });
});
