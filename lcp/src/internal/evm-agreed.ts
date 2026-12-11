/**
 * The agreement a payment at coverage `none` on an EVM chain follows (read-status rule 7), as its read shows it: the
 * transaction the option states, looked up at the final mark, holding an EIP-3009 authorization of the payer's whose
 * nonce is the agreement's, as the pairings that carry H there write it, or what its caller's own test shows; or the
 * position the option states, the block's hash held to the chain's.
 */
import { agreementValue, type AtrHash } from "./core.js";
import type { Hex } from "../evm-abi.js";
import { isObject, normalHash } from "../fields.js";
import { UNSHOWN, type Agreed, type AgreedAt } from "./agreed.js";
import { eip3009Acts } from "./evm-eip3009.js";
import { AUTHORIZATION_USED_TOPIC, isLog, isReceipt, namesAsked, receiptIndex, rejected, type EvmReader, type EvmReceipt } from "./evm.js";
import { same, topicAddress, type TxView } from "./evm-x402.js";
import type { UnreadableReason } from "./read.js";

/** What a reference at coverage `none` gives the read of its agreement. */
export interface EvmFollows {
  readonly network: string;
  readonly payee: string;
  /** The payment's payer, whose signature the agreement must carry. */
  readonly payer: Hex;
  /** The payment's token: a use of the agreement's nonce on it is the payer's by the token's own check. */
  readonly asset?: Hex;
  readonly h?: AtrHash;
  readonly agreement?: AgreedAt<bigint, Hex>;
  /** The position at issue, at which a reader that holds the agreement's history answers (read-status rule 18). */
  readonly position?: { readonly number: bigint };
}

/**
 * What an agreement the endpoint holds no receipt for is: `history-gap` where the endpoint shows that it lacks the
 * history the agreement would be in, refusing the block at the position at issue, which the agreement comes after
 * (read-status rule 18); otherwise not shown.
 */
async function lacks(reader: EvmReader, issued: bigint | undefined, final: bigint): Promise<Agreed<bigint>> {
  if (issued === undefined || issued > final || reader.block === undefined) return UNSHOWN;
  try {
    await reader.block(issued);
  } catch (e) {
    return { unreadable: rejected(e) };
  }
  return UNSHOWN;
}

/** A token no contract is, so that every use of the nonce is held to the payer's signature in its own contract's domain. */
const NO_TOKEN: Hex = "0x0000000000000000000000000000000000000000";

/**
 * The place of the agreement `ref` states, read against the final block `final`. A transaction the endpoint holds no
 * receipt for, one above `final`, one that reverted, or one that carries H as no agreement this read knows, signed by
 * the payer, is not shown; nor is a position above `final`, nor one through a reader that serves no blocks. A block
 * under another hash than the position states is `position-mismatch`; a call that fails is unreadable by its reason,
 * `history-gap` among them where the endpoint holds no receipt and refuses the block at the position at issue too.
 * `nonces` are the EIP-3009 nonces an agreement under H spends besides the agreement's value (`agreementValue`), and
 * `test`, the caller's own test of another agreement the transaction may hold. A contract call the test of a nonce makes
 * is asked at `final`, whose state every node holds, never at the agreement's own block.
 */
export async function evmAgreed(
  ref: EvmFollows,
  reader: EvmReader,
  final: bigint,
  nonces: (h: AtrHash) => readonly Hex[] = () => [],
  test?: (value: Hex, view: TxView) => Promise<boolean | { readonly unreadable: UnreadableReason }>,
): Promise<Agreed<bigint>> {
  const a = ref.agreement;
  if (a === undefined) return UNSHOWN;
  if ("position" in a) {
    if (a.position.number > final || reader.block === undefined) return UNSHOWN;
    let block: { readonly number: bigint; readonly hash: Hex };
    try {
      block = await reader.block(a.position.number);
    } catch (e) {
      return { unreadable: rejected(e) };
    }
    if (!isObject(block) || block.number !== a.position.number) return { unreadable: "unparseable" };
    const hash = normalHash(block.hash);
    if (hash === null) return { unreadable: "unparseable" };
    return hash === a.position.hash ? { bound: { position: a.position.number } } : { unreadable: "position-mismatch" };
  }
  if (ref.h === undefined) return UNSHOWN;
  const hash = a.transaction as Hex;
  let receipt: EvmReceipt | null;
  try {
    receipt = await reader.receipt(hash);
  } catch (e) {
    return { unreadable: rejected(e) };
  }
  if (receipt === null) return lacks(reader, ref.position?.number, final);
  if (!isReceipt(receipt) || !namesAsked(receipt.transactionHash, hash) || !receipt.logs.every(isLog)) return { unreadable: "unparseable" };
  if (receipt.blockNumber > final || receipt.status !== 1) return UNSHOWN;
  const bound = { position: receipt.blockNumber, index: receiptIndex(receipt) ?? null, transaction: hash };
  const view: TxView = {
    hash,
    receipt,
    tx: async () => {
      try {
        const t = await reader.transaction(hash);
        if (t === null) return { unreadable: "history-gap" };
        return isObject(t) && namesAsked(t.hash, hash) && typeof t.input === "string" ? t : { unreadable: "unparseable" };
      } catch (e) {
        return { unreadable: rejected(e) };
      }
    },
  };
  const value = await agreementValue(ref.h);
  const spent = new Set([value, ...nonces(ref.h)].map((n) => n.toLowerCase()));
  const used = new Set(
    receipt.logs
      .filter((l) => l.topics.length === 3 && same(l.topics[0], AUTHORIZATION_USED_TOPIC) && same(topicAddress(l.topics[1]), ref.payer))
      .map((l) => l.topics[2]!.toLowerCase() as Hex)
      .filter((n) => spent.has(n)),
  );
  const atFinal: EvmReader = Object.create(reader, { call: { value: (to: Hex, data: Hex) => reader.call(to, data, final) } });
  for (const v of used) {
    const c = await eip3009Acts({ asset: ref.asset ?? NO_TOKEN, payee: ref.payee, network: ref.network }, ref.payer, { act: "agreement", v }, view, atFinal);
    if ("unreadable" in c) return c;
    if ("seen" in c && c.seen.some((s) => s.result === "succeeded" && s.carries && s.party === "payer" && s.kind === "same")) return { bound };
  }
  const shown = test === undefined ? false : await test(value, view);
  if (typeof shown !== "boolean") return shown;
  return shown ? { bound } : UNSHOWN;
}
