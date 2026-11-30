// mpp/session/evm for a challenge that names its `escrowContract` in capitals, which EIP-55 allows and MPP does not
// forbid. viem refuses an address that is neither lower case nor correctly checksummed, so a voucher domain that copied
// the seller's capitals could not be signed. The opening's voucher and a later one are signed by a viem wallet over
// lcp's typed data as written, and each digest is the one the vector's escrow gives (mpp-session-evm.json): EIP-712
// signs the 20 bytes.
import { hashTypedData, recoverTypedDataAddress, type Hex as ViemHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { place, sessionEvm, type MppChallenge, type MppCredential, type SessionUnsigned, type SessionWithin } from "../src/mpp.js";
import type { SessionWithinUnsigned } from "../src/mpp-session.js";
import { H, challenge, link, load } from "./mpp-fixtures.js";

const E = load("mpp-session-evm.json");
const f = E.fixed;
const payer = privateKeyToAccount(f.payerKey);
const placed = (c: MppChallenge) => (place([c], H, link, c, 0) as MppChallenge[])[0] as MppChallenge & { id: string };
const forViem = (td: unknown) => td as Parameters<typeof hashTypedData>[0];
const caps = `0x${(f.escrow as string).slice(2).toUpperCase()}`;
const request = JSON.parse(f.request);
const capsRequest = JSON.stringify({ ...request, methodDetails: { ...request.methodDetails, escrowContract: caps } });
const funded = `0x${"55".repeat(65)}` as ViemHex;

async function build(r: string): Promise<SessionUnsigned> {
  const u = await sessionEvm.build(
    { challenge: placed(challenge("evm", "session", r)), from: f.payer, now: f.now, deposit: BigInt(f.deposit), credentialType: "authorization", tokenDomain: f.tokenDomain },
    H,
  );
  if ("refused" in u) throw new Error(JSON.stringify(u));
  return u as SessionUnsigned;
}

describe("mpp/session/evm: an escrowContract named in capitals", () => {
  it("a viem wallet signs the opening's voucher, its digest the vector escrow's", async () => {
    const td = (await build(capsRequest)).voucher(funded);
    expect(hashTypedData(forViem(td))).toBe(hashTypedData(forViem((await build(f.request)).voucher(funded))));
    const signature = await payer.signTypedData(forViem(td));
    expect(await recoverTypedDataAddress({ ...forViem(td), signature })).toBe(f.payer);
  });

  it("a viem wallet signs a later voucher, its digest the vector escrow's", async () => {
    const own = await build(f.request);
    const ownOpening = own.complete(funded, await payer.signTypedData(forViem(own.voucher(funded)))) as MppCredential;
    const later = async (r: string, opening: MppCredential) => {
      const within = { ...challenge("evm", "session", r), id: "seller-own-id" };
      const u = (await sessionEvm.buildWithin({ challenge: within, opening, cumulativeAmount: 250n, action: "voucher" } as SessionWithin, H)) as SessionWithinUnsigned;
      if ("refused" in u) throw new Error(JSON.stringify(u));
      return (u.requests[0] as { typedData: unknown }).typedData;
    };
    const u = await build(capsRequest);
    const opening = u.complete(funded, await payer.signTypedData(forViem(u.voucher(funded)))) as MppCredential;
    const td = await later(capsRequest, opening);
    expect(hashTypedData(forViem(td))).toBe(hashTypedData(forViem(await later(f.request, ownOpening))));
    const signature = await payer.signTypedData(forViem(td));
    expect(await recoverTypedDataAddress({ ...forViem(td), signature })).toBe(f.payer);
  });
});
