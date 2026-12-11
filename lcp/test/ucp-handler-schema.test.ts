// The UCP x402 payment handler's schemas, profiles/ucp-payment-handler-x402-2026-12-11.schema.json and the one first
// published, profiles/ucp-payment-handler-x402.schema.json, each at its dated address, give each x402 option's `amount`
// as the package's option filters take it. The handler's options are `exact` or `auth-capture`, and every such filter
// holds `amount` to the canonical decimal string of a positive integer (`isAmount`, src/internal/x402.ts); the schema's
// 78 digits are uint256's.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isAmount } from "../src/internal/x402.js";

const read = (name: string) => readFileSync(new URL(`../profiles/${name}`, import.meta.url), "utf8");

// Every `amount` the schema defines: the response config's options, and the credential's `accepted` and
// `paymentRequirements`. Each is `exact` or `auth-capture`, whose filters take a positive amount only.
const POINTERS = [
  "$defs/response_config/properties/accepts/items/properties/amount",
  "$defs/credential/properties/paymentPayload/properties/accepted/properties/amount",
  "$defs/credential/properties/paymentRequirements/properties/amount",
];
const AMOUNT = { type: "string", pattern: "^[1-9][0-9]{0,77}$" };

// The schema the handler's specification names, at its address, and the one first published, which stays at its own.
const SCHEMAS = [
  ["ucp-payment-handler-x402-2026-12-11.schema.json", "https://lcp.integraledger.com/ucp/x402/2026-12-11/schema.json"],
  ["ucp-payment-handler-x402.schema.json", "https://lcp.integraledger.com/ucp/x402/2026-10-02/schema.json"],
] as const;

// A dated schema address is a promise that its bytes never change: the 2026-10-02 schema is the file as published,
// byte for byte, and the specification names the 2026-12-11 one.
describe("ucp/payment-handler/x402's schemas: each at its dated address", () => {
  it("the 2026-10-02 schema keeps the bytes it was published with", () => {
    const bytes = readFileSync(new URL("../profiles/ucp-payment-handler-x402.schema.json", import.meta.url));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe("13ad2d4fbe6167fe6c44d20149727ed2a8db1a907ba64936cda9a095eaea369e");
  });

  it.each(SCHEMAS)("%s has its address as its $id, and a business declaration names that address", (name, address) => {
    const schema = JSON.parse(read(name)) as { $id: string; $defs: { business_handler: { properties: { schema: { const: string } } } } };
    expect(schema.$id).toBe(address);
    expect(schema.$defs.business_handler.properties.schema.const).toBe(address);
  });

  it("the handler's specification names the 2026-12-11 schema, and no other", () => {
    const spec = read("ucp-payment-handler-x402.md");
    expect(spec).toContain(`**Schema:** \`${SCHEMAS[0][1]}\``);
    expect(spec).not.toContain(SCHEMAS[1][1]);
  });
});

describe.each(SCHEMAS)("ucp/payment-handler/x402's schema %s: an option's amount", (name) => {
  const schema = JSON.parse(read(name)) as Record<string, unknown>;
  const at = (pointer: string) =>
    pointer.split("/").reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], schema);

  it("the schema defines amount at these three places and no other", () => {
    const found: string[] = [];
    const walk = (o: unknown, path: string[]): void => {
      if (o === null || typeof o !== "object") return;
      for (const [k, v] of Object.entries(o)) {
        if (k === "amount" && path.at(-1) === "properties") found.push([...path, k].join("/"));
        walk(v, [...path, k]);
      }
    };
    walk(schema, []);
    expect(found).toEqual(POINTERS);
  });

  it.each(POINTERS)("%s is the canonical decimal of a positive integer of at most 78 digits", (pointer) => {
    expect(at(pointer)).toEqual(AMOUNT);
  });

  it.each(POINTERS)("%s takes the amounts isAmount takes, up to 78 digits, and no other", (pointer) => {
    const pattern = new RegExp((at(pointer) as { pattern: string }).pattern);
    const taken = ["1", "10", "18000000", "9".repeat(78), "1" + "0".repeat(77)];
    const refused = ["0", "00", "010", "1.5", "-1", "+1", "", " 1", "1e3", "9".repeat(79)];
    const samples = [...taken, ...refused];
    expect(samples.map((a) => pattern.test(a))).toEqual([...taken.map(() => true), ...refused.map(() => false)]);
    for (const a of samples) expect([a, pattern.test(a)]).toEqual([a, isAmount(a) && a.length <= 78]);
  });
});
