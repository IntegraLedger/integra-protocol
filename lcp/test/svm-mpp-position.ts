// The position at issue on the MPP Solana pairings' challenges, for the positionAtIssue sections of their vector files:
// the member written into a challenge's `opaque` as one string holding the JSON text of the object, its other members
// kept, written as the bytes of the members' RFC 8785 form in base64url, as a seller writes it before `tie`. It writes a
// value as given, a malformed one included, which the package's own writer refuses; and it runs a section's rows
// through a pairing's `reference`.
import { expect } from "vitest";
import { canonicalJson } from "../src/index.js";
import type { MppChallenge, MppCredential } from "../src/mpp.js";
import { rowsOf } from "./rows.js";

/** A position as a vector file writes it: the slot as a decimal string, and the blockhash. */
export type PositionJson = { number: string; hash: string };

/** A positionAtIssue section of an MPP Solana vector file. */
export interface MppPositionAtIssue {
  positions: Record<string, PositionJson>;
  rows: {
    case: string;
    pairing: string;
    option: string | null;
    echoed: string | null;
    expect: { position: PositionJson } | { refused: true; code: string };
  }[];
}

/** The members of a challenge's `opaque`, the base64url of a JSON object of strings; none where it has no `opaque`. */
function opaqueOf(c: MppChallenge): Record<string, string> {
  return c.opaque === undefined ? {} : (JSON.parse(Buffer.from(c.opaque, "base64url").toString("utf8")) as Record<string, string>);
}

/** A copy of `c` whose `opaque` holds `position` as `legalContextPosition`, or holds none where it is null. */
export function withOpaquePosition(c: MppChallenge, position: PositionJson | null): MppChallenge {
  const { legalContextPosition: _, ...members } = opaqueOf(c);
  const next = position === null ? members : { ...members, legalContextPosition: JSON.stringify(position) };
  return { ...c, opaque: Buffer.from(canonicalJson(next) as string, "utf8").toString("base64url") };
}

/**
 * Runs the rows of `section` that name `pairing` through its `reference`: each row's option is `challenge` and its echoed
 * challenge the credential's, each with the position the row names written into its `opaque`. A refusal must be the
 * row's; any other answer must be the reference given where neither states a position, with the row's position, its
 * slot a bigint.
 */
export async function positionRows(
  section: MppPositionAtIssue,
  pairing: string,
  reference: (credential: MppCredential, option: MppChallenge) => Promise<unknown>,
  credential: MppCredential,
  challenge: MppChallenge,
  rows: number,
): Promise<void> {
  const named = (name: string | null) => (name === null ? null : section.positions[name]!);
  const echo = (name: string | null) => withOpaquePosition(credential.challenge as MppChallenge, named(name)) as MppCredential["challenge"];
  const none = await reference({ ...credential, challenge: echo(null) }, withOpaquePosition(challenge, null));
  expect(none).not.toHaveProperty("refused");
  expect(none).not.toHaveProperty("position");
  const mine = section.rows.filter((r) => r.pairing === pairing);
  for (const row of rowsOf(mine, `positionAtIssue.rows of ${pairing}`, { exact: rows })) {
    const answer = await reference({ ...credential, challenge: echo(row.echoed) }, withOpaquePosition(challenge, named(row.option)));
    const p = "position" in row.expect ? row.expect.position : undefined;
    const expected = p === undefined ? row.expect : { ...(none as object), position: { number: BigInt(p.number), hash: p.hash } };
    expect([row.case, answer]).toEqual([row.case, expected]);
  }
}
