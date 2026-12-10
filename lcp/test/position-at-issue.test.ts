// position-at-issue.json: the position at issue each protocol reads from the seller's own offer (read-status rule 4),
// held to the spelling of its ledger, refused with the protocol's own code where malformed, and written by each
// protocol's `withPosition`; and the x402 and MPP checks every pairing shares, which refuse an offer stating a malformed
// one and keep a well-formed one inside H.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { positionOf as ap2PositionOf, withPosition as ap2WithPosition } from "../src/ap2.js";
import { isRefusal } from "../src/index.js";
import {
  issuedDigest as mppIssuedDigest,
  pairingsOf,
  place,
  positionOf as mppPositionOf,
  tie as mppTie,
  withPosition as mppWithPosition,
  type MppChallenge,
} from "../src/mpp.js";
import {
  issuedDigest as spendIssuedDigest,
  positionOf as spendPositionOf,
  spendPermissionsEip155,
  withPosition as spendWithPosition,
} from "../src/spend-permissions.js";
import { exactEip3009, positionOf, withPosition, type PaymentRequired, type PaymentRequirements } from "../src/x402.js";
import { isQuery } from "../src/internal/read-ledger.js";
import { rowsOf } from "./rows.js";

const V = JSON.parse(readFileSync(new URL("../vectors/position-at-issue.json", import.meta.url), "utf8"));
const codeOf = (v: unknown): unknown => (isRefusal(v) ? v.code : (v ?? null));
const H = "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const LINK = "https://atr.seller.example/b3195b1f-4115-46b2-95a3-c9d61d7bfb01";

describe("position-at-issue.json", () => {
  for (const row of rowsOf([...V.x402, ...V.x402Refused], "position-at-issue.json x402 and x402Refused", { exact: 41 })) {
    it(`x402 positionOf: ${row.case}`, () => {
      expect(codeOf(positionOf(row.option))).toEqual(row.expect);
      if (row.expect !== null && typeof row.expect === "object") {
        const { legalContextPosition: _, ...rest } = row.option.extra;
        const bare = { ...row.option, extra: rest };
        expect(withPosition(bare, row.expect)).toEqual(row.option);
      }
    });
  }
  for (const row of rowsOf([...V.mpp, ...V.mppRefused], "position-at-issue.json mpp and mppRefused", { exact: 8 })) {
    it(`MPP positionOf: ${row.case}`, () => {
      expect(codeOf(mppPositionOf(row.challenge))).toEqual(row.expect);
      if (typeof row.expect === "string") expect(codeOf(pairingsOf(row.challenge))).toBe(row.expect);
      if (row.expect !== null && typeof row.expect === "object") {
        const written = mppWithPosition({ ...row.challenge, opaque: undefined }, row.expect);
        expect(codeOf(mppPositionOf(written))).toEqual(row.expect);
      }
    });
  }
  for (const row of rowsOf([...V.spendPermissions, ...V.spendPermissionsRefused], "position-at-issue.json spendPermissions", { exact: 4 })) {
    it(`spend-permissions positionOf: ${row.case}`, async () => {
      expect(codeOf(spendPositionOf(row.offer))).toEqual(row.expect);
      if (typeof row.expect === "string") {
        expect(codeOf(await spendIssuedDigest(row.offer))).toBe(row.expect);
        expect(codeOf(spendPermissionsEip155.advertise({}, H, LINK, row.offer))).toBe(row.expect);
      }
      if (row.expect !== null && typeof row.expect === "object") {
        const { legalContextPosition: _, ...bare } = row.offer;
        expect(spendWithPosition(bare, row.expect)).toEqual(row.offer);
      }
    });
  }
  for (const row of rowsOf([...V.ap2, ...V.ap2Refused], "position-at-issue.json ap2", { exact: 3 })) {
    it(`AP2 positionOf: ${row.case}`, () => {
      expect(codeOf(ap2PositionOf(row.method))).toEqual(row.expect);
      if (row.expect !== null && typeof row.expect === "object") {
        const { legalContextPosition: _, ...bare } = row.method;
        expect(ap2WithPosition(bare, row.expect)).toEqual(row.method);
      }
    });
  }
});

describe("the checks every x402 pairing shares, on a position at issue", () => {
  const base: PaymentRequirements = { ...V.x402[0].option, extra: { name: "USDC", version: "2" } };
  const written = withPosition(base, V.x402[0].expect);
  if (isRefusal(written)) throw new Error(written.code);
  const stated = written;
  const upper = V.x402Refused.find((r: { case: string }) => r.case.startsWith("an EVM hash in upper case")).option.extra.legalContextPosition;
  const malformed: PaymentRequirements = { ...base, extra: { ...base.extra, legalContextPosition: upper } };
  const doc = (o: PaymentRequirements): PaymentRequired => ({ x402Version: 2, resource: { url: "https://api.seller.example/q" }, accepts: [o] });

  it("advertise keeps a well-formed position in the option, and refuses a malformed one", () => {
    const placed = exactEip3009.advertise(doc(stated), H, LINK, stated);
    expect(isRefusal(placed) ? placed.code : placed.accepts[0]).toEqual(stated);
    expect(codeOf(exactEip3009.advertise(doc(malformed), H, LINK, malformed))).toBe("x402/position-malformed");
  });

  it("read passes over an option whose position is malformed", () => {
    const placed = exactEip3009.advertise(doc(stated), H, LINK, stated);
    if (isRefusal(placed)) throw new Error(placed.code);
    const withBad = { ...placed, accepts: [malformed] };
    expect(codeOf(exactEip3009.read(withBad))).toBe("x402/no-payable-option");
    const read = exactEip3009.read(placed);
    expect(isRefusal(read) ? read.code : read.offer.options).toEqual([stated]);
  });
});

describe("the checks every MPP pairing shares, on a position at issue", () => {
  const [stated, beside] = V.mpp as { challenge: MppChallenge }[];
  const malformed = V.mppRefused[0].challenge as MppChallenge;

  it("place keeps the position among the seller's members of the opaque it writes, and refuses a malformed one", () => {
    const placed = place([stated!.challenge], H, LINK, stated!.challenge, 0);
    if (isRefusal(placed)) throw new Error(placed.code);
    expect(mppPositionOf(placed[0])).toEqual(V.mpp[0].expect);
    expect(codeOf(place([malformed], H, LINK, malformed, 0))).toBe("mpp/position-malformed");
  });

  it("tie and issuedDigest bind the position: two challenges that differ in it alone are two challenges", async () => {
    const other = mppWithPosition(beside!.challenge, { number: "1", hash: V.mpp[0].expect.hash });
    if (isRefusal(other)) throw new Error(other.code);
    expect(mppTie([beside!.challenge, other])[1].challenges).toHaveLength(2);
    expect(await mppIssuedDigest(beside!.challenge)).not.toEqual(await mppIssuedDigest(other));
  });
});

describe("the query check the account-chain reads share", () => {
  // A query names no position: an `after` a caller writes into one, well formed or not, is not read, so it never makes
  // a query unparseable (read-status rule 4).
  it("reads a query whose after is no position of the pairing as it reads one without", () => {
    for (const after of ["5", -1n, null, { number: "5" }]) {
      expect(isQuery({ act: "payment", finality: "final", after }, ["final"])).toBe(true);
    }
  });
});
