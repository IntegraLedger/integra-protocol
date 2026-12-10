// Runs the MPP charge vector files for Solana, XRPL and NEAR Intents through the mpp entry point. Every expected value
// is a vector file's.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransactionMessage,
  createTransactionMessage,
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  isSignerRole,
  isWritableRole,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  blockhash,
} from "@solana/kit";
import { decode as decodeXrpl } from "ripple-binary-codec";
import { canonicalJson, toLcpString, type AtrHash, type Json } from "../src/index.js";
import { ReaderError } from "../src/evm.js";
import {
  chargeNearIntents,
  chargeSolana,
  chargeSolanaUnsponsored,
  chargeXrpl,
  issuedDigest,
  network,
  pairingsOf,
  type MppChallenge,
  type MppCredential,
} from "../src/mpp.js";
import { MEMO_V3 } from "../src/svm.js";
import type { SvmLanded, SvmReader } from "../src/svm.js";
import type { XrplReader } from "../src/xrpl.js";
import { challengeStating } from "./fixtures/xrpl-position.js";
import { landed, xrplReader } from "./fixtures/xrpl-reader.js";
import { networkIdHeld } from "../src/internal/xrpl.js";
import { counting } from "./fixtures/counting-reader.js";
import { resigned } from "./fixtures/xrpl-resign.js";
import { readsOnlyFetched } from "./mpp-fixtures.js";
import { rowsOf } from "./rows.js";
import { MPP_SOURCE_TAG } from "../src/mpp-xrpl.js";
import { noBlocks } from "./svm-chain.js";
import { positionRows } from "./svm-mpp-position.js";

const load = (n: string) => JSON.parse(readFileSync(new URL(`../vectors/${n}`, import.meta.url), "utf8"));
const SO = load("mpp-charge-solana.json");
const XS = load("x402-exact-solana.json");
const XR = load("mpp-charge-xrpl.json");
const NE = load("mpp-charge-nearintents.json");
const refused = (code: string) => ({ refused: true, code });
const b64u = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const fromHex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));

function withRequest(c: MppChallenge, request: unknown): MppChallenge {
  return { ...c, request: b64u(canonicalJson(request) as string) };
}
function placedOf(V: { place: { expect: MppChallenge & { id: string } } }): MppChallenge & { id: string } {
  return V.place.expect;
}
const credential = (challenge: MppChallenge & { id: string }, payload: MppCredential["payload"]): MppCredential => ({
  challenge,
  payload,
});
const roundTrip = (v: unknown) => JSON.parse(JSON.stringify(v));

