/**
 * The algod reads of lcp's Algorand reader, `AvmReader`'s `head` and `block`, over REST against the module's configured
 * algod: `GET /v2/status` and `GET /v2/blocks/{round}?format=msgpack`, the answer's bytes exactly as algod sent them.
 *
 * Neither read has a fixed byte cap or a fixed total deadline. A block's size is the chain's: its payset alone reaches
 * 5 MiB from protocol v33, beside its header and certificate, for whose answer go-algorand computes no largest size, so a
 * cap below a block the network makes would end lcp's walk at that round on every call, and a block slower to fetch than
 * a fixed deadline would do the same. A read ends only where algod sends no byte for `idleMs` (5 s unless given):
 * waiting for its answer, or between two parts of it. The settler trusts its configured algod for an answer's size.
 */
import type { AvmReader } from "@integraledger/lcp/avm";
import { NODE_TIMEOUT_MS, NodeError, site } from "../../http.js";

/** An answer of algod's: its status and its bytes, read whole, ended only by `idleMs` with no byte. */
async function getIdle(url: string, accept: string, idleMs: number): Promise<{ status: number; bytes: Uint8Array }> {
  const control = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quiet = () => {
    clearTimeout(timer);
    timer = setTimeout(() => control.abort(), idleMs);
  };
  quiet();
  try {
    let res: Response;
    try {
      res = await fetch(url, { headers: { accept }, signal: control.signal });
    } catch (e) {
      if (control.signal.aborted) throw new NodeError("timeout", true, `${site(url)}: no answer for ${idleMs} ms`, { cause: e });
      throw new NodeError("transport", true, e instanceof Error ? e.message : String(e), { cause: e });
    }
    quiet();
    const parts: Uint8Array[] = [];
    let total = 0;
    if (res.body !== null) {
      const reader = res.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          quiet();
          parts.push(value);
          total += value.byteLength;
        }
      } catch (e) {
        if (control.signal.aborted) throw new NodeError("timeout", true, `${site(url)}: no byte for ${idleMs} ms`, { cause: e });
        throw new NodeError("transport", true, e instanceof Error ? e.message : String(e), { cause: e });
      }
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      bytes.set(p, at);
      at += p.byteLength;
    }
    return { status: res.status, bytes };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `head` and `block` over the algod at `base`. `head` is `last-round` of `GET /v2/status`; `block` is the bytes of
 * `GET /v2/blocks/{round}?format=msgpack` as algod sent them, and null where algod answers 404, which it answers for a
 * round it does not hold (above its head, below what it keeps, or stored without its certificate). Any other status,
 * and a status answer out of its form, rejects.
 */
export function algodReads(base: string, idleMs = NODE_TIMEOUT_MS): Pick<AvmReader, "head" | "block"> {
  const root = base.replace(/\/+$/, "");
  return {
    async head() {
      const url = `${root}/v2/status`;
      const a = await getIdle(url, "application/json", idleMs);
      if (a.status < 200 || a.status > 299) throw new NodeError("http-status", true, `status ${a.status}`, { answered: { status: a.status, body: a.bytes } });
      let status: unknown;
      try {
        status = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(a.bytes));
      } catch (e) {
        throw new NodeError("malformed", true, "the status is not JSON", { cause: e });
      }
      const last = typeof status === "object" && status !== null ? (status as Record<string, unknown>)["last-round"] : undefined;
      if (typeof last !== "number" || !Number.isSafeInteger(last) || last < 0) throw new NodeError("malformed", true, "a status's last-round");
      return BigInt(last);
    },
    async block(round) {
      const url = `${root}/v2/blocks/${round}?format=msgpack`;
      const a = await getIdle(url, "application/msgpack", idleMs);
      if (a.status === 404) return null;
      if (a.status < 200 || a.status > 299) throw new NodeError("http-status", true, `status ${a.status}`, { answered: { status: a.status, body: a.bytes } });
      return a.bytes;
    },
  };
}
