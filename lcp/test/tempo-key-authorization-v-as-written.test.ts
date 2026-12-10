// Tempo's node decodes a 65-byte secp256k1 signature to its parity, whatever `v` it was given (0, 1, 27, 28, or 35 and
// above), and writes it back with `v` 27 or 28 (tempoxyz/tempo `tempo/v1.19.3`
// crates/primitives/src/transaction/tt_signature.rs:134, :205). A key authorization whose account signature a signer
// returned with `v` 0 or 1 therefore lands as other bytes than it was presented in: lcp's subscription `complete`
// embedded the signature as given, and `reference` hashed the bytes as presented, so the buyer's own activation read
// `presented: no`. Stock mppx writes `v` 28, so stock clients were unaffected. The cases sign with the published Anvil
// development key #0, the buyer rows' payer key.
import { readFileSync } from "node:fs";
import { concat, keccak256, toHex, type Hex } from "viem";
import { sign } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { subscriptionTempo } from "../src/mpp-session.js";
import type { MppChallenge, MppCredential } from "../src/mpp-challenge.js";

const U = JSON.parse(readFileSync(new URL("../vectors/mpp-subscription-tempo.json", import.meta.url), "utf8"));
type BuyerRow = { name: string; pairing: string; advertised: Hex; input: { account: string; now?: number; doc: MppChallenge[] } };
const B2 = (U.buyer.rows as BuyerRow[]).find((r) => r.name === "B2" && r.pairing === "mpp/subscription/tempo")!;
const PAYER_KEY = U.fixed.payerKey as Hex;
const credentialOf = (authorization: string): MppCredential<MppChallenge> =>
  JSON.parse(Buffer.from(authorization.replace(/^Payment /, ""), "base64url").toString("utf8"));

/** The 65-byte signature `sig` with its last byte, `v`, set to `v`. */
const withV = (sig: Hex, v: number): Hex => `${sig.slice(0, -2)}${v.toString(16).padStart(2, "0")}` as Hex;

describe("mpp/subscription/tempo: a key authorization's secp256k1 v, as Tempo writes it back", () => {
  it("complete writes the signature with v 27 or 28 whatever v the signer gave", async () => {
    // B2's placed challenge and H, as the buyer rows build it, its account development key #0's.
    const challenge = B2.input.doc[0]!;
    const u = await subscriptionTempo.build({ challenge, from: B2.input.account.split(":").slice(2).join(":") as Hex, now: B2.input.now ?? 0 } as never, B2.advertised as never);
    if ("refused" in u) throw new Error(u.code);
    const s = await sign({ hash: u.request.digest, privateKey: PAYER_KEY });
    const parity = Number(s.yParity);
    const at = (v: number) => (u.complete(concat([s.r, s.s, toHex(v, { size: 1 })])) as MppCredential<MppChallenge>).payload["signature"];
    const written = at(27 + parity);
    expect([at(parity), at(27 + parity), at(37 + parity)]).toEqual([written, written, written]);
    expect((written as string).slice(-2)).toBe((27 + parity).toString(16));
  });

  it("reference hashes the key authorization as a landed transaction carries it, whatever v it was presented with", async () => {
    const credential = credentialOf(U.stock.authorization);
    const signed = credential.payload["signature"] as Hex;
    const v = Number.parseInt(signed.slice(-2), 16);
    expect([27, 28]).toContain(v);
    const expected = await subscriptionTempo.reference(structuredClone(credential), U.stock.placed);
    if ("refused" in expected) throw new Error(expected.code);
    expect(expected.signed).toBe(keccak256(signed));
    const asZeroOne = { ...credential, payload: { ...credential.payload, signature: withV(signed, v - 27) } };
    expect(await subscriptionTempo.reference(asZeroOne, U.stock.placed)).toEqual(expected);
  });
});
