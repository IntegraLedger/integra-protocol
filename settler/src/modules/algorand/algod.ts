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
 * A read ends only on inactivity, as the settler's `requestWhileActive` reads: only a gap of `idleMs` (5 s unless given)
 * with no byte from algod ends it, before its answer begins or within it, whatever the core's deadline for the call; a
 * read is not sent once that deadline has passed, so a read overruns it by at most the answer it was reading.
 *
 * The algod's API token, where the configuration gives one, is sent as the `X-Algo-API-Token` header and nowhere else:
 * no error names it, and an error names the algod by its origin alone.
 */
import type { AvmReader } from "@integraledger/lcp/avm";
import { NodeError, requestWhileActive, site, type Answered } from "../../http.js";

/** How the module reads its algod: its API token, the core's deadline for the call, and the inactivity timeout. */
export interface AlgodReading {
  /** The algod's API token, a secret, sent as `X-Algo-API-Token`. */
  readonly token?: string;
  /** The core's deadline for the call, a `performance.now()` time: no read is sent once it has passed. */
  readonly deadline?: number;
  /** How long a read waits with no byte from algod, in ms; 5 s unless given. */
  readonly idleMs?: number;
}

/**
 * `head` and `block` over the algod at `base`. `head` is `last-round` of `GET /v2/status`; `block` is the bytes of
 * `GET /v2/blocks/{round}?format=msgpack` as algod sent them, and null where algod answers 404, which it answers for a
 * round it does not hold (above its head, below what it keeps, or stored without its certificate). Any other status,
 * and a status answer out of its form, rejects.
 */
export function algodReads(base: string, o: AlgodReading = {}): Pick<AvmReader, "head" | "block"> {
  const root = base.replace(/\/+$/, "");
  const get = (url: string, accept: string): Promise<Answered> =>
    requestWhileActive(url, { method: "GET", headers: o.token === undefined ? { accept } : { accept, "x-algo-api-token": o.token } }, {
      ...(o.deadline === undefined ? {} : { deadline: o.deadline }),
      ...(o.idleMs === undefined ? {} : { idleMs: o.idleMs }),
    });
  return {
    async head() {
      const url = `${root}/v2/status`;
      const a = await get(url, "application/json");
      if (a.status < 200 || a.status > 299) throw new NodeError("http-status", true, `${site(url)}: status ${a.status}`);
      let status: unknown;
      try {
        status = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(a.body));
      } catch {
        throw new NodeError("malformed", true, `${site(url)}: the status is not JSON`);
      }
      const last = typeof status === "object" && status !== null ? (status as Record<string, unknown>)["last-round"] : undefined;
      if (typeof last !== "number" || !Number.isSafeInteger(last) || last < 0) throw new NodeError("malformed", true, `${site(url)}: a status's last-round`);
      return BigInt(last);
    },
    async block(round) {
      const url = `${root}/v2/blocks/${round}?format=msgpack`;
      const a = await get(url, "application/msgpack");
      if (a.status === 404) return null;
      if (a.status < 200 || a.status > 299) throw new NodeError("http-status", true, `${site(url)}: status ${a.status}`);
      return a.body;
    },
  };
}
