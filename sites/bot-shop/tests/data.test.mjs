// Checks the made-up data and the page's own hash check, without the assistant.
// Run: node --test "sites/bot-shop/tests/*.test.mjs"
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { analyze } from "../../auditor/js/stats.js";
import { readTradesFile } from "../../auditor/js/mt5.js";
import { StubDocument } from "./stub_document.mjs";

const SITE = fileURLToPath(new URL("../", import.meta.url));
const ROOT = path.resolve(SITE, "../..");
const IDS = ["aurum-trend-pro", "gold-pullback", "breakout-prime"];
const FORWARD_FROM = "2024-01-02";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Every file under a folder, as relative path to content. */
async function readTree(dir) {
  const out = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    out[path.relative(dir, file)] = (await readFile(file)).toString("base64");
  }
  return out;
}

const bots = JSON.parse(await readFile(path.join(SITE, "data/bots.json"), "utf8"));

// The page, with its files read from disk.
globalThis.document = StubDocument.fromHtml(await readFile(path.join(SITE, "index.html"), "utf8"), "http://localhost:8091/");
const { App, sha256Hex, splitTrades } = await import("../js/app.js");
App.page.fetchBytes = async (url) => new Uint8Array(await readFile(url));

test("the data is the same on every run, and the committed files are what the script writes", async () => {
  const runs = [];
  for (let i = 0; i < 2; i++) {
    const dir = await mkdtemp(path.join(tmpdir(), "bot-shop-"));
    try {
      const res = spawnSync(process.execPath, ["tools/make_samples.mjs"], { cwd: ROOT, env: { ...process.env, MAKE_SAMPLES_ROOT: dir }, encoding: "utf8" });
      assert.equal(res.status, 0, res.stderr);
      runs.push(await readTree(path.join(dir, "sites/bot-shop/data")));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  assert.deepEqual(runs[0], runs[1]);
  assert.deepEqual(runs[0], await readTree(path.join(SITE, "data")));
});

test("three made-up bots, each with a registration made before the forward test", () => {
  assert.match(bots.madeUp, /made up/);
  assert.deepEqual(bots.bots.map((b) => b.id), IDS);
  for (const bot of bots.bots) {
    assert.ok(bot.name && bot.seller.includes("made up") && bot.description.length > 40 && bot.description.length < 330);
    assert.ok(bot.priceUsdPerMonth > 0);
    assert.deepEqual(Object.keys(bot.sellerClaims), ["backtestReturnPct", "winRatePct", "maxDrawdownPct"]);
    assert.equal(bot.registration.registeredAt, "2024-01-02");
    assert.equal(bot.registration.rulesFile, `data/rules/${bot.id}.txt`);
    assert.match(bot.registration.rulesHash, /^[0-9a-f]{64}$/);
    assert.equal(bot.tradesFile, `data/trades/${bot.id}.csv`);
  }
});

test("the trades run from 2023-01-02 to 2024-12-31 and split at the registration day", async () => {
  for (const bot of bots.bots) {
    const csv = await readFile(path.join(SITE, bot.tradesFile), "utf8");
    assert.ok(csv.startsWith("open_time,close_time,symbol,side,lots,open_price,close_price,stop_loss,profit,commission,swap\n"));
    const days = csv.trim().split("\n").slice(1).map((row) => row.slice(0, 10));
    assert.ok(days[0] >= "2023-01-02" && days[0] < "2023-02-01");
    assert.ok(days.at(-1) <= "2024-12-31" && days.at(-1) > "2024-12-01");
    const { before, after } = splitTrades(csv, bot.registration.registeredAt);
    assert.equal(before.count + after.count, days.length);
    assert.ok(before.to < "2024-01-02" && after.from > "2024-01-02");
    assert.ok(before.count > 50 && after.count > 50);
  }
});

test("the registered hash matches the rules file for aurum-trend-pro and gold-pullback, not for breakout-prime", async () => {
  const matches = {};
  for (const bot of bots.bots) {
    const rules = await readFile(path.join(SITE, bot.registration.rulesFile));
    matches[bot.id] = sha256(rules) === bot.registration.rulesHash;
    assert.ok(rules.toString().split("\n").filter(Boolean).length >= 5, "The rules have a few lines.");
  }
  assert.deepEqual(matches, { "aurum-trend-pro": true, "gold-pullback": true, "breakout-prime": false });
  // One line was changed, such as the stop distance.
  const eddie = (await readFile(path.join(SITE, "data/rules/breakout-prime.txt"), "utf8")).split("\n");
  const sam = (await readFile(path.join(SITE, "data/rules/gold-pullback.txt"), "utf8")).split("\n");
  assert.ok(eddie.some((l) => l.startsWith("Stop: between 2 and 4 dollars")));
  assert.ok(sam.some((l) => l.startsWith("Stop: between 4 and 8 dollars")));
});

test("the page's own hash check gives the same three results", async () => {
  await App.page.ensureLoaded();
  const results = {};
  for (const id of IDS) {
    const card = App.page.cards.get(id);
    const rules = await readFile(path.join(SITE, `data/rules/${id}.txt`));
    // The browser's SHA-256 gives the same value as node:crypto.
    assert.equal(await sha256Hex(new Uint8Array(rules)), sha256(rules));
    results[id] = [card.hash.status, card.el.hash.textContent, card.el.hash.getAttribute("data-status")];
    assert.equal(card.el.rules.textContent, rules.toString(), "The rules text is on the card.");
  }
  assert.deepEqual(results, {
    "aurum-trend-pro": ["match", "✓ Rules match the registered hash", "match"],
    "gold-pullback": ["match", "✓ Rules match the registered hash", "match"],
    "breakout-prime": ["changed", "✗ Rules changed since registration", "changed"],
  });
  const changed = App.page.cards.get("breakout-prime");
  assert.notEqual(changed.hash.hashNow, bots.bots[2].registration.rulesHash);
  assert.equal(changed.el.hashNow.hidden, false);
});

test("a rules file that cannot be read is reported, not called a match", async () => {
  const page = new (App.page.constructor)(document);
  page.fetchBytes = async (url) => {
    if (String(url).endsWith(".txt")) throw new Error("HTTP 404");
    return new Uint8Array(await readFile(url));
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    await page.ensureLoaded();
  } finally {
    console.error = quiet;
  }
  assert.equal(page.cards.get("gold-pullback").hash.status, "error");
  assert.equal(page.cards.get("gold-pullback").el.hash.textContent, "! Could not check the rules");
});

test("the descriptions are sales text: nothing about edge, luck, how the data was made or changed rules", () => {
  assert.doesNotMatch(bots.madeUp + bots.bots.map((b) => `${b.id} ${b.name}`).join(" "), /overfit|ollie|steady|sam\b|eddie|edited/i);
  for (const bot of bots.bots) {
    assert.doesNotMatch(bot.description, /edge|luck|made up|changed|edited|no edge|overfit|random|seed|simulat|generated|hash/i, bot.id);
    assert.ok(bot.description.split(/(?<=[.!?])\s+/).length <= 2, `${bot.id}: one or two sentences.`);
  }
});

/** The auditor's own analysis of a bot's trades before and from the registration day. */
async function verdicts(id) {
  const csv = await readFile(path.join(SITE, `data/trades/${id}.csv`));
  const all = readTradesFile(new Uint8Array(csv)).trades;
  const before = all.filter((t) => t.openTime.slice(0, 10) < FORWARD_FROM);
  const after = all.filter((t) => t.openTime.slice(0, 10) >= FORWARD_FROM);
  const wins = all.filter((t) => t.profit > 0).length / all.length;
  const perYear = Object.groupBy(all, (t) => t.openTime.slice(0, 4));
  return { backtest: analyze(before), forward: analyze(after), winRate: wins, maxPerYear: Math.max(...Object.values(perYear).map((x) => x.length)) };
}

test("aurum-trend-pro: a strong backtest, then luck or losing in the forward test", async () => {
  const v = await verdicts("aurum-trend-pro");
  assert.equal(v.backtest.verdict.level, "strong");
  assert.ok(["luck", "losing"].includes(v.forward.verdict.level), v.forward.verdict.level);
});

test("gold-pullback: a plausible real edge, strong in the forward test too", async () => {
  const v = await verdicts("gold-pullback");
  assert.equal(v.forward.verdict.level, "strong");
  assert.ok(["strong", "fragile"].includes(v.backtest.verdict.level), v.backtest.verdict.level);
  assert.ok(v.backtest.net > 0 && v.forward.net > 0);
  assert.ok(v.winRate <= 0.5, `win rate ${v.winRate} is too high for a 2 R target`);
  assert.ok(v.maxPerYear <= 300, `${v.maxPerYear} trades in a year`);
});

test("the seller's claims are computed from each bot's backtest trades", async () => {
  for (const bot of bots.bots) {
    const v = await verdicts(bot.id);
    const csv = await readFile(path.join(SITE, bot.tradesFile));
    const back = readTradesFile(new Uint8Array(csv)).trades.filter((t) => t.openTime.slice(0, 10) < FORWARD_FROM);
    const wins = back.filter((t) => t.profit > 0).length;
    assert.equal(bot.sellerClaims.winRatePct, Math.round((wins / back.length) * 1000) / 10);
    const net = back.reduce((a, t) => a + t.net, 0);
    assert.equal(bot.sellerClaims.backtestReturnPct, Math.round((net / 10000) * 1000) / 10);
    assert.ok(v.backtest.trades === back.length);
  }
});
