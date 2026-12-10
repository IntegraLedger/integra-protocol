// The split-memo read of a push names its transaction, whose signed bytes it asks the endpoint for: an endpoint that
// answers none holds none, whether it answers `null` or empty bytes, as every other Tempo read takes them. This read
// took empty bytes as bytes out of the reader's form, `unparseable`. And the stock server's refusals of a `hash`
// credential, which the profile's rule 3 cites: under a sponsored challenge, and under one naming pull alone.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FETCHED } from "../src/mpp-challenge.js";
import { tempoSplitMemoPush } from "../src/mpp-tempo.js";
import { tempoLedgerReader } from "./eip155-tempo-mpp-tempo-ledger.js";

const SPLIT = JSON.parse(readFileSync(new URL("../vectors/mpp-charge-tempo-split-memo.json", import.meta.url), "utf8"));

describe("mpp/charge/tempo/split-memo/push: the named transaction's signed bytes the endpoint does not hold", () => {
  it("empty bytes are read as none, as null is: the read holds no value, and is not unreadable", async () => {
    // The push vector's credential, read as `fetchPresented` writes it, and its reference.
    const f = SPLIT.push;
    const credential = JSON.parse(Buffer.from(f.authorization.replace(/^Payment /, ""), "base64url").toString("utf8"));
    const landed = { ...credential, [FETCHED]: { transaction: f.fetched.transaction, blockNumber: 17n, logs: [], raw: f.fetched.raw } };
    const ref = await tempoSplitMemoPush.reference(landed, f.placed);
    if ("refused" in ref) throw new Error(ref.code);
    const answering = (raw: string | null) => {
      const base = tempoLedgerReader({ network: "eip155:42431", heads: { latest: 20n, safe: 20n, finalized: 20n }, txs: [] });
      return { ...base, raw: async () => raw };
    };
    const query = { act: "payment", finality: "finalized" } as const;
    const none = await tempoSplitMemoPush.status(ref, answering(null) as never, query);
    expect(none.state).not.toBe("unreadable");
    expect(await tempoSplitMemoPush.status(ref, answering("0x") as never, query)).toEqual(none);
  });

  it("rule 3 cites both of the stock server's refusals of a hash credential", () => {
    const profile = readFileSync(new URL("../profiles/mpp-charge-tempo-split-memo.md", import.meta.url), "utf8");
    expect(profile).toContain("`src/tempo/server/Charge.ts:338-343`), as it refuses one under a challenge whose `supportedModes` names pull alone (`:328-329`)");
  });
});
