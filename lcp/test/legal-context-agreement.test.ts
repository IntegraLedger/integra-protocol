// The agreement a payment at coverage `none` follows (read-status rule 7): how each protocol reads, writes and refuses
// `legalContextAgreement` (vectors/legal-context-agreement.json), which the ATR does not record; and how the EVM reads
// hold a payment to it: a payment made before its agreement never reads `settled`.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { encodeFunctionData, encodePacked, parseAbi, toFunctionSelector } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { agreementValue, isRefusal, type AtrHash } from "../src/index.js";
import { TRANSFER_TOPIC, type EvmLog, type EvmReader, type Hex } from "../src/evm.js";
import { EXACT_PERMIT2_PROXY, PERMIT2 } from "../src/internal/evm.js";
import {
  agreementOf as mppAgreementOf,
  challengeBound,
  challengeHash,
  challengeId,
  evmHash,
  evmTransaction,
  issuedDigest as mppIssuedDigest,
  pairingsOf,
  place,
  withAgreement as mppWithAgreement,
  type MppChallenge,
  type MppCredential,
} from "../src/mpp.js";
import { agreementOf, exactErc7710, withAgreement, type PaymentRequired, type PaymentRequirements } from "../src/x402.js";
import { agreedBy, blockHashOf, usedLog } from "./evm-agreed.js";
import { atIssue } from "./evm-blocks.js";
import { readerOf, topicOf, wordOf, abiStringOf, type ChainTx } from "./evm-chain.js";
import { rowsOf } from "./rows.js";

const V = JSON.parse(readFileSync(new URL("../vectors/legal-context-agreement.json", import.meta.url), "utf8"));
const codeOf = (v: unknown): unknown => (isRefusal(v) ? v.code : (v ?? null));
const H = `0x${"cd".repeat(32)}` as AtrHash;
const LINK = "https://atr.seller.example/b3195b1f-4115-46b2-95a3-c9d61d7bfb01";

describe("legal-context-agreement.json", () => {
  for (const row of rowsOf([...V.x402, ...V.x402Refused], "legal-context-agreement.json x402 and x402Refused", { exact: 28 })) {
    it(`x402 agreementOf: ${row.case}`, () => {
      expect(codeOf(agreementOf(row.option))).toEqual(row.expect);
      const { legalContextAgreement: stated, ...rest } = row.option.extra;
      const bare = { ...row.option, extra: rest };
      if (stated !== undefined) expect(codeOf(withAgreement(bare, stated))).toEqual(typeof row.expect === "string" ? row.expect : row.option);
      if (row.expect !== null && typeof row.expect === "object") expect(exactErc7710.unplaced(row.option)).toEqual(Object.keys(rest).length === 0 ? (({ extra: _, ...o }) => o)(row.option) : bare);
    });
  }
  for (const row of rowsOf([...V.mpp, ...V.mppRefused], "legal-context-agreement.json mpp and mppRefused", { exact: 11 })) {
    it(`MPP agreementOf: ${row.case}`, () => {
      expect(codeOf(mppAgreementOf(row.challenge))).toEqual(row.expect);
      if (typeof row.expect === "string") expect(codeOf(pairingsOf(row.challenge))).toBe(row.expect);
      if (row.expect !== null && typeof row.expect === "object") {
        const bare = evmHash.unplaced(row.challenge) as unknown as MppChallenge;
        expect(codeOf(mppAgreementOf(bare))).toBe(null);
        expect(mppWithAgreement(bare, row.expect)).toEqual(row.challenge);
      }
    });
  }
});

const NETWORK = "eip155:84532" as const;
const signer = privateKeyToAccount(`0x${"42".repeat(32)}`);
const PAYER = signer.address.toLowerCase() as Hex;
const PAYEE = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C" as Hex;
const TOKEN = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as Hex;
const OTHER = "0x00000000000000000000000000000000000e15e1" as Hex;
const PAYMENT = `0x${"aa".repeat(32)}` as Hex;
const AGREEMENT = `0x${"a1".repeat(32)}` as Hex;

// ── The offers: an x402 option and an MPP challenge stating an agreement, and the payment or credential each answers.