describe("mpp-charge-solana.json", () => {
  const V = SO;
  const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  /** V2's wire message decompiled (solders' compilation), with `data` in place of its first instructions' data, compiled by
   * @solana/kit: the message build writes, in @solana/kit's order. */
  const kitMessage = (data: readonly string[] = []) => {
    const wire = Buffer.from(V.V2.wireBase64 as string, "base64");
    const m = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(wire.subarray(1 + 64 * wire[0]!)));
    type Ix = (typeof m.instructions)[number];
    const instructions = (m.instructions as readonly Ix[]).map((ix, i) => (i < data.length ? { ...ix, data: fromHex(data[i]!) } : ix));
    return sha256(Uint8Array.from(getCompiledTransactionMessageEncoder().encode(compileTransactionMessage({ ...m, instructions } as typeof m))));
  };
  const H: AtrHash = V.fixed.H;
  const placed = placedOf(V);

  it("pairingsOf, and advertise places id, opaque and externalId", () => {
    expect(pairingsOf(V.challenge)).toEqual(["mpp/charge/solana"]);
    expect(chargeSolana.advertise([V.challenge], H, V.fixed.link, V.challenge, 0)).toEqual([V.place.expect]);
    const occupied = withRequest(V.challenge, V.occupied.request);
    expect(chargeSolana.advertise([occupied], H, V.fixed.link, occupied, 0)).toEqual(refused(V.occupied.expect));
    const r = chargeSolana.read([placed]);
    if ("refused" in r) throw new Error(r.code);
    expect(r.h).toBe(H);
  });

  it("unsponsored: feePayer true names mpp/charge/solana, any other challenge mpp/charge/solana/unsponsored", async () => {
    const U = V.unsponsored;
    const presented = U.credential.split("/").slice(1).reduce((v: unknown, k: string) => (v as Record<string, unknown>)[k], V as unknown) as MppCredential;
    for (const row of rowsOf(U.readings, "mpp-charge-solana.json unsponsored.readings", { exact: 4 })) {
      expect(pairingsOf(row.challenge), row.case).toEqual(row.expect);
    }
    expect(chargeSolanaUnsponsored.advertise([U.challenge], H, V.fixed.link, U.challenge, 0)).toEqual([U.placed]);
    expect(await chargeSolanaUnsponsored.bound(presented)).toBe(U.expectBound);
    expect(await chargeSolana.bound(presented)).toEqual(refused("mpp/not-this-pairing"));
    const ref = await chargeSolanaUnsponsored.reference(presented, U.placed);
    if ("refused" in ref) throw new Error(ref.code);
    expect([ref.feePayer, ref.payee]).toEqual([U.expectReferenceFeePayer, U.expectReferencePayee]);
    expect(await chargeSolanaUnsponsored.broadcaster(presented)).toBe("payee");
    expect(await chargeSolanaUnsponsored.broadcaster({ ...presented, payload: { type: "signature", signature: "5".repeat(88) } })).toBe("payer");
    const u = await chargeSolanaUnsponsored.build({ challenge: U.placed, payer: V.fixed.payer }, H);
    if ("refused" in u) throw new Error(u.code);
    expect(getCompiledTransactionMessageDecoder().decode(u.request.message).staticAccounts[0]).toBe(V.fixed.payer);
  });

  it("unplaced gives the challenge as issued: its request without externalId", async () => {
    const issued = chargeSolana.unplaced(placed) as MppChallenge;
    expect(issued).toEqual({ ...placed, request: V.challenge.request });
    expect(await issuedDigest(issued)).toBe(await issuedDigest(V.challenge));
  });

  it("V2: bound and reference of the vector's wire", async () => {
    const cr = credential(placed, { type: "transaction", transaction: V.V2.wireBase64 });
    expect(await chargeSolana.bound(cr)).toBe(V.V2.expectBound);
    const ref = await chargeSolana.reference(cr, placed);
    expect(ref).toEqual(V.V2.expectReference);
    expect(roundTrip(ref)).toEqual(ref);
  });

  it("positionAtIssue: reference gives the position at issue the challenge states, read from the challenge as issued, and refuses an echoed challenge that differs from it in it", async () => {
    await positionRows(V.positionAtIssue, "mpp/charge/solana", chargeSolana.reference, credential(placed, { type: "transaction", transaction: V.V2.wireBase64 }), placed, 4);
  });

  it("defaultComputeBudget: build without a compute unit limit or price writes the default prefix, the message byte for byte as @solana/kit compiles it", async () => {
    const u = await chargeSolana.build({ challenge: placed, payer: V.fixed.payer }, H);
    if ("refused" in u) throw new Error(u.code);
    const m = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(u.request.message));
    type Ix = { programAddress: string; accounts?: readonly unknown[]; data?: Uint8Array };
    const got = (m.instructions as readonly Ix[]).slice(0, 2).map((ix) => ({
      program: ix.programAddress,
      accounts: ix.accounts ?? [],
      data: hex(ix.data ?? new Uint8Array()),
    }));
    expect(got).toEqual(V.defaultComputeBudget.instructions);
    const prefix = (V.defaultComputeBudget.instructions as { data: string }[]).map((ix) => ix.data);
    expect(kitMessage(prefix)).toBe(V.defaultComputeBudget.buildMessageSha256);
    expect(sha256(u.request.message)).toBe(V.defaultComputeBudget.buildMessageSha256);
  });

  it("build gives V1's message, byte for byte as @solana/kit compiles it; the payer's signature completes a credential that is bound", async () => {
    const u = await chargeSolana.build(
      {
        challenge: placed,
        payer: V.fixed.payer,
        computeUnitLimit: V.build.computeUnitLimit,
        computeUnitPrice: BigInt(V.build.computeUnitPrice),
      },
      H,
    );
    if ("refused" in u) throw new Error(u.code);
    const m = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(u.request.message));
    type Ix = { programAddress: string; accounts?: readonly { address: string; role: number }[]; data?: Uint8Array };
    const got = (m.instructions as readonly Ix[]).map((ix) => ({
      program: ix.programAddress,
      accounts: (ix.accounts ?? []).map((a) => ({
        address: a.address,
        signer: isSignerRole(a.role as Parameters<typeof isSignerRole>[0]),
        writable: isWritableRole(a.role as Parameters<typeof isWritableRole>[0]),
      })),
      data: hex(ix.data ?? new Uint8Array()),
    }));
    expect(m.feePayer.address).toBe(XS.V1.feePayer);
    expect(got).toEqual(XS.V1.instructions);
    expect(kitMessage()).toBe(V.build.buildMessageSha256);
    expect(sha256(u.request.message)).toBe(V.build.buildMessageSha256);
    const sig = ed25519.sign(u.request.message, fromHex(XS.fixed.payerSeed));
    const cr = u.complete(sig);
    if ("refused" in cr) throw new Error(cr.code);
    expect(await chargeSolana.bound(cr)).toBe(H);
    // The wire complete writes is held byte for byte to buildWireSha256, the Solana transaction format written by hand
    // in Python. The message and payer are x402-exact-solana.json V1's, whose test writes the same wire again from
    // @solana/kit's message, so the two values are one.
    expect(V.build.buildWireSha256).toBe(XS.V1.buildWireSha256);
    expect(sha256(Uint8Array.from(Buffer.from(cr.payload["transaction"] as string, "base64")))).toBe(V.build.buildWireSha256);
  });

  // sol's request names currency "sol": build writes a System Program transfer of the amount in lamports where a token
  // request has its TransferChecked. sol.expectMessageBase64 is the message written by hand from the Solana message
  // format, with no Solana library (sol's case), and build's message is held to it byte for byte.
  it("sol: build on a native SOL request gives the System transfer message written by hand from the message format, byte for byte", async () => {
    const challenge = withRequest(V.challenge, V.sol.request);
    const solPlaced = chargeSolana.advertise([challenge], H, V.fixed.link, challenge, 0);
    if (!Array.isArray(solPlaced)) throw new Error(solPlaced.code);
    const u = await chargeSolana.build(
      {
        challenge: solPlaced[0] as MppChallenge & { id: string },
        payer: V.fixed.payer,
        computeUnitLimit: V.build.computeUnitLimit,
        computeUnitPrice: BigInt(V.build.computeUnitPrice),
      },
      H,
    );
    if ("refused" in u) throw new Error(u.code);
    expect(Buffer.from(u.request.message).toString("base64")).toBe(V.sol.expectMessageBase64);
  });

  it("refusals", async () => {
    for (const row of rowsOf(V.refusals, "mpp-charge-solana.json refusals")) {
      const challenge = row.externalId === undefined ? placed : withRequest(placed, { ...V.fixed.request, externalId: row.externalId });
      const payload = row.payload ?? { type: "transaction", transaction: row.wireBase64 };
      expect(await chargeSolana.bound(credential(challenge as never, payload)), row.case).toEqual(refused(row.expect));
    }
  });

  it("a durable message whose sysvar comes from a lookup table is bound, and reference records its nonce", async () => {
    const row = XS.durableNonce.lookupTable.rows.find((r: { expectReference?: unknown }) => r.expectReference !== undefined);
    const cr = credential(placed, { type: "transaction", transaction: row.wireBase64 });
    expect(await chargeSolana.bound(cr)).toBe(row.expectBound);
    expect(await chargeSolana.reference(cr, placed)).toEqual(row.expectReference);
  });

  it("a split memo that is not an LCP string is not read", async () => {
    const wire = await twoMemoWire(V.fixed.L, V.split.splitMemo);
    expect(await chargeSolana.bound(credential(placed, { type: "transaction", transaction: wire }))).toBe(V.split.expectBound);
  });

  it("plant: two LCP memos are refused, never read as H", async () => {
    expect(await chargeSolana.bound(credential(placed, { type: "transaction", transaction: V.plant.wireBase64 }))).toEqual(
      refused(V.plant.expect),
    );
  });

  // The published profile's clause 6 states what a record of this pairing proves: the one memo bound is the LCP-form
  // one among the transaction's Memo instructions (clause 3), so the record says so, and what it paid.
  it("the record's proves is the profile's clause 6: one LCP-form Memo instruction", () => {
    const profile = readFileSync(new URL("../profiles/mpp-charge-solana.md", import.meta.url), "utf8");
    const clause = /^6\. What a record of this pairing proves: (.+)$/m.exec(profile)?.[1];
    if (clause === undefined) throw new Error("the profile has no clause 6");
    expect(chargeSolana.data.proves).toBe(clause[0]!.toUpperCase() + clause.slice(1));
    expect(chargeSolana.data.proves).toContain("whose one LCP-form Memo instruction is the hash's LCP string");
  });

  it("push: fetchPresented reads the landed wire, then bound and reference; recover", async () => {
    const landed: SvmLanded = {
      wire: Uint8Array.from(Buffer.from(V.push.landedWireBase64, "base64")),
      err: null,
      loaded: { writable: [], readonly: [] },
      inner: [],
    };
    const reader: SvmReader = {
      network: V.push.network,
      transaction: async (sig) => (sig === V.push.txid ? landed : { notFound: true as const }),
      signatures: async () => [],
      block: noBlocks,
      slot: async () => 0n,
      firstAvailableBlock: async () => 0n,
      account: async () => {
        throw new Error("this reference names no nonce account");
      },
    };
    const cr = credential(placed, { type: "signature", signature: V.push.txid });
    const fetched = await chargeSolana.fetchPresented(cr, reader);
    if ("refused" in fetched) throw new Error(fetched.code);
    expect(await chargeSolana.bound(fetched)).toBe(V.push.expectBound);
    const ref = await chargeSolana.reference(fetched, placed);
    if ("refused" in ref) throw new Error(ref.code);
    expect(ref.transaction).toBe(V.push.expectReferenceTransaction);
    const failing: SvmReader = { ...reader, transaction: async () => { throw new ReaderError("transport"); } };
    expect(await chargeSolana.fetchPresented(cr, failing)).toEqual(refused("svm/unreadable"));
    // SvmReader.transaction answers a landed transaction, or notFound; a bare null is neither.
    const answering = (a: unknown): SvmReader => ({ ...reader, transaction: async () => a as never });
    const named = { network: V.push.network, tx: V.push.txid, option: placed };
    expect(await chargeSolana.fetchPresented(cr, answering({ notFound: true }))).toEqual(refused("svm/not-found"));
    expect(await chargeSolana.recover(named, answering({ notFound: true }))).toEqual(refused("svm/not-found"));
    expect(await chargeSolana.fetchPresented(cr, answering(null))).toEqual(refused("svm/unreadable"));
    expect(await chargeSolana.recover(named, answering(null))).toEqual(refused("svm/unreadable"));
    // A wire one byte short of the landed one does not decode: a transaction the chain executed is a well-formed one
    // within Solana's 1232-byte packet (PACKET_DATA_SIZE), so a landed wire that does not decode is the reader's.
    const short = { ...landed, wire: landed.wire.subarray(0, landed.wire.length - 1) };
    expect(await chargeSolana.recover(named, answering(short))).toEqual(refused("svm/unreadable"));
    expect(await chargeSolana.recover(named, reader)).toBe(V.recover.expect);
    // recover reads the carrier at `finalized`: a transaction found at `confirmed` alone is a read to repeat.
    const confirmedOnly: SvmReader = {
      ...reader,
      transaction: async (sig, commitment) => (sig === V.push.txid && commitment === "confirmed" ? landed : { notFound: true as const }),
    };
    expect(await chargeSolana.recover(named, confirmedOnly)).toEqual(refused("svm/not-final"));
  });

  // The landed wire is read only from the member FETCHED keys, which fetchPresented writes and no wire form carries: a
  // signature credential the buyer sends with a payload transaction, the wire that binds H under FETCHED, is
  // svm/read-first, as it is without one (refusals[6]), and one held with both is read by its FETCHED member alone.
  it("push: the landed wire is read only from fetchPresented's FETCHED member, never from a payload transaction", async () => {
    const landed: SvmLanded = {
      wire: Uint8Array.from(Buffer.from(V.push.landedWireBase64, "base64")),
      err: null,
      loaded: { writable: [], readonly: [] },
      inner: [],
    };
    const reader = {
      network: V.push.network,
      transaction: async (sig: string) => (sig === V.push.txid ? landed : { notFound: true as const }),
    } as unknown as SvmReader;
    const sent = credential(placed, { type: "signature", signature: V.push.txid });
    const fetched = await chargeSolana.fetchPresented(sent, reader);
    const carrying = (c: unknown, read: unknown) =>
      ({ ...(c as MppCredential), payload: { ...(c as MppCredential).payload, transaction: (read as { transaction: string }).transaction } });
    const forged = { transaction: V.push.landedWireBase64 };
    const reads = { bound: chargeSolana.bound, reference: (c: unknown) => chargeSolana.reference(c, placed) };
    await readsOnlyFetched(reads, sent, fetched, V.push.expectBound, forged, { transaction: V.plant.wireBase64 }, carrying, "svm/read-first");
    const row = V.refusals[6];
    expect(row.payload).toEqual({ ...sent.payload, transaction: V.push.landedWireBase64 });
  });

  it("push: fetchPresented and recover refuse a landed transaction that carries an error at finalized", async () => {
    const row = V.agreedRefusals.rows.find((r: { expect: string }) => r.expect === "svm/err");
    const landed: SvmLanded = {
      wire: Uint8Array.from(Buffer.from(V.push.landedWireBase64, "base64")),
      err: row.err,
      loaded: { writable: [], readonly: [] },
      inner: [],
    };
    const reader: SvmReader = {
      network: V.push.network,
      transaction: async (sig) => (sig === V.push.txid ? landed : { notFound: true as const }),
      signatures: async () => [],
      block: noBlocks,
      slot: async () => 0n,
      firstAvailableBlock: async () => 0n,
      account: async () => {
        throw new Error("a push credential's read makes no account read");
      },
    };
    const cr = credential(placed, { type: "signature", signature: V.push.txid });
    expect(await chargeSolana.fetchPresented(cr, reader)).toEqual(refused(row.expect));
    expect(await chargeSolana.recover({ network: V.push.network, tx: V.push.txid, option: placed }, reader)).toEqual(refused(row.expect));
  });
});

