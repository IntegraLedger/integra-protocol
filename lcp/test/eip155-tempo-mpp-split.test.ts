// The Tempo split-memo charge's codecs against vectors/mpp-charge-tempo-split-memo.json, whose oracle is stock mppx
// 0.22.10 on viem 2.58.10 paying the challenges the profile places (test/eip155-tempo-mpp-split-oracle.ts). With
// WRITE_SPLIT_VECTORS=1 the first test writes the file from the oracle instead of comparing it, byte for byte.
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { concat, fromRlp, keccak256, toHex, toRlp, type Hex as ViemHex } from "viem";
import { sign } from "viem/accounts";
import { FETCHED, issuedDigest, pairingsOf, pairingsOfPlaced, placeSplit, tie } from "../src/mpp-challenge.js";
import { tempoSplitMemo, tempoSplitMemoPush } from "../src/mpp-tempo.js";
import type { TempoSearchReader as EvmSearchReader } from "../src/tempo.js";
import { heldOf } from "./mpp-fixtures.js";
import { DEV_KEY, H, NOW, mppxPays, splitVectors, type WireChallenge } from "./eip155-tempo-mpp-split-oracle.js";
import T14 from "./fixtures/tempo-t14-configurable.json" with { type: "json" };

const FILE = new URL("../vectors/mpp-charge-tempo-split-memo.json", import.meta.url);
const V = JSON.parse(readFileSync(FILE, "utf8"));
type Form = {
  pairing: string;
  offer: WireChallenge;
  placed: WireChallenge;
  authorization: string;
  credential: Record<string, unknown> & { payload: Record<string, unknown>; challenge: WireChallenge };
  fetched?: { transaction: string; blockNumber: string; logs: unknown[]; raw: string };
  expect: { bound: string; reference: Record<string, unknown> };
};
/** The credential the stock client returned, decoded from its Authorization header value. */
const credentialOf = (f: { authorization: string }) => JSON.parse(Buffer.from(f.authorization.replace(/^Payment /, ""), "base64url").toString("utf8"));
const FORMS: readonly [string, Form][] = (["pullSponsored", "pullPayerPays", "push"] as const).map((k) => [k, { ...V[k], credential: credentialOf(V[k]) } as Form]);
const codecOf = (pairing: string) => (pairing === tempoSplitMemo.id ? tempoSplitMemo : tempoSplitMemoPush);
const LINK = "https://seller.example/atr";

