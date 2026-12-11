// The payer's executed authorization under the act's own nonce that pays the option's payee on another token package
// is the act asked about (read-status rules 7 to 10: the read compares no asset), met in the block the read reads whole
// because the payer's call on the option's asset package set the item there. It answers settled on it, presented no
// (another message than the one presented), the call on the asset package to another account named beside it.
import { describe, expect, it } from "vitest";
import { exactCasper, type CasperBlockCall, type CasperReader } from "../src/casper.js";
import type { AtrHash } from "../src/core.js";

const NETWORK = "casper:casper-test";
const ASSET = "dd".repeat(32);
const OTHER_PACKAGE = "0d".repeat(32);
const PAYER = `00${"aa".repeat(32)}`;
const PAYEE = `00${"bb".repeat(32)}`;
const ELSEWHERE = `00${"ee".repeat(32)}`;
const H: AtrHash = `0x${"5a".repeat(32)}`;
const VALID_BEFORE = 2_000_000_000n;
const HEAD = 1050n;
const SET_AT = 1010n;

const call = (transaction: string, packageHash: string, to: string, value: bigint): CasperBlockCall => ({
  transaction,
  executed: true,
  blockHeight: SET_AT,
  error: null,
  packageHash,
  entryPoint: "transfer_with_authorization",
  args: { from: PAYER, to, value, validAfter: 0n, validBefore: VALID_BEFORE, nonce: Buffer.from(H.slice(2), "hex") },
});

describe("x402/exact/casper: an act of the payer's under H on another token package", () => {
  it("is the act asked about, settled with presented no, where the block that set the item holds it", async () => {
    const onAsset = call("11".repeat(32), ASSET, ELSEWHERE, 5n);
    const onOther = call("22".repeat(32), OTHER_PACKAGE, PAYEE, 7n);
    const asked: string[] = [];
    const position = { number: 1000n, hash: "b1".repeat(32) };
    const reader: CasperReader = {
      network: NETWORK,
      async transaction(hash) {
        return [onAsset, onOther].find((c) => c.transaction === hash) ?? null;
      },
      async head() {
        return { height: HEAD, timestamp: (VALID_BEFORE - 600n) * 1000n };
      },
      async lowest() {
        return 0n;
      },
      async nonceUsed(asset, from, nonce, height) {
        asked.push(`nonce ${height}`);
        return asset === ASSET && from === PAYER && Buffer.from(nonce).toString("hex") === H.slice(2) && height >= SET_AT;
      },
      async blockHash() {
        return position.hash;
      },
      async blockCalls(height, start) {
        asked.push(`block ${height} ${start}`);
        return height === SET_AT && start === 0 ? { calls: [onAsset, onOther], next: null } : { calls: [], next: null };
      },
    };
    const presented = { from: PAYER, to: PAYEE, value: "1", validAfter: "0", validBefore: `${VALID_BEFORE}`, nonce: H };
    const ref = { network: NETWORK, asset: ASSET, from: PAYER, nonce: H, settleBy: Number(VALID_BEFORE), payee: PAYEE, presented, h: H, position } as const;
    const answer = await exactCasper.status(ref, reader, { act: "payment", finality: "finalized" });
    // The exercise happened: the read found the block that set the item and read its transactions.
    expect(asked).toContain(`block ${SET_AT} 0`);
    expect(answer).toMatchObject({ state: "settled", transaction: onOther.transaction, presented: "no" });
    expect(answer.foreign).toEqual([expect.objectContaining({ transaction: onAsset.transaction, reason: "other-account" })]);
  });
});
