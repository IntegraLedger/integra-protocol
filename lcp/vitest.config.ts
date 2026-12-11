import { defineConfig } from "vitest/config";

// No test asserts a time: work is counted (test/work.ts), never clocked. A timeout only stops a test that hangs, so it is
// wide enough that no test fails because the machine running it is busy. A test that calls a member its reader does not
// serve fails (test/unserved.ts).
export default defineConfig({ test: { testTimeout: 120_000, hookTimeout: 120_000, setupFiles: ["test/setup.ts"] } });