/** A v0 transfer message signed by the vector's payer seed, with two Memo instructions: `first`, then `second`. */
async function twoMemoWire(first: string, second: string): Promise<string> {
  const f = XS.fixed;
  const i = XS.V1.instructions as { program: string; accounts: { address: string; signer: boolean; writable: boolean }[]; data: string }[];
  const role = (a: { signer: boolean; writable: boolean }) =>
    a.signer ? (a.writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : a.writable ? AccountRole.WRITABLE : AccountRole.READONLY;
  const ixs = i.slice(0, 3).map((x) => ({
    programAddress: address(x.program),
    accounts: x.accounts.map((a) => ({ address: address(a.address), role: role(a) })),
    data: fromHex(x.data),
  }));
  const memo = (s: string) => ({ programAddress: address(MEMO_V3), data: new TextEncoder().encode(s) });
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(f.feePayer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash(f.blockhash), lastValidBlockHeight: 0n }, m),
    (m) => appendTransactionMessageInstructions([...ixs, memo(first), memo(second)], m),
  );
  const bytes = new Uint8Array(getCompiledTransactionMessageEncoder().encode(compileTransactionMessage(message)));
  const required = bytes[1]!;
  const wire = new Uint8Array(1 + 64 * required + bytes.length);
  wire[0] = required;
  wire.set(ed25519.sign(bytes, fromHex(f.payerSeed)), 1 + 64);
  wire.set(bytes, 1 + 64 * required);
  return Buffer.from(wire).toString("base64");
}

