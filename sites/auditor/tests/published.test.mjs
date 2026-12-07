// Checks the audit of a published trades file from a date: the split, the action through the
// page, the URL parameters on load, refused input and a failed fetch. No model, no network.
// Run: node --test "sites/auditor/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ActionRegistry } from "../runtime/actions.js";
import { bracketTradeList, toCsv } from "../../../tools/sample_formats.mjs";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";

const BASE = "http://127.0.0.1:8090";
const FILE_URL = "http://localhost:8091/data/trades/example.csv";
const FROM = "2024-01-02";

globalThis.document = StubDocument.fromHtml(await readFile(new URL("../index.html", import.meta.url), "utf8"), `${BASE}/`);
globalThis.Option = StubOption;
const { registerActions } = await import("../site-actions.js");
const { App } = await import("../js/app.js");
const { splitByOpenDate, auditPublished } = await import("../js/published.js");
const { parseTradesCsv } = await import("../js/trades.js");
// Node's fetch cannot read file: URLs, so read the example files from disk.
App.page.fetchBytes = async (url) => new Uint8Array(await readFile(url));

// 250 trades a year with a real edge, 2023 and 2024.
const CSV = toCsv([
  ...bracketTradeList({ seed: 5, count: 250, start: "2023-01-02", end: "2024-01-01", winProb: 0.45, target: 2 }),
  ...bracketTradeList({ seed: 6, count: 250, start: "2024-01-03", end: "2024-12-31", winProb: 0.45, target: 2 }),
]);

/** A fetch that serves CSV at FILE_URL and records the calls. */
function fileFetch(body = CSV, init = {}) {
  /** @type {string[]} */
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    return new Response(body, { status: 200, ...init });
  };
  fn.calls = calls;
  return fn;
}

const scope = { base: BASE, network: "edge_or_luck" };
async function runAction(fetchImpl, args) {
  App.page.fetchImpl = fetchImpl;
  const registry = new ActionRegistry();
  await registerActions({ register: registry.register.bind(registry, scope) });
  const entry = registry.catalog(scope).find((e) => e.name === "audit_published_trades");
  assert.ok(entry, "the page registers audit_published_trades");
  assert.equal(entry.effect, "read");
  const plan = registry.prepare({ kind: "action", action: entry.ref, arguments: args });
  const receipts = await registry.execute(plan, async () => true, "test");
  return receipts[0].result;
}

test("splitByOpenDate puts the day itself in the forward part and keeps every trade once", () => {
  const trades = parseTradesCsv(CSV).trades;
  const { before, after } = splitByOpenDate(trades, FROM);
  assert.equal(before.length + after.length, trades.length);
  assert.ok(before.length > 100 && after.length > 100);
  assert.ok(before.every((t) => t.openTime.slice(0, 10) < FROM));
  assert.ok(after.every((t) => t.openTime.slice(0, 10) >= FROM));
  const day = trades[10].openTime.slice(0, 10);
  assert.ok(splitByOpenDate(trades, day).after.some((t) => t.openTime.startsWith(day)));
  assert.equal(splitByOpenDate(trades, null).after.length, trades.length);
});

test("the page action audits from the date, compares with before, and returns no trade", async () => {
  const fetchImpl = fileFetch();
  const result = await runAction(fetchImpl, { url: FILE_URL, from: FROM });
  assert.deepEqual(fetchImpl.calls, [FILE_URL]);
  assert.equal(result.ok, true);
  assert.equal(result.file.url, FILE_URL);
  assert.equal(result.from, FROM);
  assert.ok(result.audited.openedFrom >= FROM);
  assert.ok(result.before.openedTo < FROM);
  assert.equal(result.before.openedBefore, FROM);
  assert.equal(result.audited.trades + result.before.trades, 500);
  assert.ok(result.audited.verdict.level && result.audited.verdict.headline && Number.isFinite(result.audited.t) && result.audited.pIfNoEdge > 0);
  assert.equal(result.file.rowsLeftOut, 0);
  assert.doesNotMatch(JSON.stringify(result), /XAUUSD|open_time/);
  // It is a read: the page shows nothing new.
  assert.equal(App.page.published, null);
});

test("without a date every trade is audited and there is no comparison", async () => {
  const result = await runAction(fileFetch(), { url: FILE_URL });
  assert.equal(result.ok, true);
  assert.equal(result.audited.trades, 500);
  assert.equal(result.before, undefined);
});

