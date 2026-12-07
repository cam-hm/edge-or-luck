// The bridge frame has no page: its actions must load and run with no document, and be
// shared only with Bot Shop's exact origin.
// Run: node --test "sites/auditor/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { bracketTradeList, toCsv } from "../../../tools/sample_formats.mjs";

assert.equal(typeof document, "undefined", "This test must run with no page.");
const { registerActions } = await import("../bridge/bridge-actions.js");
const definitions = [];
await registerActions({ register: (d) => definitions.push(d) });

test("the bridge shares audit_published_trades as a read with Bot Shop's origin only", async () => {
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  const bridgeManifest = JSON.parse(await readFile(new URL("../bridge/agent-manifest.json", import.meta.url), "utf8"));
  assert.equal(bridgeManifest.actions.module, "./bridge-actions.js");
  assert.ok(manifest.actions.agentTools.includes("audit_published_trades"));
  assert.deepEqual(definitions.map((d) => d.name), ["audit_published_trades"]);
  const [def] = definitions;
  assert.equal(def.effect, "read");
  assert.equal(def.availability, "bridge");
  assert.deepEqual(def.callerOrigins, ["http://localhost:8091"]);
  assert.deepEqual(def.inputSchema.required, ["url"]);
});

test("it runs with no page and returns summaries, never trades", async () => {
  const csv = toCsv([
    ...bracketTradeList({ seed: 5, count: 120, start: "2023-01-02", end: "2024-01-01", winProb: 0.45, target: 2 }),
    ...bracketTradeList({ seed: 6, count: 120, start: "2024-01-03", end: "2024-12-31", winProb: 0.45, target: 2 }),
  ]);
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(csv);
  try {
    const result = await definitions[0].execute({ url: "http://localhost:8091/data/trades/x.csv", from: "2024-01-02" });
    assert.equal(result.ok, true);
    assert.equal(result.before.trades, 120);
    assert.equal(result.audited.trades, 120);
    assert.doesNotMatch(JSON.stringify(result), /XAUUSD/);
    const refused = await definitions[0].execute({ url: "ftp://x/y.csv" });
    assert.equal(refused.ok, false);
  } finally {
    globalThis.fetch = real;
  }
});
