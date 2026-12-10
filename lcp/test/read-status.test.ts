// The profile read-status's vectors, the read kit's common cases, run on both acts through every form of
// read-kit/forms/: the shared machinery every pairing's `status` answers with, and each pairing's own read.
import { describe, expect, it } from "vitest";
import type { Seen } from "../src/internal/read.js";
import type { CaseAnswer, DeclaredForm, ReadCase, ReadKitForm } from "./read-kit/form.js";
import { formModules, loadForms, pairingsWithRead, pairingsWithoutForm, subjectFaults } from "./read-kit/forms.js";
import { ACTS, READ_STATUS, answering, declarationFaults, giving, opening, readKit, runCase } from "./read-kit/harness.js";
import { rowsOf } from "./rows.js";

const loaded = await loadForms();
const FORMS: DeclaredForm[] = loaded.map((l) => l.declared);

for (const declared of FORMS) readKit(declared);

describe("the read kit's forms", () => {
  it("come from every module of read-kit/forms/, the machinery's among them", () => {
    const modules = rowsOf(formModules(), "read-kit/forms/");
    expect([...new Set(loaded.map((l) => l.module))].sort()).toEqual(modules);
    expect(FORMS.filter((f) => f.form.subject === "decide")).toHaveLength(1);
  });

  it("each run one pairing of the registry that has status, and no pairing has two", () => {
    expect(subjectFaults(FORMS)).toEqual([]);
  });

  it("list the pairings with a read that have no form yet", () => {
    const without = pairingsWithoutForm(FORMS);
    const withRead = rowsOf(pairingsWithRead(), "BINDINGS with a read");
    const formed = FORMS.map((f) => f.form.subject).filter((s) => s !== "decide");
    console.log(`read kit: ${formed.length} forms for ${withRead.length} pairings with a read`);
    console.log(`read kit: pairings with a read and no form: ${without.length === 0 ? "none" : without.join(", ")}`);
  });
});

describe("the read kit's cases", () => {
  it("name the marks in their order, and cover every state and reason of the profile", () => {
    expect(READ_STATUS.marks).toEqual(["included", "safe", "final"]);
    const named = new Set<string>(
      READ_STATUS.cases.flatMap((c) =>
        [c.expect.payment, c.expect.agreement].flatMap((a) => [
          a.state,
          ...("reason" in a ? [a.reason] : []),
          ...a.foreign.map((f) => f.reason),
          ...("carries" in a && a.carries !== undefined ? [a.carries] : []),
        ]),
      ),
    );
    const every = [
      "settled", "pending", "failed", "unreadable",
      "below-mark", "instrument-live", "search-incomplete", "absence-unproven", "not-found",
      "instrument-unused", "instrument-consumed", "transaction-failed", "before-position",
      "history-gap", "transport", "unparseable", "too-large", "chain-mismatch",
      "payee-signed", "other-signer", "given", "other-kind", "other-account",
    ];
    expect(every.filter((r) => !named.has(r))).toEqual([]);
  });
});

describe("the read kit's failed transactions", () => {
  it("move nothing: the account each names is the destination in what the payer signed (rule 9)", () => {
    const failed = READ_STATUS.cases.flatMap((c) => c.facts.seen.filter((s) => s.result === "failed").map((s) => ({ c: c.case, s })));
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.filter(({ s }) => (s.moved ?? []).length > 0).map(({ c }) => c)).toEqual([]);
  });
});

