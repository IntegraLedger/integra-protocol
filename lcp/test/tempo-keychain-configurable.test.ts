// A Tempo payment signed by a configurable access key (TIP-1111, Tempo T14): a keychain V2 signature, `0x04` ‖ the
// parent account ‖ a configurable account signature, `0x05` ‖ rlp([delegate, config, approvals]), whose owners approve
// keccak256(0x04 ‖ sig_hash ‖ parent) for the delegate. Tempo's node reads the parent as the sender and the delegate as
// the access key, once the owners' quorum is verified (tempoxyz/tempo `tempo/v1.19.3`
// crates/primitives/src/transaction/tt_signature.rs:497-515, :795-833, :925-944; configurable_account/mod.rs:351-381,
// :767-778). The `stock` member of vectors/tempo-transactions.json is what stock mppx 0.22.10's Tempo charge client, on
// viem 2.58.10, signs offline for the profile's split-memo challenge with such a key; its oracle is
// test/tempo-keychain-configurable-oracle.ts. With WRITE_TEMPO_STOCK=1 the first test writes the member from the oracle
// instead of comparing it, byte for byte. Each control is one edit of the stock bytes the node would refuse.
import { readFileSync, writeFileSync } from "node:fs";
import { concat, fromRlp, keccak256, toRlp, type Hex as ViemHex } from "viem";
import { describe, expect, it } from "vitest";
import { bytesOf, type Hex } from "../src/evm-abi.js";
import { authorizationSignatures, tempoSender, tempoSignature } from "../src/internal/tempo-envelope.js";
import { tempoSplitMemo } from "../src/mpp-tempo.js";
import { withMember } from "./eip155-tempo-mpp-opening-oracle.js";
import { keychainConfigurableStock, type KeychainConfigurable } from "./tempo-keychain-configurable-oracle.js";

const FILE = new URL("../vectors/tempo-transactions.json", import.meta.url);
const WRITE = process.env["WRITE_TEMPO_STOCK"] === "1";
const ABOUT =
  "Constructed, never on chain: what stock mppx 0.22.10's Tempo charge client, on viem 2.58.10, signs offline, in pull mode, for the split-memo challenge the profile mpp/charge/tempo/split-memo places (feePayer false), from an account whose access key is a configurable account (TIP-1111, Tempo T14): the parent, the sender, is the published Anvil development key #0's account; the delegate, the configurable account the access key names, has development keys #1 and #2 as owners of weight 1 at threshold 2, version 0, salt 0x…111101. Its oracle is test/tempo-keychain-configurable-oracle.ts, which fixes the clock at 1790000000 and every random byte at 0x11 and answers the client's JSON-RPC calls with fixed values. `signed` is the 0x76 transaction the credential carries, signed with a keychain V2 signature whose approval is the delegate's 0x05 signature; `facts` is what viem 2.58.10's own Tempo reader reads of it. No node has included it: the parent's grant of the access key is taken as registered.";

const member = (): { about: string; keychainConfigurable: KeychainConfigurable } =>
  JSON.parse(readFileSync(FILE, "utf8")).stock;
const malformed = { refused: true, code: "tempo/tx-malformed" };

/** The stock transaction's RLP items, as viem's `fromRlp` gives them. */
const itemsOf = (signed: Hex): unknown[] => fromRlp(`0x${signed.slice(4)}` as ViemHex) as unknown[];
const encode = (items: unknown[]): Uint8Array => bytesOf(`0x76${toRlp(items as never).slice(2)}`)!;
/** The stock signature's parts: the parent, and the delegate's account, config and approvals. */
function partsOf(signed: Hex): { parent: ViemHex; account: ViemHex; config: unknown[]; approvals: ViemHex[] } {
  const sig = itemsOf(signed).at(-1) as ViemHex;
  const [account, config, approvals] = fromRlp(`0x${sig.slice(46)}` as ViemHex) as [ViemHex, unknown[], ViemHex[]];
  return { parent: `0x${sig.slice(4, 44)}`, account, config, approvals };
}
/** The stock transaction with its sender signature made of `parent` and the delegate's parts given. */
function withKeychain(signed: Hex, parts: { type?: string; parent?: ViemHex; account?: ViemHex; config?: unknown[]; approvals?: ViemHex[] }): Uint8Array {
  const p = { ...partsOf(signed), ...parts };
  const inner = `05${toRlp([p.account, p.config, p.approvals] as never).slice(2)}`;
  const items = itemsOf(signed);
  items[items.length - 1] = `0x${parts.type ?? "04"}${p.parent.slice(2)}${inner}`;
  return encode(items);
}

describe("vectors/tempo-transactions.json `stock`", () => {
  it("is the oracle's output, byte for byte", { timeout: 60_000 }, async () => {
    const text = readFileSync(FILE, "utf8");
    const built = withMember(text, "stock", { about: ABOUT, keychainConfigurable: await keychainConfigurableStock() });
    if (WRITE) writeFileSync(FILE, built);
    else expect(text).toBe(built);
  });
});

