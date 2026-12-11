// An EVM answer read by a transaction's hash is held to the hash asked. `eth_getTransactionReceipt` names its receipt's
// transaction by `transactionHash`, and `eth_getTransactionByHash` its transaction by `hash`; a node, a proxy, or a
// batched JSON-RPC answer matched to another request's id can answer another transaction's. Read as the one asked, it
// makes another transaction's logs or calldata that transaction's: a wrong `settled`, or H recovered from a transaction
// the input does not name. Such an answer is out of the reader's form, `unparseable` (read-status rule 19), or the
// recover's own refusal, `evm/unreadable`. Constructed ledgers (evm-chain.ts, eip155-tempo-mpp-ledger.ts); the logs and
// calls encoded with viem 2.57.4 over EIP-3009's and ERC-20's events and draft-evm-session-00's `close`.
import { readFileSync } from "node:fs";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import type { EvmReader, Hex } from "../src/evm.js";
import { mppNamedStatus } from "../src/internal/mpp-evm-read.js";
import { sessionEvm, sessionStatus, type SessionRef } from "../src/mpp.js";
import { exactEip3009 } from "../src/x402.js";
import { ledgerReader } from "./eip155-tempo-mpp-ledger.js";
import { readerOf, wordOf, type Chain, type ChainTx } from "./evm-chain.js";
import { challenge } from "./mpp-fixtures.js";
import { issuedAt } from "./evm-blocks.js";
import { UNSERVED_EVM } from "./unserved.js";

const NETWORK = "eip155:84532" as const;
const PAYER = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266" as Hex;
const PAYEE = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as Hex;
const STRANGER = "0x00000000000000000000000000000000000e15e1" as Hex;
const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const H = `0x${"ba".repeat(32)}` as Hex;
/** The transaction the input names, and the payer's payment, whose answers the endpoint gives for it. */
const T1 = `0x${"11".repeat(32)}` as Hex;
const T2 = `0x${"22".repeat(32)}` as Hex;
const FINAL = { act: "payment", finality: "finalized" } as const;
const unparseable = { state: "unreadable", reason: "unparseable", foreign: [] };

