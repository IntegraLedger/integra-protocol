// The position at issue on the MPP pairings of EVM chains and Tempo (read-status rule 4): each pairing's `reference`
// takes it from the challenge it is given as the one the payment answers, the seller's, out of that challenge's
// `opaque.legalContextPosition`, and gives it as `position`, from which `status` reads; a credential whose echoed
// challenge states another position, none, or one the challenge does not state is `mpp/challenge-not-option`, as one
// with any other member changed is, and a malformed position `mpp/issue-position-malformed`. Each file's positionAtIssue
// rows, over its buyer B6 credential, the stock client's credential as each file records it.
import canonicalize from "canonicalize";
import { describe, expect, it } from "vitest";
import {
  chargeUsdcEvm,
  evmAuthorization,
  evmPermit2,
  opaqueMembers,
  sessionEvm,
  sessionTempo,
  subscriptionTempo,
  tempoSplitMemo,
  withPosition,
  type IssuePosition,
  type MppChallenge,
  type MppCredential,
} from "../src/mpp.js";
import { RECORDED } from "./evm-blocks.js";
import { load } from "./mpp-fixtures.js";
import { rowsOf } from "./rows.js";

type Stated = IssuePosition | string | null;
interface Row {
  case: string;
  option: Stated;
  echoed: Stated;
  expect: { position: IssuePosition } | { refused: true; code: string };
}

/** `c` stating `p` as its position at issue: written by `withPosition`; none for `null`; a string as the member's text. */
function stating(c: MppChallenge, p: Stated): MppChallenge {
  if (p === null) return c;
  if (typeof p === "string") {
    const members = { ...(c.opaque === undefined ? {} : (opaqueMembers(c.opaque) as Record<string, string>)), legalContextPosition: p };
    return { ...c, opaque: Buffer.from(canonicalize(members)!, "utf8").toString("base64url") };
  }
  const written = withPosition(c, p);
  if ("refused" in written) throw new Error(written.code);
  return written;
}

type Reference = (presented: unknown, option: MppChallenge) => Promise<{ position?: unknown } | { refused: true; code: string }>;

describe.each([
  ["mpp-charge-evm-authorization.json", evmAuthorization],
  ["mpp-charge-evm-permit2.json", evmPermit2],
  ["mpp-charge-usdc-evm.json", chargeUsdcEvm],
  ["mpp-charge-tempo-split-memo.json", tempoSplitMemo],
  ["mpp-session-evm.json", sessionEvm],
  ["mpp-session-tempo.json", sessionTempo],
  ["mpp-subscription-tempo.json", subscriptionTempo],
] as const)("%s positionAtIssue", (file, pairing) => {
  const V = load(file);
  const b6 = V.buyer.rows.find((r: { name: string }) => r.name === "B6").input.presented as MppCredential<MppChallenge>;
  for (const row of rowsOf(V.positionAtIssue.rows as Row[], `${file} positionAtIssue.rows`, { exact: 5 })) {
    it(`${pairing.id}: ${row.case}`, async () => {
      const got = await (pairing.reference as unknown as Reference)({ ...b6, challenge: stating(b6.challenge, row.echoed) }, stating(b6.challenge, row.option));
      const want = "position" in row.expect ? { position: { number: BigInt(row.expect.position.number), hash: row.expect.position.hash } } : row.expect;
      expect("refused" in got ? got : { position: got.position }).toEqual(want);
    });
  }
});

// A position at issue names a block its network holds: each block the EVM and Tempo vectors state is one recorded from a
// public endpoint (test/fixtures/evm-blocks.json.gz), or the one after it, by the hash that endpoint answered.
describe("the blocks the EVM and Tempo vectors state as positions at issue", () => {
  const held = new Map<string, string>(RECORDED.flatMap((b) => [[`${b.header.number}`, b.header.hash] as const, ...(b.next === undefined ? [] : [[`${b.next.number}`, b.next.hash] as const])]));
  it.each([
    "mpp-charge-evm-authorization.json",
    "mpp-charge-evm-permit2.json",
    "mpp-charge-usdc-evm.json",
    "mpp-charge-tempo-split-memo.json",
    "mpp-session-evm.json",
    "mpp-session-tempo.json",
    "mpp-subscription-tempo.json",
    "x402-exact-eip155-eip3009.json",
  ])("%s: each by its recorded hash", (file) => {
    const stated = [...JSON.stringify(load(file).positionAtIssue.rows).matchAll(/\{"number":"([1-9][0-9]*)","hash":"(0x[0-9a-f]{64})"\}/g)];
    expect(stated.length).toBeGreaterThan(3);
    for (const [, number, hash] of stated) expect(hash, number).toBe(held.get(number!));
  });
});