describe("the read kit's settled cases", () => {
  const settled = READ_STATUS.cases.flatMap((c) =>
    ACTS.flatMap((act) => {
      const want = c.expect[act];
      if (want.state !== "settled") return [];
      const seen = c.facts.seen.find((s) => s.transaction === want.transaction);
      return [{ c, act, want: want.presented, given: seen?.presented }];
    }),
  );

  it("state presented yes and no as the act's facts give it, only in the cases about it", () => {
    for (const p of ["yes", "no"] as const) expect(settled.some((s) => s.want === p && s.given === p), p).toBe(true);
    expect(settled.some((s) => s.given === undefined && s.want === undefined), "a case not about it").toBe(true);
    expect(settled.filter((s) => s.want !== s.given).map((s) => s.c.case)).toEqual([]);
  });

  it("through the machinery, state presented on every settled answer, as the act's facts give it where they give it", async () => {
    const decideForm = (FORMS.find((f) => f.form.subject === "decide") as DeclaredForm).form;
    const no = settled.find((s) => s.given === "no") as (typeof settled)[number];
    const unshown: ReadCase = {
      ...no.c,
      facts: { ...no.c.facts, seen: no.c.facts.seen.map((s) => ({ ...s, presented: "unshown" as const })) },
    };
    const runs = [...settled.map((s) => ({ c: s.c, act: s.act })), ...ACTS.map((act) => ({ c: unshown, act }))];
    for (const { c, act } of runs) {
      const arranged = decideForm.arrange(c, act);
      if ("inapplicable" in arranged) throw new Error("the machinery skips no case");
      const answer = await arranged.run();
      const given = c.facts.seen.find((s) => answer.state === "settled" && s.transaction === answer.transaction)?.presented;
      expect(answer, `${c.case} (act ${act})`).toMatchObject({ state: "settled", presented: given ?? "yes" });
    }
  });
});

