// The Sui module's validity of lcp's recipe R (the vectors' V2: H as an unused `Pure` input, 10000 split from the gas
// coin and sent to payTo, expiration `Epoch(1234)`), here with the gas paid from one owned coin the buyer names at
// version 3, against a local GraphQL stub: the newest checkpoint's epoch against the expiration's, and the node's
// object index for the coin, which Sui takes as an input only at its current version.
import { readFileSync } from "node:fs";
import { Transaction } from "@mysten/sui/transactions";
import { toBase64 } from "@mysten/sui/utils";
import type { PaymentRequirements } from "@x402/core/types";
import { afterEach, describe, expect, it } from "vitest";
import { suiModule } from "../src/modules/sui/index.js";
import { testCore } from "./own-core.js";
import { stub, type Stub } from "./support.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-sui.json", import.meta.url), "utf8"));
const O: PaymentRequirements = { ...V.fixed.O };
const H = V.fixed.H as string;
const SENDER = `0x${"5e".repeat(32)}`;
const COIN = `0x${"c1".repeat(32)}`;
const EPOCH = 1234;

async function payment() {
  const tx = new Transaction();
  tx.setSender(SENDER);
  tx.pure(Uint8Array.from(Buffer.from(H.slice(2), "hex")));
  const [coin] = tx.splitCoins(tx.gas, [tx.pure.u64(10000)]);
  tx.transferObjects([coin!], tx.pure.address(V.fixed.payTo));
  tx.setGasPrice(1000);
  tx.setGasBudget(5000000);
  tx.setGasPayment([{ objectId: COIN, version: "3", digest: V.V2.tx.digest }]);
  tx.setExpiration({ Epoch: EPOCH });
  const bytes = await tx.build();
  return { payload: { x402Version: 2 as const, accepted: O, payload: { signature: "AAAA", transaction: toBase64(bytes) } }, requirements: O };
}

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** The module over a node whose newest checkpoint is in `epoch` and whose index holds the coin now at `version`. */
async function validityAt(epoch: number, version: number): Promise<{ answer: "open" | "passed"; queries: string[] }> {
  const queries: string[] = [];
  node = await stub((_path, body) => {
    const { query, variables } = body as { query: string; variables: Record<string, unknown> };
    queries.push(/(multiGetObjects|transaction\(digest)/.exec(query)?.[1] ?? query);
    if (query.includes("multiGetObjects")) {
      const at = (variables["at"] as { address: string; version: number }[]).map((k) =>
        k.address === COIN && k.version === 3 ? { version: 3, digest: V.V2.tx.digest } : null,
      );
      const now = (variables["now"] as { address: string }[]).map((k) => (k.address === COIN ? { version } : null));
      return { data: { at, now } };
    }
    if (query.includes("transaction(digest")) {
      return { data: { transaction: null, checkpoint: { sequenceNumber: 5, epoch: { epochId: epoch, referenceGasPrice: "1000" } } } };
    }
    throw new Error(`no answer for ${query}`);
  });
  const m = suiModule({ network: "sui:testnet", graphql: node.url }, testCore());
  const answer = await m.record.validity!(await payment(), { deadline: performance.now() + 5_000 });
  return { answer, queries };
}

describe("the Sui module's validity of a signed transaction", () => {
  it("is open in the expiration's own epoch with the gas coin still at the version named, reading the checkpoint and the index", async () => {
    expect(await validityAt(EPOCH, 3)).toEqual({ answer: "open", queries: ["transaction(digest", "multiGetObjects"] });
  });

  it("is passed once the newest checkpoint's epoch is past the expiration's, reading no object", async () => {
    expect(await validityAt(EPOCH + 1, 3)).toEqual({ answer: "passed", queries: ["transaction(digest"] });
  });

  it("is passed where the index shows the gas coin moved past the version named", async () => {
    expect(await validityAt(EPOCH, 4)).toEqual({ answer: "passed", queries: ["transaction(digest", "multiGetObjects"] });
  });
});
