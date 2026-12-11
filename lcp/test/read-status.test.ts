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
      "agreement-unshown", "below-mark", "instrument-live", "search-incomplete", "absence-unproven", "not-found",
      "instrument-unused", "instrument-consumed", "transaction-failed", "before-position",
      "history-gap", "transport", "unparseable", "too-large", "chain-mismatch", "position-mismatch",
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
      arrange: () => ({ run: async () => ({ state: "pending", reason: "not-found", rangeLeft: false, foreign: [] }) }),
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
    expect(decide(facts, { act: "payment", finality: 1 }, ledger)).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, undecoded: ["u1"], foreign: [] });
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
      rangeLeft: true,
      undecoded: ["u1"],
      foreign: [],
    });
  });

  it("holds every absence on a later call while an item the position carries stands, and names it again", async () => {
    // The next call, which the position moved past the item, read the rest whole and answered failed.
    const { decide } = await import("../src/internal/read.js");
    const facts = { seen: [], value: lapsed, search: { whole: true, at: { block: 90 } as At, proven: true }, undecoded: [{ transaction: "u2" }], history: true, through: 90 };
    const query = { act: "payment" as const, finality: 1, search: { block: 42, undecoded: ["u1"] } as At };
    expect(decide(facts, query, ledger)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: { block: 90, undecoded: ["u1", "u2"] },
      rangeLeft: false,
      undecoded: ["u1", "u2"],
      foreign: [],
    });
    // An act found past the item answers as found.
    const act = { transaction: "t", position: 70, mark: 1, result: "succeeded" as const, consumed: true, carries: true, party: "payer" as const, kind: "same" as const, account: "payee" as const, presented: "yes" as const };
    expect(decide({ ...facts, seen: [act] }, query, ledger)).toMatchObject({ state: "settled", transaction: "t" });
    // One the caller gives by its transaction holds no answer back, and is named given; the position still carries it.
    const given = decide({ ...facts, undecoded: [] }, { ...query, others: [{ transaction: "u1" }] }, ledger);
    expect(given).toEqual({ state: "failed", reason: "instrument-unused", finality: 1, through: 90, foreign: [{ transaction: "u1", reason: "given" }] });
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

  it("stands where what was read decides: the act found, below the mark, or at coverage none at or before its agreement", async () => {
    const { decide } = await import("../src/internal/read.js");
    const ended = { search: { whole: false, at: 3 }, history: true, ended: "transport" as const };
    expect(decide({ ...ended, seen: [tx] }, { act: "payment", finality: 1 }, ledger)).toMatchObject({ state: "settled", transaction: "t" });
    expect(decide({ ...ended, seen: [{ ...tx, mark: 0 }] }, { act: "payment", finality: 1 }, ledger)).toMatchObject({
      state: "pending",
      reason: "below-mark",
      transaction: "t",
    });
    // An act at or before the position given decides all the same (rule 16).
    expect(decide({ ...ended, seen: [tx] }, { act: "payment", finality: 1, after: 5 }, ledger)).toMatchObject({ state: "settled", transaction: "t" });
    // At coverage none, the transaction the reference names at or before its agreement answers before-position first,
    // and one with no agreement shown agreement-unshown.
    expect(decide({ ...ended, seen: [tx] }, { act: "payment", finality: 1 }, { ...ledger, coverage: "none" })).toMatchObject({ state: "pending", reason: "agreement-unshown", transaction: "t" });
    expect(decide({ ...ended, seen: [tx], through: 9, bound: { position: 5 } }, { act: "payment", finality: 1 }, { ...ledger, coverage: "none" })).toMatchObject({
      state: "failed",
      reason: "before-position",
      through: 9,
    });
    // At coverage full, before-position comes only from a search read whole, which one a read ended is not: a read that
    // states its search whole and proven beside the read that ended it still answers by that read's reason.
    const other = { ...tx, party: "other" as const, account: "other" as const };
    const value = { consumed: true, lapsed: false, mark: 1, head: { consumed: true } };
    const provenEnded = { ...ended, search: { whole: true, proven: true } };
    expect(decide({ ...provenEnded, seen: [other], value, through: 9 }, { act: "payment", finality: 1, after: 5 }, ledger)).toEqual({
      state: "unreadable",
      reason: "transport",
      foreign: [],
    });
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
  it("answers absence-unproven where it would answer failed, at coverage full only, before-position included", async () => {
    const { decide } = await import("../src/internal/read.js");
    const full = { coverage: "full" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
    const lapsed = { consumed: false, lapsed: true, mark: 1, head: { consumed: false } };
    const unproven = { seen: [], value: lapsed, search: { whole: true }, history: true, through: 7 };
    const query = { act: "payment" as const, finality: 1 };
    expect(decide(unproven, query, full)).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
    expect(decide({ ...unproven, search: { whole: true, proven: false } }, query, full)).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
    expect(decide({ ...unproven, search: { whole: true, proven: true } }, query, full)).toEqual({ state: "failed", reason: "instrument-unused", finality: 1, through: 7, foreign: [] });
    // A search not read whole is not finished: search-incomplete comes first.
    expect(decide({ ...unproven, search: { whole: false } }, query, full)).toMatchObject({ state: "pending", reason: "search-incomplete" });
    // At coverage none no act carries H, and the read of the value decides, where the read showed the agreement.
    expect(decide(unproven, query, { ...full, coverage: "none" as const })).toMatchObject({ state: "pending", reason: "agreement-unshown" });
    expect(decide({ ...unproven, bound: { position: 1 } }, query, { ...full, coverage: "none" as const })).toEqual({ state: "failed", reason: "instrument-unused", finality: 1, through: 7, foreign: [] });
    // A transaction that consumed the value at or before the position given answers before-position only from a search
    // that proves absence, as every other failed (rule 16).
    const before = { transaction: "t", position: 3, mark: 1, result: "succeeded" as const, consumed: true, carries: true, party: "other" as const, kind: "same" as const, account: "other" as const, presented: "yes" as const };
    const consumed = { ...unproven, seen: [before], value: { consumed: true, lapsed: false, mark: 1, head: { consumed: true } } };
    expect(decide(consumed, { ...query, after: 5 }, full)).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      foreign: [{ transaction: "t", position: 3, reason: "other-signer" }],
    });
    expect(decide({ ...consumed, search: { whole: true, proven: true } }, { ...query, after: 5 }, full)).toMatchObject({
      state: "failed",
      reason: "before-position",
      transaction: "t",
      through: 7,
    });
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
    expect(decide({ ...facts, value: live, search: { whole: true } }, query, full)).toEqual({ state: "pending", reason: "instrument-live", rangeLeft: false, foreign: [] });
    // Counted from a search read whole that proves no absence: an act the listing left out may have landed.
    expect(decide({ ...facts, value: counted, search: { whole: true } }, query, full)).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
    // Counted from a search with range left: it is not finished.
    expect(decide({ ...facts, value: counted, search: { whole: false, at: 7 } }, query, full)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: 7,
      rangeLeft: true,
      foreign: [],
    });
    // Counted from a search read whole that proves absence: the value is read unconsumed, and the act can still land.
    expect(decide({ ...facts, value: counted, search: { whole: true, proven: true } }, query, full)).toEqual({
      state: "pending",
      reason: "instrument-live",
      rangeLeft: false,
      foreign: [],
    });
    // An item the search could not decode holds that proof.
    expect(decide({ ...facts, value: counted, search: { whole: true, proven: true }, undecoded: [{ transaction: "u" }] }, query, full)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      undecoded: ["u"],
      foreign: [],
    });
    // A lapse counted from the search is held as every failed is (rule 24).
    expect(decide({ ...facts, value: { ...counted, lapsed: true }, search: { whole: true } }, query, full)).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      foreign: [],
    });
  });
});

