// The Tempo split-memo charge's `status` (profile `mpp/charge/tempo/split-memo`, rule 10) where the payer paid two
// charges under one H: each stock `mppx` 0.22.10 transaction signs its own expiring nonce, so both can land. Every act of
// the payer that meets every test of the act asked about is that act, under whatever nonce it spends (read-status rules 7
// and 15): where the read finds more than one it settles on one by rule 15's one order, the transaction the credential
// or the caller names, then the payment presented, then the first that landed, `presented` `no` where it is not the
// payment presented, and it never leaves the payer's landed act unanswered for want of the presented one; an act the
// caller gives as another act under the same H is never settled on. On a constructed ledger
// (test/eip155-tempo-mpp-ledger.ts); the transactions are signed through the vectors' oracle
// (test/eip155-tempo-mpp-split-oracle.ts) with Anvil's published development keys, #0 the payer and #2 the payee,
// under a challenge lcp's `advertise` placed; their receipts carry the `Transfer` and `TransferWithMemo` logs a TIP-20
// `transferWithMemo` call emits, written here.
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm-abi.js";
import type { EvmLog } from "../src/evm.js";
import { tempoSplitMemo, tempoSplitMemoPush, type TempoSplitQuery, type TempoSplitRef } from "../src/mpp-tempo.js";
import { TRANSFER_WITH_MEMO_TOPIC } from "../src/tempo.js";
import { TRANSFER_TOPIC } from "../src/internal/evm.js";
import { keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ledgerHash, type LedgerSpec, type LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { tempoLedgerReader as ledgerReader } from "./eip155-tempo-mpp-tempo-ledger.js";
import { DEV_KEY, H, mppxPays, NOW, viemRead, type WireChallenge } from "./eip155-tempo-mpp-split-oracle.js";
import { issuedAt } from "./evm-blocks.js";

const PAYEE_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
const PAYER = privateKeyToAccount(DEV_KEY).address;
const PAYEE = privateKeyToAccount(PAYEE_KEY).address;
/** pathUSD, Tempo's TIP-20 at its fixed address. */
const CURRENCY = "0x20c0000000000000000000000000000000000000" as const;
const LINK = "https://seller.example/atr";

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
const word = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const uint = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;

/** A Tempo charge challenge to the payee, as lcp's `advertise` places it for the form `mode` names. */
function placed(mode: "pull" | "push"): WireChallenge {
  const offer = {
    realm: "api.seller.example",
    method: "tempo",
    intent: "charge",
    expires: "2026-09-21T14:18:20Z",
    request: b64({ amount: "10000", currency: CURRENCY, recipient: PAYEE, methodDetails: { chainId: 42431, feePayer: false, supportedModes: [mode] } }),
  } as WireChallenge;
  const codec = mode === "pull" ? tempoSplitMemo : tempoSplitMemoPush;
  const out = codec.advertise([offer] as never, H as never, LINK, offer as never, 0);
  if (!Array.isArray(out)) throw new Error(`advertise refused: ${JSON.stringify(out)}`);
  return out[0] as unknown as WireChallenge;
}

/** The pull form: the stock client's signed transaction at `now` under the placed challenge, and its credential. */
async function pulled(now: number): Promise<{ raw: Hex; credential: unknown }> {
  const paid = await mppxPays(placed("pull"), "pull", now, DEV_KEY);
  return { raw: paid.credential.payload["signature"] as Hex, credential: paid.credential };
}

function transferLogs(from: string, to: string, amount: bigint, memo?: Hex): EvmLog[] {
  const logs: EvmLog[] = [{ address: CURRENCY, topics: [TRANSFER_TOPIC, word(from), word(to)], data: uint(amount) }];
  if (memo !== undefined) logs.push({ address: CURRENCY, topics: [TRANSFER_WITH_MEMO_TOPIC, word(from), word(to), memo], data: uint(amount) });
  return logs;
}

/** The logs the stock client's transaction emits on success: the primary with its attribution memo, then H's split. */
function paidLogs(raw: Hex): EvmLog[] {
  const primary = viemRead(raw).calls[0]!.data;
  const attribution = `0x${primary.slice(2 + 8 + 64 + 64)}` as Hex;
  return [...transferLogs(PAYER, PAYEE, 9999n, attribution), ...transferLogs(PAYER, PAYEE, 1n, H)];
}

/** A landed charge, named, as a node names it, by keccak256 of its signed bytes `raw`. */
function tx(name: string, block: bigint, raw: Hex): LedgerTx {
  return { hash: ledgerHash(name, raw), block, status: 1, from: PAYER, to: CURRENCY, input: "0x", logs: paidLogs(raw), raw };
}

function ledger(txs: readonly LedgerTx[], heads = { latest: 30n, safe: 30n, finalized: 30n }): LedgerSpec {
  return { network: "eip155:42431", heads, txs };
}

const query = (extra: Partial<TempoSplitQuery> = {}): TempoSplitQuery => ({ act: "payment", finality: "finalized", ...extra });

async function pullRef(credential: unknown): Promise<TempoSplitRef> {
  const ref = await tempoSplitMemo.reference(credential as never, placed("pull") as never);
  if ("refused" in ref) throw new Error(`reference refused: ${ref.code}`);
  return ref;
}

/** The first charge, landed at block 10, and the second, the one asked about, signed 30 seconds later. */
async function twoCharges() {
  const first = await pulled(NOW);
  const second = await pulled(NOW + 30);
  return { first, second, firstRef: await pullRef(first.credential), ref: await pullRef(second.credential) };
}

describe("mpp/charge/tempo/split-memo: two charges of the payer under one H, read by the second (pull)", () => {
  it("settles on the payment presented, though the first landed before it, where both landed; the first is named in no answer", async () => {
    const { first, second, ref } = await twoCharges();
    const both = ledger([tx("first", 10n, first.raw), tx("second", 12n, second.raw)]);
    expect(await tempoSplitMemo.status(ref, ledgerReader(both), query())).toMatchObject({
      state: "settled",
      transaction: keccak256(second.raw),
      position: 12n,
      presented: "yes",
      foreign: [],
    });
  });

  it("settles on the transaction the caller gives, though it is not the payment presented, and otherwise on the payment presented, from a position below both", async () => {
    // Where the read finds more than one act, it settles on the one the caller names, then on the payment presented, then
    // on the first that landed (read-status rule 15).
    const { first, second, ref } = await twoCharges();
    const both = ledger([tx("first", 10n, first.raw), tx("second", 12n, second.raw)]);
    const namedFirst = { ...ref, transaction: keccak256(first.raw) };
    expect(await tempoSplitMemo.status(namedFirst, ledgerReader(both), query())).toMatchObject({ state: "settled", transaction: keccak256(first.raw), presented: "no" });
    const named = { ...ref, transaction: keccak256(second.raw) };
    expect(await tempoSplitMemo.status(named, ledgerReader(both), query())).toMatchObject({ state: "settled", transaction: keccak256(second.raw), presented: "yes" });
    expect(await tempoSplitMemo.status(issuedAt(ref, 5n), ledgerReader(both), query())).toMatchObject({ state: "settled", transaction: keccak256(second.raw), presented: "yes" });
  });

  it("settles on the first, presented no, where the second was signed and never sent: the payer's landed act carrying H to the payee is the act", async () => {
    const { first, second, ref } = await twoCharges();
    const unsent = ledger([tx("first", 10n, first.raw)]);
    expect(await tempoSplitMemo.status(ref, ledgerReader(unsent), query())).toMatchObject({ state: "settled", transaction: keccak256(first.raw), presented: "no", foreign: [] });
    // Once the second lands as well, the read settles on it, the payment presented (rule 15).
    const late = ledger([tx("first", 10n, first.raw), tx("second", 25n, second.raw)]);
    expect(await tempoSplitMemo.status(ref, ledgerReader(late), query())).toMatchObject({ state: "settled", transaction: keccak256(second.raw), presented: "yes" });
  });

  // A node one block behind at the call that matters: the second is mined at the latest head and its finalized block is
  // one below it; the first, finalized, is an act at the finality asked for, and the read settles on it.
  it("settles on the first, finalized, where the node's finalized block is one behind the second", async () => {
    const { first, second, ref } = await twoCharges();
    const behind = ledger([tx("first", 10n, first.raw), tx("second", 12n, second.raw)], { latest: 12n, safe: 11n, finalized: 11n });
    expect(await tempoSplitMemo.status(ref, ledgerReader(behind), query())).toMatchObject({ state: "settled", transaction: keccak256(first.raw), finality: "finalized", presented: "no" });
  });

  it("settles on the first for the first's own reference, and names the first as given where the caller gives it", async () => {
    const { first, second, firstRef, ref } = await twoCharges();
    const both = ledger([tx("first", 10n, first.raw), tx("second", 12n, second.raw)]);
    expect(await tempoSplitMemo.status(firstRef, ledgerReader(both), query())).toMatchObject({ state: "settled", transaction: keccak256(first.raw), presented: "yes", foreign: [] });
    const given = await tempoSplitMemo.status(ref, ledgerReader(both), query({ others: [{ ref: firstRef }] }));
    expect(given).toMatchObject({ state: "settled", transaction: keccak256(second.raw), presented: "yes" });
    expect(given.foreign.map((f) => [f.transaction, f.reason])).toEqual([[keccak256(first.raw), "given"]]);
    // Given by its transaction alone, the first is named as given all the same, and the second never sent is pending.
    const unsent = ledger([tx("first", 10n, first.raw)]);
    const byTransaction = await tempoSplitMemo.status(ref, ledgerReader(unsent), query({ others: [{ transaction: keccak256(first.raw) }] }));
    expect(byTransaction).toMatchObject({ state: "pending", reason: "instrument-live" });
    expect(byTransaction.foreign.map((f) => [f.transaction, f.reason])).toEqual([[keccak256(first.raw), "given"]]);
  });
});

describe("mpp/charge/tempo/split-memo push: two pushes of the payer under one H, read by the second", () => {
  it("settles on the transaction the credential names, the act the read settles on where it finds more than one; the earlier push is named in no answer", async () => {
    const challenge = placed("push");
    const earlier = await mppxPays(challenge, "push", NOW);
    const later = await mppxPays(challenge, "push", NOW + 30);
    const named = later.credential.payload["hash"] as Hex;
    const both = ledger([
      { ...tx("earlier", 10n, earlier.sent!), hash: earlier.credential.payload["hash"] as Hex },
      { ...tx("later", 12n, later.sent!), hash: named },
    ]);
    const landed = await tempoSplitMemoPush.fetchPresented(later.credential as never, ledgerReader(both));
    expect(landed).not.toHaveProperty("refused");
    const ref = await tempoSplitMemoPush.reference(landed as never, challenge as never);
    if ("refused" in ref) throw new Error(`reference refused: ${ref.code}`);
    expect(await tempoSplitMemoPush.status(ref as TempoSplitRef, ledgerReader(both), query())).toMatchObject({
      state: "settled",
      transaction: named,
      presented: "yes",
      foreign: [],
    });
    // Without the later push landed, the earlier one is the act all the same, presented no.
    const earlierOnly = ledger([{ ...tx("earlier", 10n, earlier.sent!), hash: earlier.credential.payload["hash"] as Hex }]);
    expect(await tempoSplitMemoPush.status(ref as TempoSplitRef, ledgerReader(earlierOnly), query())).toMatchObject({
      state: "settled",
      transaction: earlier.credential.payload["hash"] as Hex,
      presented: "no",
    });
  });
});