describe("the read kit's harness", () => {
  const cases = rowsOf(READ_STATUS.cases, "read-status.json cases");
  const belowMark = cases.find((c) => c.case === "an act found above the final head answers below-mark") as ReadCase;
  const settledZero = cases[0] as ReadCase;
  const skipping: ReadKitForm = { subject: "decide", arrange: () => ({ inapplicable: "the ledger has one mark" }) };
  const decideForm = (FORMS.find((f) => f.form.subject === "decide") as DeclaredForm).form;

  it("fails a case a form skips that its declaration does not state", async () => {
    await expect(runCase({ form: skipping, inapplicable: [] }, belowMark, "payment")).rejects.toThrow(
      /does not state cannot arise/,
    );
    const otherAct = [{ case: belowMark.case, acts: ["agreement" as const], stated: "the profile, one mark" }];
    await expect(runCase({ form: skipping, inapplicable: otherAct }, belowMark, "payment")).rejects.toThrow(
      /does not state cannot arise/,
    );
  });

  it("counts a skip its declaration states as skipped", async () => {
    const stated = [{ case: belowMark.case, stated: "the profile, one mark" }];
    for (const act of ACTS) expect(await runCase({ form: skipping, inapplicable: stated }, belowMark, act)).toBe("skipped");
  });

  it("reports a case its declaration states that the form runs", async () => {
    const stated = [{ case: settledZero.case, stated: "the profile" }];
    expect(await runCase({ form: decideForm, inapplicable: stated }, settledZero, "payment")).toBe("ran-stated");
    expect(await runCase({ form: decideForm, inapplicable: [] }, settledZero, "payment")).toBe("ran");
  });

  it("holds presented to its value only in a case that states it, and fails a settled answer that states none", async () => {
    const stating = cases.find((c) => c.expect.payment.state === "settled" && c.expect.payment.presented === "no") as ReadCase;
    const silent = cases.find((c) => c.expect.payment.state === "settled" && c.expect.payment.presented === undefined) as ReadCase;
    const answering = (c: ReadCase, presented: "yes" | "no" | "unshown" | undefined): DeclaredForm => ({
      form: {
        subject: "decide",
        arrange: (_c, act) => ({
          run: async () => {
            const { presented: _, ...want } = c.expect[act] as CaseAnswer & { presented?: string };
            return (presented === undefined ? want : { ...want, presented }) as CaseAnswer;
          },
        }),
      },
      inapplicable: [],
    });
    expect(await runCase(answering(silent, "yes"), silent, "payment")).toBe("ran");
    expect(await runCase(answering(silent, "unshown"), silent, "payment")).toBe("ran");
    await expect(runCase(answering(silent, undefined), silent, "payment")).rejects.toThrow(/a settled answer states presented/);
    expect(await runCase(answering(stating, "no"), stating, "payment")).toBe("ran");
    await expect(runCase(answering(stating, "yes"), stating, "payment")).rejects.toThrow();
    await expect(runCase(answering(stating, undefined), stating, "payment")).rejects.toThrow();
  });

  it("fails a case whose answer differs from the case's", async () => {
    const wrong: ReadKitForm = {
      subject: "decide",
      arrange: () => ({ run: async () => ({ state: "pending", reason: "not-found", foreign: [] }) }),
    };
    await expect(runCase({ form: wrong, inapplicable: [] }, settledZero, "payment")).rejects.toThrow();
  });

  it("leaves out by a pairing's data a case at another coverage, and the act agreement where the data has none", async () => {
    const none = cases.find((c) => c.coverage === "none") as ReadCase;
    const never: ReadKitForm = { subject: "x402/exact/eip155/eip3009", arrange: () => ({ inapplicable: "" }) };
    expect(await runCase({ form: never, inapplicable: [] }, none, "payment")).toBe("left-out");
    const session: ReadKitForm = { subject: "mpp/session/evm", arrange: () => ({ inapplicable: "" }) };
    expect(await runCase({ form: session, inapplicable: [] }, settledZero, "agreement")).toBe("left-out");
    await expect(runCase({ form: session, inapplicable: [] }, settledZero, "payment")).rejects.toThrow();
  });

  it("finds the faults of a declaration", () => {
    expect(
      declarationFaults([
        { case: "no such case", stated: "x" },
        { case: settledZero.case, stated: "" },
        { case: belowMark.case, stated: "x" },
        { case: belowMark.case, acts: ["payment"], stated: "y" },
      ]),
    ).toEqual([
      `"no such case" is no case of read-status.json`,
      `"${settledZero.case}" is stated with no text`,
      `"${belowMark.case}" is stated twice on the act payment`,
    ]);
  });

  it("states by a reason the cases whose answer carries it, on the acts that do", () => {
    const stated = answering("instrument-consumed", "the profile");
    expect(stated.length).toBeGreaterThan(0);
    for (const d of stated) {
      const c = cases.find((x) => x.case === d.case) as ReadCase;
      for (const act of ACTS) {
        const want = c.expect[act];
        expect(d.acts?.includes(act)).toBe("reason" in want && want.reason === "instrument-consumed");
      }
    }
  });

  it("states by the opening words of its text every case they open, on the acts named, and refuses words that open none", () => {
    const stated = opening("a failed result that", "the profile", ["payment"]);
    expect(stated.map((d) => d.case)).toEqual(cases.filter((c) => c.case.startsWith("a failed result that")).map((c) => c.case));
    expect(stated.length).toBeGreaterThan(1);
    expect(stated.every((d) => d.acts?.join() === "payment")).toBe(true);
    expect(() => opening("no case opens so", "the profile")).toThrow(/no case of read-status.json opens with/);
  });

  it("states by a fact every case whose facts give it: a single-use value, or a validity passed", () => {
    const value = giving("a single-use value", "the profile").map((d) => d.case);
    const lapsed = giving("a validity passed", "the profile").map((d) => d.case);
    expect(value).toEqual(cases.filter((c) => c.facts.value !== undefined).map((c) => c.case));
    expect(lapsed).toEqual(cases.filter((c) => c.facts.value?.lapsed === true).map((c) => c.case));
    expect(lapsed.length).toBeGreaterThan(0);
    expect(lapsed.every((c) => value.includes(c))).toBe(true);
    expect(value.length).toBeGreaterThan(lapsed.length);
  });

  it("finds a form's subject that is no pairing, has no status, or is named twice", () => {
    const f = (subject: string): DeclaredForm => ({ form: { subject: subject as never, arrange: () => ({ inapplicable: "x" }) }, inapplicable: [] });
    expect(subjectFaults([f("decide"), f("decide"), f("x402/no-such"), f("mpp/charge/lightning")])).toEqual([
      "decide has more than one form",
      "x402/no-such is no pairing of the registry",
      "mpp/charge/lightning has no status",
    ]);
  });
});

