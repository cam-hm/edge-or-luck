// Tests for reading MetaTrader 5 reports (js/mt5.js). No DOM, no model.
// The full-size reports come from tools/sample_formats.mjs, which writes MT5's layout from
// what its reports contain; the small ones below are written by hand.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { bracketTradeList, toCsv, toMt5History, toMt5Tester, utf16 } from "../../../tools/sample_formats.mjs";
import { decodeBytes, parseMt5Html, readTradesFile, tableRows } from "../js/mt5.js";
import { analyze } from "../js/stats.js";

const enc = (s) => new TextEncoder().encode(s);

/** Close enough for prices and money. */
function near(actual, expected, tolerance = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
}

const ORDERS = ["Open Time", "Order", "Symbol", "Type", "Volume", "Price", "S / L", "T / P", "Time", "State", "Comment"];
const DEALS = ["Time", "Deal", "Symbol", "Type", "Direction", "Volume", "Price", "Order", "Commission", "Swap", "Profit", "Balance", "Comment"];
const tr = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;

/** A small Strategy Tester report: orders [order, type, volume, price, sl, tp], deals [time, type, direction, volume, price, order, commission, profit, comment]. */
function tester(orders, deals) {
  return [
    "<html><body><table>",
    tr(["<b>Orders</b>"]),
    tr(ORDERS),
    ...orders.map(([order, type, volume, price, sl, tp]) => tr(["2024.01.02 10:00:00", order, "XAUUSD", type, `${volume} / ${volume}`, price, sl, tp, "2024.01.02 10:00:00", "filled", ""])),
    tr([""]),
    tr(["<b>Deals</b>"]),
    tr(DEALS),
    tr(["2024.01.01 00:00:00", "1", "", "balance", "", "", "", "", "0.00", "0.00", "10 000.00", "10 000.00", ""]),
    ...deals.map(([time, type, direction, volume, price, order, commission, profit, comment], i) =>
      tr([time, String(i + 2), "XAUUSD", type, direction, volume, price, order, commission, "0.00", profit, "", comment ?? ""]),
    ),
    '<tr><td colspan=8></td><td>0.00</td><td>0.00</td><td>0.00</td><td>0.00</td><td></td></tr>',
    "</table></body></html>",
  ].join("\n");
}

test("tableRows reads cells, entities and colspan", () => {
  const rows = tableRows('<table><tr><td colspan=2>a&amp;b</td><TD class=x>c&nbsp;d <b>e</b></td></tr><tr><th>f&#8722;g</th></table>');
  assert.deepEqual(rows, [["a&b", "", "c d e"], ["f−g"]]);
});

test("decodeBytes reads UTF-16 with or without a byte order mark, and UTF-8", () => {
  const text = "<table><tr><td>Deal</td></tr></table>";
  assert.equal(decodeBytes(utf16(text)), text);
  assert.equal(decodeBytes(Buffer.from(text, "utf16le")), text);
  const be = Buffer.from(`\uFEFF${text}`, "utf16le").swap16();
  assert.equal(decodeBytes(be), text);
  assert.equal(decodeBytes(enc(`\uFEFF${text}`)), text);
});

test("the same trades read the same from CSV, a tester report and a history report", () => {
  const trades = bracketTradeList({ seed: 3, count: 120, start: "2024-01-02", end: "2024-06-28", winProb: 0.4, target: 2 });
  // Some positions overlap, so the tester report needs the deals' comments to pair them.
  const overlaps = trades.filter((x, i) => trades.slice(0, i).some((y) => y.closeTime > x.openTime)).length;
  assert.ok(overlaps > 0, "The test data should have overlapping positions.");
  const csv = readTradesFile(enc(toCsv(trades)));
  for (const [format, bytes] of [["mt5-tester", utf16(toMt5Tester(trades))], ["mt5-history", utf16(toMt5History(trades))]]) {
    const read = readTradesFile(bytes);
    assert.equal(read.format, format);
    assert.deepEqual(read.errors, []);
    assert.equal(read.trades.length, csv.trades.length);
    read.trades.forEach((t, i) => {
      const c = csv.trades[i];
      for (const k of ["openTime", "closeTime", "symbol", "side", "stopLoss"]) assert.equal(t[k], c[k], `${format} trade ${i} ${k}`);
      for (const k of ["lots", "openPrice", "closePrice", "profit", "commission", "net", "riskMoney"]) near(t[k], c[k], 1e-6);
    });
    const a = analyze(read.trades);
    const b = analyze(csv.trades);
    near(a.luck.t, b.luck.t, 1e-9);
    assert.equal(a.verdict.level, b.verdict.level);
  }
});

test("a deal that names the stop it hit closes that position, not the oldest", () => {
  const html = tester(
    [["2", "buy", "0.10", "2000.00", "1990.00", "2020.00"], ["3", "buy", "0.10", "2005.00", "1995.00", "2025.00"]],
    [
      ["2024.01.02 10:00:00", "buy", "in", "0.10", "2000.00", "2", "-0.35", "0.00"],
      ["2024.01.02 10:05:00", "buy", "in", "0.10", "2005.00", "3", "-0.35", "0.00"],
      ["2024.01.02 11:00:00", "sell", "out", "0.10", "1995.00", "4", "-0.35", "-100.00", "sl 1995.00"],
      ["2024.01.02 12:00:00", "sell", "out", "0.10", "2010.00", "5", "-0.35", "100.00"],
    ],
  );
  const read = parseMt5Html(html);
  assert.ok(read);
  assert.deepEqual(read.errors, []);
  const [first, second] = read.trades;
  // The stop at 1995 belongs to the second buy, opened at 2005.
  assert.equal(first.openPrice, 2005);
  assert.equal(first.stopLoss, 1995);
  near(first.riskMoney, 100);
  near(first.net, -100.7);
  // The other out deal has no comment, so it closes what is left: the first buy.
  assert.equal(second.openPrice, 2000);
  assert.equal(second.stopLoss, 1990);
  near(second.riskMoney, 100);
});

