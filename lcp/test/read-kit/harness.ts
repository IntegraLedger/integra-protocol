// The read kit's harness: runs every case of read-status.json, on both acts, through a form. A form skips only the
// cases its pairing's profile states cannot arise on its ledger; a skip it does not state fails, a stated case it runs
// is reported, and each form's count of cases run and skipped is printed. Every settled answer states `presented`, every
// failed answer `through` and every pending answer `rangeLeft`, and an answer is held to their values only in the cases
// whose expected answer states them.
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { BINDINGS } from "../../src/index.js";
import type { Act, ForeignItem } from "../../src/internal/read.js";
import { rowsOf } from "../rows.js";
import type { CaseAnswer, DeclaredForm, Inapplicable, ReadCase, ReadKitForm } from "./form.js";

/** The cases of read-status.json and their marks, in their order. */
export const READ_STATUS = JSON.parse(
  readFileSync(new URL("../../vectors/read-status.json", import.meta.url), "utf8"),
) as { readonly marks: readonly string[]; readonly cases: readonly ReadCase[] };

export const ACTS: readonly Act[] = ["payment", "agreement"];

function foreignOf(a: CaseAnswer): string[] {
  return a.foreign.map((f: ForeignItem<number>) => `${f.transaction}:${f.reason}`).sort();
}

/**
 * The cases whose expected answer on an act carries `reason`, as the statement that they cannot arise on a ledger
 * where that reason cannot be answered: one entry per case, naming the acts on which the case answers it. A statement
 * names a case by its reason (here), by the opening words of its text (`opening`), or by a fact its facts give
 * (`giving`), as read-status.md rule 28 states.
 */
export function answering(reason: string, stated: string): Inapplicable[] {
  return READ_STATUS.cases.flatMap((c) => {
    const acts = ACTS.filter((act) => {
      const want = c.expect[act];
      return "reason" in want && want.reason === reason;
    });
    return acts.length === 0 ? [] : [{ case: c.case, acts, stated }];
  });
}

/**
 * The cases whose text in read-status.json opens with `words`, as the statement that they cannot arise: every such case,
 * on both acts or on the acts named. Words that open no case throw, so that a statement never names nothing.
 */
export function opening(words: string, stated: string, acts?: readonly Act[]): Inapplicable[] {
  const found = READ_STATUS.cases.filter((c) => c.case.startsWith(words));
  if (found.length === 0) throw new Error(`no case of read-status.json opens with "${words}"`);
  return found.map((c) => ({ case: c.case, stated, ...(acts === undefined ? {} : { acts }) }));
}

/** A fact a case's facts can give, by which a statement names every case that gives it (read-status.md rule 28). */
export type GivenFact = "a single-use value" | "a validity passed" | "a search read whole that proves no absence";

/** The cases whose facts give `fact`, as the statement that they cannot arise, on both acts. */
export function giving(fact: GivenFact, stated: string): Inapplicable[] {
  return READ_STATUS.cases
    .filter((c) => {
      switch (fact) {
        case "a single-use value":
          return c.facts.value !== undefined;
        case "a validity passed":
          return c.facts.value?.lapsed === true;
        case "a search read whole that proves no absence":
          return c.coverage === "full" && c.facts.search.whole && c.facts.search.proven !== true;
      }
    })
    .map((c) => ({ case: c.case, stated }));
}

/**
 * Why a case does not run through a pairing's `status` by the pairing's own data, or undefined where it runs: a case at
 * another coverage than the pairing's, the act `agreement` on a pairing whose payment cannot be an agreement (its data
 * has no `agreement`), the act `payment` on a pairing offered as an agreement alone (its `agreement` has `only`), or a
 * case whose position the ledger holds under another hash on a read that holds no position to the ledger by its hash
 * (`ReadKitForm.ties`, read-status.md rule 28). The machinery, `decide`, takes every case.
 */
export function leftOutByData(form: ReadKitForm, c: ReadCase, act: Act): string | undefined {
  if (form.subject === "decide") return undefined;
  if (c.facts.start === "mismatch" && form.ties !== true) return "the pairing's read holds no position to the ledger by its hash";
  const entry = BINDINGS.find((e) => e.id === form.subject);
  if (entry === undefined) throw new Error(`${form.subject}: no pairing of the registry has this id`);
  if (c.coverage !== entry.data.coverage) return `the case is at coverage ${c.coverage}, the pairing at ${entry.data.coverage}`;
  if (act === "agreement" && entry.data.agreement === undefined) return "the pairing's data has no agreement";
  if (act === "payment" && entry.data.agreement?.only === true) return "the pairing's data offers it as an agreement alone";
  return undefined;
}

/** Whether the declaration states that the case cannot arise on the act. */
function declares(inapplicable: readonly Inapplicable[], c: ReadCase, act: Act): Inapplicable | undefined {
  return inapplicable.find((d) => d.case === c.case && (d.acts === undefined || d.acts.includes(act)));
}