describe("decide on items the search could not decode", () => {
  const ledger = { coverage: "full" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };

  it("names an item met twice once", async () => {
    const { decide } = await import("../src/internal/read.js");
    const facts = { seen: [], search: { whole: true }, undecoded: [{ transaction: "u1" }, { transaction: "u1" }], history: true };
    expect(decide(facts, { act: "payment", finality: 1 }, ledger)).toEqual({ state: "pending", reason: "search-incomplete", undecoded: ["u1"], foreign: [] });
  });

  // A search position that is an object, as each pairing's is: where the search resumes, and what it carries.
  type At = { readonly block: number; readonly undecoded?: readonly string[] };
  const lapsed = { consumed: false, lapsed: true, mark: 1, head: { consumed: false } };

  it("reads on past an item it could not decode: the position is the one the read gives, and carries the item", async () => {
    // The position was held at the item, so a node serving one page a call never moved the search past it.
    const { decide } = await import("../src/internal/read.js");
    const facts = { seen: [], value: lapsed, search: { whole: false, at: { block: 42 } as At }, undecoded: [{ transaction: "u1" }], history: true };
    expect(decide(facts, { act: "payment", finality: 1 }, ledger)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: { block: 42, undecoded: ["u1"] },
      undecoded: ["u1"],
      foreign: [],
    });
  });

  it("holds every absence on a later call while an item the position carries stands, and names it again", async () => {
    // The next call, which the position moved past the item, read the rest whole and answered failed.
    const { decide } = await import("../src/internal/read.js");
    const facts = { seen: [], value: lapsed, search: { whole: true, at: { block: 90 } as At, proven: true }, undecoded: [{ transaction: "u2" }], history: true };
    const query = { act: "payment" as const, finality: 1, search: { block: 42, undecoded: ["u1"] } as At };
    expect(decide(facts, query, ledger)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: { block: 90, undecoded: ["u1", "u2"] },
      undecoded: ["u1", "u2"],
      foreign: [],
    });
    // An act found past the item answers as found.
    const act = { transaction: "t", position: 70, mark: 1, result: "succeeded" as const, consumed: true, carries: true, party: "payer" as const, kind: "same" as const, account: "payee" as const, presented: "yes" as const };
    expect(decide({ ...facts, seen: [act] }, query, ledger)).toMatchObject({ state: "settled", transaction: "t" });
    // One the caller gives by its transaction holds no answer back, and is named given; the position still carries it.
    const given = decide({ ...facts, undecoded: [] }, { ...query, others: [{ transaction: "u1" }] }, ledger);
    expect(given).toEqual({ state: "failed", reason: "instrument-unused", finality: 1, foreign: [{ transaction: "u1", reason: "given" }] });
    // A carried list that is not of strings is a position out of form.
    expect(decide(facts, { ...query, search: { block: 42, undecoded: [7] } as never }, ledger)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("names a given item the read also decoded once, from what it read", async () => {
    const { decide } = await import("../src/internal/read.js");
    const g = { transaction: "g", position: 3, mark: 1, result: "succeeded" as const, consumed: false, carries: true, party: "payer" as const, kind: "same" as const, account: "payee" as const, presented: "yes" as const };
    const facts = { seen: [g], search: { whole: true }, undecoded: [{ transaction: "g" }], history: true };
    const answer = decide(facts, { act: "payment", finality: 1, others: [{ transaction: "g" }] }, ledger);
    expect(answer.foreign).toEqual([{ transaction: "g", position: 3, reason: "given" }]);
  });
});

describe("decide on a search a read ended at the position the call began from", () => {
  const ledger = { coverage: "full" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
  const tx = { transaction: "t", position: 5, mark: 1, result: "succeeded" as const, consumed: true, carries: true, party: "payer" as const, kind: "same" as const, account: "payee" as const, presented: "yes" as const };

  it("is unreadable by that read's reason: the next call would make the reads this one made", async () => {
    // The read held the search pending at the position it began from, call after call, a fault that never clears.
    const { decide } = await import("../src/internal/read.js");
    const facts = { seen: [], search: { whole: false, at: 3 }, history: true, ended: "transport" as const };
    expect(decide(facts, { act: "payment", finality: 1, search: 3 }, ledger)).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(decide({ ...facts, ended: "unparseable" as const }, { act: "agreement", finality: 1 }, ledger)).toEqual({
      state: "unreadable",
      reason: "unparseable",
      foreign: [],
    });
  });

  it("stands where what was read decides: the act found, below the mark, or at or before the position given", async () => {
    const { decide } = await import("../src/internal/read.js");
    const ended = { search: { whole: false, at: 3 }, history: true, ended: "transport" as const };
    expect(decide({ ...ended, seen: [tx] }, { act: "payment", finality: 1 }, ledger)).toMatchObject({ state: "settled", transaction: "t" });
    expect(decide({ ...ended, seen: [{ ...tx, mark: 0 }] }, { act: "payment", finality: 1 }, ledger)).toMatchObject({
      state: "pending",
      reason: "below-mark",
      transaction: "t",
    });
    expect(decide({ ...ended, seen: [tx] }, { act: "payment", finality: 1, after: 5 }, ledger)).toMatchObject({ state: "failed", reason: "before-position" });
  });
});

describe("decide on a query it cannot read", () => {
  it("answers unreadable, unparseable, for a query that is not an object naming the act", async () => {
    const { decide } = await import("../src/internal/read.js");
    const ledger = { coverage: "full" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
    const facts = { seen: [], search: { whole: true }, history: true };
    for (const q of [null, 5, {}, { act: "charge", finality: 1 }]) {
      expect(decide(facts, q as never, ledger)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    }
  });
});

describe("decide on a foreign item", () => {
  it("names it with its signer, the authority the read records for it, and what it moved", async () => {
    const { decide } = await import("../src/internal/read.js");
    const ledger = { coverage: "full" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
    const moved = [{ asset: "A", amount: "1", to: "other", transaction: "f", place: 0 }];
    const f = { transaction: "f", position: 3, mark: 1, result: "succeeded" as const, consumed: false, carries: true, party: "other" as const, kind: "same" as const, account: "other" as const, signer: "s", authority: "lsig", moved, presented: "no" as const };
    const facts = { seen: [f], search: { whole: true }, history: true };
    const answer = decide(facts, { act: "payment", finality: 1 }, ledger);
    expect(answer.foreign).toEqual([{ transaction: "f", position: 3, signer: "s", authority: "lsig", moved, reason: "other-signer" }]);
  });
});

describe("decide on a search read whole that proves no absence", () => {
  it("answers absence-unproven where it would answer failed, at coverage full only, and before-position all the same", async () => {
    const { decide } = await import("../src/internal/read.js");
    const full = { coverage: "full" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
    const lapsed = { consumed: false, lapsed: true, mark: 1, head: { consumed: false } };
    const unproven = { seen: [], value: lapsed, search: { whole: true }, history: true };
    const query = { act: "payment" as const, finality: 1 };
    expect(decide(unproven, query, full)).toEqual({ state: "pending", reason: "absence-unproven", foreign: [] });
    expect(decide({ ...unproven, search: { whole: true, proven: false } }, query, full)).toEqual({ state: "pending", reason: "absence-unproven", foreign: [] });
    expect(decide({ ...unproven, search: { whole: true, proven: true } }, query, full)).toEqual({ state: "failed", reason: "instrument-unused", finality: 1, foreign: [] });
    // A search not read whole is not finished: search-incomplete comes first.
    expect(decide({ ...unproven, search: { whole: false } }, query, full)).toMatchObject({ state: "pending", reason: "search-incomplete" });
    // At coverage none no act carries H, and the read of the value decides.
    expect(decide(unproven, query, { ...full, coverage: "none" as const })).toEqual({ state: "failed", reason: "instrument-unused", finality: 1, foreign: [] });
    // A transaction at or before the position given is read, not inferred from an absence.
    const before = { transaction: "t", position: 3, mark: 1, result: "succeeded" as const, consumed: true, carries: true, party: "payer" as const, kind: "same" as const, account: "payee" as const, presented: "yes" as const };
    expect(decide({ ...unproven, seen: [before] }, { ...query, after: 5 }, full)).toMatchObject({ state: "failed", reason: "before-position", transaction: "t" });
  });
});

describe("decide on more than one act asked about", () => {
  const ledger = { coverage: "full" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
  const act = { result: "succeeded" as const, carries: true, party: "payer" as const, kind: "same" as const, account: "payee" as const };
  // The payment presented, final, and the payer's retry of it under another single-use value, landed after it and not
  // yet final: a search that lists the newest first meets the retry first.
  const presented = { ...act, transaction: "p", position: 10, mark: 1, consumed: true, presented: "yes" as const };
  const retry = { ...act, transaction: "r", position: 12, mark: 0, consumed: false, presented: "no" as const };

  it("settles on one read at the finality asked for, whatever order the read met them in (read-status rule 15)", async () => {
    const { decide } = await import("../src/internal/read.js");
    const facts = { seen: [retry, presented], search: { whole: true, proven: true }, history: true };
    expect(decide(facts, { act: "payment", finality: 1 }, ledger)).toEqual({
      state: "settled",
      transaction: "p",
      position: 10,
      finality: 1,
      presented: "yes",
      foreign: [],
    });
    // Asked at the lower mark, both are read at it, and the payment presented is settled on, though the read met the
    // retry first.
    expect(decide(facts, { act: "payment", finality: 0 }, ledger)).toMatchObject({ state: "settled", transaction: "p" });
    // With none at the finality asked for, the answer is below-mark, naming the first in the same order.
    const neither = { ...facts, seen: [retry, { ...presented, mark: 0 }] };
    expect(decide(neither, { act: "payment", finality: 1 }, ledger)).toMatchObject({ state: "pending", reason: "below-mark", transaction: "p" });
  });

  it("settles on the transaction the reference names, then the payment presented, then the first that landed, on every pairing (read-status rule 15)", async () => {
    const { decide } = await import("../src/internal/read.js");
    // Three acts at the final mark, met in an order that is not the order they landed in: two retries under other
    // single-use values, and the payment presented, landed last.
    const later = { ...act, transaction: "a", position: 20, mark: 1, consumed: false, presented: "no" as const };
    const earlier = { ...act, transaction: "b", position: 15, mark: 1, consumed: false, presented: "no" as const };
    const own = { ...act, transaction: "c", position: 30, mark: 1, consumed: true, presented: "yes" as const };
    const at = (seen: readonly Seen<number, number>[], finality = 1) =>
      decide({ seen, search: { whole: true, proven: true }, history: true }, { act: "payment", finality }, ledger);
    // The first that landed, whatever order the read met them in.
    expect(at([later, earlier])).toMatchObject({ state: "settled", transaction: "b", position: 15 });
    // The payment presented before an act that landed before it.
    expect(at([later, earlier, own])).toMatchObject({ state: "settled", transaction: "c", presented: "yes" });
    // The transaction the reference names before the payment presented.
    const named = { ...later, referenced: true };
    expect(at([named, earlier, own])).toMatchObject({ state: "settled", transaction: "a", presented: "no" });
    // Each at the finality asked for: the one the reference names, below it, gives way to the payment presented, at it.
    expect(at([{ ...named, mark: 0 }, earlier, own])).toMatchObject({ state: "settled", transaction: "c" });
    // With none at the finality asked for, the same order below it: the one the reference names, below-mark.
    expect(at([{ ...own, mark: 0 }, { ...named, mark: 0 }])).toMatchObject({ state: "pending", reason: "below-mark", transaction: "a" });
  });
});

describe("decide on a value counted unconsumed only because the search found nothing", () => {
  it("answers instrument-live only where that search, read whole, proves absence (read-status rule 22)", async () => {
    const { decide } = await import("../src/internal/read.js");
    const full = { coverage: "full" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
    const live = { consumed: false, lapsed: false, mark: 1, head: { consumed: false } };
    const counted = { ...live, fromSearch: true as const };
    const query = { act: "payment" as const, finality: 1 };
    const facts = { seen: [], history: true };
    // Read by its state, the value is live whatever the search proves.
    expect(decide({ ...facts, value: live, search: { whole: true } }, query, full)).toEqual({ state: "pending", reason: "instrument-live", foreign: [] });
    // Counted from a search read whole that proves no absence: an act the listing left out may have landed.
    expect(decide({ ...facts, value: counted, search: { whole: true } }, query, full)).toEqual({ state: "pending", reason: "absence-unproven", foreign: [] });
    // Counted from a search with range left: it is not finished.
    expect(decide({ ...facts, value: counted, search: { whole: false, at: 7 } }, query, full)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: 7,
      foreign: [],
    });
    // Counted from a search read whole that proves absence: the value is read unconsumed, and the act can still land.
    expect(decide({ ...facts, value: counted, search: { whole: true, proven: true } }, query, full)).toEqual({
      state: "pending",
      reason: "instrument-live",
      foreign: [],
    });
    // An item the search could not decode holds that proof.
    expect(decide({ ...facts, value: counted, search: { whole: true, proven: true }, undecoded: [{ transaction: "u" }] }, query, full)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      undecoded: ["u"],
      foreign: [],
    });
    // A lapse counted from the search is held as every failed is (rule 24).
    expect(decide({ ...facts, value: { ...counted, lapsed: true }, search: { whole: true } }, query, full)).toEqual({
      state: "pending",
      reason: "absence-unproven",
      foreign: [],
    });
  });
});
