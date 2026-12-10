// The `evm` module hands its own viem clients and signer to `@x402/evm`'s facilitator classes, which call viem from
// their own dependency (src/modules/evm/index.ts imports `ExactEvmScheme`, `UptoEvmScheme`, `AuthCaptureEvmScheme` and
// `BatchSettlementEvmScheme`). `@x402/evm` 2.31.0 asks for viem `^2.48.11`, so pnpm resolves it to the newest viem the
// workspace holds: where the settler pins another, every x402 EVM verify and settle runs across two viem copies, one of
// which the settler's own tests never ran. The settler's viem must be the one `@x402/evm` loads.
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const settler = createRequire(new URL("../package.json", import.meta.url));
/** The viem package a module resolves, by the real path of its `package.json`, and its version. */
function viemOf(from: NodeJS.Require): { path: string; version: string } {
  const path = realpathSync(from.resolve("viem/package.json"));
  return { path, version: (from(path) as { version: string }).version };
}

describe("the settler and @x402/evm load one viem", () => {
  it("the viem @x402/evm resolves is the settler's own", () => {
    // `@x402/evm`'s entry point, in its own package directory, from which it resolves viem.
    const x402 = createRequire(realpathSync(settler.resolve("@x402/evm")));
    expect(viemOf(x402)).toEqual(viemOf(settler));
  });
});
