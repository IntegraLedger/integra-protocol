// A payment on x402/exact/aptos through the settler's HTTP surface, read by lcp's read through the module's reader. The
// pairing is at coverage `none`: lcp's read settles the payment only once it shows it after the agreement its option
// states. The transaction is lcp's fixture F (vectors/x402-exact-aptos.json), its raw bytes written here in BCS and held
// to the fixture's SHA-256, presented in x402's wire form with an authenticator of a key generated here; the REST
// endpoint answers the fixture's mainnet transaction (`fixed.committed`) at the sender's sequence number, and the block
// of the version the agreement settled by (`V4.agreement`, `V4.block`), with the headers aptos-core sets.
//
// @x402/aptos 2.31.0's verify reads the balance and simulates through the public endpoint of the network's name, which
// no test may call, so where the class is asked it is given a payment its own checks refuse before any node call (the
// authenticator's key is not the sender's): the payment the payer broadcast itself, whose sequence number the class would
// refuse as used. Where the class's settle is the subject, a stand-in answers as the class answers a committed
// transaction, and the module's record, lcp's reference and lcp's read are the module's own.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { ed25519 } from "@noble/curves/ed25519.js";
import type { FacilitatorAptosSigner } from "@x402/aptos";
import type { Network, PaymentPayload, PaymentRequirements, SchemeNetworkFacilitator } from "@x402/core/types";
import { afterEach, describe, expect, it } from "vitest";
import { serveSettler } from "../src/core.js";
import type { ModuleStarter } from "../src/module.js";
import { listed } from "../src/modules/index.js";
import { aptosModule, starter, type AptosConfig } from "../src/modules/aptos/index.js";
import { CREDENTIAL, serving, type Serving } from "./routes.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-aptos.json", import.meta.url), "utf8"));
const F = V.fixed.fixtureF;
const COMMITTED = V.fixed.committed as { hash: string; version: string; sender: string; sequence_number: string };
const NETWORK = V.fixed.O.network as `aptos:${number}`;
/** The agreement the payment follows, as an option states it: the version 7351060000 and its block's hash. */
const AGREED = V.V4.agreement as { position: { number: string; hash: string } };

/** BCS: a ULEB128 length, a u64, an address, a string, a byte vector. */
const uleb = (n: number): number[] => {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
};
const u64 = (v: bigint): number[] => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return [...b];
};
const address = (h: string): number[] => [...Buffer.from(h.replace(/^0x/, "").padStart(64, "0"), "hex")];
const text = (s: string): number[] => [...uleb(Buffer.byteLength(s)), ...Buffer.from(s, "utf8")];
const bytes = (b: number[]): number[] => [...uleb(b.length), ...b];

/**
 * Fixture F's RawTransaction in BCS: the sender, its sequence number, the entry function
 * `0x1::primary_fungible_store::transfer<0x1::fungible_asset::Metadata>(metadata, recipient, amount)` (payload variant 2,
 * type tag variant 7, a struct), the gas members, the expiry and the chain id.
 */
const RAW = [
  ...address(F.sender),
  ...u64(BigInt(F.sequenceNumber)),
  2,
  ...address("0x1"),
  ...text("primary_fungible_store"),
  ...text("transfer"),
  ...uleb(1),
  7,
  ...address("0x1"),
  ...text("fungible_asset"),
  ...text("Metadata"),
  ...uleb(0),
  ...uleb(3),
  ...bytes(address(F.metadata)),
  ...bytes(address(F.recipient)),
  ...bytes(u64(BigInt(F.amount))),
  ...u64(BigInt(F.maxGasAmount)),
  ...u64(BigInt(F.gasUnitPrice)),
  ...u64(BigInt(F.expiresAt)),
  F.chainId as number,
];

/**
 * x402's wire form of the transaction, unsponsored: base64 of the JSON of the SimpleTransaction's BCS (the raw
 * transaction and no fee payer) and an Ed25519 account authenticator, by a key generated here, which is not the sender's.
 */
