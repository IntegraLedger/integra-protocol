/**
 * The Tempo hardforks lcp reads a transaction by, and when each takes force on the chains whose schedule Tempo's node
 * holds. The node takes a block's hardfork from its header's timestamp, a fork being in force from its activation
 * timestamp on (tempoxyz/tempo `tempo/v1.19.3` `crates/evm/src/lib.rs:270-272`, `evm_env`, which calls
 * `tempo_hardfork_at(header.timestamp())`; `crates/chainspec/src/spec.rs:207-210`, each fork a
 * `ForkCondition::Timestamp`; T1C in force at its activation second and not the second before, `:848-854`, `:985-991`),
 * so a transaction is read by the fork in force at the timestamp of the block that includes it. `../tempo-envelope.ts` reads a keychain signature by T1C, and `./tempo-nonce.ts` an expiring nonce's mark by T1 and
 * T1B; no entry point exports these names.
 */

/**
 * The activation timestamps of T1, T1B and T1C on each chain whose schedule Tempo's node holds (tempoxyz/tempo
 * `tempo/v1.19.3` `crates/hardfork/src/constants.rs`): chain 4217, T1 2026-02-12 15:00 UTC (`:198`), T1B 2026-02-23
 * 15:00 UTC (`:208`) and T1C 2026-03-12 15:00 UTC (`:213`); chain 42431, T1 with T0, 2026-02-05 15:00 UTC (`:269`,
 * `:274`), T1B 2026-02-23 15:00 UTC (`:284`) and T1C 2026-03-09 15:00 UTC (`:289`); the genesis files name the same T1C
 * times (`crates/chainspec/src/genesis/presto.json:31`, `moderato.json:27`). A chain whose schedule lcp does not hold is
 * read as one on which each of them is in force from its first block, as on Tempo's development chain
 * (`crates/chainspec/src/genesis/dev.json:33`).
 */
export const TEMPO_HARDFORKS: Readonly<Record<string, { readonly t1: bigint; readonly t1b: bigint; readonly t1c: bigint }>> = {
  "eip155:4217": { t1: 1_770_908_400n, t1b: 1_771_858_800n, t1c: 1_773_327_600n },
  "eip155:42431": { t1: 1_770_303_600n, t1b: 1_771_858_800n, t1c: 1_773_068_400n },
};