describe("decide on an act found and the position given (read-status rule 16)", () => {
  const ledger = { coverage: "full" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
  const act = { transaction: "a", position: 3, mark: 1, result: "succeeded" as const, consumed: false, carries: true, party: "payer" as const, kind: "same" as const, account: "payee" as const, presented: "no" as const };
  const consumer = { transaction: "c", position: 2, mark: 1, result: "succeeded" as const, consumed: true, carries: false, party: "payer" as const, kind: "same" as const, account: "other" as const, presented: "no" as const };
  const value = { consumed: true, lapsed: false, mark: 1, head: { consumed: true } };
  const proven = { search: { whole: true, proven: true }, history: true, value, through: 9 };

  it("answers an act at or before the position given as found, before a consumer there that would answer before-position", async () => {
    // The payer's retry under another single-use value, after the instrument presented was consumed before the position:
    // the act carrying H is proof of agreement, wherever it lies.
    const { decide } = await import("../src/internal/read.js");
    const query = { act: "payment" as const, finality: 1, after: 5 };
    expect(decide({ ...proven, seen: [consumer, act] }, query, ledger)).toMatchObject({ state: "settled", transaction: "a", position: 3 });
    expect(decide({ ...proven, seen: [consumer, { ...act, mark: 0 }] }, query, ledger)).toMatchObject({ state: "pending", reason: "below-mark", transaction: "a" });
    expect(decide({ ...proven, seen: [consumer] }, query, ledger)).toMatchObject({ state: "failed", reason: "before-position", transaction: "c", through: 9 });
  });

  it("holds before-position to the proof of every other failed: the value read, the final mark, and a head named", async () => {
    const { decide } = await import("../src/internal/read.js");
    const query = { act: "payment" as const, finality: 1, after: 5 };
    const { value: _v, ...unread } = proven;
    expect(decide({ ...unread, seen: [consumer] }, query, ledger)).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(decide({ ...proven, seen: [{ ...consumer, mark: 0 }] }, query, ledger)).toMatchObject({ state: "pending", reason: "below-mark", transaction: "c" });
    const { through: _t, ...headless } = proven;
    expect(decide({ ...headless, seen: [consumer] }, query, ledger)).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
  });
});

describe("decide on the position given as the read held it to the ledger", () => {
  const ledger = { coverage: "full" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
  const none = { ...ledger, coverage: "none" as const };
  const act = { transaction: "a", position: 7, mark: 1, result: "succeeded" as const, consumed: true, carries: true, party: "payer" as const, kind: "same" as const, account: "payee" as const, presented: "yes" as const };
  const lapsed = { consumed: false, lapsed: true, mark: 1, head: { consumed: false } };
  const live = { consumed: false, lapsed: false, mark: 1, head: { consumed: false } };
  const query = { act: "payment" as const, finality: 1, after: 5 };

  it("answers position-mismatch over every answer but an act found, never failed and never pending", async () => {
    const { decide } = await import("../src/internal/read.js");
    const mismatch = { seen: [], search: { whole: true, proven: true }, history: true, through: 9, start: "mismatch" as const };
    const fault = { state: "unreadable", reason: "position-mismatch", foreign: [] };
    expect(decide({ ...mismatch, value: lapsed }, query, ledger)).toEqual(fault);
    expect(decide({ ...mismatch, value: live }, query, ledger)).toEqual(fault);
    expect(decide({ ...mismatch, ended: "transport" as const }, query, ledger)).toEqual(fault);
    expect(decide({ ...mismatch, unreadable: "transport" as const }, query, ledger)).toEqual(fault);
    expect(decide({ ...mismatch, seen: [act] }, query, ledger)).toMatchObject({ state: "settled", transaction: "a" });
    expect(decide({ ...mismatch, seen: [{ ...act, mark: 0 }] }, query, ledger)).toMatchObject({ state: "pending", reason: "below-mark", transaction: "a" });
    // At coverage none an act found after its agreement stands too: the position at issue bounds nothing there.
    expect(decide({ ...mismatch, seen: [act], bound: { position: 6 } }, query, none)).toMatchObject({ state: "settled", transaction: "a" });
    expect(decide({ ...mismatch, seen: [act] }, query, none)).toMatchObject({ state: "pending", reason: "agreement-unshown", transaction: "a" });
  });

  it("answers a position above the final head search-incomplete with range left, an act carrying H found standing", async () => {
    const { decide } = await import("../src/internal/read.js");
    const above = { seen: [], search: { whole: true, proven: true }, history: false, through: 4, start: "above-head" as const };
    const waiting = { state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] };
    expect(decide({ ...above, value: lapsed }, query, ledger)).toEqual(waiting);
    expect(decide({ ...above, value: lapsed }, query, none)).toEqual(waiting);
    expect(decide({ ...above, seen: [{ ...act, position: 3 }] }, query, ledger)).toMatchObject({ state: "settled", transaction: "a" });
    // At coverage none the transaction the reference names, after its agreement, stands too.
    expect(decide({ ...above, seen: [{ ...act, position: 3, carries: false }], bound: { position: 2 } }, query, none)).toMatchObject({ state: "settled", transaction: "a" });
  });

  it("with no position, answers absence-unproven for an absence no read of state proves, and lets one that a read of state proves stand", async () => {
    const { decide } = await import("../src/internal/read.js");
    const unplaced = { seen: [], search: { whole: true }, history: true, through: 9, start: "none" as const };
    const q = { act: "payment" as const, finality: 1 };
    const unproven = { state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] };
    expect(decide({ ...unplaced, value: lapsed }, q, ledger)).toEqual(unproven);
    expect(decide(unplaced, q, ledger)).toEqual(unproven);
    expect(decide({ ...unplaced, history: false }, q, ledger)).toEqual(unproven);
    expect(decide({ ...unplaced, history: false }, q, none)).toEqual(unproven);
    // A search of reads of state (rule 26) proves absence with no position; at coverage none a lapse read by state does, beside an
    // agreement shown.
    expect(decide({ ...unplaced, value: lapsed, search: { whole: true, proven: true } }, q, ledger)).toMatchObject({ state: "failed", reason: "instrument-unused", through: 9 });
    expect(decide({ ...unplaced, value: lapsed, bound: { position: 1 } }, q, none)).toMatchObject({ state: "failed", reason: "instrument-unused", through: 9 });
    expect(decide({ ...unplaced, value: lapsed }, q, none)).toEqual({ state: "pending", reason: "agreement-unshown", rangeLeft: false, foreign: [] });
    // The value read live, and the act found, stand.
    expect(decide({ ...unplaced, value: live }, q, ledger)).toMatchObject({ state: "pending", reason: "instrument-live" });
    expect(decide({ ...unplaced, seen: [act] }, q, ledger)).toMatchObject({ state: "settled", transaction: "a" });
    // A search with range left is unfinished, not unproven.
    expect(decide({ ...unplaced, search: { whole: false, at: 3 } }, q, ledger)).toEqual({ state: "pending", reason: "search-incomplete", search: 3, rangeLeft: true, foreign: [] });
  });
});

