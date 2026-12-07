// Unit tests for the audit's statistics and the CSV reader. No DOM, no model.
// Run: node --test "sites/auditor/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { analyze, erfc, meanSdT, pValue, variantsToLoseIt } from "../js/stats.js";
import { normaliseTime, parseTradesCsv, riskMoney, splitCsvLine } from "../js/trades.js";

const HEADER = "open_time,close_time,symbol,side,lots,open_price,close_price,stop_loss,profit,commission,swap";

/** Close enough for values given to 7 significant digits. */
function near(actual, expected, tolerance = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
}

/**
 * Trades that each risk 100 (stop 10 points away, 0.1 lots of a contract worth 100 a point)
 * and end at the given multiples of that risk, one a day from 2024-01-01.
 */
function tradesInR(rs, { commission = 0 } = {}) {
  const rows = rs.map((r, i) => {
    const day = new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
    const close = 2000 + r * 10;
    return `${day} 10:00,${day} 12:00,XAUUSD,buy,0.10,2000.00,${close.toFixed(2)},1990.00,${(r * 100).toFixed(2)},${commission},0`;
  });
  return parseTradesCsv([HEADER, ...rows].join("\n")).trades;
}

test("erfc and pValue match tabulated values", () => {
  near(erfc(0), 1);
  near(erfc(1), 0.1572992);
  near(erfc(-1), 1.8427008);
  near(erfc(2), 0.004677735);
  near(pValue(0), 0.5);
  near(pValue(1.959964), 0.025, 1e-6);
  near(pValue(3), 0.001349898, 1e-7);
});

test("variantsToLoseIt is the fewest versions whose best is no longer significant at 5 %", () => {
  assert.equal(variantsToLoseIt(0.05), 1);
  assert.equal(variantsToLoseIt(0.2), 1);
  assert.equal(variantsToLoseIt(Number.NaN), 1);
  assert.equal(variantsToLoseIt(0), Infinity);
  // 1 - 0.99^5 = 0.049 is still below 5 %; 1 - 0.99^6 = 0.0585 is not.
  assert.equal(variantsToLoseIt(0.01), 6);
  for (const p of [0.03, 0.003, 0.0001]) {
    const n = variantsToLoseIt(p);
    assert.ok(1 - (1 - p) ** n > 0.05, `${n} versions at p = ${p} should be enough`);
    assert.ok(1 - (1 - p) ** (n - 1) <= 0.05, `${n - 1} versions at p = ${p} should not be enough`);
  }
});

test("meanSdT uses the sample standard deviation", () => {
  const s = meanSdT([1, 2, 3]);
  assert.equal(s.mean, 2);
  assert.equal(s.sd, 1);
  near(s.t, 2 * Math.sqrt(3));
  assert.deepEqual(meanSdT([]), { mean: 0, sd: 0, t: 0 });
  assert.deepEqual(meanSdT([5]), { mean: 5, sd: 0, t: 0 });
  assert.equal(meanSdT([2, 2, 2]).t, 0);
});

test("splitCsvLine handles quotes, doubled quotes and the separator inside quotes", () => {
  assert.deepEqual(splitCsvLine('a, "b,c" ,"say ""hi"""'), ["a", "b,c", 'say "hi"']);
  assert.deepEqual(splitCsvLine("1;2;;3", ";"), ["1", "2", "", "3"]);
});

test("normaliseTime accepts dates with dashes or dots and refuses impossible ones", () => {
  assert.equal(normaliseTime("2024-03-05 14:30"), "2024-03-05 14:30:00");
  assert.equal(normaliseTime("2024.03.05 14:30:15"), "2024-03-05 14:30:15");
  assert.equal(normaliseTime("2024-03-05T14:30:15Z"), "2024-03-05 14:30:15");
  assert.equal(normaliseTime("2024-02-30 10:00"), null);
  assert.equal(normaliseTime("2024-03-05 24:00"), null);
  assert.equal(normaliseTime("05/03/2024 14:30"), null);
});

test("riskMoney works out the money at the stop loss from the trade's own profit", () => {
  // Buy 0.1 lot at 2000, stop 1990, closed at 2020 for +200: 10 a point, so 100 at risk.
  near(riskMoney({ side: 1, openPrice: 2000, closePrice: 2020, stopLoss: 1990, profit: 200 }), 100);
  // A losing sell gives the same risk.
  near(riskMoney({ side: -1, openPrice: 2000, closePrice: 2005, stopLoss: 2010, profit: -50 }), 100);
  // No stop, a stop on the wrong side (moved past the entry), or no price move: unknown.
  assert.equal(riskMoney({ side: 1, openPrice: 2000, closePrice: 2020, stopLoss: null, profit: 200 }), null);
  assert.equal(riskMoney({ side: 1, openPrice: 2000, closePrice: 2020, stopLoss: 2005, profit: 200 }), null);
  assert.equal(riskMoney({ side: 1, openPrice: 2000, closePrice: 2000, stopLoss: 1990, profit: 0 }), null);
});

test("parseTradesCsv reads a semicolon file, adds costs to the net and sorts by close time", () => {
  const text = [
    "\uFEFFOpen Time;Close Time;Symbol;Side;Lots;Open Price;Close Price;Stop Loss;Profit;Commission;Swap",
    "2024-01-03 10:00;2024-01-03 11:00;XAUUSD;sell;0.10;2000;1990;2010;100;-0.7;-1.3",
    "2024-01-02 10:00;2024-01-02 11:00;XAUUSD;buy;0.10;2000;1995;;-50;;",
  ].join("\r\n");
  const { trades, errors, skipped } = parseTradesCsv(text);
  assert.deepEqual(errors, []);
  assert.equal(skipped, 0);
  assert.deepEqual(trades.map((t) => t.line), [3, 2]);
  assert.equal(trades[1].net, 100 - 0.7 - 1.3);
  near(trades[1].riskMoney, 100);
  assert.equal(trades[0].stopLoss, null);
  assert.equal(trades[0].riskMoney, null);
  assert.equal(trades[0].commission, 0);
});

