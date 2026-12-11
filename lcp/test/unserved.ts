// A member a test's reader does not serve. A read takes a member's rejection as the endpoint's and answers on, so a test
// that holds only part of the answer could pass over a call it never meant to make: each call is recorded, and the test
// that made it fails after it ends (setup.ts, which vitest.config.ts runs with every test file).

const calls: string[] = [];

/** A member the test's reader does not serve: a call records `member` and rejects with an error naming it. */
export function unserved(member: string): () => Promise<never> {
  return () => {
    calls.push(member);
    return Promise.reject(new Error(`${member}: the test's reader does not serve it`));
  };
}

/** The calls made to a member no reader serves since the last take, which this empties. */
export function takeUnserved(): string[] {
  return calls.splice(0);
}

/** The block walk's members of a reader whose test walks no blocks, none of them served. */
export const UNSERVED_WALK = {
  headers: unserved("headers"),
  blockReceipts: unserved("blockReceipts"),
  raw: unserved("raw"),
} as const;

/**
 * The members of `EvmReader` beyond the four every EVM read can make (`receipt`, `blockNumber`, `transaction` and
 * `call`), none served: a reader spreads it first and then serves its own.
 */
export const UNSERVED_EVM = {
  logs: unserved("logs"),
  block: unserved("block"),
  ...UNSERVED_WALK,
} as const;
