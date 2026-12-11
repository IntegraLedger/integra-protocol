// position-at-issue.json: the position at issue each protocol reads from the seller's own offer (read-status rule 4),
// held to the spelling of its ledger, refused with the protocol's own code where malformed, and written by each
// protocol's `withPosition`; and the x402 and MPP checks every pairing shares, which refuse an offer stating a malformed
// one and keep a well-formed one inside H.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { positionOf as ap2PositionOf, withPosition as ap2WithPosition } from "../src/ap2.js";
import { assemble, isRefusal, toBase64 } from "../src/index.js";
import type { EvmReader } from "../src/evm.js";
import {
  evmAuthorization,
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
import {
  exactEip3009,
  positionOf,
  requestCommitment,
  tie,
  withPosition,
  type PaymentRequired,
  type PaymentRequirements,
} from "../src/x402.js";
import { isQuery } from "../src/internal/read-ledger.js";
import { rowsOf } from "./rows.js";

const V = JSON.parse(readFileSync(new URL("../vectors/position-at-issue.json", import.meta.url), "utf8"));
const codeOf = (v: unknown): unknown => (isRefusal(v) ? v.code : (v ?? null));
const H = "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const LINK = "https://atr.seller.example/b3195b1f-4115-46b2-95a3-c9d61d7bfb01";

describe("position-at-issue.json", () => {
  for (const row of rowsOf([...V.x402, ...V.x402Refused], "position-at-issue.json x402 and x402Refused", { exact: 45 })) {
    it(`x402 positionOf: ${row.case}`, () => {
      expect(codeOf(positionOf(row.option))).toEqual(row.expect);
      if (row.expect !== null && typeof row.expect === "object") {
        const { legalContextPosition: _, ...rest } = row.option.extra;
        const bare = { ...row.option, extra: rest };
        expect(withPosition(bare, row.expect)).toEqual(row.option);
      }
    });
  }
  for (const row of rowsOf([...V.mpp, ...V.mppRefused], "position-at-issue.json mpp and mppRefused", { exact: 13 })) {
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
    expect(codeOf(exactEip3009.advertise(doc(malformed), H, LINK, malformed))).toBe("x402/issue-position-malformed");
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
    expect(codeOf(place([malformed], H, LINK, malformed, 0))).toBe("mpp/issue-position-malformed");
  });

  // withPosition wrote the member by JSON.stringify before it checked it, so a number JSON cannot write threw.
  it("withPosition refuses a number or a hash that is no string, and throws on none", () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;
    for (const number of [23904051n, circular, undefined]) {
      expect(codeOf(mppWithPosition(beside!.challenge, { number, hash: V.mpp[0].expect.hash } as never))).toBe("mpp/issue-position-malformed");
    }
    expect(codeOf(mppWithPosition(beside!.challenge, { number: "1", hash: 1n } as never))).toBe("mpp/issue-position-malformed");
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

describe("position-at-issue.json endToEnd: an ATR whose option states a position, through tie, reference and status", () => {
  const E = V.endToEnd;
  const base = { ...E.option, extra: { name: E.option.extra.name, version: E.option.extra.version } };
  const position = E.option.extra.legalContextPosition;

  it("the option, written by withPosition, is inside H: the ATR's binding slot holds it, position and all", async () => {
    expect(withPosition(base, position)).toEqual(E.option);
    const request = await requestCommitment({ method: "GET", target: "/v1/quote", body: new Uint8Array() });
    expect(request).toEqual(E.request);
    const atr = await assemble(E.atrId, tie([E.option], request as never), [["terms", new TextEncoder().encode(E.terms)]]);
    if (isRefusal(atr)) throw new Error(atr.code);
    expect(toBase64(atr.bytes)).toBe(E.atr);
    expect(atr.atrHash).toBe(E.h);
    const held = JSON.parse(new TextDecoder().decode(atr.bytes)).x402.accepts[0];
    expect(held.extra.legalContextPosition).toEqual(position);
  });

  it("reference takes the position from the option, and status reads from it", async () => {
    expect(await exactEip3009.bound(E.payment)).toBe(E.h);
    const ref = await exactEip3009.reference(E.payment, E.option);
    if (isRefusal(ref)) throw new Error(ref.code);
    expect(plain(ref)).toEqual(E.reference);
    await readsFrom(E, ref, (r, reader) => exactEip3009.status!(r as never, reader, { act: "payment", finality: "finalized" }));
  });
});

describe("position-at-issue.json endToEndMpp: an ATR whose challenge states a position, through tie, place, reference and status", () => {
  const E = V.endToEndMpp;
  const position = V.endToEnd.option.extra.legalContextPosition;

  it("the challenge, written by withPosition, is inside H, and the challenge placed under that H keeps it", async () => {
    const { opaque: _, ...bare } = E.challenge;
    expect(mppWithPosition(bare, position)).toEqual(E.challenge);
    const atr = await assemble(E.atrId, mppTie([E.challenge]), [["terms", new TextEncoder().encode(E.terms)]]);
    if (isRefusal(atr)) throw new Error(atr.code);
    expect(toBase64(atr.bytes)).toBe(E.atr);
    expect(atr.atrHash).toBe(E.h);
    expect(place([E.challenge], E.h, E.link, E.challenge, 0)).toEqual([E.placed]);
    expect(mppPositionOf(E.placed)).toEqual(position);
  });

  it("reference takes the position from the challenge, and status reads from it", async () => {
    expect(await evmAuthorization.bound(E.credential)).toBe(E.h);
    const ref = await evmAuthorization.reference(E.credential, E.placed);
    if (isRefusal(ref)) throw new Error(ref.code);
    expect(plain(ref)).toEqual(E.reference);
    await readsFrom(E, ref, (r, reader) => evmAuthorization.status!(r as never, reader, { act: "payment", finality: "finalized" }));
  });
});

/** A value as the vectors write it: each bigint a decimal string. */
function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)));
}