const OPTION = V.x402.find((r: { expect: unknown }) => r.expect === null).option as PaymentRequirements;
const option7710: PaymentRequirements = { ...OPTION, network: NETWORK, extra: { assetTransferMethod: "erc7710", name: "USDC", version: "2" } };
const x402Payment = (accepted: PaymentRequirements) => ({
  x402Version: 2,
  accepted,
  payload: { delegationManager: `0x${"11".repeat(20)}`, permissionContext: "0x00", delegator: signer.address },
  extensions: { legalContext: { info: { type: "sha256", value: H, legalContextUrl: LINK }, schema: {} } },
});

const CHALLENGE = V.mpp.find((r: { expect: unknown }) => r.expect === null).challenge as MppChallenge;
const placed = (c: MppChallenge): MppChallenge => {
  const out = place([c], H, LINK, c, 0);
  if (isRefusal(out)) throw new Error(out.code);
  return out[0]!;
};
const credential = (c: MppChallenge): MppCredential =>
  ({ challenge: c, source: `did:pkh:eip155:84532:${signer.address}`, payload: { type: "hash", hash: PAYMENT } }) as unknown as MppCredential;

const stating = { transaction: AGREEMENT } as const;
const x402Stating = withAgreement(option7710, stating) as PaymentRequirements;
const mppStating = placed(mppWithAgreement(CHALLENGE, stating) as MppChallenge);

describe("an offer that states the agreement its payment follows", () => {
  const doc = (o: PaymentRequirements): PaymentRequired => ({ x402Version: 2, resource: { url: "https://api.seller.example/v1/quote" }, accepts: [o] }) as unknown as PaymentRequired;
  const malformed = { ...option7710, extra: { ...option7710.extra, legalContextAgreement: { transaction: "0x1" } } } as PaymentRequirements;

  it("x402: advertise keeps it and refuses a malformed one; read passes over an option whose member is malformed", () => {
    const out = exactErc7710.advertise(doc(x402Stating), H, LINK, x402Stating);
    expect(isRefusal(out) ? out.code : out.accepts).toEqual([x402Stating]);
    expect(codeOf(exactErc7710.advertise(doc(malformed), H, LINK, malformed))).toBe("x402/agreement-malformed");
    const placedIn = exactErc7710.advertise(doc(option7710), H, LINK, option7710) as PaymentRequired;
    expect(codeOf(exactErc7710.read({ ...placedIn, accepts: [malformed] }))).toBe("x402/no-payable-option");
  });

  it("x402: reference takes it from the seller's option, and refuses an accepted that changes, drops or adds it", async () => {
    expect(await exactErc7710.reference!(x402Payment(x402Stating) as never, x402Stating)).toMatchObject({ agreement: stating, h: H });
    const at = withAgreement(option7710, { position: { number: "500", hash: blockHashOf(500n) } }) as PaymentRequirements;
    expect(await exactErc7710.reference!(x402Payment(at) as never, at)).toMatchObject(agreedBy(500n));
    for (const accepted of [at, option7710]) expect(codeOf(await exactErc7710.reference!(x402Payment(accepted) as never, x402Stating))).toBe("x402/accepted-not-option");
    expect(codeOf(await exactErc7710.reference!(x402Payment(x402Stating) as never, option7710))).toBe("x402/accepted-not-option");
    expect(codeOf(await exactErc7710.reference!(x402Payment(malformed) as never, malformed))).toBe("x402/agreement-malformed");
    expect(await exactErc7710.reference!(x402Payment(option7710) as never, option7710)).not.toHaveProperty("agreement");
  });

  it("MPP: place keeps it among the seller's members, and unplaced gives the challenge the ATR holds, without it", async () => {
    expect(mppAgreementOf(mppStating)).toEqual(stating);
    const held = evmHash.unplaced(mppStating) as unknown as MppChallenge;
    expect(mppAgreementOf(held)).toBeUndefined();
    expect(await mppIssuedDigest(held)).toBe(await mppIssuedDigest(CHALLENGE));
  });

  // The server's two checks (mpp-charge.md rule 10): the id, and the digest it recorded for the challenge it sent. lcp's
  // id is made from H and covers nothing in `opaque`, so an echo that edits the agreement is caught by the digest.
  it("MPP: the recorded digest refuses an echo that states another agreement, earlier or later, or none, under the same id", async () => {
    const at = (n: bigint) => placed(mppWithAgreement(CHALLENGE, { position: { number: n.toString(), hash: blockHashOf(n) } }) as MppChallenge);
    const sent = at(500n);
    const recorded = await mppIssuedDigest(sent);
    for (const echoed of [at(100n), at(900n), placed(CHALLENGE)]) {
      expect(challengeBound(credential(echoed), sent.id!)).toMatchObject({ h: H });
      expect(await mppIssuedDigest(echoed)).not.toBe(recorded);
    }
    expect(await mppIssuedDigest(sent)).toBe(recorded);
  });

  it("MPP: reference takes it from the seller's challenge, with H and the realm, and refuses an echo that changes, drops or adds it", async () => {
    for (const codec of [evmHash, evmTransaction]) {
      const types = codec === evmHash ? ["hash"] : ["transaction"];
      const bare = { ...CHALLENGE, request: Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(CHALLENGE.request, "base64url").toString()), methodDetails: { chainId: 84532, credentialTypes: types } })).toString("base64url") };
      const held = placed(mppWithAgreement(bare, stating) as MppChallenge);
      expect(await codec.reference(credential(held), held)).toMatchObject({ agreement: stating, h: H, realm: CHALLENGE.realm });
      const at = placed(mppWithAgreement(bare, { position: { number: "500", hash: blockHashOf(500n) } }) as MppChallenge);
      expect(await codec.reference(credential(at), at)).toMatchObject(agreedBy(500n));
      for (const echoed of [at, placed(bare)]) expect(codeOf(await codec.reference(credential(echoed), held))).toBe("mpp/challenge-not-option");
      expect(codeOf(await codec.reference(credential(held), placed(bare)))).toBe("mpp/challenge-not-option");
    }
  });
});

