// Run before every test file (vitest.config.ts): a test that called a member its reader does not serve fails.
import { afterEach, expect } from "vitest";
import { takeUnserved } from "./unserved.js";

afterEach(() => {
  expect(takeUnserved(), "calls of a member the test's reader does not serve").toEqual([]);
});
