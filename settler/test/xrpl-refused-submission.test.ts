// The settler's XRPL reader (`xrplReader`, modules/xrpl/node.ts) and lcp's read through it, replaying rippled's
// recorded answers (fixtures/xrpl-refused-submission.json: rippled 3.1.3 stand-alone, every call of each read as the
// settler's reader made it) over HTTP. A presented `mpp/charge/xrpl` payment whose submission rippled refused, with
// `tefPAST_SEQ` where the payer had spent the Sequence and `tefMAX_LEDGER` where the payment had lapsed, stays in
// rippled's cache: `tx` answers it with `validated: false` and no metadata. The refusal changed no ledger, so the read
// after it answers as the read before it. A payment submitted that no closed ledger holds yet is answered the same way,
// and reads pending until it lands, then settled.
import { readFileSync } from "node:fs";
import type { XrplRef } from "@integraledger/lcp/xrpl";
import { xrplChargeStatus } from "@integraledger/lcp/xrpl";
import { afterEach, describe, expect, it } from "vitest";
import { xrplReader } from "../src/modules/xrpl/node.js";
import { stub, type Stub } from "./support.js";

interface Call {
  request: { method: string; params: [Record<string, unknown>] };
  answer: { result: Record<string, unknown> };
}
interface Case {
  variant: "consumed" | "lapsed" | "pending";
  submitted: string;
  hash: string;
  /** The reference the recorded read took, with `fromLedger`, the issue ledger its search read from. */
  ref: Omit<XrplRef, "position"> & { fromLedger: number };
  /** The recorded query, whose `after`, the ledger before the issue ledger, the read no longer takes. */
  query: { act: "payment"; finality: "validated"; after: number };
  tx: Record<string, unknown>;
  reads: { label: string; calls: Call[] }[];
}
const F = JSON.parse(readFileSync(new URL("./fixtures/xrpl-refused-submission.json", import.meta.url), "utf8")) as { cases: Case[] };
const of = (variant: Case["variant"]): Case => F.cases.find((c) => c.variant === variant)!;

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** A server answering each call as rippled answered that call in the recorded read; a call the read did not make is refused. */
async function serverOf(calls: readonly Call[]) {
  node = await stub((_path, body) => {
    const { method, params } = body as { method: string; params: Record<string, unknown>[] };
    const key = JSON.stringify({ method, params });
    return calls.find((c) => JSON.stringify(c.request) === key)?.answer ?? { result: { error: "unknownCmd", status: "error" } };
  });
  return xrplReader("xrpl:1", node.url, performance.now() + 10_000);
}

/**
 * The recorded read: its reference stating the recording's issue ledger as the position at issue, as lcp's `reference`
 * takes it from the option, with a `ledger_hash` no XRPL read holds to the ledger, so that the read searches from that
 * ledger and makes the calls the recording holds.
 */
const read = async (c: Case, label: string) => {
  const reader = await serverOf(c.reads.find((r) => r.label === label)!.calls);
  const { fromLedger, ...keys } = c.ref;
  const position = { number: fromLedger, hash: "08EC35C2B63029E0BC3BF485EBE62D96D2DFDF3DE917EECAE95906E7F8DC3E97" };
  const answer = await xrplChargeStatus({ ...keys, position }, reader, { act: c.query.act, finality: c.query.finality });
  await node!.close();
  node = undefined;
  return answer;
};

describe("a submission rippled refused and caches reads as no submission", () => {
  it.each([
    ["consumed", "tefPAST_SEQ"],
    ["lapsed", "tefMAX_LEDGER"],
  ] as const)("payer's value %s, submission refused %s: `tx` answers not found, the search not whole", async (variant, engine) => {
    const c = of(variant);
    expect(c.submitted).toBe(engine);
    expect(c.tx).toMatchObject({ status: "success", validated: false });
    expect(c.tx).not.toHaveProperty("meta");
    const reader = await serverOf(c.reads[1]!.calls);
    expect(await reader.tx(c.hash, null)).toEqual({ notFound: true, searchedAll: false });
  });

  it.each(["consumed", "lapsed"] as const)("payer's value %s: lcp's read after the refused submission answers as before it, but for its search position", async (variant) => {
    const c = of(variant);
    const before = await read(c, "before the submission");
    const after = await read(c, `after the submission (${c.submitted})`);
    expect(before.state).not.toBe("unreadable");
    // One ledger closed between the two reads, so the search position each states differs by it.
    const { search: _b, ...b } = before as { search?: unknown };
    const { search: _a, ...a } = after as { search?: unknown };
    expect(a).toEqual(b);
  });

  it("twin: a payment submitted that no closed ledger holds reads pending, never failed, and settled once it lands", async () => {
    const c = of("pending");
    expect(c.submitted).toBe("tesSUCCESS");
    expect(c.tx).toMatchObject({ status: "success", validated: false });
    expect(c.tx).not.toHaveProperty("meta");
    expect(await read(c, "submitted, no ledger closed (tesSUCCESS)")).toMatchObject({ state: "pending" });
    expect(await read(c, "landed")).toMatchObject({ state: "settled", presented: "yes" });
  });

  it("twin: an answer a validated ledger holds with no metadata is still refused as malformed", async () => {
    const c = of("consumed");
    const calls = c.reads[1]!.calls.map((x) => (x.request.method === "tx" ? { ...x, answer: { result: { ...x.answer.result, validated: true } } } : x));
    const reader = await serverOf(calls);
    await expect(reader.tx(c.hash, null)).rejects.toThrow(/^malformed: tx: /);
  });
});