describe("mpp-charge-xrpl.json", () => {
  const V = XR;
  const H: AtrHash = V.fixed.H;
  const placed = placedOf(V);

  it("pairingsOf, and advertise places id, opaque and methodDetails.invoiceId", () => {
    expect(pairingsOf(V.challenge)).toEqual(["mpp/charge/xrpl"]);
    expect(chargeXrpl.advertise([V.challenge], H, V.fixed.link, V.challenge, 0)).toEqual([V.place.expect]);
    const occupied = withRequest(V.challenge, V.occupied.request);
    expect(chargeXrpl.advertise([occupied], H, V.fixed.link, occupied, 0)).toEqual(refused(V.occupied.expect));
    const noNetwork = withRequest(V.challenge, { ...V.fixed.request, methodDetails: {} });
    expect(pairingsOf(noNetwork)).toEqual(refused(V.refusals[2].expect));
  });

  it("unplaced gives the challenge as issued: its request without methodDetails.invoiceId", async () => {
    const issued = chargeXrpl.unplaced(placed) as MppChallenge;
    expect(issued).toEqual({ ...placed, request: V.challenge.request });
    expect(await issuedDigest(issued)).toBe(await issuedDigest(V.challenge));
  });

  it("reference refuses a credential, by blob or by hash, whose echoed challenge is not the challenge it is given", async () => {
    const other = { ...placed, realm: "other.seller.example" };
    for (const payload of [{ type: "transaction", blob: V.V3.blob }, V.refusals[0].payload]) {
      expect(await chargeXrpl.reference(credential(placed, payload), other)).toEqual(refused("mpp/challenge-not-option"));
    }
  });

  // read: the charge's read through its status, from the reference of each row's credential under the placed challenge.
  // The reader answers the payer's account alone; tx answers V3's blob only where the row's lookup finds it.
  it("read: a hash credential found by its lookup, and a lapse with the search read whole", async () => {
    type Row = { case: string; payload: MppCredential["payload"]; lookup: boolean; landed: string[]; ledger?: number; accountSequence: number; expect: unknown };
    const payer = V.V3.expectReference.signed.account as string;
    // The placed challenge stating the read's issue ledger, 900, as its position at issue (`read.position`).
    const stated = challengeStating(placed, V.read.position);
    for (const row of rowsOf<Row>(V.read.rows, "mpp-charge-xrpl.json read.rows", { exact: 2 })) {
      const ref = await chargeXrpl.reference(credential(stated, row.payload), stated);
      if ("refused" in ref) throw new Error(ref.code);
      const validated = row.ledger ?? 1000;
      const at = (l: string | number) => (typeof l === "number" ? l : l === "validated" ? validated : validated + 1);
      const found = landed(V.V3.blob, { delivered: "1000000" });
      const r = xrplReader({
        server: async () => ({ validated, completeLedgers: `1-${validated}` }),
        tx: async (h) => (row.lookup && h === found.hash ? found : { notFound: true, searchedAll: true }),
        accountTx: async (a, range) => ({
          transactions: a === payer ? row.landed.map((b) => landed(b, { delivered: "1000000" })) : [],
          min: range.min,
          max: range.max,
        }),
        // The payer's account before the search's start, ledger 899, and at the row's ledgers.
        accountInfo: async (a, l) =>
          a !== payer
            ? { notFound: true, ledgerIndex: at(l) }
            : { sequence: l === 899 ? 7 : row.accountSequence, tickets: 0, ledgerIndex: at(l) },
      });
      expect(await chargeXrpl.status(ref, r, { act: "payment", finality: "validated" }), row.case).toStrictEqual(row.expect);
    }
  });

  // position: the position at issue the placed challenge states in its opaque, which reference reads from the challenge
  // given, after it holds the echoed challenge to it: a member the payer changed is another challenge.
  it("position: reference gives the position the challenge states, and refuses an echoed challenge that states another", async () => {
    const stated = { ...placed, opaque: V.position.opaque };
    expect(await chargeXrpl.reference(credential(stated, { type: "transaction", blob: V.V3.blob }), stated)).toEqual(V.position.expectReference);
    type Row = { case: string; echoed: string; option?: string; expect: string };
    for (const row of rowsOf<Row>(V.position.refused, "mpp-charge-xrpl.json position.refused", { exact: 4 })) {
      const echoed = credential({ ...placed, opaque: row.echoed }, { type: "transaction", blob: V.V3.blob });
      expect(await chargeXrpl.reference(echoed, { ...placed, opaque: row.option ?? V.position.opaque }), row.case).toEqual(refused(row.expect));
    }
  });

  it("V3: bound and reference of the vector's MPP blob; V4: the x402 blob is refused", async () => {
    const cr = credential(placed, { type: "transaction", blob: V.V3.blob });
    expect(await chargeXrpl.bound(cr)).toBe(V.V3.expectBound);
    const ref = await chargeXrpl.reference(cr, placed);
    expect(ref).toEqual(V.V3.expectReference);
    expect(roundTrip(ref)).toEqual(ref);
    expect(await chargeXrpl.bound(credential(placed, { type: "transaction", blob: V.V4.blob }))).toEqual(refused(V.V4.expect));
  });

  it("build gives V3's decoded fields other than the signature, with the stock default SourceTag, and complete names the payer", async () => {
    const u = await chargeXrpl.build(
      { challenge: placed, account: V.fixed.account, fee: V.build.fee, sequence: V.build.sequence, lastLedgerSequence: V.build.lastLedgerSequence },
      H,
    );
    if ("refused" in u) throw new Error(u.code);
    const decoded = decodeXrpl(V.V3.blob) as Record<string, unknown>;
    delete decoded["SigningPubKey"];
    delete decoded["TxnSignature"];
    expect(u.request.txJson).toEqual({ ...decoded, SourceTag: V.build.defaultSourceTag });
    expect(V.build.defaultSourceTag).toBe(MPP_SOURCE_TAG);
    const cr = await u.complete(V.V3.blob);
    if ("refused" in cr) throw new Error(cr.code);
    expect(cr).toEqual({ challenge: placed, payload: { type: "transaction", blob: V.V3.blob }, source: V.completeBlob.source });
    expect(await chargeXrpl.bound(cr)).toBe(H);
    const rippledMemos = [{ Memo: { MemoData: "6C6370" } }];
    const memos = withRequest(placed, { ...V.fixed.request, methodDetails: { network: "testnet", invoiceId: V.fixed.invoiceId, memos: rippledMemos } });
    expect(await chargeXrpl.build({ challenge: memos as never, account: V.fixed.account, fee: "12", sequence: 7, lastLedgerSequence: 1000 }, H)).toEqual(
      refused(V.refusals[1].expect),
    );
  });

  // An issued currency's Amount and SendMax are its {currency, issuer, value} amount, and the request's tags ride as
  // DestinationTag and SourceTag; an MPT's Amount is its {mpt_issuance_id, value} amount, with no SendMax. Each
  // expectTxJson is written by hand from xrpl.org's Payment fields (the rows' cases), and build's txJson is held to it.
  it("build.issued, build.mpt and build.issuedJson: each currency string form, the tags and the memos, as the stock client writes them", async () => {
    for (const row of [V.build.issued, V.build.mpt, V.build.issuedJson]) {
      const challenge = withRequest(V.challenge, row.request);
      const rowPlaced = chargeXrpl.advertise([challenge], H, V.fixed.link, challenge, 0);
      if (!Array.isArray(rowPlaced)) throw new Error(rowPlaced.code);
      const u = await chargeXrpl.build(
        {
          challenge: rowPlaced[0] as MppChallenge & { id: string },
          account: V.fixed.account,
          fee: V.build.fee,
          sequence: V.build.sequence,
          lastLedgerSequence: V.build.lastLedgerSequence,
        },
        H,
      );
      if ("refused" in u) throw new Error(u.code);
      expect(u.request.txJson).toStrictEqual(row.expectTxJson);
    }
  });

  it("build.refused: a currency or memos the stock schema does not take is refused by pairingsOf and build", async () => {
    for (const change of rowsOf<Record<string, unknown>>(V.build.refused.rows, "mpp-charge-xrpl.json build.refused", { exact: 4 })) {
      const { memos, ...top } = change as { memos?: unknown };
      const request = { ...V.fixed.request, ...top, methodDetails: { ...V.fixed.request.methodDetails, ...(memos === undefined ? {} : { memos }) } };
      const challenge = withRequest(V.challenge, request);
      expect(pairingsOf(challenge), JSON.stringify(change)).toEqual(refused(V.build.refused.expect));
      const rowPlaced = withRequest(placed, { ...request, methodDetails: { ...request.methodDetails, invoiceId: V.fixed.invoiceId } });
      const u = await chargeXrpl.build({ challenge: rowPlaced as never, account: V.fixed.account, fee: "12", sequence: 7, lastLedgerSequence: 1000 }, H);
      expect(u, JSON.stringify(change)).toEqual(refused(V.build.refused.expect));
    }
  });

  it("push: fetchPresented reads the blob by hash; read-first before it", async () => {
    expect(await chargeXrpl.bound(credential(placed, V.refusals[0].payload))).toEqual(refused(V.refusals[0].expect));
    const reader: XrplReader = xrplReader({
      tx: async (h) => (h === V.V3.expectReference.transaction ? landed(V.V3.blob) : { notFound: true, searchedAll: true }),
    });
    const fetched = await chargeXrpl.fetchPresented(credential(placed, V.refusals[0].payload), reader);
    if ("refused" in fetched) throw new Error(fetched.code);
    expect(await chargeXrpl.bound(fetched)).toBe(H);
  });

  // The blob read by hash is read only from the member FETCHED keys, which fetchPresented writes and no wire form
  // carries: a hash credential the buyer sends with a payload blob, the one that binds H under FETCHED, is
  // xrpl/read-first to bound, as it is without one (refusals[3]), and one held with both is read by its FETCHED member
  // alone. reference reads no blob of a hash credential: the transaction its hash names is what was presented, and the
  // read finds the instrument from it, so reference gives the hash credential's keys however the blob is held.
  it("push: the blob is read only from fetchPresented's FETCHED member, never from a hash credential's blob", async () => {
    const reader: XrplReader = xrplReader({
      tx: async (h) => (h === V.V3.expectReference.transaction ? landed(V.V3.blob) : { notFound: true, searchedAll: true }),
    });
    const sent = credential(placed, V.refusals[0].payload);
    const fetched = await chargeXrpl.fetchPresented(sent, reader);
    const carrying = (c: unknown, read: unknown) =>
      ({ ...(c as MppCredential), payload: { ...(c as MppCredential).payload, blob: (read as { blob: string }).blob } });
    await readsOnlyFetched({ bound: chargeXrpl.bound }, sent, fetched, H, { blob: V.V3.blob }, { blob: V.plant.blob }, carrying, "xrpl/read-first");
    const row = V.refusals[3];
    expect(row.payload).toEqual({ ...V.refusals[0].payload, blob: V.V3.blob });
    expect(await chargeXrpl.bound(credential(placed, row.payload))).toEqual(refused(row.expect));
    const { signed: _signed, ...byHash } = V.V3.expectReference;
    for (const c of [sent, fetched, credential(placed, row.payload)]) expect(await chargeXrpl.reference(c, placed)).toEqual(byHash);
  });

  it("push: fetchPresented refuses a transaction not yet validated, and a validated result other than tesSUCCESS", async () => {
    const row = (code: string) => V.agreedRefusals.rows.find((r: { expect: string }) => r.expect === code);
    const readerOf = (over: { validated: boolean; result: string }): XrplReader =>
      xrplReader({ tx: async () => landed(V.V3.blob, over) });
    const push = credential(placed, V.refusals[0].payload);
    const pending = row("xrpl/not-validated");
    expect(await chargeXrpl.fetchPresented(push, readerOf({ validated: false, result: "tesSUCCESS" }))).toEqual(
      refused(pending.expect),
    );
    const failed = row("xrpl/not-success");
    expect(await chargeXrpl.fetchPresented(push, readerOf({ validated: true, result: failed.result }))).toEqual(
      refused(failed.expect),
    );
    const missing: XrplReader = { ...readerOf({ validated: true, result: "tesSUCCESS" }), tx: async () => ({ notFound: true, searchedAll: false }) };
    expect(await chargeXrpl.fetchPresented(push, missing)).toEqual(refused("xrpl/not-found"));
  });

  // recover gives the validated tesSUCCESS Payment's InvoiceID, which MPP's charge sets to H itself. A transaction's
  // identifying hash is 64 hex digits (xrpl.org, Basic Data Types, "Hashes"), hex digits name the same bytes in
  // either case, and decodeBlob writes the hash in upper case. This reader holds V3's Payment under that upper-case
  // hash only, so recover settles on the transaction status settles on.
  it("recover looks the Payment up in upper case, as status does, and reads nothing for a malformed transaction", async () => {
    const ref = V.V3.expectReference;
    const holding: XrplReader = xrplReader({
      tx: async (h) => (h === ref.transaction ? landed(V.V3.blob) : { notFound: true, searchedAll: true }),
    });
    for (const transaction of [ref.transaction, ref.transaction.toLowerCase()]) {
      expect(await chargeXrpl.recover({ network: ref.network, tx: transaction, option: placed }, holding)).toBe(V.V3.expectBound);
    }
    for (const transaction of [undefined, 7, `0x${ref.transaction}`, ref.transaction.slice(2)]) {
      const { reader, calls } = counting(holding);
      const malformed = { network: ref.network, tx: transaction, option: placed } as { network: "xrpl:1"; tx: string; option: MppChallenge };
      expect([transaction, await chargeXrpl.recover(malformed, reader)]).toEqual([transaction, refused("xrpl/wrong-reader")]);
      expect(calls).toEqual([]);
    }
  });

  it("multisigned: bound gives H, and reference names one signed body for both quorums' copies of one payment", async () => {
    const bodies = new Set<string>();
    for (const row of rowsOf(V.multisigned.rows, "mpp-charge-xrpl.json multisigned.rows")) {
      const cr = credential(placed, { type: "transaction", blob: row.blob });
      expect(row.expect, row.case).toBe("admitted");
      expect(await chargeXrpl.bound(cr), row.case).toBe(H);
      const ref = await chargeXrpl.reference(cr, placed);
      if ("refused" in ref) throw new Error(ref.code);
      bodies.add(ref.signed!.body);
      expect((decodeXrpl(row.blob) as { InvoiceID: string }).InvoiceID, row.case).toBe(V.fixed.invoiceId);
    }
    expect(bodies.size).toBe(1);
  });

  it("plant: a memo carrying L without InvoiceID is refused, never H", async () => {
    expect(await chargeXrpl.bound(credential(placed, { type: "transaction", blob: V.plant.blob }))).toEqual(refused(V.plant.expect));
  });

  // rippled 3.4.1's preflight0 (src/libxrpl/tx/Transactor.cpp L73-93): a network whose id is at most 1024 takes a
  // transaction without NetworkID only; one above 1024 takes one whose NetworkID is its own id only. Each network
  // MPP's XRPL methods name is at most 1024, so the pairings reach the first branch; the second is read here.
  it("networkIdHeld reads NetworkID as rippled does, on both sides of 1024", () => {
    const tx = decodeXrpl(V.V3.blob) as { TransactionType: string; Account: string };
    expect([0, 1, 1024].map((id) => networkIdHeld(tx, `xrpl:${id}`))).toEqual([true, true, true]);
    expect([0, 1, 1024, 1025].map((n) => networkIdHeld({ ...tx, NetworkID: n }, "xrpl:1"))).toEqual([false, false, false, false]);
    expect(networkIdHeld({ ...tx, NetworkID: 1024 }, "xrpl:1024")).toBe(false);
    expect(networkIdHeld(tx, "xrpl:1025")).toBe(false);
    expect(networkIdHeld({ ...tx, NetworkID: 1025 }, "xrpl:1025")).toBe(true);
    expect([1026, 21337, 1].map((n) => networkIdHeld({ ...tx, NetworkID: n }, "xrpl:1025"))).toEqual([false, false, false]);
  });
});

