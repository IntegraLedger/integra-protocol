/** Bounded JSON over HTTP: outbound node calls, and reading and writing the facilitator's own requests. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { MAX_HEADER_BYTES } from "@integraledger/lcp";

export const NODE_TIMEOUT_MS = 5_000;
export const NODE_MAX_BYTES = 4 * 1024 * 1024;
/**
 * The largest `/verify` or `/settle` body the settler reads: the largest payment lcp's x402 codec admits, with its
 * requirements. lcp decodes a payment payload (x402's `PAYMENT-SIGNATURE`) of at most `MAX_HEADER_BYTES` bytes of JSON
 * and reads the option it answers from a `PAYMENT-REQUIRED` of at most `MAX_HEADER_BYTES`, so each of the body's two
 * members is at most `MAX_HEADER_BYTES` as the payer's client wrote it; x402's facilitator client writes the body as one
 * object holding `x402Version` and those two, and `JSON.stringify` writes a value that `JSON.stringify` wrote and
 * `JSON.parse` read back byte for byte as before. The rest of the body is its own members' names and the version, which
 * `X402_ENVELOPE_BYTES` holds with room for a writer that spaces them. The bound assumes the payer's client wrote its
 * payload with `JSON.stringify`, as x402's clients do: lcp admits any JSON object of that size, and one whose numbers
 * another writer spelled shorter (`1e21` for `JSON.stringify`'s `1e+21`) can come back longer.
 */
export const X402_ENVELOPE_BYTES = 1024;
export const X402_REQUEST_MAX_BYTES = 2 * MAX_HEADER_BYTES + X402_ENVELOPE_BYTES;

/**
 * A node's URL as an error names it: its origin alone, since a path or a query can hold the endpoint's API key, and
 * every error reaches the operator log.
 */
export function site(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "the node";
  }
}

/** Connection errors after which no byte of the request can have reached the node. */
const UNSENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/**
 * Why a node call gave no answer. `sent` is false only when the request cannot have reached the node. `spent` is a call
 * whose deadline left it no time: it is not sent.
 */
export class NodeError extends Error {
  /**
   * For `http-status`, where the caller that threw it gives them: the status, the body the node answered with it, and
   * its `Retry-After` header.
   */
  readonly answered?: Answered;
  constructor(
    readonly code: "timeout" | "transport" | "http-status" | "too-large" | "malformed" | "spent",
    readonly sent: boolean,
    detail: string,
    options?: ErrorOptions & { answered?: Answered },
  ) {
    super(`${code}: ${detail}`, options);
    if (options?.answered !== undefined) this.answered = options.answered;
  }
}

/** A node call, by the name its caller gives it, that was not sent because its deadline left it no time. */
export interface Spent {
  spent: string;
}

/** True for a node call that was not sent because its deadline left it no time. */
export function isSpent(e: unknown): boolean {
  return e instanceof NodeError && e.code === "spent";
}

/**
 * POSTs a JSON body and reads a JSON answer within the timeout (at most `capMs`, 5 s unless given) and `maxBytes`
 * (4 MiB unless given). A timeout that leaves no time sends nothing: the call fails as `spent`.
 */
export async function postJson(
  url: string,
  body: unknown,
  timeoutMs = NODE_TIMEOUT_MS,
  maxBytes = NODE_MAX_BYTES,
  capMs = NODE_TIMEOUT_MS,
): Promise<unknown> {
  if (timeoutMs <= 0) throw new NodeError("spent", false, site(url));
  const cap = Number.isFinite(capMs) ? capMs : Number.isFinite(timeoutMs) ? timeoutMs : NODE_TIMEOUT_MS;
  const ms = Number.isFinite(timeoutMs) ? Math.ceil(Math.min(timeoutMs, cap)) : Math.ceil(cap);
  const signal = AbortSignal.timeout(ms);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (signal.aborted) throw new NodeError("timeout", true, site(url), { cause: e });
    const code = e instanceof Error && isObject(e.cause) ? e.cause["code"] : undefined;
    const unsent = typeof code === "string" && UNSENT.has(code);
    throw new NodeError("transport", !unsent, e instanceof Error ? e.message : String(e), { cause: e });
  }
  const bytes = await readBounded(res, signal, maxBytes);
  if (res.status < 200 || res.status > 299) {
    const retryAfter = res.headers.get("retry-after");
    throw new NodeError("http-status", true, `status ${res.status}`, { answered: { status: res.status, body: bytes, ...(retryAfter === null ? {} : { retryAfter }) } });
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (e) {
    throw new NodeError("malformed", true, "the answer is not JSON", { cause: e });
  }
}

