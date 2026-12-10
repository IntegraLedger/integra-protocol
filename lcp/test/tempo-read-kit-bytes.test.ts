// The read kit's Tempo ledgers hold only bytes a chain holds: its transactions of another kind are EIP-1559
// transactions signed with a published development key, and those the read cannot decode are real Tempo transactions,
// signed with a keychain signature of type 0x03, which Tempo's node took before T1C and refuses from it, as lcp does in
// the ledger's blocks, which are past T1C (test/read-kit/forms/eip155-tempo-mpp-tempo.ts). They were bytes no chain
// holds: `0x02` followed by 40 bytes of 0xab and the transaction's name, and `0x76` followed by eight bytes of 0xc1 and
// the name.
import { keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { bytesOf } from "../src/evm-abi.js";
import { evmTransaction } from "../src/internal/evm-transaction.js";
import { decodeEnvelope, tempoSender } from "../src/internal/tempo-envelope.js";
import { anotherType, UNDECODABLE } from "./read-kit/forms/eip155-tempo-mpp-tempo.js";

/** The transactions UNDECODABLE holds, as mainnet and Moderato name them. */
const NAMED = [
  "0x07b0cda086cd906d53c89b5d27f1dafd1f4de31f754d823bfe338f6e68a6e873",
  "0xe30cb18f5d8bcae5641d155029f7ae2fbe969ca3e6f9bf3384cfcac376f727ed",
];
const KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;

describe("the read kit's Tempo ledgers hold only bytes a chain holds", () => {
  it("each transaction the read cannot decode is a real one: its bytes hash to its name, a 0x76 with a keychain signature of type 0x03, refused past T1C", () => {
    expect(UNDECODABLE.map((raw) => keccak256(raw))).toEqual(NAMED);
    for (const raw of UNDECODABLE) {
      const items = decodeEnvelope(bytesOf(raw)!);
      if (!Array.isArray(items)) throw new Error("the envelope does not decode");
      expect((items.at(-1) as { bytes: Uint8Array }).bytes[0]).toBe(0x03);
      expect(tempoSender(bytesOf(raw)!)).toEqual({ refused: true, code: "tempo/tx-malformed" });
      // In a block of the ledger's chain at the ledger's first timestamp, past T1C.
      expect(tempoSender(bytesOf(raw)!, { network: "eip155:42431", timestamp: 1_800_000_000n })).toEqual({ refused: true, code: "tempo/tx-malformed" });
    }
  });

  it("a transaction of another kind is an EIP-1559 transaction its key signs, for the ledger's chain", async () => {
    const raw = await anotherType(KEY, "t1");
    const tx = evmTransaction(bytesOf(raw)!);
    expect([raw.slice(0, 4), tx?.chainId, tx?.sender]).toEqual(["0x02", 42431n, privateKeyToAccount(KEY).address.toLowerCase()]);
    expect(await anotherType(KEY, "t2")).not.toBe(raw);
  });
});