describe("mpp-charge-nearintents.json", () => {
  const V = NE;
  const H: AtrHash = V.fixed.H;
  const placed = placedOf(V);

  it("pairingsOf, and advertise places id, opaque and externalId", () => {
    expect(pairingsOf(V.challenge)).toEqual(["mpp/charge/nearintents"]);
    expect(chargeNearIntents.advertise([V.challenge], H, V.fixed.link, V.challenge, 0, undefined, undefined, V.unplaced.expect)).toEqual([V.place.expect]);
    const occupied = withRequest(V.challenge, V.occupied.request);
    expect(chargeNearIntents.advertise([occupied], H, V.fixed.link, occupied, 0, undefined, undefined, V.unplaced.expect)).toEqual(refused(V.occupied.expect));
    expect(chargeNearIntents.claims).toBe(false);
    expect(chargeNearIntents.data.coverage).toBe("none");
  });

  it("unplaced gives the challenge as the ATR names it: its request without externalId and the quote, and no expires", async () => {
    const issued = chargeNearIntents.unplaced(placed) as MppChallenge;
    expect(issued).toEqual({ ...V.unplaced.expect, id: placed.id, opaque: placed.opaque });
    expect(await issuedDigest(issued)).toBe(await issuedDigest(V.challenge));
  });

  // pairingsOf reads the two request members the pairing uses: methodDetails.originNetwork, "CAIP-2 identifier of the
  // origin chain" (draft-nearintents-charge-01, Method Details), which network returns, and externalId, "string |
  // OPTIONAL" (Shared Fields), where H rides. The other members describe the seller's quote and deposit, which the
  // package does not judge, so a challenge with one of them malformed still names the pairing on its origin network.
  type Edit = (request: { [k: string]: Json }) => void;
  const edited = (edit: Edit): MppChallenge => {
    const request = structuredClone(V.fixed.request) as { [k: string]: Json };
    edit(request);
    return withRequest(V.challenge, request);
  };
  const md = (request: { [k: string]: Json }) => request["methodDetails"] as { [k: string]: Json };

  it("pairingsOf refuses an originNetwork that is not CAIP-2, or an externalId that is not a string (agreed row)", () => {
    const row = V.agreedRefusals.rows.find((r: { case: string }) => r.case.startsWith("pairingsOf with originNetwork"));
    const rows: [string, Edit][] = [
      ["originNetwork \"near\"", (r) => (md(r)["originNetwork"] = "near")],
      ["originNetwork 42161", (r) => (md(r)["originNetwork"] = 42161)],
      ["originNetwork absent", (r) => delete md(r)["originNetwork"]],
      ["externalId 5", (r) => (r["externalId"] = 5)],
    ];
    for (const [name, edit] of rows) {
      expect(pairingsOf(edited(edit)), name).toEqual(refused(row.expect));
      expect(network(edited(edit)), name).toEqual(refused(row.expect));
    }
  });

  it("pairingsOf names the pairing whatever the request's other members hold", () => {
    const rows: [string, Edit][] = [
      ["amount \"abc\"", (r) => (r["amount"] = "abc")],
      ["currency absent", (r) => delete r["currency"]],
      ["recipient of 257 characters", (r) => (r["recipient"] = "x".repeat(257))],
      ["amountOut \"abc\"", (r) => (md(r)["amountOut"] = "abc")],
      ["minAmountIn absent", (r) => delete md(r)["minAmountIn"]],
      ["destinationAsset \"\"", (r) => (md(r)["destinationAsset"] = "")],
      ["destinationRecipient 5", (r) => (md(r)["destinationRecipient"] = 5)],
      ["refundTo of 257 characters", (r) => (md(r)["refundTo"] = "x".repeat(257))],
      ["destinationNetwork \"near\"", (r) => (md(r)["destinationNetwork"] = "near")],
      ["depositMemo 5", (r) => (md(r)["depositMemo"] = 5)],
      ["credentialTypes [\"transaction\"]", (r) => (md(r)["credentialTypes"] = ["transaction"])],
    ];
    for (const [name, edit] of rows) {
      expect(pairingsOf(edited(edit)), name).toEqual(["mpp/charge/nearintents"]);
      expect(network(edited(edit)), name).toBe(V.fixed.request.methodDetails.originNetwork);
    }
  });

  it("bound of a hash credential gives H", async () => {
    expect(await chargeNearIntents.bound(credential(placed, V.bound.payload))).toBe(V.bound.expect);
  });

  it("plant: a transaction credential is refused, never H", async () => {
    expect(await chargeNearIntents.bound(credential(placed, V.plant.payload))).toEqual(refused(V.plant.expect));
  });
});

