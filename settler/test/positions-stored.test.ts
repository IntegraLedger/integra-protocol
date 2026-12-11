// Every search position lcp's reads give for the pairings the settler's modules serve, through the settler's record: the
// positions are those each pairing's own read gives on the read kit's common cases (lcp/test/read-kit and
// vectors/read-status.json, every case on both acts, each through the pairing's own form), and each goes through the
// record as the core keeps one between two reads (`recordStore`: a row's `release` keeps it in the jsonb column, and the
// row read again gives it back). Each must come back whole, every member and every bigint as the read gave it, so that
// the next read resumes from the very position the last one gave: the record never rebuilds, trims or drops one, and a
// position now binds the payment it was made for and carries every act its search named, which a lossy store would
// break. The read kit is lcp's own test code, loaded by URL so that the settler's typecheck does not read it.
import { readFileSync } from "node:fs";
import { uptoXrpl } from "@integraledger/lcp/x402-upto-xrpl";
import type { XrplReader } from "@integraledger/lcp/xrpl";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordStore } from "./support.js";

const KIT = new URL("../../lcp/test/read-kit/", import.meta.url);
const CASES = (JSON.parse(readFileSync(new URL("../../lcp/vectors/read-status.json", import.meta.url), "utf8")) as { cases: { case: string }[] }).cases;

/**
 * The pairings the settler's modules serve, each with whether its read gives a search position at all: `false` where its
 * profile states it makes none (Aptos's lookups and the transfer-executor's leave no range to resume; `erc7710`, its
 * rule 6, "No search"), and `elsewhere` where the read kit's form gives none, its read's own taken below.
 */
const SERVED: readonly { readonly id: string; readonly searches: boolean | "elsewhere"; readonly module: string }[] = [
  { id: "x402/exact/algorand", searches: true, module: "algorand" },
  { id: "x402/exact/aptos", searches: false, module: "aptos" },
  { id: "x402/exact/cardano", searches: true, module: "cardano" },
  { id: "x402/exact/cardano/lock", searches: true, module: "cardano" },
  { id: "x402/exact/casper", searches: true, module: "casper" },
  { id: "x402/exact/ccd", searches: true, module: "concordium" },
  { id: "x402/exact/eip155/erc7710", searches: false, module: "erc7710" },
  { id: "x402/exact/eip155/erc7710-salt", searches: true, module: "erc7710" },
  { id: "x402/exact/eip155/eip3009", searches: true, module: "evm" },
  { id: "x402/exact/eip155/permit2", searches: true, module: "evm" },
  { id: "x402/upto/eip155/permit2", searches: true, module: "evm" },
  { id: "x402/auth-capture/eip155/eip3009", searches: true, module: "evm" },
  { id: "x402/auth-capture/eip155/permit2", searches: true, module: "evm" },
  { id: "x402/batch-settlement/eip155", searches: true, module: "evm" },
  { id: "x402/exact/hedera", searches: true, module: "hedera" },
  { id: "x402/exact/hedera/transfer-executor", searches: false, module: "hedera" },
  { id: "x402/exact/near", searches: true, module: "near" },
  { id: "x402/exact/polkadot/lcp-assets-remark", searches: true, module: "polkadot" },
  { id: "x402/exact/solana", searches: true, module: "solana" },
  { id: "x402/upto/solana", searches: true, module: "solana" },
  { id: "x402/batch-settlement/solana", searches: true, module: "solana" },
  { id: "x402/exact/starknet", searches: true, module: "starknet" },
  { id: "x402/exact/stellar/precondition", searches: true, module: "stellar" },
  { id: "x402/exact/sui", searches: true, module: "sui" },
  { id: "x402/exact/tvm", searches: true, module: "ton" },
  { id: "x402/exact/tron/lcp-trc20-memo", searches: true, module: "tron" },
  { id: "x402/exact/xrpl", searches: true, module: "xrpl" },
  { id: "x402/upto/xrpl", searches: "elsewhere", module: "xrpl" },
];

interface Form {
  readonly subject: string;
  arrange(c: unknown, act: string): { run(): Promise<{ state: string; search?: unknown }> } | { readonly inapplicable: string };
}