function wire(): string {
  const key = ed25519.utils.randomSecretKey();
  const authenticator = [0, ...bytes([...ed25519.getPublicKey(key)]), ...bytes([...ed25519.sign(Uint8Array.from(RAW), key)])];
  return Buffer.from(JSON.stringify({ transaction: [...RAW, 0], senderAuthenticator: authenticator })).toString("base64");
}

/** The option, stating the agreement `AGREED` where `agreed`, and the payment that answers it. */
function paymentUnder(agreed: boolean): { payload: PaymentPayload; requirements: PaymentRequirements } {
  const requirements = { ...V.fixed.O, ...(agreed ? { extra: { legalContextAgreement: AGREED } } : {}) } as PaymentRequirements;
  // The legal context the seller's 402 carried, echoed as x402 echoes `extensions`: lcp's vector's.
  const extensions = V.boundAccepted.payment.extensions;
  return { payload: { x402Version: 2, accepted: requirements, payload: { transaction: wire() }, extensions } as PaymentPayload, requirements };
}

/** The headers aptos-core sets on every answer: the ledger's latest version, its time and the oldest version it holds. */
const HEADERS = {
  "content-type": "application/json",
  connection: "close",
  "x-aptos-ledger-version": "7351080000",
  "x-aptos-ledger-timestampusec": "1790301538000000",
  "x-aptos-ledger-oldest-version": "0",
};

/** The REST endpoint: the fixture's committed transaction, the sender's account past it, and the agreement's block. */
function answer(path: string): { status: number; json: unknown } {
  const root = "/v1";
  if (path === root) return { status: 200, json: { chain_id: 1, epoch: "1", ledger_version: "7351080000", oldest_ledger_version: "0", ledger_timestamp: "1790301538000000", node_role: "full_node" } };
  if (path === `${root}/accounts/${F.sender}/transactions?start=${F.sequenceNumber}&limit=1`) return { status: 200, json: [COMMITTED] };
  if (path === `${root}/accounts/${F.sender}`) return { status: 200, json: { sequence_number: String(BigInt(F.sequenceNumber) + 1n), authentication_key: F.sender } };
  if (path === `${root}/transactions/by_hash/${COMMITTED.hash}`) return { status: 200, json: COMMITTED };
  if (path === `${root}/blocks/by_version/${AGREED.position.number}`) {
    return { status: 200, json: { block_height: "1", block_hash: V.V4.block.hash, first_version: AGREED.position.number, last_version: V.V4.block.lastVersion, transactions: null } };
  }
  return { status: 404, json: { message: "not found", error_code: "transaction_not_found" } };
}

let node: Server | undefined;
let settler: Serving | undefined;
const asked: string[] = [];
afterEach(async () => {
  await settler?.close();
  if (node !== undefined) {
    node.closeAllConnections();
    await new Promise<void>((resolve) => node!.close(() => resolve()));
  }
  settler = node = undefined;
  asked.length = 0;
});