// The agreedRefusals rows of the four files above: a case for each row, keyed by its text, gives every call the row
// names, with inputs from the file's own fixed data and sections; each call is refused with the row's code.
type AgreedRow = { case: string; expect: string };
type RequestEdit = (request: { [k: string]: Json }, details: { [k: string]: Json }) => void;

/** `challenge` with its request decoded, changed by `edit` (the request, then its methodDetails), and re-encoded. */
function editedRequest<C extends MppChallenge>(challenge: C, edit: RequestEdit): C {
  const request = JSON.parse(Buffer.from(challenge.request, "base64url").toString("utf8"));
  edit(request, request.methodDetails);
  return withRequest(challenge, request) as C;
}

/**
 * One test that `cases` names every row of `rows` and no other, and one test per row: each call is refused with the
 * row's code. An expect of two codes, "a or b", gives one call per code, in the order the case names its conditions.
 */
function agreedRows(rows: AgreedRow[], cases: Record<string, () => Promise<unknown[]>>): void {
  it("names a case for every row, and no other", () => {
    expect(Object.keys(cases).sort()).toEqual(rows.map((r) => r.case).sort());
  });
  for (const row of rows) {
    it(row.case, async () => {
      const results = await cases[row.case]!();
      expect(results.length).toBeGreaterThan(0);
      const codes = row.expect.split(" or ");
      if (codes.length > 1) expect(results).toEqual(codes.map((code) => refused(code)));
      else for (const r of results) expect(r).toEqual(refused(row.expect));
    });
  }
}