let store: Awaited<ReturnType<typeof recordStore>>;
let forms: { declared: { form: Form } }[];
let leftOut: (form: Form, c: unknown, act: string) => string | undefined;
beforeAll(async () => {
  store = await recordStore();
  forms = await ((await import(new URL("forms.ts", KIT).href)) as { loadForms(): Promise<{ declared: { form: Form } }[]> }).loadForms();
  leftOut = ((await import(new URL("harness.ts", KIT).href)) as { leftOutByData: typeof leftOut }).leftOutByData;
});
afterAll(async () => {
  await store.close();
});

describe("the search positions of every pairing the settler serves, through the record", () => {
  for (const served of SERVED) {
    it(`${served.id} (${served.module}): ${served.searches === false ? "its read gives no search position" : "every position its read gives on the read kit's cases comes back from the record whole"}`, async () => {
      const form = forms.find((f) => f.declared.form.subject === served.id)?.declared.form;
      expect(form, `a read-kit form for ${served.id}`).toBeDefined();
      let positions = 0;
      for (const c of CASES) {
        for (const act of ["payment", "agreement"]) {
          if (leftOut(form!, c, act) !== undefined) continue;
          const arranged = form!.arrange(c, act);
          if ("inapplicable" in arranged) continue;
          const answer = await arranged.run();
          if (answer.state !== "pending" || answer.search === undefined) continue;
          positions++;
          const back = await store.stored(answer.search);
          expect(back, `${c.case} (act ${act})`).toStrictEqual(answer.search);
        }
      }
      if (served.searches === true) expect(positions, `positions ${served.id}'s read gave`).toBeGreaterThan(0);
      else expect(positions).toBe(0);
    });
  }

  // x402/upto/xrpl: the channel's create, where the validated ledger no longer shows the channel, is searched for in the
  // payer's account_tx from the position at issue, a page at a time; a server whose answer always names a further page
  // (rippled's `marker`) leaves the search at a page after each call's pages, and its position names where it resumes.
  it("x402/upto/xrpl (xrpl): the position its channel read gives, a page into the payer's account_tx, comes back from the record whole, and the next read from it answers as from the read's own", async () => {
    const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-upto-xrpl.json", import.meta.url), "utf8"));
    const option = { ...V.fixed.O, extra: { ...V.fixed.O.extra, legalContextPosition: V.status.position } };
    const ref = await uptoXrpl.reference({ ...V.fixed.P, accepted: option }, option);
    if ("code" in ref) throw new Error(ref.code);
    const pages: { min: number; marker?: unknown }[] = [];
    const reader: XrplReader = {
      network: "xrpl:1",
      server: async () => ({ validated: 1000, completeLedgers: "900-1000", networkId: 1 }),
      ledger: async (index) => ({ ledgerIndex: index, hash: V.status.position.hash }),
      tx: async () => ({ notFound: true, searchedAll: false }),
      accountTx: async (_account, range, marker) => {
        pages.push({ min: range.min, ...(marker === undefined ? {} : { marker }) });
        return { transactions: [], min: range.min, max: range.max, marker: { ledger: Number(V.status.position.number) + pages.length, seq: pages.length } };
      },
      accountInfo: async () => ({ sequence: 9, tickets: 0, ledgerIndex: 1000 }),
      ticket: async () => ({ present: false, ledgerIndex: 1000 }),
      channel: async () => ({ notFound: true, ledgerIndex: 1000 }),
    };
    const query = { act: "payment" as const, finality: "validated" as const };
    const first = await uptoXrpl.status(ref, reader, query);
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete" });
    const search = (first as { search?: unknown }).search;
    expect(search).toBeDefined();
    const back = await store.stored(search);
    expect(back).toStrictEqual(search);
    const fromRead = await uptoXrpl.status(ref, reader, { ...query, search: search as never });
    const fromRecord = await uptoXrpl.status(ref, reader, { ...query, search: back as never });
    expect({ ...fromRecord, search: undefined }).toStrictEqual({ ...fromRead, search: undefined });
    expect(fromRecord.state).not.toBe("unreadable");
  });
});