// ── The reads: a payment in block 300, and its agreement where each test places it.

const PAID: EvmLog = { address: TOKEN, topics: [TRANSFER_TOPIC, topicOf(PAYER), topicOf(PAYEE)], data: wordOf(10000n) };
const payment: ChainTx = { hash: PAYMENT, block: 300n, status: 1, logs: [PAID], from: PAYER, to: TOKEN, input: "0x" };
const agreement = (block: bigint, over: Partial<ChainTx>): ChainTx => ({ hash: AGREEMENT, block, status: 1, logs: [], from: OTHER, to: OTHER, ...over });
const reader = (txs: readonly ChainTx[], call?: (to: Hex, data: Hex, block: bigint) => Hex): EvmReader =>
  ({ ...readerOf({ network: NETWORK, heads: { finalized: 900n, safe: 950n, latest: 1000n }, time: (b) => b, txs, ...(call === undefined ? {} : { call }) }), archival: true }) as unknown as EvmReader;
const QUERY = { act: "payment", finality: "finalized" } as const;

/** The three EVM reads at coverage `none`, each over the offer it answers, stating the agreement given or none. */
const READS: readonly (readonly [string, (stated: Parameters<typeof withAgreement>[1] | undefined, r: EvmReader, position?: bigint) => Promise<unknown>])[] = [
  [
    "x402/exact/eip155/erc7710",
    async (stated, r, position) => {
      const o = stated === undefined ? option7710 : (withAgreement(option7710, stated) as PaymentRequirements);
      const ref = await exactErc7710.reference!(x402Payment(o) as never, o);
      return exactErc7710.status!({ ...ref, transaction: PAYMENT, ...(position === undefined ? {} : { position: atIssue(position) }) } as never, r, QUERY as never);
    },
  ],
  ...([["mpp/charge/evm/hash", evmHash], ["mpp/charge/evm/transaction", evmTransaction]] as const).map(
    ([id, codec]): (typeof READS)[number] => [
      id,
      async (stated, r, position) => {
        const types = id === "mpp/charge/evm/hash" ? ["hash"] : ["transaction"];
        const bare = { ...CHALLENGE, request: Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(CHALLENGE.request, "base64url").toString()), methodDetails: { chainId: 84532, credentialTypes: types } })).toString("base64url") };
        const c = placed(stated === undefined ? bare : (mppWithAgreement(bare, stated) as MppChallenge));
        const ref = await codec.reference(credential(c), c);
        return codec.status({ ...ref, ...(position === undefined ? {} : { position: atIssue(position) }) } as never, r as never, QUERY as never);
      },
    ],
  ),
];