/** What a node answered a request read whole: its HTTP status, its body's bytes, and its `Retry-After` header. */
export interface Answered {
  readonly status: number;
  readonly body: Uint8Array;
  readonly retryAfter?: string;
}

/** How a request is read while the node keeps sending: the call's deadline, a `performance.now()` time, and the idle timeout. */
export interface WhileActive {
  /** The point after which the request is not sent (`spent`); one sent before it runs on while bytes arrive. */
  readonly deadline?: number;
  /** How long the read waits with no byte from the node, in ms; 5 s unless given. */
  readonly idleMs?: number;
  /** Given each part of the body of an answer whose status is a success, as it arrives; the body answered is then empty. */
  readonly take?: (part: Uint8Array) => void;
}

/**
 * One request to a node, its answer read whole for as long as the node keeps sending it: no total deadline and no bound
 * on the answer's size, the read failing as `timeout` only where no byte arrives for `idleMs` (5 s unless given), before
 * the answer begins or between two of its parts. It is the read for an answer the chain sizes, a block or a block's
 * receipts, which a fixed bound on its time or its bytes would fail at a busier or slower block on every call: the
 * settler trusts its configured node, the operator's own, for an answer's size. The call's `deadline` is the point
 * after which no request starts: one it has passed is not sent (`spent`), and one sent before it runs on past it while
 * bytes arrive, so a call overruns its deadline by at most the answer it was reading. An error names the node by its
 * origin and a failed connection by its error's code alone, never the request, whose headers can hold a secret.
 */
export async function requestWhileActive(
  url: string,
  init: { readonly method: "GET" | "POST"; readonly headers: Record<string, string>; readonly body?: string },
  at: WhileActive = {},
): Promise<Answered> {
  const idleMs = at.idleMs ?? NODE_TIMEOUT_MS;
  if (at.deadline !== undefined && !(at.deadline - performance.now() > 0)) throw new NodeError("spent", false, site(url));
  const quiet = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const awake = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => quiet.abort(), idleMs);
  };
  awake();
  try {
    let res: Response;
    try {
      res = await fetch(url, { method: init.method, headers: init.headers, ...(init.body === undefined ? {} : { body: init.body }), signal: quiet.signal });
    } catch (e) {
      if (quiet.signal.aborted) throw new NodeError("timeout", true, `${site(url)}: no byte for ${idleMs} ms before the answer`);
      // The error's code alone, never the error itself, which could carry the request it failed.
      const code = e instanceof Error && isObject(e.cause) ? e.cause["code"] : undefined;
      const unsent = typeof code === "string" && UNSENT.has(code);
      throw new NodeError("transport", !unsent, `${site(url)}: the request failed${typeof code === "string" ? ` (${code})` : ""}`);
    }
    awake();
    let body: Uint8Array;
    try {
      const take = res.ok ? at.take : undefined;
      body = await readBounded(res, quiet.signal, Number.POSITIVE_INFINITY, awake, take);
    } catch (e) {
      if (e instanceof NodeError && e.code === "timeout") throw new NodeError("timeout", true, `${site(url)}: no byte for ${idleMs} ms within the answer`);
      if (e instanceof NodeError && e.code === "transport") throw new NodeError("transport", true, `${site(url)}: the answer broke off`);
      throw e;
    }
    const retryAfter = res.headers.get("retry-after");
    return { status: res.status, body, ...(retryAfter === null ? {} : { retryAfter }) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * POSTs a JSON body and reads its JSON answer as `requestWhileActive` reads it: no total deadline and no bound on its
 * size, failing as `timeout` only where the node sends nothing for `idleMs`, and not sent once `deadline` has passed. A
 * status that is not a success rejects `http-status`, with what the node answered; an answer that is not JSON,
 * `malformed`.
 */
export async function postJsonWhileActive(url: string, body: unknown, at: WhileActive = {}): Promise<unknown> {
  const a = await postWhileActive(url, body, at);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(a.body));
  } catch (e) {
    throw new NodeError("malformed", true, "the answer is not JSON", { cause: e });
  }
}