describe("decide on a search read to its head whose answer something there holds", () => {
  it("answers search-incomplete with no range left where the read says so, and with range left otherwise", async () => {
    // A transaction still in flight at the head the search read to, or a value read at neither head: the search is not
    // whole, since what it met holds every absence, but only a later head gives it more to read (read-status rule 19).
    const { decide } = await import("../src/internal/read.js");
    const ledger = { coverage: "full" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
    const lapsed = { consumed: false, lapsed: true, mark: 1, head: { consumed: false } };
    const facts = { seen: [], value: lapsed, history: true, through: 9 };
    const query = { act: "payment" as const, finality: 1 };
    expect(decide({ ...facts, search: { whole: false, at: 9, rangeLeft: false as const } }, query, ledger)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: 9,
      rangeLeft: false,
      foreign: [],
    });
    expect(decide({ ...facts, search: { whole: false, at: 4 } }, query, ledger)).toMatchObject({ reason: "search-incomplete", rangeLeft: true });
  });
});

describe("decide on the bound at coverage none read below the final mark", () => {
  it("answers below-mark, naming the transaction at or before the bound, and before-position only at the final mark (rule 17)", async () => {
    // A transaction the reference names, read at or before the bound but in a ledger the reader gives below the final
    // mark, as an XRPL close read at `current`: no failed comes from below the final mark.
    const { decide } = await import("../src/internal/read.js");
    const none = { coverage: "none" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
    const named = { transaction: "t", position: 3, mark: 0, result: "succeeded" as const, consumed: true, carries: false, party: "payer" as const, kind: "same" as const, account: "payee" as const, presented: "yes" as const };
    const facts = { seen: [named], search: { whole: true }, history: true, through: 9, bound: { position: 5 } };
    const query = { act: "payment" as const, finality: 1 };
    expect(decide(facts, query, none)).toMatchObject({ state: "pending", reason: "below-mark", transaction: "t", rangeLeft: false });
    expect(decide({ ...facts, seen: [{ ...named, mark: 1 }] }, query, none)).toMatchObject({ state: "failed", reason: "before-position", transaction: "t", through: 9 });
  });
});

describe("decide on an act at coverage none that the read cannot place against the bound", () => {
  it("answers no failed while it stands: agreement-unshown, beside a lapse or a consumer after the bound (rule 16)", async () => {
    // The transaction the reference names, read with no position, beside a value read lapsed, or beside another
    // account's transaction after the bound that consumed it: the act may lie after the bound, and is the act.
    const { decide } = await import("../src/internal/read.js");
    const none = { coverage: "none" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
    const unplaced = { transaction: "a", mark: 1, result: "succeeded" as const, consumed: false, carries: false, party: "payer" as const, kind: "same" as const, account: "payee" as const, presented: "yes" as const };
    const consumer = { ...unplaced, transaction: "c", position: 7, consumed: true, party: "other" as const, account: "other" as const };
    const read = { search: { whole: true }, history: true, through: 9, bound: { position: 5 } };
    const query = { act: "payment" as const, finality: 1 };
    const waiting = { state: "pending", reason: "agreement-unshown", transaction: "a", finality: 1, rangeLeft: false, foreign: [] };
    expect(decide({ ...read, seen: [unplaced], value: { consumed: false, lapsed: true, mark: 1, head: { consumed: false } } }, query, none)).toEqual(waiting);
    expect(decide({ ...read, seen: [unplaced, consumer], value: { consumed: true, lapsed: false, mark: 1, head: { consumed: true } } }, query, none)).toEqual(waiting);
  });
});

describe("decide on a bound that is a transaction", () => {
  // The bound a pairing's profile states as a transaction the read read, as the agreement's own transaction on the same
  // network: its block 1000 and its index 2 there. A transaction in that block is after it only past its index.
  const none = { coverage: "none" as const, final: 1, markOrder: (a: number, b: number) => a - b, positionOrder: (a: number, b: number) => a - b };
  const named = { transaction: "t", position: 1000, mark: 1, result: "succeeded" as const, consumed: true, carries: false, party: "payer" as const, kind: "same" as const, account: "payee" as const, presented: "yes" as const };
  const other = { ...named, transaction: "c", carries: false, party: "other" as const, account: "other" as const };
  const consumed = { consumed: true, lapsed: false, mark: 1, head: { consumed: true } };
  const read = { search: { whole: true, proven: true }, history: true, through: 1005, value: consumed, bound: { position: 1000, index: 2 } };
  const query = { act: "payment" as const, finality: 1, after: 2000 };

  it("settles at coverage none on the act in the bound's block after it, and answers before-position for one before it", async () => {
    const { decide } = await import("../src/internal/read.js");
    expect(decide({ ...read, seen: [{ ...named, index: 3 }] }, query, none)).toMatchObject({ state: "settled", transaction: "t", position: 1000 });
    expect(decide({ ...read, seen: [{ ...named, index: 1 }] }, query, none)).toMatchObject({ state: "failed", reason: "before-position", transaction: "t", through: 1005 });
    expect(decide({ ...read, seen: [{ ...named, position: 999 }] }, query, none)).toMatchObject({ state: "failed", reason: "before-position", transaction: "t" });
    expect(decide({ ...read, seen: [{ ...named, position: 1001 }] }, query, none)).toMatchObject({ state: "settled", transaction: "t", position: 1001 });
    // The position at issue, here past the bound, bounds nothing, and with none the transaction is the bound all the same.
    const { after: _a, ...unpositioned } = query;
    expect(decide({ ...read, seen: [{ ...named, index: 1 }] }, unpositioned, none)).toMatchObject({ state: "failed", reason: "before-position" });
    expect(decide({ ...read, seen: [{ ...named, index: 3 }] }, unpositioned, none)).toMatchObject({ state: "settled", transaction: "t" });
  });

  it("answers agreement-unshown, never before-position, for a transaction in the bound's block the read cannot order", async () => {
    const { decide } = await import("../src/internal/read.js");
    const waiting = { state: "pending", reason: "agreement-unshown", position: 1000, finality: 1, rangeLeft: false, foreign: [] };
    // The act the reference names, with no index read, or beside an agreement whose index the read did not read: not
    // settled on, and no failed.
    expect(decide({ ...read, seen: [named] }, query, none)).toEqual({ ...waiting, transaction: "t" });
    expect(decide({ ...read, bound: { position: 1000, index: null }, seen: [{ ...named, index: 3 }] }, query, none)).toEqual({ ...waiting, transaction: "t" });
    // Another account's transaction that consumed the value, with no index read: neither before-position nor
    // instrument-consumed.
    expect(decide({ ...read, seen: [other] }, query, none)).toEqual({ ...waiting, transaction: "c" });
    // Ordered there, it answers as it lies: after the bound, instrument-consumed; before it, before-position.
    expect(decide({ ...read, seen: [{ ...other, index: 5 }] }, query, none)).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: "c" });
    expect(decide({ ...read, seen: [{ ...other, index: 0 }] }, query, none)).toMatchObject({ state: "failed", reason: "before-position", transaction: "c" });
  });

  it("places a transaction by its block and index, and one with neither nowhere", async () => {
    const { placeAgainst } = await import("../src/internal/read.js");
    const order = (a: number, b: number): number => a - b;
    const bound = { position: 1000, index: 2n };
    expect(placeAgainst({ position: 999 }, bound, order)).toBe("at-or-before");
    expect(placeAgainst({ position: 1000, index: 1 }, bound, order)).toBe("at-or-before");
    expect(placeAgainst({ position: 1000, index: 2 }, bound, order)).toBe("at-or-before");
    expect(placeAgainst({ position: 1000, index: 3n }, bound, order)).toBe("after");
    expect(placeAgainst({ position: 1001 }, bound, order)).toBe("after");
    expect(placeAgainst({ position: 1000 }, bound, order)).toBe("unplaced");
    expect(placeAgainst({ index: 1 }, bound, order)).toBe("unplaced");
    expect(placeAgainst({ position: 1000, index: 3 }, { position: 1000, index: null }, order)).toBe("unplaced");
    expect(placeAgainst({ position: 1001 }, { position: 1000, index: null }, order)).toBe("after");
    // A bound that is a position places every transaction at it at or before it.
    expect(placeAgainst({ position: 1000 }, { position: 1000 }, order)).toBe("at-or-before");
    expect(placeAgainst({ position: 1000, index: 9 }, { position: 1000 }, order)).toBe("at-or-before");
  });
});