/** A sale's chain, as a row states it: its heads, and, where the payment landed, its transaction. */
interface Chain {
  readonly finalized: string;
  readonly latest: string;
  readonly transaction?: string;
  readonly block?: string;
  readonly logs?: readonly { readonly address: `0x${string}`; readonly topics: readonly `0x${string}`[]; readonly data: `0x${string}` }[];
}

/** The time of the block both sales' positions name, Base Sepolia's block 69871048, as its header states it. */
const POSITION_TIME = 1796896078n;

/** A reader of `chain` on the row's network, the block each of its log searches starts from kept in `froms`. */
function readerOf(chain: Chain, network: string, froms: bigint[]): EvmReader {
  const block = BigInt(chain.block ?? 0);
  const heads = (tag: unknown): bigint => BigInt(tag === "finalized" ? chain.finalized : chain.latest);
  const logs = chain.logs ?? [];
  const entries = logs.map((l, i) => ({ ...l, transactionHash: chain.transaction!, blockNumber: block, logIndex: i }));
  return {
    network,
    receipt: async (tx: string) => (chain.transaction !== undefined && tx === chain.transaction ? { transactionHash: tx, status: 1, blockNumber: block, logs } : null),
    blockNumber: async (tag: unknown) => heads(tag),
    transaction: async () => null,
    // The authorization's state: used where the payment landed.
    call: async () => `0x${"0".repeat(63)}${chain.transaction === undefined ? 0 : 1}`,
    logs: async (f: { fromBlock: bigint; toBlock: bigint }) => {
      froms.push(f.fromBlock);
      return entries.filter((e) => e.blockNumber >= f.fromBlock && e.blockNumber <= f.toBlock);
    },
    // Each block two seconds after the one before, from the position's own block and time, every head before the
    // authorization's validBefore.
    block: async (at: unknown) => {
      const n = typeof at === "bigint" ? at : heads(at);
      return { number: n, timestamp: POSITION_TIME + 2n * (n - BigInt(V.endToEnd.option.extra.legalContextPosition.number)) };
    },
  } as unknown as EvmReader;
}

/**
 * The reads of a sale's reference, no transaction named: on the row's chain, the payment found by a search that starts
 * at the block after the position; and on a chain whose final head is below the position, not reached. Each answer turns
 * on the position: the same reads of the reference without it answer neither.
 */
async function readsFrom(E: any, ref: object, status: (ref: object, reader: EvmReader) => Promise<unknown>): Promise<void> {
  const network = E.reference.network as string;
  const froms: bigint[] = [];
  expect(plain(await status(ref, readerOf(E.chain, network, froms)))).toMatchObject(E.expect);
  expect(froms[0]).toBe(BigInt(E.searchFrom));
  expect(plain(await status(ref, readerOf(E.behind, network, [])))).toEqual(E.expectBehind);
  const { position: _, ...unstated } = ref as { position?: unknown };
  expect(plain(await status(unstated, readerOf(E.chain, network, [])))).not.toMatchObject(E.expect);
  expect(plain(await status(unstated, readerOf(E.behind, network, [])))).not.toEqual(E.expectBehind);
}
