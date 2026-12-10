// mpp/session/tempo and mpp/subscription/tempo against what stock mppx 0.22.10 on viem 2.58.10 signs: the `stock`
// members of vectors/mpp-session-tempo.json and vectors/mpp-subscription-tempo.json, whose oracle is
// test/eip155-tempo-mpp-opening-oracle.ts. The stock session client draws its opening's salt at random and never opens a
// channel whose salt is H, so lcp reads none of its own openings as an H session: the oracle serves that random draw as
// H's bytes, the salt an H session's opening carries, and every other part of the opening is the stock client's. The
// stock subscription client writes the challenge's id, which is H, as its witness, and needs no such substitution. With
// WRITE_OPENING_VECTORS=1 the first test of each file writes its member from the oracle instead of comparing it, byte
// for byte.
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bytesOf, type Hex } from "../src/evm-abi.js";
import { keyAuthorizationSigner, tempoSender } from "../src/internal/tempo-envelope.js";
import { readKeyAuthorization } from "../src/internal/key-authorization.js";
import { sessionTempo, subscriptionTempo } from "../src/mpp-session.js";
import { decodeTempoTx, expiringNonceHash, tempoChannelId } from "../src/tempo.js";
import { sessionPays, sessionStock, subscriptionStock, withMember, type WireChallenge } from "./eip155-tempo-mpp-opening-oracle.js";

const SESSION = new URL("../vectors/mpp-session-tempo.json", import.meta.url);
const SUBSCRIPTION = new URL("../vectors/mpp-subscription-tempo.json", import.meta.url);
const WRITE = process.env["WRITE_OPENING_VECTORS"] === "1";
// While the oracle writes the members, the reads below wait for the next run.
const S = WRITE ? undefined : JSON.parse(readFileSync(SESSION, "utf8")).stock;
const U = WRITE ? undefined : JSON.parse(readFileSync(SUBSCRIPTION, "utf8")).stock;

/** The credential the stock client returned, decoded from its Authorization header value. */
const credentialOf = (authorization: string) =>
  JSON.parse(Buffer.from(authorization.replace(/^Payment /, ""), "base64url").toString("utf8")) as {
    challenge: WireChallenge;
    payload: Record<string, unknown>;
    source: string;
  };

describe("the stock members, whole", () => {
  for (const [file, build] of [
    [SESSION, sessionStock],
    [SUBSCRIPTION, subscriptionStock],
  ] as const) {
    it(`${file.pathname.split("/").pop()}'s stock member is the oracle's output, byte for byte`, { timeout: 60_000 }, async () => {
      const text = readFileSync(file, "utf8");
      const built = withMember(text, "stock", await build());
      if (WRITE) writeFileSync(file, built);
      else expect(text).toBe(built);
    });
  }
});

describe.skipIf(WRITE)("mpp/session/tempo reads the stock client's openings, their random salt served as H (mpp-session-tempo.json stock)", () => {
  for (const name of ["payerPays", "sponsored"] as const) {
    describe(name, () => {
      // Read when a test runs, so that the oracle can write a file that does not hold the member yet.
      const form = () => {
        const f = S[name];
        const credential = credentialOf(f.authorization);
        const payload = credential.payload as { channelId: Hex; transaction: Hex; descriptor: Record<string, Hex> };
        return { f, credential, payload, raw: bytesOf(payload.transaction)! };
      };

      it("is the form the file states: the envelope, the expiring nonce, validAfter and the fee token", () => {
        const { f, payload } = form();
        expect(f.viem.type).toBe(name === "sponsored" ? "0x78" : "0x76");
        expect(f.viem.nonceKey).toBe((2n ** 256n - 1n).toString());
        expect(f.viem.nonce).toBe(0x111111111111.toString());
        expect(f.viem.validAfter).not.toBeNull();
        expect(f.viem.validBefore).toBe(String(S.fixed.now + 270));
        expect(f.viem.feeToken).toBe(name === "sponsored" ? null : "0x20c0000000000000000000000000000000000000");
        expect(payload.descriptor["salt"]).toBe(S.fixed.H);
      });

      it("bound gives H", async () => {
        const { f, credential } = form();
        expect(await sessionTempo.bound(structuredClone(credential))).toBe(f.expect.bound);
      });

      it("reference gives the keys built from mppx's channel id and descriptor and viem's reading", async () => {
        const { f, credential } = form();
        expect(await sessionTempo.reference(structuredClone(credential), f.placed)).toEqual(f.expect.reference);
      });

      it("lcp's sender, expiring nonce hash and channel id of the signed transaction are mppx's", () => {
        const { payload, raw } = form();
        const sender = tempoSender(raw);
        expect(typeof sender === "string" && sender.toLowerCase()).toBe(S.fixed.payer.toLowerCase());
        expect(expiringNonceHash(raw, sender as Hex)).toBe(payload.descriptor["expiringNonceHash"]);
        const d = payload.descriptor;
        const id = tempoChannelId({
          payer: d["payer"]!,
          payee: d["payee"]!,
          operator: d["operator"]!,
          token: d["token"]!,
          salt: d["salt"]!,
          authorizedSigner: d["authorizedSigner"]!,
          expiringNonceHash: d["expiringNonceHash"]!,
          escrow: S.fixed.escrow,
          chainId: 42431,
        });
        expect(id).toBe(payload.channelId);
      });

      it("lcp's decoding of the signed transaction gives viem's chain, window and calls", () => {
        const { f, raw } = form();
        const tx = decodeTempoTx(raw);
        if (!("calls" in tx)) throw new Error(`decodeTempoTx refused: ${JSON.stringify(tx)}`);
        expect(tx.chainId).toBe(BigInt(f.viem.chainId));
        expect(tx.validBefore?.toString()).toBe(f.viem.validBefore);
        expect(tx.calls.map((c) => ({ to: c.to?.toLowerCase(), data: `0x${Buffer.from(c.input).toString("hex")}` }))).toEqual(
          f.viem.calls.map((c: { to: string; data: string }) => ({ to: c.to.toLowerCase(), data: c.data })),
        );
      });
    });
  }
});

