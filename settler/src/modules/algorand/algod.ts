/**
 * The algod reads of lcp's Algorand reader, `AvmReader`'s `head` and `block`, over REST against the module's configured
 * algod: `GET /v2/status` and `GET /v2/blocks/{round}?format=msgpack`, the answer's bytes exactly as algod sent them.
 *
 * Neither read has a fixed byte cap or a total deadline. A block's size is the chain's: its payset alone reaches 5 MiB
 * from protocol v33, beside its header and certificate, for whose answer go-algorand computes no largest size, so a cap
 * below a block the network makes would end lcp's walk at that round on every call, and so would any bound on a block's
 * whole transfer, which a block slower to fetch than the bound outlasts on every call. The settler trusts its configured
 * algod for an answer's size.
 *
 * A read ends only on inactivity. Before algod begins its answer, the wait ends at the core's deadline for the call, or
 * after `idleMs` (5 s unless given), whichever comes first, and a read is not sent at all once that deadline has passed.
 * Once algod has begun its answer, only a gap of `idleMs` with no byte ends it, whatever the deadline: an answer that
 * keeps arriving is read to its end.
 *
 * The algod's API token, where the configuration gives one, is sent as the `X-Algo-API-Token` header and nowhere else:
 * no error names it, and an error names the algod by its origin alone.
 */
import type { AvmReader } from "@integraledger/lcp/avm";
import { NODE_TIMEOUT_MS, NodeError, site } from "../../http.js";

/** How the module reads its algod: its API token, the core's deadline for the call, and the inactivity timeout. */
export interface AlgodReading {
  /** The algod's API token, a secret, sent as `X-Algo-API-Token`. */
  readonly token?: string;
  /** The core's deadline for the call, a `performance.now()` time: it bounds the wait before algod begins its answer. */
  readonly deadline?: number;
  /** How long a read waits with no byte from algod, in ms; 5 s unless given. */
  readonly idleMs?: number;
}

/** An answer of algod's: its status and its bytes, read whole, ended only by inactivity. */
async function getIdle(url: string, accept: string, o: AlgodReading): Promise<{ status: number; bytes: Uint8Array }> {
  const idleMs = o.idleMs ?? NODE_TIMEOUT_MS;
  const left = o.deadline === undefined ? Infinity : o.deadline - performance.now();
  if (left <= 0) throw new NodeError("spent", false, site(url));
  const control = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quiet = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => control.abort(), ms);
  };
  quiet(Math.min(idleMs, left));
  const headers: Record<string, string> = { accept };
  if (o.token !== undefined) headers["x-algo-api-token"] = o.token;
  try {
    let res: Response;
    try {
      res = await fetch(url, { headers, signal: control.signal });
    } catch (e) {
      if (control.signal.aborted) throw new NodeError("timeout", true, `${site(url)}: no answer in time`);
      // The error's code alone, never the error itself, which could carry the request it failed.
      const code = e instanceof Error && typeof e.cause === "object" && e.cause !== null ? (e.cause as { code?: unknown }).code : undefined;
      throw new NodeError("transport", true, `${site(url)}: the request failed${typeof code === "string" ? ` (${code})` : ""}`);
    }
    quiet(idleMs);
    const parts: Uint8Array[] = [];
    let total = 0;
    if (res.body !== null) {
      const reader = res.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          quiet(idleMs);
          parts.push(value);
          total += value.byteLength;
        }
      } catch {
        if (control.signal.aborted) throw new NodeError("timeout", true, `${site(url)}: no byte for ${idleMs} ms`);
        throw new NodeError("transport", true, `${site(url)}: the answer broke off`);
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
export function algodReads(base: string, o: AlgodReading = {}): Pick<AvmReader, "head" | "block"> {
  const root = base.replace(/\/+$/, "");
  return {
    async head() {
      const url = `${root}/v2/status`;
      const a = await getIdle(url, "application/json", o);
      if (a.status < 200 || a.status > 299) throw new NodeError("http-status", true, `${site(url)}: status ${a.status}`);
      let status: unknown;
      try {
        status = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(a.bytes));
      } catch {
        throw new NodeError("malformed", true, `${site(url)}: the status is not JSON`);
      }
      const last = typeof status === "object" && status !== null ? (status as Record<string, unknown>)["last-round"] : undefined;
      if (typeof last !== "number" || !Number.isSafeInteger(last) || last < 0) throw new NodeError("malformed", true, `${site(url)}: a status's last-round`);
      return BigInt(last);
    },
    async block(round) {
      const url = `${root}/v2/blocks/${round}?format=msgpack`;
      const a = await getIdle(url, "application/msgpack", o);
      if (a.status === 404) return null;
      if (a.status < 200 || a.status > 299) throw new NodeError("http-status", true, `${site(url)}: status ${a.status}`);
      return a.bytes;
    },
  };
}