describe.skipIf(WRITE)("a configurable access key's keychain V2 signature (the stock member)", () => {
  const s = () => member().keychainConfigurable;
  const wire = () => bytesOf(s().signed)!;

  it("is the form the member states: a keychain V2 signature around the delegate's 0x05 signature, two approvals", () => {
    const { facts } = s();
    expect(facts.signature).toMatchObject({ type: "keychain", version: "v2", inner: "configurable" });
    expect(facts.signature.userAddress.toLowerCase()).toBe(facts.parent.toLowerCase());
    expect(facts.signature.account.toLowerCase()).toBe(facts.delegate.toLowerCase());
    expect(facts.approvals).toEqual({ count: 2, forms: ["secp256k1", "secp256k1"] });
    expect(facts.config.threshold).toBe(2);
    const p = partsOf(s().signed);
    expect(p.parent.toLowerCase()).toBe(facts.parent.toLowerCase());
    expect(p.account.toLowerCase()).toBe(facts.delegate.toLowerCase());
  });

  it("tempoSignature reads the parent as the sender and the delegate as the access key, as Tempo's node does", () => {
    const { facts } = s();
    expect(tempoSignature(wire())).toEqual({ sender: facts.parent.toLowerCase(), key: facts.delegate.toLowerCase() });
    expect(tempoSender(wire())).toBe(facts.parent.toLowerCase());
  });

  it("mpp/charge/tempo/split-memo: bound gives H, and reference names the parent as the payer", async () => {
    const { facts, credential, placed } = s();
    expect(await tempoSplitMemo.bound(structuredClone(credential))).toBe(facts.h);
    // What the sender signed, the fee payer's slot empty, followed by the sender: the expiring nonce hash, computed here
    // with viem's RLP and keccak256 from the signed transaction's own items.
    const items = itemsOf(s().signed);
    const signed = keccak256(concat([`0x76${toRlp(items.slice(0, -1) as never).slice(2)}`, facts.parent as ViemHex]));
    const request = JSON.parse(Buffer.from(placed.request, "base64url").toString("utf8")) as { recipient: string; currency: string };
    expect(await tempoSplitMemo.reference(structuredClone(credential), placed as never)).toEqual({
      network: `eip155:${facts.chainId}`,
      payer: facts.parent.toLowerCase(),
      payee: request.recipient.toLowerCase(),
      currency: request.currency.toLowerCase(),
      h: facts.h,
      validBefore: facts.validBefore,
      nonce: { key: facts.nonceKey, value: facts.nonce },
      signed,
    });
  });

  it("the signature re-encoded unchanged reads the same; each edit the node refuses is tempo/tx-malformed", () => {
    const { signed, facts } = s();
    const p = partsOf(signed);
    const other = "0x000000000000000000000000000000000000dead" as ViemHex;
    expect(tempoSignature(withKeychain(signed, {}))).toEqual({ sender: facts.parent.toLowerCase(), key: facts.delegate.toLowerCase() });
    const cases: [string, Uint8Array][] = [
      // The owners approve the parent's own digest: another parent gives another digest, whose signers are no owners.
      ["another parent", withKeychain(signed, { parent: other })],
      ["the approvals' signers not ascending", withKeychain(signed, { approvals: [...p.approvals].reverse() })],
      ["one approval, below the threshold", withKeychain(signed, { approvals: [p.approvals[0]!] })],
      ["the config at version 1, which the approvals did not sign", withKeychain(signed, { config: [p.config[0], "0x01", ...p.config.slice(2)] })],
      ["the threshold at 3, above the owners' weights", withKeychain(signed, { config: [p.config[0], p.config[1], "0x03", p.config[3]] })],
      ["a keychain V1 signature (0x03) around it", withKeychain(signed, { type: "03" })],
    ];
    for (const [name, w] of cases) expect(tempoSender(w), name).toEqual(malformed);
    // The same approvals as the sender's own 0x05 signature: they approve the keychain digest, not sig_hash.
    const items = itemsOf(signed);
    items[items.length - 1] = `0x05${toRlp([p.account, p.config, p.approvals] as never).slice(2)}`;
    expect(tempoSender(encode(items)), "the approvals as a configurable account's own signature").toEqual(malformed);
  });

  it("the stock client signs no fee token for an access key, as the split-memo profile's rule 5 states", () => {
    expect(s().facts.feeToken).toBeNull();
    const profile = readFileSync(new URL("../profiles/mpp-charge-tempo-split-memo.md", import.meta.url), "utf8");
    expect(profile).toContain("for an access key, whose spending limits may not cover another token");
  });

  it("an authorization list entry signed so is tempo/tx-malformed: the node refuses one signed or wrapped by a configurable account", () => {
    const { signed } = s();
    const items = itemsOf(signed);
    const sig = items.at(-1) as ViemHex;
    items[12] = [["0xa5bf", "0x000000000000000000000000000000000000beef", "0x", sig]];
    expect(authorizationSignatures(encode(items))).toEqual(malformed);
    items[12] = [["0xa5bf", "0x000000000000000000000000000000000000beef", "0x", `0x04${"11".repeat(20)}${"22".repeat(65)}`]];
    expect(authorizationSignatures(encode(items))).toHaveLength(1);
  });
});