test("a position closed in two parts gives two trades with their share of the entry commission", () => {
  const html = tester(
    [["2", "sell", "0.20", "2000.00", "2010.00", "1980.00"]],
    [
      ["2024.01.02 10:00:00", "sell", "in", "0.20", "2000.00", "2", "-1.40", "0.00"],
      ["2024.01.02 11:00:00", "buy", "out", "0.10", "1990.00", "3", "-0.70", "100.00"],
      ["2024.01.02 12:00:00", "buy", "out", "0.10", "1980.00", "4", "-0.70", "200.00", "tp 1980.00"],
    ],
  );
  const read = parseMt5Html(html);
  assert.ok(read);
  assert.deepEqual(read.trades.map((t) => [t.side, t.lots, t.openPrice, t.closePrice, t.commission, t.stopLoss]), [
    [-1, 0.1, 2000, 1990, -1.4, 2010],
    [-1, 0.1, 2000, 1980, -1.4, 2010],
  ]);
  // 10 points of a 0.10 lot made 100, so the 10-point stop risked 100.
  near(read.trades[0].riskMoney, 100);
});

test("a reversal deal closes the position and opens the rest the other way", () => {
  const html = tester(
    [["2", "buy", "0.10", "2000.00", "", ""], ["3", "sell", "0.30", "2010.00", "", ""]],
    [
      ["2024.01.02 10:00:00", "buy", "in", "0.10", "2000.00", "2", "0.00", "0.00"],
      ["2024.01.02 11:00:00", "sell", "in/out", "0.30", "2010.00", "3", "0.00", "100.00"],
      ["2024.01.02 12:00:00", "buy", "out", "0.20", "2000.00", "4", "0.00", "200.00"],
    ],
  );
  const read = parseMt5Html(html);
  assert.ok(read);
  assert.deepEqual(read.errors, []);
  assert.deepEqual(read.trades.map((t) => [t.side, t.lots, t.openPrice, t.closePrice, t.profit, t.stopLoss]), [
    [1, 0.1, 2000, 2010, 100, null],
    [-1, 0.2, 2010, 2000, 200, null],
  ]);
});

test("unmatched deals and positions still open are left out with a reason", () => {
  const html = tester(
    [],
    [
      ["2024.01.02 10:00:00", "sell", "out", "0.10", "1990.00", "3", "0.00", "-100.00"],
      ["2024.01.02 11:00:00", "buy", "in", "0.10", "2000.00", "4", "0.00", "0.00"],
    ],
  );
  const read = parseMt5Html(html);
  assert.ok(read);
  assert.equal(read.trades.length, 0);
  assert.equal(read.skipped, 2);
  assert.deepEqual(read.errors, [
    "Deal 2: closes a position the report never opens.",
    "1 position(s) were still open at the end of the report; they are left out.",
  ]);
});

test("a history report's bad row is left out with its position number", () => {
  const html = [
    "<table>",
    tr(["Time", "Position", "Symbol", "Type", "Volume", "Price", "S / L", "T / P", "Time", "Price", "Commission", "Swap", "Profit"]),
    tr(["2024.01.02 10:00:00", "77", "XAUUSD", "buy", "0.10", "2000.00", "1990.00", "", "2024.01.02 11:00:00", "2010.00", "-0.70", "0.00", "100.00"]),
    tr(["2024.01.03 10:00:00", "78", "XAUUSD", "buy", "0.10", "2000.00", "", "", "2024.01.03 09:00:00", "2010.00", "-0.70", "0.00", "100.00"]),
    "</table>",
  ].join("");
  const read = readTradesFile(enc(html));
  assert.equal(read.format, "mt5-history");
  assert.equal(read.trades.length, 1);
  assert.deepEqual(read.errors, ["Position 78: close_time is before open_time."]);
});

test("an Excel file or an HTML file without MT5 tables is refused with what to do", () => {
  const xlsx = readTradesFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]));
  assert.equal(xlsx.trades.length, 0);
  assert.match(xlsx.errors[0], /Excel file\. Save the MT5 report as HTML/);
  const other = readTradesFile(enc("<html><table><tr><td>Hello</td></tr></table></html>"));
  assert.equal(other.trades.length, 0);
  assert.match(other.errors[0], /no MT5 Deals or Positions table/);
  // CSV still goes to the CSV reader.
  assert.equal(readTradesFile(enc("open_time,close_time\n")).format, "csv");
});

test("the sample MT5 reports on the page read without problems and agree", async () => {
  const testerRead = readTradesFile(await readFile(new URL("../samples/mt5/ReportTester-example.html", import.meta.url)));
  const historyRead = readTradesFile(await readFile(new URL("../samples/mt5/ReportHistory-example.html", import.meta.url)));
  for (const read of [testerRead, historyRead]) {
    assert.deepEqual(read.errors, []);
    assert.equal(read.trades.length, 300);
  }
  near(analyze(testerRead.trades).luck.t, analyze(historyRead.trades).luck.t, 1e-9);
});
