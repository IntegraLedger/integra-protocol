// An expiring-nonce transaction (nonce key 2^256 - 1) that signs no `validBefore` never lands: from T1 Tempo's handler
// refuses it, `ExpiringNonceMissingValidBefore` (tempoxyz/tempo `tempo/v1.19.3` crates/evm/src/handler.rs:1173,
// :1184-1187). `bound` took one and `reference` named its value with no bound, which `status` then read as live until
// the hold ended. Each case is a stock client's own transaction with item 8, `validBefore`, emptied and signed again
// with the key that signed it, the published Anvil development key #0.
import { readFileSync } from "node:fs";
import { fromRlp, keccak256, toRlp, type Hex as ViemHex } from "viem";
import { sign } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { bytesOf, type Hex } from "../src/evm-abi.js";
import { decodeEnvelope, senderSigned } from "../src/internal/tempo-envelope.js";
import { sessionTempo } from "../src/mpp-session.js";
import { tempoSplitMemo } from "../src/mpp-tempo.js";
import { expiringNonceHash, tempoChannelId } from "../src/tempo.js";
import { DEV_KEY } from "./eip155-tempo-mpp-split-oracle.js";

const SPLIT = JSON.parse(readFileSync(new URL("../vectors/mpp-charge-tempo-split-memo.json", import.meta.url), "utf8"));
const SESSION = JSON.parse(readFileSync(new URL("../vectors/mpp-session-tempo.json", import.meta.url), "utf8")).stock;
const EXPIRING = (2n ** 256n - 1n).toString();
const malformed = { refused: true, code: "tempo/tx-malformed" };

const credentialOf = (authorization: string) =>
  JSON.parse(Buffer.from(authorization.replace(/^Payment /, ""), "base64url").toString("utf8")) as {
    challenge: Record<string, unknown>;
    payload: Record<string, unknown>;
    source?: string;
  };

/** The signed `0x76` transaction `wire` with no `validBefore`, signed again by development key #0. */
async function withoutValidBefore(wire: string): Promise<Hex> {
  const items = fromRlp(`0x${wire.slice(4)}` as ViemHex) as unknown[];
  expect(BigInt(items[6] as string).toString()).toBe(EXPIRING);
  expect(items[8]).not.toBe("0x");
  items[8] = "0x";
  const unsigned = bytesOf(`0x76${toRlp(items as never).slice(2)}`)!;
  const hash = keccak256(senderSigned(decodeEnvelope(unsigned) as never));
  const s = await sign({ hash, privateKey: DEV_KEY });
  items[items.length - 1] = `0x${s.r.slice(2).padStart(64, "0")}${s.s.slice(2).padStart(64, "0")}${(Number(s.yParity) + 27).toString(16)}`;
  return `0x76${toRlp(items as never).slice(2)}` as Hex;
}

describe("an expiring-nonce transaction that signs no validBefore is tempo/tx-malformed", () => {
  it("mpp/charge/tempo/split-memo: bound and reference refuse the stock pull credential so edited", async () => {
    const f = SPLIT.pullPayerPays;
    const c = credentialOf(f.authorization);
    expect(await tempoSplitMemo.bound(structuredClone(c))).toBe(f.expect.bound);
    const edited = { ...c, payload: { ...c.payload, signature: await withoutValidBefore(c.payload["signature"] as string) } };
    expect(await tempoSplitMemo.bound(structuredClone(edited))).toEqual(malformed);
    expect(await tempoSplitMemo.reference(structuredClone(edited), f.placed)).toEqual(malformed);
  });

  it("mpp/session/tempo: bound refuses the stock opening so edited, its descriptor and channel id made again for it", async () => {
    const f = SESSION.payerPays;
    const c = credentialOf(f.authorization);
    expect(await sessionTempo.bound(structuredClone(c))).toBe(f.expect.bound);
    const transaction = await withoutValidBefore(c.payload["transaction"] as string);
    const d = { ...(c.payload["descriptor"] as Record<string, Hex>) };
    d["expiringNonceHash"] = expiringNonceHash(bytesOf(transaction)!, d["payer"]!) as Hex;
    const channelId = tempoChannelId({ ...d, escrow: SESSION.fixed.escrow, chainId: 42431 } as never) as Hex;
    const edited = { ...c, payload: { ...c.payload, transaction, descriptor: d, channelId } };
    expect(await sessionTempo.bound(structuredClone(edited))).toEqual(malformed);
  });

  it("a reference naming the expiring nonce key without validBefore is unreadable, unparseable", async () => {
    const reader = { network: "eip155:42431" };
    const query = { act: "payment", finality: "finalized" } as const;
    const split = structuredClone(SPLIT.pullPayerPays.expect.reference);
    expect(split.nonce.key).toBe(EXPIRING);
    delete split.validBefore;
    expect(await tempoSplitMemo.status(split, reader as never, query as never)).toMatchObject({ state: "unreadable", reason: "unparseable" });
    const opening = structuredClone(SESSION.payerPays.expect.reference);
    expect(opening.nonce.key).toBe(EXPIRING);
    delete opening.validBefore;
    expect(await sessionTempo.status(opening, reader as never, query as never)).toMatchObject({ state: "unreadable", reason: "unparseable" });
  });
});