async function restNode(): Promise<string> {
  node = createServer((req, res) => {
    asked.push(req.url ?? "");
    const a = answer(req.url ?? "");
    res.writeHead(a.status, HEADERS);
    res.end(JSON.stringify(a.json));
  });
  await new Promise<void>((resolve) => node!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(node.address() as { port: number }).port}`;
}

/** The class's signer object: it signs nothing, and no call of it is expected. */
const signer: FacilitatorAptosSigner = {
  getAddresses: () => [],
  signAndSubmitAsFeePayer: async () => {
    throw new Error("signAndSubmitAsFeePayer was called");
  },
  submitTransaction: async () => {
    throw new Error("submitTransaction was called");
  },
  simulateTransaction: async () => {
    throw new Error("simulateTransaction was called");
  },
  waitForTransaction: async () => {
    throw new Error("waitForTransaction was called");
  },
};

/**
 * A stand-in for the class, where its settle is the subject: its checks pass, as the class's do for this payment, and
 * its settle answers the committed transaction, as the class answers once its wait for the transaction ends.
 */
const committedClass: SchemeNetworkFacilitator = {
  scheme: "exact",
  caipFamily: "aptos:*",
  getExtra: () => undefined,
  getSigners: () => [],
  verify: async () => ({ isValid: true, payer: F.sender }),
  settle: async (_payload, requirements) => ({ success: true, transaction: COMMITTED.hash, network: requirements.network, payer: F.sender }),
};

async function start(standIn?: SchemeNetworkFacilitator): Promise<Serving> {
  const url = await restNode();
  const aptos: readonly AptosConfig[] = [{ network: NETWORK, signer, sponsor: false, node: url }];
  const withStandIn: ModuleStarter<readonly AptosConfig[]> = {
    name: "aptos",
    async start(config) {
      return { registrations: config.map((c) => ({ network: c.network as Network, module: { ...aptosModule(c), facilitator: standIn! }, own: [] })) };
    },
  };
  const LIST = [listed("aptos", async () => ({ starter: standIn === undefined ? starter : withStandIn }))] as const;
  settler = await serving((port, store) =>
    serveSettler({ listen: `127.0.0.1:${port}`, store: { url: store }, settleWaitMs: 3_000, credential: CREDENTIAL, operatorLog: () => {}, aptos }, LIST),
  );
  return settler;
}

const body = (p: { payload: PaymentPayload; requirements: PaymentRequirements }) => ({ x402Version: 2, paymentPayload: p.payload, paymentRequirements: p.requirements });
const pendingAt = (transaction: string) => ({ success: false, errorReason: "settlement_pending", transaction, network: NETWORK });
const final = (transaction: string) => ({ success: false, errorReason: "invalid_transaction_state", transaction, network: NETWORK });

describe("a payment on x402/exact/aptos through the module, read by lcp's read", () => {
  it("presents fixture F's transaction as lcp's vector writes it", () => {
    expect(RAW).toHaveLength(F.rawTransactionBytes);
    expect(`0x${createHash("sha256").update(Uint8Array.from(RAW)).digest("hex")}`).toBe(F.rawTransactionSha256);
  });

  it("answers a payment the payer broadcast, which the class refuses, settlement_pending naming its transaction where its option states no agreement: never the class's refusal", async () => {
    const s = await start();
    const p = paymentUnder(false);
    // The class refuses the payment by its own checks, before any node call.
    expect(await s.verify(body(p))).toMatchObject({ isValid: false, invalidReason: "invalid_exact_aptos_payload_sender_authenticator_mismatch" });
    // lcp's read finds the transaction committed at the sequence number, and no agreement shown before it.
    expect(await s.settle(body(p))).toEqual(pendingAt(COMMITTED.hash));
    expect(asked).toContain(`/v1/accounts/${F.sender}/transactions?start=${F.sequenceNumber}&limit=1`);
    // Where the option states the agreement, the read settles it: the transaction is not this settler's, so the answer
    // names it, final.
    const agreed = paymentUnder(true);
    expect(await s.settle(body(agreed))).toEqual(final(COMMITTED.hash));
    expect(asked).toContain(`/v1/blocks/by_version/${AGREED.position.number}`);
    expect(await s.settle(body(agreed))).toEqual(final(COMMITTED.hash));
  });

  it("gives the class's success at once and makes the row final by lcp's read, after the agreement the option states: a repeat is answered from the row", async () => {
    const s = await start(committedClass);
    const p = paymentUnder(true);
    expect(await s.settle(body(p))).toEqual({ success: true, transaction: COMMITTED.hash, network: NETWORK, payer: F.sender });
    expect(await s.settle(body(p))).toEqual(final(COMMITTED.hash));
  });

  it("gives the class's success where the option states no agreement and keeps the row live: lcp's read shows the payment agreement-unshown, so a repeat is pending naming it", async () => {
    const s = await start(committedClass);
    const p = paymentUnder(false);
    expect(await s.settle(body(p))).toEqual({ success: true, transaction: COMMITTED.hash, network: NETWORK, payer: F.sender });
    expect(await s.settle(body(p))).toEqual(pendingAt(COMMITTED.hash));
  });
});