describe.skipIf(WRITE)("the stock session client opens no H session", () => {
  // Its salt is its own random draw, every byte 0x11 as the oracle serves the draws it does not substitute.
  it("its opening with the salt it draws itself is refused, tempo/salt-not-bound", { timeout: 60_000 }, async () => {
    const { authorization } = await sessionPays(S.payerPays.placed, `0x${"11".repeat(32)}`);
    expect(await sessionTempo.bound(credentialOf(authorization))).toEqual({ refused: true, code: "tempo/salt-not-bound" });
  });

  it("the texts that describe the stock vectors and the stock SDK say so", () => {
    const session = JSON.parse(readFileSync(SESSION, "utf8"));
    const charge = readFileSync(new URL("../profiles/mpp-charge.md", import.meta.url), "utf8");
    expect(session.about).toContain("so it never opens a channel whose salt is H, and lcp reads none of its own openings as an H session");
    expect(session.stock.about).toContain("The stock client never opens a channel whose salt is H");
    expect(charge).toContain("so it never opens a channel whose salt is H, and lcp reads none of its openings as `mpp/session/tempo`'s act");
    expect(charge).not.toContain("the Tempo session (`mpp/session/tempo`) and subscription");
  });

  it("the stock member states that its transport refuses eth_fillTransaction, which Tempo's node serves: viem's fallback path", () => {
    const about = JSON.parse(readFileSync(SESSION, "utf8")).stock.about as string;
    expect(about).toContain("so viem fills the transaction from them, its fallback path: Tempo's node serves eth_fillTransaction");
    expect(about).not.toContain("as a node without it does");
  });
});

describe.skipIf(WRITE)("mpp/subscription/tempo reads the stock client's key authorization (mpp-subscription-tempo.json stock)", () => {
  const credential = () => credentialOf(U.authorization);
  const signed = () => credential().payload["signature"] as Hex;

  it("bound gives H", async () => {
    expect(await subscriptionTempo.bound(credential())).toBe(U.expect.bound);
  });

  it("reference gives the keys built from the key authorization viem decodes", async () => {
    expect(await subscriptionTempo.reference(credential(), U.placed)).toEqual(U.expect.reference);
  });

  it("lcp reads the key authorization as viem decodes it, its witness H, and its signer the payer", () => {
    const k = readKeyAuthorization(signed());
    if (!("keyId" in k)) throw new Error(`readKeyAuthorization refused: ${JSON.stringify(k)}`);
    expect(U.keyAuthorization.items).toBe(7);
    expect(U.keyAuthorization.witness).toBe(U.fixed.H);
    expect({ chainId: k.chainId, keyType: k.keyType, keyId: k.keyId.toLowerCase(), expiry: k.expiry, witness: k.witness, digest: k.digest }).toEqual({
      chainId: BigInt(U.keyAuthorization.chainId),
      keyType: BigInt(U.keyAuthorization.keyType),
      keyId: U.keyAuthorization.keyId.toLowerCase(),
      expiry: BigInt(U.keyAuthorization.expiry),
      witness: U.keyAuthorization.witness,
      digest: U.keyAuthorization.digest,
    });
    const signer = keyAuthorizationSigner(bytesOf(signed())!);
    expect(typeof signer === "string" && signer.toLowerCase()).toBe(U.fixed.payer.toLowerCase());
  });
});