describe("mpp-charge-solana.json agreedRefusals: every row runs", () => {
  const V = SO;
  const H: AtrHash = V.fixed.H;
  const placed = placedOf(V);
  const transaction = (wire: string) => ({ type: "transaction", transaction: wire });
  const push = credential(placed, { type: "signature", signature: V.push.txid });
  /** A reader on the push section's network whose getTransaction answers `answer`. */
  const readerOf = (answer: SvmReader["transaction"]): SvmReader => ({
    network: V.push.network,
    transaction: answer,
    signatures: async () => [],
    block: noBlocks,
    slot: async () => 0n,
    firstAvailableBlock: async () => 0n,
    account: async () => {
      throw new Error("a push credential's read makes no account read");
    },
  });
  const landed: SvmLanded = {
    wire: Uint8Array.from(Buffer.from(V.push.landedWireBase64, "base64")),
    err: null,
    loaded: { writable: [], readonly: [] },
    inner: [],
  };
  const build = (challenge: MppChallenge & { id: string }, payer: string = V.fixed.payer) =>
    chargeSolana.build({ challenge, payer }, H);

  const cases: Record<string, () => Promise<unknown[]>> = {
    "pairingsOf with methodDetails.network other than mainnet, devnet or localnet": async () => [
      pairingsOf(editedRequest(V.challenge, (_, d) => (d["network"] = "testnet"))),
      pairingsOf(editedRequest(V.challenge, (_, d) => (d["network"] = V.push.network))),
    ],
    "pairingsOf with amount not a positive u64, currency neither sol nor a key, recipient not a key, externalId over 566 bytes, or feePayer true without feePayerKey":
      async () => [
        pairingsOf(editedRequest(V.challenge, (r) => (r["amount"] = "0"))),
        pairingsOf(editedRequest(V.challenge, (r) => (r["amount"] = (1n << 64n).toString()))),
        pairingsOf(editedRequest(V.challenge, (r) => (r["currency"] = "usdc"))),
        pairingsOf(editedRequest(V.challenge, (r) => (r["recipient"] = "seller"))),
        pairingsOf(editedRequest(V.challenge, (r) => (r["externalId"] = "x".repeat(567)))),
        pairingsOf(editedRequest(V.challenge, (_, d) => delete d["feePayerKey"])),
      ],
    // Memo instructions whose data is the split section's label, or H's hex without the LCP prefix.
    "a credential with no LCP memo among its Memo instructions": async () => [
      await chargeSolana.bound(credential(placed, transaction(await twoMemoWire(V.split.splitMemo, V.split.splitMemo)))),
      await chargeSolana.bound(credential(placed, transaction(await twoMemoWire(H, V.split.splitMemo)))),
    ],
    // The plant's two L memos, and L with H2's LCP string.
    "a credential with two or more LCP memos": async () => [
      await chargeSolana.bound(credential(placed, transaction(V.plant.wireBase64))),
      await chargeSolana.bound(credential(placed, transaction(await twoMemoWire(V.fixed.L, toLcpString(V.fixed.H2))))),
    ],
    "reference on localnet, which has no CAIP-2 network here": async () => [
      await chargeSolana.reference(
        credential(editedRequest(placed, (_, d) => (d["network"] = "localnet")), transaction(V.V2.wireBase64)),
        editedRequest(placed, (_, d) => (d["network"] = "localnet")),
      ),
    ],
    // The reader throws; then it holds the landed wire at finalized and nothing at confirmed, the commitment read.
    "fetchPresented when the reader fails, or finds nothing at confirmed": async () => [
      await chargeSolana.fetchPresented(push, readerOf(async () => {
        throw new ReaderError("transport");
      })),
      await chargeSolana.fetchPresented(push, readerOf(async (_, at) => (at === "confirmed" ? { notFound: true } : landed))),
    ],
    // Solana's commitment levels: a block at `confirmed` has a supermajority's votes but is not finalized, and a block
    // that is not finalized can be replaced. The reader holds the transaction, with the error row's err, at confirmed
    // only: fetchPresented reads confirmed, then finalized once it reads the error; recover reads finalized, then
    // confirmed.
    "fetchPresented or recover when the transaction carries an error at confirmed and is not found at finalized": async () => {
      const err = (V.agreedRefusals.rows as (AgreedRow & { err?: Json })[]).find((r) => r.err !== undefined)!.err;
      const reader = readerOf(async (_, at) => (at === "finalized" ? { notFound: true } : { ...landed, err }));
      return [
        await chargeSolana.fetchPresented(push, reader),
        await chargeSolana.recover({ network: V.push.network, tx: V.push.txid, option: placed }, reader),
      ];
    },
    "build with splits or confidential in the request, a malformed payer, or no decimals and tokenProgram for a mint": async () => [
      await build(editedRequest(placed, (r, d) => (d["splits"] = [{ amount: "1", recipient: r["recipient"]! }]))),
      await build(editedRequest(placed, (_, d) => (d["confidential"] = true))),
      await build(placed, "payer"),
      await build(editedRequest(placed, (_, d) => {
        delete d["decimals"];
        delete d["tokenProgram"];
      })),
      await build(editedRequest(placed, (_, d) => delete d["decimals"])),
      await build(editedRequest(placed, (_, d) => delete d["tokenProgram"])),
    ],
    "a payload type other than transaction, signature or bundle": async () => [
      await chargeSolana.bound(credential(placed, { type: "hash", transaction: V.V2.wireBase64 })),
      await chargeSolana.reference(credential(placed, { type: "hash", transaction: V.V2.wireBase64 }), placed),
    ],
  };

  agreedRows(
    rowsOf(V.agreedRefusals.rows as (AgreedRow & { err?: Json })[], "mpp-charge-solana.json agreedRefusals.rows", {
      keep: ["the rows the cases above run", (r) => r.err === undefined],
      leave: [
        "the row that carries a landed transaction's err, which \"push: fetchPresented refuses a landed transaction that carries an error\" runs",
        (r) => r.err !== undefined,
      ],
    }),
    cases,
  );
});

