/**
 * The agreement a payment at coverage `none` on Hedera follows (read-status rule 7), as the mirror's record of its
 * transaction shows it: the test of what carries H that `x402/exact/hedera` and `mpp/charge/lcp/hedera` make.
 */
import { toLcpString, type AtrHash } from "./core.js";
import type { HederaNetwork, HederaReader } from "../hedera.js";
import { counted, ENCODER, entriesOf, executes, memoOf, NOT_COUNTED, netOf, partiesOf } from "./hedera-wire.js";
import type { UnreadableReason } from "./read.js";

/**
 * A Hedera transaction id an option states, as a receipt spells it, `shard.realm.num@seconds.nanos`, or as the Mirror
 * Node does, in the Mirror Node's form.
 */
export function mirrorId(id: string): string {
  const [account, start] = id.split("@") as [string, string?];
  if (start === undefined) return id;
  const [seconds, nanos] = start.split(".") as [string, string];
  return `${account}-${seconds}-${nanos.padStart(9, "0")}`;
}

/**
 * The consensus timestamp of the agreement `id` names, in either spelling of it (`mirrorId`): the id's own
 * entry, nonce 0 and not scheduled, a CryptoTransfer whose result is `SUCCESS`, its memo H's LCP string, and the one
 * account its merged record debits, spending no allowance, one `isPayer` takes and not `payee`. Undefined where the
 * mirror's record of the id shows none, null where it holds no record under the id; unreadable by the reason a read of
 * it fails.
 */
export async function hederaAgreement(
  network: HederaNetwork,
  id: string,
  h: AtrHash,
  payee: string,
  isPayer: (account: string) => boolean | Promise<boolean>,
  transactions: HederaReader["transactions"],
): Promise<string | undefined | null | { readonly unreadable: UnreadableReason }> {
  const transaction = mirrorId(id);
  const entries = await entriesOf(network, transaction, { network, transactions } as HederaReader);
  if (entries === "not-found") return null;
  if (typeof entries === "string") return { unreadable: entries };
  const own = counted(entries).find((e) => e.result === "SUCCESS");
  if (own === undefined || !executes(own) || (own.name !== undefined && own.name !== "CRYPTOTRANSFER")) return undefined;
  const memo = memoOf(own);
  const want = ENCODER.encode(toLcpString(h));
  if (memo === null || memo.length !== want.length || !memo.every((b, i) => b === want[i])) return undefined;
  const merged = [own, ...entries.filter((e) => e !== own && e.scheduled === false && !NOT_COUNTED.has(e.result) && e.nonce > 0)];
  const net = netOf(merged, transaction.slice(0, transaction.indexOf("-")));
  if (net === null) return { unreadable: "unparseable" };
  const { debited, approved } = partiesOf(net, own.node, transaction);
  const [payer] = debited;
  if (debited.size !== 1 || approved || payer === undefined || payer === payee || !(await isPayer(payer))) return undefined;
  return own.consensus_timestamp;
}