describe("mpp-charge-tempo-split-memo.json", () => {
  it("is the oracle's output, whole", { timeout: 60_000 }, async () => {
    const built = `${JSON.stringify(await splitVectors(), null, 1)}\n`;
    if (process.env["WRITE_SPLIT_VECTORS"] === "1") writeFileSync(FILE, built);
    else expect(readFileSync(FILE, "utf8")).toBe(built);
  });

  for (const [name, f] of FORMS) {
    describe(`${name} (${f.pairing})`, () => {
      const codec = codecOf(f.pairing);
      const held = () => heldOf({ presented: structuredClone(f.credential), ...(f.fetched === undefined ? {} : { fetched: f.fetched }) });

      it("advertise places the split as the profile states, and the issued digest and the binding slot read it without the split", async () => {
        const placed = codec.advertise([f.offer] as never, H as never, LINK, f.offer as never, 0);
        expect(placed).toEqual([f.placed]);
        expect(await issuedDigest(f.placed as never)).toBe(await issuedDigest(f.offer as never));
        const decoded = (r: string) => JSON.parse(Buffer.from(r, "base64url").toString("utf8"));
        expect(decoded(tie([f.placed as never])[1].challenges[0]!.request)).toEqual(decoded(f.offer.request));
        const unplaced = codec.unplaced(f.placed as never) as WireChallenge;
        expect(decoded(unplaced.request)).toEqual(decoded(f.offer.request));
      });

      it("bound gives H, and reference the payer, the nonce, the signed validBefore, the payee and the payment presented", async () => {
        expect(await codec.bound(held())).toBe(f.expect.bound);
        const ref = await codec.reference(held(), f.placed as never);
        expect(ref).toMatchObject(f.expect.reference);
        expect(ref).toHaveProperty("signed", expect.stringMatching(/^0x[0-9a-f]{64}$/));
      });

      it("reference refuses an option that is not the challenge the credential echoes", async () => {
        const other = { ...f.placed, realm: "other.seller.example" };
        expect(await codec.reference(held(), other as never)).toEqual({ refused: true, code: "mpp/challenge-not-option" });
        // Another issue of the same terms, placed at another position: every member fixed at issue equal, the id another.
        const reissued = (codec.advertise([f.offer] as never, H as never, LINK, f.offer as never, 1) as unknown as WireChallenge[])[0]!;
        expect(reissued.id).not.toBe(f.placed.id);
        expect(await issuedDigest(reissued as never)).toBe(await issuedDigest(f.placed as never));
        expect(await codec.reference(held(), reissued as never)).toEqual({ refused: true, code: "mpp/challenge-not-option" });
      });

      it("a source naming another account than the sender is refused", async () => {
        const c = { ...held(), source: "did:pkh:eip155:42431:0x0000000000000000000000000000000000000001" };
        expect(await codec.bound(c as never)).toEqual({ refused: true, code: "tempo/source-not-sender" });
      });
    });
  }

  // Tempo's node validates each `aa_authorization_list` entry's signature as it validates the sender's: it refuses a
  // keychain signature of type 0x03 there from T1C (tempoxyz/tempo `tempo/v1.19.3` crates/evm/src/handler.rs:1415-1426),
  // and Tempo's T14 upgrade notes state that the configurable account signature, 0x05 ‖ rlp([account, config,
  // approvals]), "isn't valid as a fee payer signature, in subblock transactions, or in authorization lists". The stock
  // client's transaction is re-signed by its own key with one entry in its list, on both pull envelopes and on the push
  // form's fetched bytes: a 65-byte secp256k1 signature (read), a 0x03 keychain signature, and the 0x05 sender signature
  // a T14 node included (tempo-t14-configurable.json, k1/transaction), byte for byte. A pull's transaction is read with
  // no block that includes it, by the rule in force now, and the push form's in the block the vector's push names, whose
  // timestamp fetchPresented reads for a transaction carrying a 0x03 signature: the oracle's clock (`fixed.now`), past
  // T1C.
  it("bound and reference refuse a transaction whose authorization list carries a 0x03 or a 0x05 signature", async () => {
    const k1 = (T14.entries as { id: string; hex: string }[]).find((e) => e.id === "k1/transaction")!;
    const five = (fromRlp(`0x${k1.hex.slice(4)}`) as unknown[]).at(-1) as ViemHex;
    expect(five.slice(0, 4), "the node's 0x05 signature").toBe("0x05");
    const sig65 = async (hash: ViemHex) => {
      const s = await sign({ hash, privateKey: DEV_KEY });
      return concat([s.r, s.s, toHex(Number(s.v), { size: 1 })]);
    };
    const tuple = [toHex(42431), `0x${"00".repeat(20)}`, "0x"] as const;
    const entrySignature = await sig65(keccak256(concat(["0x05", toRlp(tuple as never)])));
    const keychainV1 = concat(["0x03", `0x${"00".repeat(19)}01`, entrySignature]);
    /** `wire` with `list` as its authorization list, re-signed by the stock client's key over what the sender signs. */
    const resigned = async (wire: ViemHex, list: readonly unknown[]) => {
      const type = wire.slice(0, 4) as ViemHex;
      const items = fromRlp(`0x${wire.slice(4)}`) as unknown[];
      expect(items).toHaveLength(14);
      const fields = [...items.slice(0, 12), list];
      const signing = type === "0x78" ? [...fields.slice(0, 10), "0x", "0x00", list] : fields;
      const signature = await sig65(keccak256(concat(["0x76", toRlp(signing as never)])));
      return concat([type, toRlp([...fields, signature] as never)]);
    };
    const forms: [string, typeof tempoSplitMemo | typeof tempoSplitMemoPush, (list: readonly unknown[]) => Promise<ReturnType<typeof heldOf>>, WireChallenge][] = [];
    for (const name of ["pullSponsored", "pullPayerPays"] as const) {
      const f = { ...V[name], credential: credentialOf(V[name]) } as Form;
      const carrying = async (list: readonly unknown[]) => {
        const payload = { ...f.credential.payload, signature: await resigned(f.credential.payload["signature"] as ViemHex, list) };
        return heldOf({ presented: { ...structuredClone(f.credential), payload } });
      };
      forms.push([name, tempoSplitMemo, carrying, f.placed]);
    }
    // The push form reads the same signed bytes from the transaction the credential names, as fetchPresented wrote them.
    const p = { ...V.push, credential: credentialOf(V.push) } as Form;
    const pushed = async (list: readonly unknown[]) => {
      const raw = await resigned(p.fetched!.raw as ViemHex, list);
      const transaction = keccak256(raw);
      const presented = { ...structuredClone(p.credential), payload: { ...p.credential.payload, hash: transaction } };
      return heldOf({ presented, fetched: { ...p.fetched!, transaction, raw, timestamp: BigInt(V.fixed.now) } });
    };
    forms.push(["push", tempoSplitMemoPush, pushed, p.placed]);
    const txMalformed = { refused: true, code: "tempo/tx-malformed" };
    const answers: unknown[] = [];
    const expected: unknown[] = [];
    for (const [name, codec, carrying, placed] of forms) {
      const control = await carrying([[...tuple, entrySignature]]);
      expect([name, await codec.bound(control)]).toEqual([name, H]);
      // The re-signed control names the stock client's own account, so a refusal below is the entry's, not the signature's.
      expect([name, await codec.reference(control, placed as never)]).toEqual([name, expect.objectContaining({ payer: "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266" })]);
      for (const [form, sig] of [
        ["the node's 0x05 signature", five],
        ["a keychain signature of type 0x03", keychainV1],
      ] as const) {
        const c = await carrying([[...tuple, sig]]);
        answers.push([name, form, "bound", await codec.bound(c)], [name, form, "reference", await codec.reference(c, placed as never)]);
        expected.push([name, form, "bound", txMalformed], [name, form, "reference", txMalformed]);
      }
    }
    expect(answers).toEqual(expected);
  });

  it("the sponsored pull is the 0x78 envelope and the payer-paid pull the 0x76 one, as the stock signer sends them", () => {
    expect(V.pullSponsored.viem.type).toBe("0x78");
    expect(V.pullPayerPays.viem.type).toBe("0x76");
  });

  it("pairingsOf answers each challenge as the profile's rules 2 to 4 state", () => {
    for (const row of V.challenges as { case: string; offer: WireChallenge; expect: unknown }[]) {
      expect([row.case, pairingsOf(row.offer as never)]).toEqual([row.case, row.expect]);
    }
  });

  it("advertise refuses an offer that does not name feePayer, and on pull one whose modes are not [\"pull\"]", () => {
    const pull = V.pullSponsored as Form;
    const request = JSON.parse(Buffer.from(pull.offer.request, "base64url").toString("utf8"));
    const without = { ...pull.offer, request: Buffer.from(JSON.stringify({ ...request, methodDetails: { chainId: 42431, supportedModes: ["pull"] } })).toString("base64url") };
    expect(tempoSplitMemo.advertise([without] as never, H as never, LINK, without as never, 0)).toEqual({ refused: true, code: "mpp/fee-payer-unnamed" });
    const both = { ...pull.offer, request: Buffer.from(JSON.stringify({ ...request, methodDetails: { chainId: 42431, feePayer: true } })).toString("base64url") };
    expect(tempoSplitMemo.advertise([both] as never, H as never, LINK, both as never, 0)).toEqual({ refused: true, code: "mpp/modes-not-pull" });
    expect(placeSplit([both] as never, H as never, LINK, both as never, 0)).not.toHaveProperty("refused");
  });
});

