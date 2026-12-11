// Runs mpp-session-solana.json through the mpp entry point. Every expected value is the vector file's.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import { canonicalJson, type AtrHash } from "../src/index.js";
import { FETCHED, pairingsOf, sessionResume, sessionSolanaMemo, sessionSolanaStock, type MppChallenge, type MppCredential } from "../src/mpp.js";
import type { SvmReader } from "../src/svm.js";
import { rowsOf } from "./rows.js";
import { chainOf, issuedAt, slotsFrom } from "./svm-chain.js";
import { positionRows } from "./svm-mpp-position.js";

const V = JSON.parse(readFileSync(new URL("../vectors/mpp-session-solana.json", import.meta.url), "utf8"));
const H: AtrHash = V.fixed.H;
const at = (pointer: string): unknown =>
  pointer.split("/").slice(1).reduce((v: unknown, k: string) => (v as Record<string, unknown>)[k], V as unknown);
const memoCredential = at(V.memo.credential) as MppCredential<MppChallenge>;
const placedMemo = memoCredential.challenge;
const refused = (code: string) => ({ refused: true, code });
const DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

describe("mpp-session-solana.json", () => {
  it("readings: pairingsOf names the memo session only under the server-submits challenge", () => {
    for (const row of rowsOf(V.readings.rows, "mpp-session-solana.json readings", { exact: 9 })) {
      expect(pairingsOf(row.challenge), row.case).toEqual(row.expect);
    }
  });

  it("memo: build composes the stock open and the Memo, states its size, and complete gives the credential", async () => {
    const c = V.memo.choice;
    const u = await sessionSolanaMemo.build({ challenge: placedMemo, payer: c.payer, authorizedSigner: c.authorizedSigner, salt: BigInt(c.salt), gracePeriod: c.gracePeriod }, H);
    if ("refused" in u) throw new Error(u.code);
    expect(Buffer.from(u.request.message).toString("base64")).toBe(V.memo.expectMessageBase64);
    expect([u.request.size, u.request.channel]).toEqual([V.memo.expectSize, V.memo.expectChannel]);
    const signature = ed25519.sign(u.request.message, new Uint8Array(32).fill(1));
    expect(u.complete(signature)).toEqual(memoCredential);
    expect(memoCredential.payload["transaction"]).toBe(V.memo.expectWireBase64);
    expect(await sessionSolanaMemo.build({ challenge: placedMemo, payer: V.fixed.operator, authorizedSigner: c.authorizedSigner, salt: 1n }, H)).toEqual(
      refused("svm/open-not-operator"),
    );
    expect(V.memo.eightSplitsSize).toBeLessThanOrEqual(1232);
  });

  it("memo: bound, reference, broadcaster and the channel read the opening", async () => {
    expect(await sessionSolanaMemo.bound(memoCredential)).toBe(V.memo.expectBound);
    const ref = await sessionSolanaMemo.reference(memoCredential, placedMemo);
    if ("refused" in ref) throw new Error(ref.code);
    expect([ref.feePayer, ref.payer, ref.payee]).toEqual([V.memo.expectReferenceFeePayer, V.memo.expectPayer, V.memo.expectReferencePayee]);
    expect(await sessionSolanaMemo.broadcaster(memoCredential)).toBe("payee");
    expect(sessionSolanaMemo.channel.kind(memoCredential)).toBe("open");
    expect(await sessionSolanaMemo.channel.ref(memoCredential)).toEqual({ network: DEVNET, channel: V.memo.expectChannel });
    expect(sessionResume(placedMemo)).toBeNull();
  });

  it("positionAtIssue: each session's reference gives the position at issue the challenge states, read from the challenge as issued, and refuses an echoed challenge that differs from it in it", async () => {
    await positionRows(V.positionAtIssue, "mpp/session/solana/memo", sessionSolanaMemo.reference, memoCredential, placedMemo, 4);
    const S = V.stock;
    const reader = {
      network: DEVNET,
      transaction: async (signature: string, commitment: string) =>
        signature === S.expectTransaction && commitment === "finalized" ? { slot: "1", err: null, wire: Uint8Array.from(Buffer.from(S.landedWireBase64, "base64")) } : null,
    } as unknown as SvmReader;
    const held = await sessionSolanaStock.fetchPresented(S.credential, reader);
    if ("refused" in held) throw new Error(held.code);
    await positionRows(V.positionAtIssue, "mpp/session/solana/stock", sessionSolanaStock.reference, held, S.credential.challenge, 4);
  });

  // agreement: the agreement the stock session follows, which reference reads from the challenge given (read-status rule
  // 7), after it holds the echoed challenge to it.
  it("agreement: the stock session's reference gives the agreement the challenge states, and refuses an echoed challenge that differs from it in it", async () => {
    const S = V.stock;
    const held = { ...S.credential, [FETCHED]: { transaction: S.landedWireBase64 } } as MppCredential;
    const bare = S.credential.challenge as MppChallenge;
    const stating = (name: string | null): MppChallenge => {
      if (name === null) return bare;
      const members = JSON.parse(Buffer.from(bare.opaque!, "base64url").toString("utf8")) as Record<string, string>;
      const opaque = canonicalJson({ ...members, legalContextAgreement: JSON.stringify(V.agreement.agreements[name]) }) as string;
      return { ...bare, opaque: Buffer.from(opaque, "utf8").toString("base64url") };
    };
    const none = await sessionSolanaStock.reference(held, bare);
    expect(none).not.toHaveProperty("refused");
    expect(none).not.toHaveProperty("agreement");
    type Row = { case: string; option: string | null; echoed: string | null; expect: string | object };
    for (const row of rowsOf<Row>(V.agreement.rows, "mpp-session-solana.json agreement.rows", { exact: 6 })) {
      const option = stating(row.option);
      const answer = await sessionSolanaStock.reference({ ...held, challenge: stating(row.echoed) } as MppCredential, option);
      if (typeof row.expect !== "string") {
        expect(answer, row.case).toEqual(row.expect);
        continue;
      }
      const a = V.agreement.agreements[row.expect] as { transaction: string } | { position: { number: string; hash: string } };
      const agreement = "transaction" in a ? a : { position: { number: BigInt(a.position.number), hash: a.position.hash } };
      expect(answer, row.case).toEqual({ ...none, agreement });
      expect(sessionSolanaStock.unplaced(option)).toEqual(bare);
    }
  });

  it("memo refusals: no transaction, no memo, not an opening", async () => {
    for (const row of rowsOf(V.memoRefusals, "mpp-session-solana.json memoRefusals", { exact: 3 })) {
      const payload: Record<string, unknown> = row.payload ?? { ...memoCredential.payload, ...(row.transaction ? { transaction: row.transaction } : {}) };
      if (row.drop) delete payload[row.drop];
      expect(await sessionSolanaMemo.bound({ ...memoCredential, payload } as MppCredential), row.case).toEqual(refused(row.expect));
    }
  });

  it("stock: the opening the payer broadcast, read by its signature", async () => {
    const S = V.stock;
    const reader = {
      network: DEVNET,
      transaction: async (signature: string, commitment: string) =>
        signature === S.expectTransaction && commitment === "finalized" ? { slot: "1", err: null, wire: Uint8Array.from(Buffer.from(S.landedWireBase64, "base64")) } : null,
    } as unknown as SvmReader;
    expect(await sessionSolanaStock.bound(S.credential)).toEqual(refused("mpp/no-signed-place"));
    expect(await sessionSolanaStock.reference(S.credential, S.credential.challenge)).toEqual(refused("svm/read-first"));
    const held = await sessionSolanaStock.fetchPresented(S.credential, reader);
    if ("refused" in held) throw new Error(held.code);
    expect((held as unknown as Record<PropertyKey, unknown>)[FETCHED]).toEqual({ transaction: S.landedWireBase64 });
    const ref = await sessionSolanaStock.reference(held, S.credential.challenge);
    if ("refused" in ref) throw new Error(ref.code);
    expect([ref.transaction, ref.payer, ref.payee]).toEqual([S.expectTransaction, S.expectPayer, S.expectReferencePayee]);
    expect(await sessionSolanaStock.channel.ref(held)).toEqual({ network: DEVNET, channel: S.expectChannel });
    expect(await sessionSolanaStock.broadcaster(S.credential)).toBe("payer");
    expect(sessionSolanaStock.landedTx(S.credential)).toBe(S.expectTransaction);
  });
  // A stock opening that also requests the channel's close, recorded as it landed on solana-test-validator running the
  // payment-channels program, with no error: the stock `open` as @solana/mpp 0.7.0 composes it, grace period 60, and
  // the payer's `request_close` in the same transaction. The program executes it and the stock server's check of the
  // open refuses no other instruction; the profile's rule 2 has the read refuse it. Its twin is the stock opening alone.
  const OPEN_AND_REQUEST_CLOSE = {
    wire: "ATTv24X/Hwj5Ir4DBPzuZQXW/YlGiZ5FaXKOeVs3vfovEDvKhjd1Hu6lC0KkZ0mr3887Ra/7AegVx0n1yZd3cQeAAQAJDacQTia797JwT0lyhyWkBs26KJ9jaIThbRGySdPbpMp7ObqTgUrHCMuwNOTc0TxRmTXkrKkPftI+W2QdpBoKjX1GEgFubp6Zxlt98gcfwR1g/JP7euTwVxuWhOc9lTYgmVSPQ5zQvX8FW/DSj/Bv89qWYDsAzBn/bKi1qC7aPwsbAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAzwR/SCFwF37AUrO5/Z3MTN+6hAkTUz22JTCI0Bm0AnFpUDXtrHisrtRdSGcmj8GAQkkHKjE8XDMHKLUju6vnQZB5uhqE+wQuOX+vY8W2cWUHXzVocZIhiJ1GGZO7+8iJ0tyhDZFTHwZZ8elbJp8aacXr+bz8FVlLkF5wYtPj6eoyXJY9OJInxuz0QKRSODYMLWhOZ2v8QhASOe9jb6fhZp6H7pOsrCQmT99Lf1iuJ4rhyB3pjn9fXR6jpn2PUFa4Gp9UXGSxcUSGMyUw9SvF/WNruCJuh/UTj29mKAAAAAAbd9uHXZaGT2cvhRs7reawctIXtX1s3kTqM9YV+/wCpwV9iyWkiDHWSaU+7jaA3VWoBUdSNgOoISMW4H40EWrMCCg4AAAUHCAIBAwwECwkGCiEBeredS4cAAABAQg8AAAAAADwAAAB2AAAAAAAAAAAAAAAKAgACAQUA",
    ref: {"network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "transaction": "24PPTKvGv7C9SaSct6Z8Zp6sTXfSRczPgFyWKTYZwv2mfDFEKKZXjiPQoEtX2PfmXoQGaNRrb3uuH6MciQYXfSEa", "digest": "0x385821dae165d3e20841aabb76e51931fbba7b39b72ec55e5b25622973200e4b", "feePayer": "CF9WMB7SVoPPF568UqEb9uSq6xo5tDcNfMdsG97n8guG", "payer": "CF9WMB7SVoPPF568UqEb9uSq6xo5tDcNfMdsG97n8guG", "blockhash": "E1r3dpiTFARmXaa6pdKRhqW5Y66XEtn16AC62kKarfrA", "h": "0x66130c95966ca597801c6f0f47bc11bf2e60ebb68a9cfa7dce7105f42f5a3863", "payee": "4V2bNppAx6WQu73SSWyef23cJ7KMsd3rnWXwrEXr91NB"},
  };
  const landedAt = (wire: string, signature: string, network: string) =>
    ({
      network,
      transaction: async (s: string) =>
        s === signature
          ? { slot: 120n, err: null, wire: Uint8Array.from(Buffer.from(wire, "base64")), loaded: { writable: [], readonly: [] }, inner: [] }
          : { notFound: true },
      signatures: async () => [],
      slot: async () => 200n,
      block: chainOf(slotsFrom(90n, 120n)),
      firstAvailableBlock: async () => 0n,
    }) as unknown as SvmReader;
  const Q = { act: "payment", finality: "finalized" } as const;
  /** The agreement each reference here states: the one settled by slot 100, below the slot 120 the opening landed in. */
  const AGREED = { agreement: { position: issuedAt(100n) } };

  it("stock: an opening that also holds a request_close is no opening, failed, instrument-consumed; the opening alone is settled", async () => {
    const R = OPEN_AND_REQUEST_CLOSE;
    const a = await sessionSolanaStock.status({ ...R.ref, ...AGREED } as never, landedAt(R.wire, R.ref.transaction, R.ref.network), Q);
    expect([a.state, (a as { reason?: string }).reason, (a as { transaction?: string }).transaction]).toEqual(["failed", "instrument-consumed", R.ref.transaction]);
    const S = V.stock;
    const reader = landedAt(S.landedWireBase64, S.expectTransaction, DEVNET);
    const held = await sessionSolanaStock.fetchPresented(S.credential, reader);
    if ("refused" in held) throw new Error(held.code);
    const ref = await sessionSolanaStock.reference(held, S.credential.challenge);
    if ("refused" in ref) throw new Error(ref.code);
    const b = await sessionSolanaStock.status({ ...ref, h: H, ...AGREED } as never, reader, Q);
    expect([b.state, (b as { presented?: string }).presented]).toEqual(["settled", "yes"]);
  });
});