describe("mpp-charge-xrpl.json agreedRefusals: every row runs", () => {
  const V = XR;
  const H: AtrHash = V.fixed.H;
  const placed = placedOf(V);
  const push = credential(placed, { type: "hash", hash: V.V3.expectReference.transaction });
  const found = landed(V.V3.blob);
  const fails = async (): Promise<never> => {
    throw new ReaderError("transport");
  };
  const readerOf = (tx: XrplReader["tx"]): XrplReader => xrplReader({ tx });
  const choice = {
    challenge: placed,
    account: V.fixed.account,
    fee: V.build.fee,
    sequence: V.build.sequence,
    lastLedgerSequence: V.build.lastLedgerSequence,
  };
  /** The row whose blobs carry NetworkID: V3's Payment, each with one of its networkIds, signed again by V3's payer. */
  const networkRow = (V.agreedRefusals.rows as (AgreedRow & { networkIds?: number[]; blobs?: string[] })[]).find(
    (r) => r.networkIds !== undefined,
  )!;

  const cases: Record<string, () => Promise<unknown[]>> = {
    // The blobs are V3's Payment re-signed with the row's NetworkID, and the same steps without one give V3's blob.
    // build's complete reads each as bound does, so each call is refused.
    [networkRow.case]: async () => {
      expect(resigned(V.V3.blob)).toBe(V.V3.blob);
      expect(networkRow.networkIds!.map((n) => resigned(V.V3.blob, n))).toEqual(networkRow.blobs);
      const u = await chargeXrpl.build(choice, H);
      if ("refused" in u) throw new Error(u.code);
      const out: unknown[] = [];
      for (const blob of networkRow.blobs!) {
        const cr = credential(placed, { type: "transaction", blob });
        out.push(await chargeXrpl.bound(cr), await chargeXrpl.reference(cr, placed), await u.complete(blob));
      }
      return out;
    },
    "pairingsOf with methodDetails.network other than mainnet, testnet or devnet": async () => [
      pairingsOf(editedRequest(V.challenge, (_, d) => (d["network"] = "betanet"))),
      pairingsOf(editedRequest(V.challenge, (_, d) => (d["network"] = "xrpl:1"))),
    ],
    "pairingsOf with a recipient not shaped as a classic address (r and 24 to 34 base58 characters), a currency neither XRP nor an issued currency nor an MPT, an amount not a positive decimal (whole drops for XRP), an invoiceId not 64 hex digits, or a tag not uint32":
      async () => [
        pairingsOf(editedRequest(V.challenge, (r) => (r["recipient"] = `x${V.fixed.request.recipient.slice(1)}`))),
        pairingsOf(editedRequest(V.challenge, (r) => (r["currency"] = "USD"))),
        pairingsOf(editedRequest(V.challenge, (r) => (r["amount"] = "0"))),
        pairingsOf(editedRequest(V.challenge, (r) => (r["amount"] = "1.5"))),
        pairingsOf(editedRequest(V.challenge, (_, d) => (d["invoiceId"] = "0x12"))),
        pairingsOf(editedRequest(V.challenge, (_, d) => (d["destinationTag"] = -1))),
        pairingsOf(editedRequest(V.challenge, (_, d) => (d["sourceTag"] = 2 ** 32))),
      ],
    // The one read, `tx`, which answers the blob with the transaction, throws.
    "fetchPresented when the reader fails": async () => [await chargeXrpl.fetchPresented(push, readerOf(fails))],
    "fetchPresented when the transaction or its blob is not found": async () => [
      await chargeXrpl.fetchPresented(push, readerOf(async () => ({ notFound: true, searchedAll: true }))),
    ],
    // The challenge placed under H2, its invoiceId then set to H's: V3's signed InvoiceID is that invoiceId, and the
    // challenge's id and opaque name H2.
    "a signed InvoiceID that is the request's invoiceId but not the echoed challenge's hash": async () => {
      const underH2 = chargeXrpl.advertise([V.challenge], V.fixed.H2, V.fixed.link, V.challenge, 0);
      if (!Array.isArray(underH2)) throw new Error(underH2.code);
      const c = editedRequest(underH2[0]!, (_, d) => (d["invoiceId"] = V.fixed.invoiceId));
      const cr = credential(c as never, { type: "transaction", blob: V.V3.blob });
      return [await chargeXrpl.bound(cr), await chargeXrpl.reference(cr, c as never)];
    },
    "build with an account that is not a string, or a malformed fee, sequence or lastLedgerSequence": async () => [
      await chargeXrpl.build({ ...choice, account: 7 as unknown as string }, H),
      await chargeXrpl.build({ ...choice, fee: "1.5" }, H),
      await chargeXrpl.build({ ...choice, sequence: -1 }, H),
      await chargeXrpl.build({ ...choice, lastLedgerSequence: 2 ** 32 }, H),
    ],
  };

  agreedRows(
    rowsOf(V.agreedRefusals.rows as AgreedRow[], "mpp-charge-xrpl.json agreedRefusals.rows", {
      keep: ["the rows the cases above run", (r) => r.expect !== "xrpl/not-validated" && r.expect !== "xrpl/not-success"],
      leave: [
        "the xrpl/not-validated and xrpl/not-success rows, which \"push: fetchPresented refuses a transaction not yet validated, and a validated result other than tesSUCCESS\" runs",
        (r) => r.expect === "xrpl/not-validated" || r.expect === "xrpl/not-success",
      ],
    }),
    cases,
  );
});

describe("mpp-charge-nearintents.json agreedRefusals: every row runs", () => {
  const V = NE;
  const placed = placedOf(V);
  /** The bound section's hash credential under the placed challenge with `externalId` echoed as given. */
  const echoing = (externalId: Json) => credential(editedRequest(placed, (r) => (r["externalId"] = externalId)), V.bound.payload);

  const cases: Record<string, () => Promise<unknown[]>> = {
    // A label, and H's hex without the LCP prefix.
    "bound when the echoed externalId is not an LCP string": async () => [
      await chargeNearIntents.bound(echoing("invoice 7")),
      await chargeNearIntents.bound(echoing(V.fixed.H)),
    ],
    "bound when the echoed externalId names another hash than the challenge id": async () => [
      await chargeNearIntents.bound(echoing(toLcpString(V.fixed.H2))),
    ],
  };

  agreedRows(
    rowsOf(V.agreedRefusals.rows as AgreedRow[], "mpp-charge-nearintents.json agreedRefusals.rows", {
      keep: ["the bound rows", (r) => r.case.startsWith("bound ")],
      leave: [
        "the pairingsOf row, which \"pairingsOf refuses an originNetwork that is not CAIP-2, or an externalId that is not a string (agreed row)\" runs",
        (r) => r.case.startsWith("pairingsOf "),
      ],
    }),
    cases,
  );
});