/**
 * POSTs a JSON body and gives each part of the answer to `take` as it arrives, read as `requestWhileActive` reads it,
 * so that an answer of any size is never held whole. A status that is not a success rejects `http-status`, with what
 * the node answered.
 */
export async function postWhileActiveInParts(url: string, body: unknown, take: (part: Uint8Array) => void, at: WhileActive = {}): Promise<void> {
  await postWhileActive(url, body, { ...at, take });
}

/** A JSON body POSTed and read by `requestWhileActive`; a status that is not a success rejects `http-status`. */
async function postWhileActive(url: string, body: unknown, at: WhileActive): Promise<Answered> {
  const a = await requestWhileActive(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) }, at);
  if (a.status < 200 || a.status > 299) throw new NodeError("http-status", true, `status ${a.status}`, { answered: a });
  return a;
}

/**
 * Reads a body of at most `maxBytes`, whole, or, with `take`, part by part, each given to it as it arrives and none
 * kept; `onPart` is told of each part before.
 */
async function readBounded(res: Response, signal: AbortSignal, maxBytes: number, onPart?: () => void, take?: (part: Uint8Array) => void): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel();
    throw new NodeError("too-large", true, `content-length ${declared}`);
  }
  if (res.body === null) return new Uint8Array(0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onPart?.();
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new NodeError("too-large", true, `more than ${maxBytes} bytes`);
      }
      if (take === undefined) parts.push(value);
      else take(value);
    }
  } catch (e) {
    if (e instanceof NodeError) {
      // What was read ends the read: the rest of the answer is not asked for.
      await reader.cancel().catch(() => undefined);
      throw e;
    }
    if (signal.aborted) throw new NodeError("timeout", true, "reading the answer", { cause: e });
    throw new NodeError("transport", true, e instanceof Error ? e.message : String(e), { cause: e });
  }
  const out = new Uint8Array(take === undefined ? total : 0);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/**
 * Reads a request body of at most `maxBytes` as JSON: `tooLarge` when it is larger, `left` when the request ends before
 * its body does (the client left), and undefined when it is not JSON.
 */
export async function readRequestJson(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ json: unknown } | { tooLarge: true } | { left: true } | undefined> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) return { tooLarge: true };
  const parts: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of req) {
      const b = chunk as Buffer;
      total += b.byteLength;
      if (total > maxBytes) return { tooLarge: true };
      parts.push(b);
    }
  } catch {
    return { left: true };
  }
  try {
    return { json: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))) };
  } catch {
    // The client's own body is not JSON: refused `invalid_payload` to that client.
    return undefined;
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** `p`'s outcome, or a `timeout` NodeError once `ms` has passed first. */
export async function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new NodeError("timeout", true, `no answer within ${ms} ms`)), Math.max(0, ms));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A fixed number of slots shared by the callers that hold one. `take` gives a slot within `ms`, as the function that
 * gives it back (a second call does nothing), or undefined when none is free in time. A slot given back goes to the
 * longest waiter first.
 */
export class Slots {
  #free: number;
  readonly #waiting: ((release: () => void) => void)[] = [];

  constructor(count: number) {
    this.#free = count;
  }

  take(ms: number): Promise<(() => void) | undefined> {
    if (this.#free > 0) {
      this.#free -= 1;
      return Promise.resolve(this.#release());
    }
    if (!(ms > 0)) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const wake = (release: () => void) => {
        clearTimeout(timer);
        resolve(release);
      };
      const timer = setTimeout(() => {
        const at = this.#waiting.indexOf(wake);
        if (at >= 0) this.#waiting.splice(at, 1);
        resolve(undefined);
      }, ms);
      this.#waiting.push(wake);
    });
  }

  #release(): () => void {
    let given = false;
    return () => {
      if (given) return;
      given = true;
      const next = this.#waiting.shift();
      if (next === undefined) this.#free += 1;
      else next(this.#release());
    };
  }
}
