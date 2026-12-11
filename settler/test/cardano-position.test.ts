// A client retry under one H on x402/exact/cardano, through the Cardano module's record as the core drives it: each
// `read` given back the search position the read before answered, and no position of the settler's own (the model is
// solana-position.test.ts). The payment presented is lcp's vector V2 (vectors/x402-exact-cardano.json), which spends
// input `1111…#0`, never lands, and whose TTL the tip has not passed. Before the claim, the client's first payment
// under the same H landed at height 950: a body spending another of the payer's inputs, paying the option's payee,
// its auxiliary data the CIP-20 message carrying H, built here by lcp's test ledger's encoder (lcp/test/cardano-world.ts),
// so that only the search of the payer's credential finds it. The ledger is constructed: the tip at 1100, a security
// parameter of 10, so the final head is 1090, and the payer's credential listing that body at 950. The settler used to
// read the final head at the claim, 1090, and start the search after it, which never meets the first payment; the
// read now starts at the position at issue the option states, 900, and settles on it.
import { readFileSync } from "node:fs";
import type { CardanoOnChain, CardanoReader } from "@integraledger/lcp/cardano";
import type { FacilitatorCardanoSigner } from "@x402/cardano";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { describe, expect, it } from "vitest";
import type { ChainRead } from "../src/module.js";
import { cardanoModule } from "../src/modules/cardano/index.js";
import { memoryState } from "./own-core.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-cardano.json", import.meta.url), "utf8"));
const H = V.fixed.H as `0x${string}`;
const O: PaymentRequirements = V.fixed.O;
const TIP = 1100n;
const K = 10n;
const FIRST_AT = 950n;
const HASH = "010a72de1932eadc6019318de078277ebb9f0ffd681d5dd8900dd636116b462b";

/** The data part of a Bech32 string, as bytes (BIP-173): the option's payee, as the first payment's output holds it. */
function bech32Bytes(s: string): Uint8Array {
  const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  const data = s.slice(s.lastIndexOf("1") + 1, -6);
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const c of data) {
    acc = (acc << 5) | CHARSET.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

interface World {
  readonly txOf: (spec: { inputs: string[]; outputs: { to: Uint8Array; coin: bigint }[]; h: `0x${string}`; ttl?: bigint }) => { id: `0x${string}`; bytes: Uint8Array };
  readonly bech: (address: Uint8Array) => string;
  readonly addressOf: (who: "payer") => Uint8Array;
  readonly credOf: (who: "payer") => string;
  readonly inputN: (n: number) => string;
}

/** The constructed ledger: the presented input unspent, held by the payer; the first payment found by the payer's listing. */
async function ledger(): Promise<{ reader: CardanoReader; first: { id: `0x${string}` } }> {
  const w = (await import(new URL("../../lcp/test/cardano-world.ts", import.meta.url).href)) as World;
  const first = w.txOf({ inputs: [w.inputN(7)], outputs: [{ to: bech32Bytes(O.payTo), coin: BigInt(O.amount) }], h: H, ttl: TIP * 20n });
  const payer = w.bech(w.addressOf("payer"));
  const reader: CardanoReader = {
    network: "cardano:preprod",
    tip: async () => ({ blockHeight: TIP, slot: TIP * 20n }),
    securityParam: async () => K,
    slotAt: async (height) => (height <= TIP ? height * 20n : null),
    transaction: async (id, withCbor) =>
      id === first.id
        ? ({ blockHeight: FIRST_AT, slot: FIRST_AT * 20n, valid: true, ...(withCbor ? { cbor: first.bytes } : {}) } satisfies CardanoOnChain)
        : { notFound: true as const, slot: TIP * 20n },
    output: async () => ({ address: payer, slot: TIP * 20n }),
    inputAddresses: async (id) => (id === first.id ? [payer] : []),
    credentialTransactions: async (credential, from, to) => {
      const listed = credential === w.credOf("payer") && from <= FIRST_AT && FIRST_AT <= to ? [{ txId: first.id, blockHeight: FIRST_AT }] : [];
      return { through: TIP, transactions: listed, more: false };
    },
  };
  return { reader, first };
}

/** V2's payment under its option stating `at` as its position at issue. */
function retryAt(at: bigint): { payload: PaymentPayload; requirements: PaymentRequirements } {
  const requirements = { ...O, extra: { ...O.extra, legalContextPosition: { number: at.toString(), hash: HASH } } } as PaymentRequirements;
  const payload = { x402Version: 2, accepted: requirements, payload: { transaction: V.V2.transactionBase64, nonce: V.fixed.nonce } } as PaymentPayload;
  return { payload, requirements };
}

/**
 * The record as the core drives it: each read given the search position the read before answered, until final, none, or
 * the same one again, the search read to the tip with nothing more to read until a later tip.
 */
async function readAt(at: bigint): Promise<{ read: ChainRead; first: string }> {
  const { reader, first } = await ledger();
  const module = cardanoModule({ network: "cardano:preprod", signer: {} as FacilitatorCardanoSigner, reader }, memoryState());
  const p = retryAt(at);
  let search: unknown;
  for (let i = 0; i < 40; i++) {
    const read = await module.record.read(p, { deadline: performance.now() + 10_000, ...(search === undefined ? {} : { search }) });
    const next = (read.answer as { search?: unknown }).search;
    const same = JSON.stringify(next, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) === JSON.stringify(search, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    if (read.outcome === "final" || next === undefined || same) return { read, first: first.id };
    search = next;
  }
  throw new Error("the read never ended");
}

describe("x402/exact/cardano: a client retry under one H whose first payment landed before the claim", () => {
  it("control: started after the final head at the claim, 1090, the search never meets the first payment, and never settles", async () => {
    const { read } = await readAt(TIP - K);
    // Read to the tip, the payer's listing holding nothing after 1090: the sale, though paid, reads unproven.
    expect(read).toMatchObject({ outcome: "live", answer: { state: "pending", reason: "absence-unproven", rangeLeft: false } });
  });

  it("from the option's position at issue, 900, the search finds the first payment at 950: settled on it, presented no", async () => {
    const { read, first } = await readAt(900n);
    expect(read).toMatchObject({ outcome: "final", answer: { state: "settled", transaction: first, presented: "no" } });
  });
});
