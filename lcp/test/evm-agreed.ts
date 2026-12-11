// The agreement a case or a test states for an EVM read at coverage `none`: as the read's reference carries it, and as
// the constructed ledger holds it, an EIP-3009 authorization of the payer's whose nonce is the agreement's value.
import { agreementValue, type AtrHash } from "../src/core.js";
import { AUTHORIZATION_USED_TOPIC, type EvmLog } from "../src/evm.js";
import type { Hex } from "../src/evm-abi.js";
import { atIssue } from "./evm-blocks.js";
import { topicOf } from "./evm-chain.js";
import type { CaseAgreement } from "./read-kit/form.js";

/** The hash a block of a constructed ledger has. */
export const blockHashOf = (block: bigint): Hex => atIssue(block).hash as Hex;

/** An agreement's transaction on a constructed ledger. */
export interface AgreementTx {
  readonly hash: Hex;
  readonly block: bigint;
  readonly status: 1;
  readonly index?: number;
  readonly logs: readonly EvmLog[];
}

/** The `AuthorizationUsed` of `payer` over `nonce` on `token`. */
export function usedLog(token: Hex, payer: Hex, nonce: Hex): EvmLog {
  return { address: token, topics: [AUTHORIZATION_USED_TOPIC, topicOf(payer), nonce], data: "0x" };
}

/**
 * The agreement `a` of a case: what its reference states, and the transaction its ledger holds, where it holds one.
 * `block` gives the block of a case's position.
 */
export async function evmAgreement(
  a: CaseAgreement | undefined,
  on: { readonly h: AtrHash; readonly payer: Hex; readonly other: Hex; readonly token: Hex; readonly hash: (transaction: string) => Hex; readonly block: (position: number) => bigint },
): Promise<{ readonly ref: object; readonly txs: readonly AgreementTx[] }> {
  if (a === undefined) return { ref: {}, txs: [] };
  if (a.transaction === undefined) {
    const number = on.block(a.at!);
    return { ref: { agreement: { position: { number, hash: a.hash === "other" ? `0x${"ee".repeat(32)}` : blockHashOf(number) } } }, txs: [] };
  }
  const hash = on.hash(a.transaction);
  const ref = { agreement: { transaction: hash }, h: on.h };
  if (a.at === undefined) return { ref, txs: [] };
  const nonce = (a.carries === false ? `0x${"c0".repeat(32)}` : await agreementValue(on.h)) as Hex;
  const logs = [usedLog(on.token, a.signer === "other" ? on.other : on.payer, nonce)];
  return { ref, txs: [{ hash, block: on.block(a.at), status: 1, ...(a.index === undefined ? {} : { index: a.index }), logs }] };
}

/** A reference's agreement stated by the position it settled by, `block` of a constructed ledger. */
export function agreedBy(block: bigint): { readonly agreement: { readonly position: { readonly number: bigint; readonly hash: Hex } } } {
  return { agreement: { position: { number: block, hash: blockHashOf(block) } } };
}

/** `txs` with an agreement's transaction among them: its logs in the one of them that has its hash, where one does. */
export function holding<T extends { readonly hash: Hex; readonly logs: readonly EvmLog[] }>(txs: readonly T[], agreement: T): T[] {
  const same = (t: T): boolean => t.hash.toLowerCase() === agreement.hash.toLowerCase();
  return txs.some(same) ? txs.map((t) => (same(t) ? { ...t, logs: [...t.logs, ...agreement.logs] } : t)) : [...txs, agreement];
}