/** What a case did through a form: ran, ran though its pairing states it cannot arise, was skipped, or was left out by the pairing's data. */
export type Outcome = "ran" | "ran-stated" | "skipped" | "left-out";

/**
 * One case on one act through a form: left out where the pairing's data leaves it out; otherwise arranged, and skipped
 * only where the form states why and the declaration names the case on that act, which fails otherwise; or run, its
 * answer held to the case's expected answer for the act.
 */
export async function runCase(declared: DeclaredForm, c: ReadCase, act: Act): Promise<Outcome> {
  const { form, inapplicable } = declared;
  if (leftOutByData(form, c, act) !== undefined) return "left-out";
  const stated = declares(inapplicable, c, act);
  const arranged = form.arrange(c, act);
  if ("inapplicable" in arranged) {
    expect(arranged.inapplicable.length, "the form's statement of why the case cannot arise").toBeGreaterThan(0);
    expect(stated, `${form.subject} skips "${c.case}" on the act ${act}, which its profile does not state cannot arise`).toBeDefined();
    return "skipped";
  }
  const answer = await arranged.run();
  const want = c.expect[act];
  // `presented` is held to its value only where the case states it (read-status.md rule 28): `toMatchObject` holds the
  // value there, and in each other case a settled answer states whatever the read's comparison gives.
  expect(answer).toMatchObject(want);
  if (answer.state === "settled") expect(answer.presented, "a settled answer states presented").toBeDefined();
  // So too `through` on every failed answer and `rangeLeft` on every pending one, held to their values only where the
  // case states them (read-status.md rules 13 and 28).
  if (answer.state === "failed") expect(answer.through, "a failed answer states through").toBeDefined();
  if (answer.state === "pending") expect(typeof answer.rangeLeft, "a pending answer states rangeLeft").toBe("boolean");
  expect(foreignOf(answer)).toEqual(foreignOf(want));
  for (const key of ["transaction", "carries", "undecoded"] as const) {
    expect(key in answer, `${key} in the answer`).toBe(key in want);
  }
  // A read that gives the position a search read whole reached gives one on every pending answer of such a search. A
  // read whose position at issue is above the final head the reader serves makes no search from it (read-status rule
  // 19), whatever the case's facts state of the search for `decide`.
  const reached =
    form.reached === true && arranged.searched !== false && want.state === "pending" && c.facts.search.whole && c.facts.start !== "above-head";
  expect("search" in answer, "search in the answer").toBe("search" in want || reached);
  return stated === undefined ? "ran" : "ran-stated";
}

/**
 * The faults of a declaration: a case read-status.json does not hold, an act that is not one, a statement that is
 * empty, or one case and act stated twice.
 */
export function declarationFaults(inapplicable: readonly Inapplicable[]): string[] {
  const names = new Set(READ_STATUS.cases.map((c) => c.case));
  const seen = new Set<string>();
  const faults: string[] = [];
  for (const d of inapplicable) {
    if (!names.has(d.case)) faults.push(`"${d.case}" is no case of read-status.json`);
    if (d.stated.length === 0) faults.push(`"${d.case}" is stated with no text`);
    for (const act of d.acts ?? ACTS) {
      if (!ACTS.includes(act)) faults.push(`"${d.case}" names the act ${String(act)}`);
      const key = `${d.case}\u0000${act}`;
      if (seen.has(key)) faults.push(`"${d.case}" is stated twice on the act ${act}`);
      seen.add(key);
    }
  }
  return faults;
}

/** Registers one test per case and act through the form, a test of its declaration, and the print of its counts. */
export function readKit(declared: DeclaredForm): void {
  const { form, inapplicable } = declared;
  describe(`the read kit's common cases through ${form.subject}`, () => {
    const cases = rowsOf(READ_STATUS.cases, "read-status.json cases");
    const outcomes = new Map<string, Outcome>();
    it("states only cases of read-status.json, each once on each act, with its text", () => {
      expect(declarationFaults(inapplicable)).toEqual([]);
    });
    for (const c of cases) {
      for (const act of ACTS) {
        it(`${c.case} (act ${act}; rules ${c.rules})`, async () => {
          outcomes.set(`${c.case} (act ${act})`, await runCase(declared, c, act));
        });
      }
    }
    afterAll(() => {
      const count = (o: Outcome): number => [...outcomes.values()].filter((v) => v === o).length;
      const ranStated = [...outcomes].filter(([, o]) => o === "ran-stated").map(([k]) => k);
      const lines = [
        `read kit, ${form.subject}: ${count("ran") + count("ran-stated")} cases run, ${count("skipped")} skipped as its profile states, ` +
          `${count("left-out")} left out by its data, ${cases.length * ACTS.length - outcomes.size} failed, of ${cases.length * ACTS.length}`,
        ...ranStated.map((k) => `read kit, ${form.subject}: ran a case its profile states cannot arise: ${k}`),
      ];
      console.log(lines.join("\n"));
    });
  });
}