test("parseTradesCsv skips bad rows with a reason and caps the error list", () => {
  const good = "2024-01-02 10:00,2024-01-02 11:00,XAUUSD,buy,0.10,2000,2010,1990,100,0,0";
  const bad = [
    "2024-01-02 10:00,2024-01-02 09:00,XAUUSD,buy,0.10,2000,2010,1990,100,0,0",
    "2024-01-02 10:00,2024-01-02 11:00,XAUUSD,hold,0.10,2000,2010,1990,100,0,0",
    "2024-01-02 10:00,2024-01-02 11:00,XAUUSD,buy,0,2000,2010,1990,100,0,0",
    "2024-01-02 10:00,2024-01-02 11:00,XAUUSD,buy,0.10,2000,2010,-5,100,0,0",
    "yesterday,2024-01-02 11:00,XAUUSD,buy,0.10,2000,2010,1990,100,0,0",
    "2024-01-02 10:00,2024-01-02 11:00,XAUUSD,buy,0.10,2000,2010,1990,abc,0,0",
  ];
  const { trades, errors, skipped } = parseTradesCsv([HEADER, good, ...bad].join("\n"));
  assert.equal(trades.length, 1);
  assert.equal(skipped, 6);
  assert.equal(errors.length, 5);
  assert.deepEqual(errors.slice(0, 4), [
    "Line 3: close_time is before open_time.",
    'Line 4: side must be "buy" or "sell".',
    "Line 5: lots, open_price and close_price must be positive numbers and profit a number.",
    "Line 6: stop_loss, commission and swap must be numbers when given.",
  ]);
});

test("parseTradesCsv names the missing columns, and says when there is nothing to read", () => {
  assert.deepEqual(parseTradesCsv("").errors, ["The file is empty."]);
  assert.deepEqual(parseTradesCsv(`${HEADER}\n\n`).errors, ["The file has a header but no trades."]);
  const { trades, errors } = parseTradesCsv("open_time,close_time,symbol,side\n2024-01-02 10:00,2024-01-02 11:00,XAUUSD,buy");
  assert.equal(trades.length, 0);
  assert.match(errors[0], /^Missing columns: lots, open_price, close_price, profit\./);
});

test("analyze works out the report's numbers by hand-checkable rules", () => {
  // +2, -1, +2, -1, -1 R: net +1 R = +100, win rate 40 %, profit factor 400 / 300.
  const report = analyze(tradesInR([2, -1, 2, -1, -1]));
  assert.equal(report.trades, 5);
  near(report.net, 100);
  near(report.winRate, 0.4);
  near(/** @type {number} */ (report.profitFactor), 4 / 3);
  // Balance 200, 100, 300, 200, 100: the deepest fall from a peak is 300 -> 100.
  near(report.maxDrawdown, 200);
  assert.equal(report.r?.coverage, 1);
  near(/** @type {number} */ (report.r?.mean), 0.2);
  assert.equal(report.luck.basis, "R");
  assert.equal(report.verdict.level, "too-few");
  assert.deepEqual(report.perYear.map((y) => [y.year, y.trades]), [["2024", 5]]);
});

test("verdict levels follow t, with the reasons for each", () => {
  // 40 trades: 2 R wins and 1 R losses in a fixed pattern, so t is known exactly.
  const pattern = (wins, n) => Array.from({ length: n }, (_, i) => (i % 10 < wins ? 2 : -1));
  const luck = analyze(tradesInR(pattern(4, 40)));
  // Mean 0.2 R, sd 1.4877, t = 0.2 / 1.4877 * sqrt(40) = 0.85.
  assert.equal(luck.verdict.level, "luck");
  near(luck.luck.t, 0.2 / Math.sqrt((16 * 1.8 ** 2 + 24 * 1.2 ** 2) / 39) * Math.sqrt(40), 1e-9);
  assert.match(luck.verdict.reasons[0], /^t = 0\.85: a strategy with no edge at all does this well about 20 % of the time\.$/);

  const strong = analyze(tradesInR(pattern(6, 60)));
  assert.equal(strong.verdict.level, "strong");
  assert.ok(strong.luck.t >= 3);

  const losing = analyze(tradesInR(pattern(3, 40), { commission: -20 }));
  assert.equal(losing.verdict.level, "losing");
});

test("money basis and concentration reasons", () => {
  // No stop losses: the audit falls back to money and says so.
  const rows = Array.from({ length: 40 }, (_, i) => {
    const day = new Date(Date.UTC(2023, 0, 2 + i * 10)).toISOString().slice(0, 10);
    const profit = i < 2 ? 5000 : i % 2 ? 50 : -60;
    return `${day} 10:00,${day} 12:00,XAUUSD,buy,0.10,2000,2010,,${profit},0,0`;
  });
  const report = analyze(parseTradesCsv([HEADER, ...rows].join("\n")).trades);
  assert.equal(report.luck.basis, "money");
  assert.equal(report.r, null);
  assert.ok(report.verdict.reasons.some((r) => r.startsWith("Most trades have no stop loss")));
  assert.ok(report.verdict.reasons.some((r) => /^The 5 best trades made \d+ % of the net profit\.$/.test(r)));
  assert.equal(report.perYear.length, 2);
});