describe("the push form", () => {
  const f = { ...V.push, credential: credentialOf(V.push) } as Form;
  // A receipt, for the transaction asked, and signed bytes.
  const reader = (receipt: object | null, raw: string | null): EvmSearchReader =>
    ({
      network: "eip155:42431",
      receipt: async (tx: string) => (receipt === null ? null : { transactionHash: tx, ...receipt }),
      raw: async () => raw,
      blockNumber: async () => 100n,
      block: async () => ({ number: 100n, timestamp: 2_000_000_000n }),
    }) as unknown as EvmSearchReader;

  it("fetchPresented reads the named transaction's receipt and signed bytes; bound and reference take nothing before it", async () => {
    expect(await tempoSplitMemoPush.bound(structuredClone(f.credential) as never)).toEqual({ refused: true, code: "tempo/read-first" });
    const read = await tempoSplitMemoPush.fetchPresented(structuredClone(f.credential) as never, reader({ status: 1, blockNumber: 17n, logs: [] }, f.fetched!.raw));
    expect((read as unknown as { [FETCHED]: unknown })[FETCHED]).toEqual({ transaction: f.fetched!.transaction, blockNumber: 17n, logs: [], raw: f.fetched!.raw });
    expect(await tempoSplitMemoPush.bound(read as never)).toBe(H);
  });

  it("a missing receipt or signed bytes is a read to repeat, never a refusal of the payment", async () => {
    expect(await tempoSplitMemoPush.fetchPresented(structuredClone(f.credential) as never, reader(null, f.fetched!.raw))).toEqual({ refused: true, code: "tempo/not-found" });
    expect(await tempoSplitMemoPush.fetchPresented(structuredClone(f.credential) as never, reader({ status: 1, blockNumber: 17n, logs: [] }, null))).toEqual({ refused: true, code: "tempo/not-found" });
  });

  it("reads a hash credential under a challenge that names pull alone, which the pull form refuses", async () => {
    const pullOnly = (V.pullSponsored as Form).placed;
    const c = heldOf({ presented: { ...structuredClone(f.credential), challenge: pullOnly }, fetched: f.fetched });
    expect(pairingsOfPlaced(pullOnly as never)).toEqual([tempoSplitMemo.id]);
    expect(await tempoSplitMemoPush.bound(c)).toBe(H);
    expect(await tempoSplitMemo.bound(c)).toEqual({ refused: true, code: "mpp/credential-type" });
  });

  it("the stock client pays a sponsored charge by no push, and a push that moved under one is read as the chain took it", async () => {
    const sponsored = (o: WireChallenge): WireChallenge => {
      const r = JSON.parse(Buffer.from(o.request, "base64url").toString("utf8"));
      return { ...o, request: Buffer.from(JSON.stringify({ ...r, methodDetails: { ...r.methodDetails, feePayer: true } })).toString("base64url") };
    };
    const pushOnly = sponsored(f.placed);
    await expect(mppxPays(pushOnly, "push", NOW)).rejects.toThrow("Push mode is not supported for a challenge with a fee payer.");
    expect(pairingsOfPlaced(pushOnly as never)).toEqual([]);
    const c = heldOf({ presented: { ...structuredClone(f.credential), challenge: pushOnly }, fetched: f.fetched });
    expect(await tempoSplitMemoPush.bound(c)).toBe(H);
    const own = heldOf({ presented: structuredClone(f.credential), fetched: f.fetched });
    expect(await tempoSplitMemoPush.reference(c, pushOnly as never)).toEqual(await tempoSplitMemoPush.reference(own, f.placed as never));
  });
});
