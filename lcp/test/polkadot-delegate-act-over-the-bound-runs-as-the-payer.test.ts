// A delegate's `proxy.proxy` act for the payer, carrying the remark of H and paying the payee, over
// `POLKADOT_BOUNDS.extrinsic` bytes: the read decoded no call over the bound, so it read who the act ran as from the call
// and took it for another signer's. The chain's own `Remarked` event names the account the remark ran as, the payer
// here, whatever the extrinsic's size, and the act is the payer's (the profile, rule 8). Its call, decoded where its
// runtime's extensions end, whatever its size, names the wrapper the delegate acted through for the payer, the
// answer's authority (rule 8, Read-only forms).
import { describe, expect, it } from "vitest";
import { POLKADOT_BOUNDS, polkadotStatus } from "../src/polkadot.js";
import { blockHash, call, DELEGATE, ev, hex, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";

describe("a delegate's act for the payer over the extrinsic bound", () => {
  it("runs as the payer by its Remarked event, and is the act: settled, its signer the delegate under proxy.proxy, presented no", async () => {
    const padding = new Uint8Array(POLKADOT_BOUNDS.extrinsic + 100);
    const inner = call.batchAll([call.transferKeepAlive(PAYEE, 10_000), call.remarkWithEvent(), call.remark(padding)]);
    const raw = signed(DELEGATE, 0, call.proxy(PAYER, inner));
    expect(raw.length).toBeGreaterThan(POLKADOT_BOUNDS.extrinsic);
    const events = [
      ev.transferred(PAYER, PAYEE, 10_000),
      ev.itemCompleted(),
      ev.remarked(PAYER),
      ev.itemCompleted(),
      ev.itemCompleted(),
      ev.batchCompleted(),
      ev.proxyExecuted(),
      ev.success(),
    ];
    const ledger: Ledger = { blocks: new Map([[100n, [{ raw, events }]]]), finalized: 100n, head: 100n, nonce: { finalized: BigInt(NONCE), head: BigInt(NONCE) } };
    const presented = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
    const asked: Asked = [];
    const answer = await polkadotStatus(refOf(presented), readerOf(ledger, asked), { act: "payment", finality: "finalized", after: 99n });
    // The search read block 100 and the record of the delegate's extrinsic, which holds the remark.
    expect(asked).toContain("raw 100");
    expect(asked).toContain("extrinsic 100 0");
    const transaction = `${blockHash(100n)}-0`;
    expect(plain(answer)).toEqual({
      state: "settled",
      transaction,
      position: "100",
      finality: "finalized",
      moved: [{ asset: "assets:1337", amount: "10000", to: hex(PAYEE), transaction, place: 0 }],
      signer: hex(DELEGATE),
      authority: "proxy.proxy",
      presented: "no",
      foreign: [],
    });
  });
});