for (const [id, read] of READS) {
  describe(`${id}: a payment is settled only after its agreement`, () => {
    const unshown = { state: "pending", reason: "agreement-unshown", transaction: PAYMENT, position: 300n, rangeLeft: false, foreign: [] };
    const position = (n: bigint) => ({ position: { number: n.toString(), hash: blockHashOf(n) } });

    it("an old payment, in block 300, named for a sale whose agreement settled by block 500, is never settled", async () => {
      // The position at issue, 200, lies before the payment, and with none the read has no position at all: neither is
      // the bound, and neither settles it. `through` is a final block at coverage `none` too: the final head the call
      // reached, 900, not the latest, 1000 (read-status rules 13 and 17).
      for (const issued of [200n, undefined]) {
        expect(await read(undefined, reader([payment]), issued)).toMatchObject(unshown);
        expect(await read(position(500n), reader([payment]), issued)).toMatchObject({ state: "failed", reason: "before-position", transaction: PAYMENT, through: 900n });
        expect(await read(position(299n), reader([payment]), issued)).toMatchObject({ state: "settled", transaction: PAYMENT });
      }
    });

    it("by the agreement's own transaction: an authorization of the payer's whose nonce is the agreement's value", async () => {
      const logs = [usedLog(TOKEN, PAYER, (await agreementValue(H)) as Hex)];
      expect(await read(stating, reader([payment, agreement(299n, { logs })]))).toMatchObject({ state: "settled" });
      expect(await read(stating, reader([payment, agreement(500n, { logs })]))).toMatchObject({ state: "failed", reason: "before-position" });
      // In the payment's own block, by the two receipts' indexes; with either unread, nothing orders them.
      const inBlock = (mine: number | undefined, its: number | undefined) =>
        reader([{ ...payment, ...(mine === undefined ? {} : { index: mine }) }, agreement(300n, { logs, ...(its === undefined ? {} : { index: its }) })]);
      expect(await read(stating, inBlock(4, 3))).toMatchObject({ state: "settled" });
      expect(await read(stating, inBlock(3, 4))).toMatchObject({ state: "failed", reason: "before-position" });
      for (const [a, b] of [[undefined, 3], [4, undefined], [undefined, undefined]]) expect(await read(stating, inBlock(a, b))).toMatchObject(unshown);
      // A receipt's index out of the reader's form is none.
      expect(await read(stating, inBlock(null as never, 3))).toMatchObject(unshown);
    });

    it("one transaction that holds both the agreement and the payment is settled, the payment being no earlier; by its block, failed", async () => {
      const both = { ...payment, index: 3, logs: [PAID, usedLog(TOKEN, PAYER, (await agreementValue(H)) as Hex)] };
      expect(await read({ transaction: PAYMENT }, reader([both]))).toMatchObject({ state: "settled", transaction: PAYMENT });
      expect(await read(position(300n), reader([both]))).toMatchObject({ state: "failed", reason: "before-position" });
    });

    it("an agreement's transaction the endpoint holds no receipt for is history-gap where it refuses the block at the position at issue", async () => {
      const pruned = (lowest: bigint): EvmReader =>
        ({ ...readerOf({ network: NETWORK, heads: { finalized: 900n, safe: 950n, latest: 1000n }, time: (b) => b, txs: [payment], lowest }) }) as unknown as EvmReader;
      expect(await read(stating, pruned(250n), 200n)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
      expect(await read(stating, pruned(200n), 200n)).toMatchObject(unshown);
      // So is the block an agreement settled by, where the endpoint refuses it.
      expect(await read(position(200n), pruned(250n))).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    });

    it("by an agreement's transaction that is no agreement of the payer's under H, final: agreement-unshown", async () => {
      const value = (await agreementValue(H)) as Hex;
      const at = (over: Partial<ChainTx>, block = 299n) => reader([payment, agreement(block, over)]);
      // Not found; above the final block; reverted; under H itself, which is a payment's nonce; another account's.
      expect(await read(stating, reader([payment]))).toMatchObject(unshown);
      expect(await read(stating, at({ logs: [usedLog(TOKEN, PAYER, value)] }, 901n))).toMatchObject(unshown);
      expect(await read(stating, at({ logs: [usedLog(TOKEN, PAYER, value)], status: 0 }))).toMatchObject(unshown);
      expect(await read(stating, at({ logs: [usedLog(TOKEN, PAYER, H)] }))).toMatchObject(unshown);
      expect(await read(stating, at({ logs: [usedLog(TOKEN, OTHER, value)] }))).toMatchObject(unshown);
      // The payment's own transaction, named as the agreement: it carries no H.
      expect(await read({ transaction: PAYMENT }, reader([payment]))).toMatchObject(unshown);
    });

    it("an authorization on another token counts only where the payer's signature verifies in that token's domain, read at the final block", async () => {
      const FAKE = "0x00000000000000000000000000000000000000f0" as Hex;
      const nonce = (await agreementValue(H)) as Hex;
      const message = { from: signer.address, to: PAYEE, value: 0n, validAfter: 0n, validBefore: 2_000_000_000n, nonce };
      const types = { TransferWithAuthorization: [["from", "address"], ["to", "address"], ["value", "uint256"], ["validAfter", "uint256"], ["validBefore", "uint256"], ["nonce", "bytes32"]].map(([name, type]) => ({ name: name!, type: type! })) };
      const domain = { name: "Other Dollar", version: "1", chainId: 84532, verifyingContract: FAKE };
      const signature = await signer.signTypedData({ domain, types, primaryType: "TransferWithAuthorization", message });
      const stranger = await privateKeyToAccount(`0x${"43".repeat(32)}`).signTypedData({ domain, types, primaryType: "TransferWithAuthorization", message });
      const abi = parseAbi(["function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)"]);
      const asked: bigint[] = [];
      const call = (_to: Hex, data: Hex, block: bigint): Hex => {
        asked.push(block);
        // A node that keeps recent state alone: the agreement's own block, 100, is state it no longer holds.
        if (block < 800n) throw Object.assign(new Error("missing trie node"), { name: "ReaderError", kind: "history" });
        if (data.startsWith(toFunctionSelector("function name()"))) return abiStringOf("Other Dollar");
        if (data.startsWith(toFunctionSelector("function version()"))) return abiStringOf("1");
        throw new Error("execution reverted");
      };
      const tx = (s: Hex): ChainTx =>
        agreement(100n, { to: FAKE, logs: [usedLog(FAKE, PAYER, nonce)], input: encodeFunctionData({ abi, functionName: "transferWithAuthorization", args: [message.from, message.to, 0n, 0n, 2_000_000_000n, nonce, s] }) });
      expect(await read(stating, reader([payment, tx(signature)], call))).toMatchObject({ state: "settled" });
      expect(new Set(asked)).toEqual(new Set([900n]));
      expect(await read(stating, reader([payment, tx(stranger)], call))).toMatchObject(unshown);
    });

    it("the position's block under another hash is position-mismatch; above the final block, agreement-unshown", async () => {
      expect(await read({ position: { number: "200", hash: `0x${"ee".repeat(32)}` } }, reader([payment]))).toEqual({ state: "unreadable", reason: "position-mismatch", foreign: [] });
      expect(await read(position(901n), reader([payment]))).toMatchObject(unshown);
    });
  });
}

describe("the agreements each protocol's EVM pairings write", () => {
  const [, x402Read] = READS[0]!;
  const [, mppRead] = READS[1]!;

  it("MPP's: an authorization whose nonce is the hash of a challenge of the sale's realm whose id carries H, at any of its positions", async () => {
    const at = (position: number, realm: string) => reader([payment, agreement(299n, { logs: [usedLog(TOKEN, PAYER, challengeHash(challengeId(H, position) as string, realm))] })]);
    for (const position of [0, 1, 31]) expect(await mppRead(stating, at(position, CHALLENGE.realm))).toMatchObject({ state: "settled" });
    expect(await mppRead(stating, at(1, "another.example"))).toMatchObject({ state: "pending", reason: "agreement-unshown" });
    expect(await x402Read(stating, at(1, CHALLENGE.realm))).toMatchObject({ state: "pending", reason: "agreement-unshown" });
  });

  // The call that settles an agreement over Permit2, as the proxy's ABI encodes it, and the node's answers for it: the
  // owner's bit for the agreement's value, set or not, asked of Permit2 at the finalized block alone.
  const abi = parseAbi(["function settle(((address token, uint256 amount) permitted, uint256 nonce, uint256 deadline) permit, address owner, (address to, uint256 validAfter) witness, bytes signature)"]);
  const settling = (owner: Hex, nonce: bigint): Hex =>
    encodeFunctionData({ abi, functionName: "settle", args: [{ permitted: { token: TOKEN, amount: 7n }, nonce, deadline: 2_000_000_000n }, owner, { to: PAYEE, validAfter: 0n }, "0x00"] });
  const moved = (from: Hex, amount: bigint, token: Hex = TOKEN): EvmLog => ({ address: token, topics: [TRANSFER_TOPIC, topicOf(from), topicOf(PAYEE)], data: wordOf(amount) });
  const proxied = async (over: Partial<ChainTx>, spent = true) => {
    const value = BigInt(await agreementValue(H));
    const call = (to: Hex, data: Hex, block: bigint): Hex => {
      if (block !== 900n) throw Object.assign(new Error("missing trie node"), { name: "ReaderError", kind: "history" });
      if (to.toLowerCase() !== PERMIT2.toLowerCase()) throw new Error("execution reverted");
      // nonceBitmap(owner, word): the one bit the agreement's value names.
      const word = BigInt(`0x${data.slice(74)}`);
      return wordOf(spent && word === value >> 8n ? 1n << (value & 0xffn) : 0n);
    };
    return x402Read(stating, reader([payment, agreement(299n, over)], call));
  };

  it("x402's over Permit2: the transaction's own call of the exact proxy, the payer's transfer of what it names, and the payer's bit spent", async () => {
    const value = BigInt(await agreementValue(H));
    const good: Partial<ChainTx> = { to: EXACT_PERMIT2_PROXY as Hex, input: settling(PAYER, value), logs: [moved(PAYER, 7n)] };
    expect(await proxied(good)).toMatchObject({ state: "settled" });
    for (const over of [
      { ...good, input: settling(OTHER, value) },
      { ...good, input: settling(PAYER, BigInt(H)) },
      // A contract's call of the proxy, whose inner call can fail and the transaction succeed, shows nothing.
      { ...good, to: OTHER, input: encodePacked(["bytes4", "bytes"], ["0xcafe0000", settling(PAYER, value)]) },
      // Another account's transfer, another amount's or another token's; and a call that reverted.
      { ...good, logs: [moved(OTHER, 7n)] },
      { ...good, logs: [moved(PAYER, 8n)] },
      { ...good, logs: [moved(PAYER, 7n, OTHER)] },
      { ...good, status: 0 as const },
    ]) {
      expect(await proxied(over)).toMatchObject({ state: "pending", reason: "agreement-unshown" });
    }
    expect(await proxied(good, false)).toMatchObject({ state: "pending", reason: "agreement-unshown" });
  });

  // On a chain the proxy is not deployed on, a transaction any account sends to its address, with any calldata, succeeds
  // and does nothing (`eth_call` on Linea, Gnosis, Berachain, Sonic and zkSync Era, 2026-12-11).
  it("x402's over Permit2: a call anyone made to the proxy's address on a chain where it holds no code is no agreement", async () => {
    const forged = { from: OTHER, to: EXACT_PERMIT2_PROXY as Hex, input: settling(PAYER, BigInt(await agreementValue(H))), logs: [] };
    for (const spent of [false, true]) expect(await proxied(forged, spent)).toMatchObject({ state: "pending", reason: "agreement-unshown" });
  });
});
