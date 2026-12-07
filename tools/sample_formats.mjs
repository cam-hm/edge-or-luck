// Made-up trade lists, and the same trades written as CSV and as MetaTrader 5 reports.
// Used by tools/make_samples.mjs and by the tests (the formats must give the same audit).
//
// The MT5 layouts follow MT5's own HTML reports (UTF-16 with a byte order mark, money
// with a space between thousands): the Strategy Tester report (Orders and Deals) and the
// account History report (Positions). They are written from what those reports contain,
// not copied from a real export.

/** Small seeded PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n) => String(n).padStart(2, "0");
/** "2024-03-05 14:30:00", or with dots as MT5 writes it. */
export const fmtTime = (ms, sep = "-") => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${sep}${pad(d.getUTCMonth() + 1)}${sep}${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00`;
};

/**
 * Gold trades with a fixed stop and target: each wins `target` R with probability
 * `winProb`, else loses 1 R. Sized to risk about 100 (1 % of 10,000). Commission 7 a lot.
 */
export function bracketTradeList({ seed, count, start, end, winProb, target }) {
  const rand = rng(seed);
  const t0 = Date.parse(`${start}T00:00:00Z`);
  const span = Date.parse(`${end}T00:00:00Z`) - t0;
  const times = [];
  while (times.length < count) {
    const d = new Date(t0 + Math.floor(rand() * span));
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    d.setUTCHours(7 + Math.floor(rand() * 12), Math.floor(rand() * 60), 0, 0);
    times.push(d.getTime());
  }
  times.sort((a, b) => a - b);
  const trades = [];
  let price = 1850;
  for (const t of times) {
    price = Math.max(1200, price * (1 + (rand() - 0.5) * 0.01));
    const side = rand() < 0.5 ? 1 : -1;
    const stop = Math.round((4 + rand() * 4) * 100) / 100;
    const lots = Math.max(0.01, Math.floor((100 / (stop * 100)) * 100) / 100);
    const r = rand() < winProb ? target : -1;
    const open = Math.round(price * 100) / 100;
    const close = Math.round((open + side * r * stop) * 100) / 100;
    const sl = Math.round((open - side * stop) * 100) / 100;
    const tp = Math.round((open + side * target * stop) * 100) / 100;
    const profit = Math.round((close - open) * side * 100 * lots * 100) / 100;
    const commission = -Math.round(7 * lots * 100) / 100;
    const closeTime = t + (20 + Math.floor(rand() * 280)) * 60000;
    trades.push({ openTime: t, closeTime, symbol: "XAUUSD", side, lots, open, close, sl, tp, hit: r === -1 ? "sl" : "tp", profit, commission, swap: 0 });
  }
  return trades;
}

const CSV_HEADER = "open_time,close_time,symbol,side,lots,open_price,close_price,stop_loss,profit,commission,swap";

export function toCsv(trades) {
  const rows = trades.map((x) =>
    [fmtTime(x.openTime), fmtTime(x.closeTime), x.symbol, x.side === 1 ? "buy" : "sell", x.lots.toFixed(2), x.open.toFixed(2), x.close.toFixed(2), x.sl.toFixed(2), x.profit.toFixed(2), x.commission.toFixed(2), x.swap.toFixed(2)].join(","),
  );
  return [CSV_HEADER, ...rows].join("\n") + "\n";
}

/** Money as MT5 writes it in reports: "10 000.00", "-73.44". */
export function mt5Money(x) {
  const [whole, cents] = Math.abs(x).toFixed(2).split(".");
  return `${x < 0 && Number(x.toFixed(2)) !== 0 ? "-" : ""}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, " ")}.${cents}`;
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const row = (cells, attrs = 'bgcolor="#FFFFFF" align=right') => `<tr ${attrs}>${cells.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`;
const title = (text, cols) => `<tr align=left><td colspan=${cols} style="height: 30px"><div style="font: 10pt Tahoma"><b>${esc(text)}</b></div></td></tr>`;
const header = (cells) => `<tr bgcolor="#E5F0FC" align=center>${cells.map((c) => `<td nowrap><b>${esc(c)}</b></td>`).join("")}</tr>`;
const info = (label, value, cols) => `<tr align=right><td nowrap colspan=3>${esc(label)}</td><td nowrap colspan=${cols - 3} align=left><b>${esc(value)}</b></td></tr>`;
const page = (heading, body) =>
  `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">\r\n<html>\r\n<head>\r\n<title>${esc(heading)}</title>\r\n<meta name="generator" content="Edge or Luck? sample (made up)">\r\n</head>\r\n<body>\r\n<div align=center>\r\n<table cellspacing=1 cellpadding=3 border=0 width=1220>\r\n${body.join("\r\n")}\r\n</table>\r\n</div>\r\n</body>\r\n</html>\r\n`;

/** UTF-16 little-endian with a byte order mark, as MT5 saves its reports. */
export const utf16 = (text) => Buffer.from(`\uFEFF${text}`, "utf16le");

/** The trades' opening and closing as events in time order, with MT5 order and deal numbers. */
function events(trades) {
  const list = [];
  trades.forEach((x, i) => {
    list.push({ time: x.openTime, kind: "in", i });
    list.push({ time: x.closeTime, kind: "out", i });
  });
  list.sort((a, b) => a.time - b.time || (a.kind === b.kind ? a.i - b.i : a.kind === "out" ? -1 : 1));
  list.forEach((e, n) => (e.number = n + 2));
  return list;
}

const splitCommission = (x) => {
  const entry = -Math.round(3.5 * x.lots * 100) / 100;
  return { entry, exit: Math.round((x.commission - entry) * 100) / 100 };
};

/** The same trades as an MT5 Strategy Tester report (HTML text). */
export function toMt5Tester(trades, { expert = "Example Bracket EA", deposit = 10000 } = {}) {
  const ev = events(trades);
  const orderRows = ev.map((e) => {
    const x = trades[e.i];
    const vol = `${x.lots.toFixed(2)} / ${x.lots.toFixed(2)}`;
    if (e.kind === "in") {
      return row([fmtTime(e.time, "."), e.number, x.symbol, x.side === 1 ? "buy" : "sell", vol, x.open.toFixed(2), x.sl.toFixed(2), x.tp.toFixed(2), fmtTime(e.time, "."), "filled", ""]);
    }
    const level = x.hit === "sl" ? x.sl : x.tp;
    return row([fmtTime(e.time, "."), e.number, x.symbol, x.side === 1 ? "sell" : "buy", vol, x.close.toFixed(2), "", "", fmtTime(e.time, "."), "filled", `${x.hit} ${level.toFixed(2)}`]);
  });
  let balance = deposit;
  let totalCommission = 0;
  let totalProfit = 0;
  const first = new Date(ev[0].time);
  first.setUTCHours(0, 0, 0, 0);
  const dealRows = [row([fmtTime(first.getTime(), "."), 1, "", "balance", "", "", "", "", "0.00", "0.00", mt5Money(deposit), mt5Money(deposit), ""])];
  for (const e of ev) {
    const x = trades[e.i];
    const c = splitCommission(x);
    if (e.kind === "in") {
      balance += c.entry;
      totalCommission += c.entry;
      dealRows.push(row([fmtTime(e.time, "."), e.number, x.symbol, x.side === 1 ? "buy" : "sell", "in", x.lots.toFixed(2), x.open.toFixed(2), e.number, mt5Money(c.entry), "0.00", "0.00", mt5Money(balance), ""]));
    } else {
      balance += c.exit + x.profit + x.swap;
      totalCommission += c.exit;
      totalProfit += x.profit;
      const level = x.hit === "sl" ? x.sl : x.tp;
      dealRows.push(row([fmtTime(e.time, "."), e.number, x.symbol, x.side === 1 ? "sell" : "buy", "out", x.lots.toFixed(2), x.close.toFixed(2), e.number, mt5Money(c.exit), mt5Money(x.swap), mt5Money(x.profit), mt5Money(balance), `${x.hit} ${level.toFixed(2)}`]));
    }
  }
  const totals = `<tr bgcolor="#F7F7F7" align=right><td colspan=8></td><td>${mt5Money(totalCommission)}</td><td>0.00</td><td>${mt5Money(totalProfit)}</td><td>${mt5Money(balance)}</td><td></td></tr>`;
  const from = fmtTime(trades[0].openTime, ".").slice(0, 10);
  const to = fmtTime(trades[trades.length - 1].closeTime, ".").slice(0, 10);
  return page("Strategy Tester Report", [
    `<tr align=center><td colspan=13><div style="font: 20pt Tahoma"><b>Strategy Tester Report</b></div></td></tr>`,
    `<tr align=center><td colspan=13><div style="font: 10pt Tahoma"><b>Example-Demo (Build 5000)</b></div></td></tr>`,
    title("Settings", 13),
    info("Expert:", expert, 13),
    info("Symbol:", trades[0].symbol, 13),
    info("Period:", `M15 (${from} - ${to})`, 13),
    info("Initial Deposit:", mt5Money(deposit), 13),
    info("Note:", "Made-up trades for trying Edge or Luck?. Not a real backtest.", 13),
    title("Results", 13),
    info("Total Net Profit:", mt5Money(balance - deposit), 13),
    info("Total Trades:", trades.length, 13),
    title("Orders", 13),
    header(["Open Time", "Order", "Symbol", "Type", "Volume", "Price", "S / L", "T / P", "Time", "State", "Comment"]),
    ...orderRows,
    `<tr><td colspan=13 style="height: 10px"></td></tr>`,
    title("Deals", 13),
    header(["Time", "Deal", "Symbol", "Type", "Direction", "Volume", "Price", "Order", "Commission", "Swap", "Profit", "Balance", "Comment"]),
    ...dealRows,
    totals,
  ]);
}

/** The same trades as an MT5 account History report (HTML text): Positions, then Deals. */
export function toMt5History(trades, { deposit = 10000 } = {}) {
  const positions = trades.map((x, n) =>
    row([fmtTime(x.openTime, "."), 1000 + n, x.symbol, x.side === 1 ? "buy" : "sell", x.lots.toFixed(2), x.open.toFixed(2), x.sl.toFixed(2), x.tp.toFixed(2), fmtTime(x.closeTime, "."), x.close.toFixed(2), mt5Money(x.commission), mt5Money(x.swap), mt5Money(x.profit)]),
  );
  // The history report also lists deals; the reader must use the Positions table.
  const tester = toMt5Tester(trades, { deposit });
  const deals = tester.slice(tester.indexOf("<tr align=left><td colspan=13 style=\"height: 30px\"><div style=\"font: 10pt Tahoma\"><b>Deals"), tester.indexOf("</table>"));
  return page("Trade History Report", [
    `<tr align=center><td colspan=13><div style="font: 20pt Tahoma"><b>Trade History Report</b></div></td></tr>`,
    info("Name:", "Example Trader", 13),
    info("Account:", "00000000 (USD, Example-Demo, Hedge)", 13),
    info("Note:", "Made-up trades for trying Edge or Luck?. Not a real account.", 13),
    title("Positions", 13),
    header(["Time", "Position", "Symbol", "Type", "Volume", "Price", "S / L", "T / P", "Time", "Price", "Commission", "Swap", "Profit"]),
    ...positions,
    `<tr><td colspan=13 style="height: 10px"></td></tr>`,
    deals,
  ]);
}