test("a date with no trade on or after it is refused with the file's date range", async () => {
  const result = await runAction(fileFetch(), { url: FILE_URL, from: "2030-01-01" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /No trade .* on or after 2030-01-01/);
});

test("anything but an absolute http or https URL, and any bad date, is refused with a reason before a fetch", async () => {
  const fetchImpl = fileFetch();
  for (const url of ["ftp://example.com/a.csv", "file:///etc/passwd", "javascript:alert(1)", "data:text/csv,a", "/data/trades/a.csv", "trades.csv", "", "   "]) {
    const r = await auditPublished({ url, from: FROM }, { fetchImpl });
    assert.equal(r.ok, false, url);
    assert.equal(r.field, "url");
    assert.ok(r.reason.length > 10);
  }
  for (const from of ["2024-13-01", "2024-02-30", "2024-1-2", "yesterday", "2024-01-02T00:00", 20240102]) {
    const r = await auditPublished({ url: FILE_URL, from }, { fetchImpl });
    assert.equal(r.ok, false, String(from));
    assert.equal(r.field, "from");
  }
  assert.equal((await auditPublished({ url: 5 }, { fetchImpl })).ok, false);
  assert.deepEqual(fetchImpl.calls, [], "A refused call fetched nothing.");
});

test("a failed fetch says the file could not be read, and names CORS and a site that is down", async () => {
  const failing = [
    async () => { throw new TypeError("Failed to fetch"); },
    async () => new Response("no", { status: 404 }),
    fileFetch("x".repeat(10), { headers: { "content-length": String(50 * 1024 * 1024) } }),
  ];
  const reasons = [];
  for (const fetchImpl of failing) {
    const r = await auditPublished({ url: FILE_URL, from: FROM }, { fetchImpl });
    assert.equal(r.ok, false);
    reasons.push(r.reason);
  }
  assert.match(reasons[0], /could not be read/);
  assert.match(reasons[0], /may not allow other sites to read it \(CORS\), or it may be down/);
  assert.match(reasons[1], /HTTP 404/);
  assert.match(reasons[2], /larger than 10 MB/);
  const unreadable = await auditPublished({ url: FILE_URL }, { fetchImpl: fileFetch("not a trades file at all") });
  assert.equal(unreadable.ok, false);
  assert.match(unreadable.reason, /No trades could be read/);
});

test("a file with no stream body and one that grows past the limit are both handled", async () => {
  const big = new Uint8Array(10 * 1024 * 1024 + 1);
  const r = await auditPublished({ url: FILE_URL }, { fetchImpl: async () => new Response(big) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /larger than 10 MB/);
});

test("?trades=&from= audits the file on load and says which file and from which date", async () => {
  App.page.fetchImpl = fileFetch();
  const search = `?trades=${encodeURIComponent(FILE_URL)}&from=${FROM}`;
  const state = await App.page.loadFromQuery(search);
  assert.equal(state.loaded.kind, "published");
  assert.equal(App.page.el.published.hidden, false);
  assert.equal(App.page.el.report.hidden, false);
  assert.equal(App.page.el.publishedSource.textContent, `File read: ${FILE_URL}`);
  assert.match(App.page.el.publishedFrom.textContent, /Only trades opened on or after 2024-01-02 were audited \(the date the link gave\)/);
  assert.equal(App.page.el.compareRows.children.length, 2);
  assert.match(App.page.el.loadStatus.textContent, /Loaded published file: http:\/\/localhost:8091\/data\/trades\/example\.csv, 2\d\d trades/);
  assert.equal(App.page.el.loadStatus.dataset.kind, "ok");
  assert.equal(state.publishedFile.auditedFrom, FROM);
  assert.equal(state.report.trades, state.publishedFile.audited.trades);
  assert.doesNotMatch(JSON.stringify(state), /XAUUSD/);
});

test("the file button and the examples still work after a linked file, and clear the linked note", async () => {
  await App.page.loadSample("small-steady-edge");
  assert.equal(App.page.el.published.hidden, true);
  assert.equal(App.page.getState().publishedFile, null);
  assert.equal(App.page.getState().loaded.kind, "sample");
  assert.ok(App.page.getState().report.trades > 1000);
});

test("bad or missing parameters show a plain message and leave the page as it is", async () => {
  const version = App.page.version;
  assert.equal(await App.page.loadFromQuery(""), null);
  assert.equal(await App.page.loadFromQuery("?utm=1"), null);
  const cases = [
    ["?from=2024-01-02", /no trades file/],
    ["?trades=notaurl&from=2024-01-02", /absolute/],
    ["?trades=ftp%3A%2F%2Fa.example%2Fx.csv", /http: and https:/],
    [`?trades=${encodeURIComponent(FILE_URL)}&from=2024-99-99`, /real date/],
  ];
  for (const [search, expected] of cases) {
    App.page.fetchImpl = fileFetch();
    const r = await App.page.loadFromQuery(search);
    assert.equal(r.ok, false, search);
    assert.match(App.page.el.loadStatus.textContent, expected, search);
    assert.equal(App.page.el.loadStatus.dataset.kind, "error");
  }
  App.page.fetchImpl = async () => { throw new TypeError("Failed to fetch"); };
  const failed = await App.page.loadFromQuery(`?trades=${encodeURIComponent(FILE_URL)}&from=${FROM}`);
  assert.equal(failed.ok, false);
  assert.match(App.page.el.loadStatus.textContent, /CORS/);
  assert.equal(App.page.version, version, "Nothing was loaded.");
});