const EVENTS = parseAbi([
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
const transfer = (from: Hex, to: Hex) => ({
  address: ASSET,
  topics: encodeEventTopics({ abi: EVENTS, eventName: "Transfer", args: { from, to } }) as Hex[],
  data: encodeAbiParameters([{ type: "uint256" }], [10_000n]) as Hex,
});
/** The payer's use of H paying the payee, in block 1010. */
const payment: ChainTx = {
  hash: T2,
  block: 1010n,
  status: 1,
  from: STRANGER,
  to: ASSET,
  logs: [
    { address: ASSET, topics: encodeEventTopics({ abi: EVENTS, eventName: "AuthorizationUsed", args: { authorizer: PAYER, nonce: H } }) as Hex[], data: "0x" },
    transfer(PAYER, PAYEE),
  ],
};
/** A stranger's transaction in block 1005 that moved nothing: the transaction the input names. */
const unrelated: ChainTx = { hash: T1, block: 1005n, status: 1, from: STRANGER, to: STRANGER, logs: [] };

/** `reader`, but answering `swap`'s receipt and transaction, as the endpoint holds them, when asked for `asked`. */
function answeringFor<R extends EvmReader>(reader: R, asked: Hex, swap: Hex, seen: string[]): R {
  return {
    ...reader,
    receipt: async (tx: Hex) => (tx.toLowerCase() === asked ? (seen.push(`receipt ${tx}`), reader.receipt(swap)) : reader.receipt(tx)),
    transaction: async (tx: Hex) => (tx.toLowerCase() === asked ? (seen.push(`transaction ${tx}`), reader.transaction(swap)) : reader.transaction(tx)),
  };
}

describe("x402/exact/eip155/eip3009: the receipt of the transaction the reference names, answered for another", () => {
  const ref = {
    network: NETWORK,
    payee: PAYEE,
    h: H,
    asset: ASSET,
    payer: PAYER,
    validBefore: "1790000060",
    presented: { token: ASSET, from: PAYER, to: PAYEE, value: "10000", nonce: H },
    transaction: T1,
  };
  const chain: Chain = {
    network: NETWORK,
    heads: { finalized: 1040n, safe: 1045n, latest: 1050n },
    time: (b) => 1_700_000_000n + b,
    txs: [unrelated, payment],
    call: async (_to, data, block) => {
      // `authorizationState(payer, H)`: used from the payment's block.
      if (data.startsWith("0xe94a0102")) return wordOf(block >= 1010n ? 1n : 0n);
      throw new Error("execution reverted");
    },
  };
  const query = FINAL;

  it("is unparseable, never settled on the other transaction's logs as the one named", async () => {
    // The endpoint that answers each transaction's own receipt: the payment settles under its own hash.
    expect(await exactEip3009.status(issuedAt(ref as never, 900n), readerOf(chain), query as never)).toMatchObject({ state: "settled", transaction: T2 });
    const seen: string[] = [];
    const reader = answeringFor(readerOf(chain), T1, T2, seen);
    expect(await exactEip3009.status(issuedAt(ref as never, 900n), reader, query as never)).toEqual(unparseable);
    expect(seen).toContain(`receipt ${T1}`);
  });

  it("recover refuses it, evm/unreadable, never recovering H from the other transaction's logs", async () => {
    const seen: string[] = [];
    const reader = answeringFor(readerOf(chain), T1, T2, seen);
    expect(await exactEip3009.recover({ network: NETWORK, tx: T1, option: { asset: ASSET } } as never, reader)).toEqual({
      refused: true,
      code: "evm/unreadable",
    });
    expect(seen).toEqual([`receipt ${T1}`]);
  });
});

describe("mpp/charge/evm/hash: the transaction the credential names, answered for another", () => {
  it("is unparseable, never settled on the other transaction's receipt and sender as the one named", async () => {
    const ledger = ledgerReader({
      network: NETWORK,
      heads: { finalized: 40n, safe: 45n, latest: 50n },
      txs: [
        { hash: T1, block: 10n, status: 1, from: STRANGER, to: STRANGER, input: "0x", logs: [] },
        { hash: T2, block: 20n, status: 1, from: PAYER, to: ASSET, input: "0x", logs: [transfer(PAYER, PAYEE)] },
      ],
    });
    const ref = { network: NETWORK, payee: PAYEE, payer: PAYER, transaction: T1 } as const;
    // The endpoint that answers each transaction's own: the named transaction moved nothing to the payee.
    expect(await mppNamedStatus(ref, ledger, FINAL)).not.toMatchObject({ state: "settled" });
    const seen: string[] = [];
    expect(await mppNamedStatus(ref, answeringFor(ledger, T1, T2, seen), FINAL)).toEqual(unparseable);
    expect(seen).toContain(`receipt ${T1}`);
  });
});

describe("mpp/session/evm: the close's transaction, its body answered for another", () => {
  const E = JSON.parse(readFileSync(new URL("../vectors/mpp-session-evm.json", import.meta.url), "utf8"));
  const f = E.fixed;
  const channel = E.ES1.expectChannelId as Hex;
  const ref = sessionEvm.closeRef(challenge("evm", "session", f.request), channel) as SessionRef;
  const close = encodeFunctionData({
    abi: parseAbi(["function close(bytes32 channelId, uint128 cumulativeAmount, bytes signature)"]),
    functionName: "close",
    args: [channel, 5n, "0x"],
  });
  // T1, a transaction that succeeded and moved nothing; T2, the payer's close of the channel on the escrow.
  const reader = (seen: string[]): EvmReader => ({
    ...UNSERVED_EVM,
    network: NETWORK,
    receipt: async (tx) => (seen.push(`receipt ${tx}`), { transactionHash: tx, status: 1, blockNumber: 90n, logs: [] }),
    blockNumber: async (tag) => (tag === "finalized" ? 100n : 105n),
    transaction: async (tx) => {
      seen.push(`transaction ${tx}`);
      return tx.toLowerCase() === T1
        ? { hash: T2, from: f.payer as Hex, to: f.escrow as Hex, input: close }
        : { hash: tx, from: STRANGER, to: STRANGER, input: "0x" };
    },
    call: async () => {
      throw new Error("the close read makes no eth_call");
    },
  });

  it("is unparseable, never settled on the other transaction's call as the close", async () => {
    const seen: string[] = [];
    expect(await sessionStatus({ ...ref, transaction: T1 }, reader(seen), FINAL)).toEqual(unparseable);
    expect(seen).toEqual([`receipt ${T1}`, `transaction ${T1}`]);
  });
});
