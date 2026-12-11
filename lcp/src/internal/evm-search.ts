/**
 * The reader an EVM search reads through, `EvmReader` by the name the MPP pairings on EVM chains and on Tempo take it
 * under, with the log entry its log query answers; `../mpp.ts` exports the types.
 */
import type { Hex } from "../evm-abi.js";
import type { EvmLog, EvmReader } from "../evm.js";

/** A log as `eth_getLogs` gives it: the log, the transaction that emitted it, its block and its index in that block. */
export interface EvmLogEntry extends EvmLog {
  transactionHash: Hex;
  blockNumber: bigint;
  logIndex: number;
}

/**
 * An `EvmReader`, whose log query, block by mark or number and transaction's signed bytes the search reads. Every
 * failure rejects, as `EvmReader`'s do: a range the endpoint refuses rejects, and is never read as an empty answer.
 */
export interface EvmSearchReader extends EvmReader {
  /**
   * `eth_getLogs` over `[fromBlock, toBlock]`: `address` absent reads every contract, and each topic is matched by its
   * position, `null` matching any.
   */
  logs(filter: {
    address?: Hex;
    topics: readonly (Hex | null)[];
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<readonly EvmLogEntry[]>;
  /**
   * `eth_getBlockByNumber(at, false)`: the block's `number`, its `timestamp`, in seconds, and its `hash`, by which a read
   * holds the position at issue to the chain.
   */
  block(at: "latest" | "safe" | "finalized" | bigint): Promise<{ number: bigint; timestamp: bigint; hash: Hex }>;
  /** `eth_getRawTransactionByHash`: the signed transaction's bytes; null when the node holds none. */
  raw(tx: Hex): Promise<Hex | null>;
}
