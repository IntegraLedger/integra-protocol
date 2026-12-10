// spend-permissions/eip155: the SpendPermissionManager (coinbase/spend-permissions at e0004e63) emits
// SpendPermissionRevoked once, on the revocation that marks the hash revoked (`_revoke`, :672-681), never clears the
// hash's approval, and approves no hash once it is revoked (`_approve` returns at :655); `isApproved` reads the approval
// alone (:474-476). So `isApproved` read in the state after the revocation's block shows whether an approval of the
// permission landed up to it. Read through an endpoint whose `eth_getLogs` leaves the approval out, as a node behind
// the range or an index with a hole answers it. The search for H is that listing, keyed by the permission's hash, which
// also never meets an approval of another permission carrying H: it proves no absence (read-status rule 25).
// Constructed ledger (evm-chain.ts); the manager's events and calls from the pairing's vectors.
import { readFileSync } from "node:fs";
import { encodeFunctionData, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm.js";
import { spendPermissionsEip155 as pairing } from "../src/spend-permissions.js";
import { readerOf, type ChainTx } from "./evm-chain.js";
import { issuedAt } from "./evm-blocks.js";

const V = JSON.parse(readFileSync(new URL("../vectors/spend-permissions-eip155.json", import.meta.url), "utf8"));
const F = V.fixed;
const E = V.encodings;
const p = F.permission as Record<string, string>;
const permission = [p["account"], p["spender"], p["token"], BigInt(p["allowance"]!), Number(p["period"]), Number(p["start"]), Number(p["end"]), BigInt(p["salt"]!), p["extraData"]];
const revoke = encodeFunctionData({ abi: parseAbi(["function revoke((address,address,address,uint160,uint48,uint48,uint48,uint256,bytes))"]), functionName: "revoke", args: [permission] as never }) as Hex;
const revokedLog = { address: F.manager as Hex, topics: E.revokedTopics as Hex[], data: E.eventData as Hex };
const approvedLog = { address: F.manager as Hex, topics: E.approvedTopics as Hex[], data: E.eventData as Hex };
const APPROVAL = `0x${"0a".repeat(32)}` as Hex;
const REVOCATION = `0x${"0b".repeat(32)}` as Hex;
const query = { act: "agreement", finality: "finalized" } as const;

/** The manager's ledger: `isApproved` and `isRevoked` true from the block of the approval and the revocation, each read recorded. */
function ledger(txs: ChainTx[], reads: string[], omit: Hex[] = []) {
  const from = (topic: string) => txs.filter((t) => t.logs.some((l) => l.topics[0] === topic)).map((t) => t.block)[0];
  const r = readerOf({
    network: F.network,
    heads: { finalized: 1500n, safe: 1600n, latest: 1700n },
    time: (b) => 1_790_000_000n + b,
    txs,
    call: async (_to, data, block) => {
      const name = data === E.isApproved ? "isApproved" : data === E.isRevoked ? "isRevoked" : undefined;
      if (name === undefined) throw new Error("execution reverted");
      reads.push(`${name} ${block}`);
      const at = from(name === "isApproved" ? E.approvedTopics[0] : E.revokedTopics[0]);
      return `0x${(at !== undefined && block >= at ? 1n : 0n).toString(16).padStart(64, "0")}` as Hex;
    },
  });
  const logs = r.logs!;
  r.logs = async (f) => (await logs(f)).filter((e) => !omit.includes(e.transactionHash.toLowerCase() as Hex));
  return r;
}
const approval: ChainTx = { hash: APPROVAL, block: 1000n, status: 1, logs: [approvedLog], from: F.permission.spender, input: "0x" };
const revocation: ChainTx = { hash: REVOCATION, block: 1200n, status: 1, logs: [revokedLog], from: F.account, to: F.manager, input: revoke };

describe("spend-permissions/eip155: a revocation, read against the manager's approval state", () => {
  it("control, a whole listing: settled on the approval, the revocation after it named as of another kind", async () => {
    const reads: string[] = [];
    expect(await pairing.status(issuedAt(V.expectReference, 100n), ledger([approval, revocation], reads), query)).toMatchObject({ state: "settled", transaction: APPROVAL });
  });

  it("after an approval the listing leaves out took nothing: search-incomplete, never failed naming the revocation", async () => {
    const reads: string[] = [];
    const a = await pairing.status(issuedAt(V.expectReference, 100n), ledger([approval, revocation], reads, [APPROVAL]), query);
    // The exercise: the approval read in the state after the revocation's block.
    expect(reads).toContain("isApproved 1200");
    // The value reads consumed and the search has not found what consumed it (read-status rule 23).
    expect(a).toMatchObject({ state: "pending", reason: "search-incomplete" });
  });

  it("before any approval consumed the permission, but an approval of another permission carrying H is met by no read: absence-unproven", async () => {
    const reads: string[] = [];
    const a = await pairing.status(issuedAt(V.expectReference, 100n), ledger([revocation], reads), query);
    expect(reads).toContain("isApproved 1200");
    expect(a).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      // The position carries the revocation, which consumed the value, for the next call to read again by its hash.
      search: { block: 1501n, found: REVOCATION },
      foreign: [{ transaction: REVOCATION, position: 1200n, signer: F.account, reason: "other-kind" }],
    });
  });
});
