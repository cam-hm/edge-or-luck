// @ts-check
/**
 * Reads a list of closed trades from CSV text.
 *
 * Columns (header row, any order, case-insensitive): open_time, close_time, symbol, side,
 * lots, open_price, close_price, stop_loss, profit, commission, swap. stop_loss,
 * commission and swap may be missing or empty. Times are "YYYY-MM-DD HH:MM[:SS]" or ISO
 * 8601, in the account's time zone. profit is the trade's gross result in the account
 * currency, without commission and swap.
 *
 * Everything here runs in the visitor's browser; nothing is sent anywhere.
 */

/**
 * @typedef {object} Trade
 * @property {number} line          Line number in the file (1 = header).
 * @property {string} openTime      As given, "YYYY-MM-DD HH:MM[:SS]".
 * @property {string} closeTime
 * @property {string} symbol
 * @property {1 | -1} side          1 buy, -1 sell.
 * @property {number} lots
 * @property {number} openPrice
 * @property {number} closePrice
 * @property {number | null} stopLoss
 * @property {number} profit        Gross, account currency.
 * @property {number} commission
 * @property {number} swap
 * @property {number} net           profit + commission + swap.
 * @property {number | null} riskMoney  Money lost at the stop loss, when it can be worked out.
 */

/**
 * @typedef {object} ParseResult
 * @property {Trade[]} trades
 * @property {string[]} errors       One line per problem, at most MAX_ERRORS.
 * @property {number} skipped        Rows that were not read.
 */

export const REQUIRED = ["open_time", "close_time", "symbol", "side", "lots", "open_price", "close_price", "profit"];
export const OPTIONAL = ["stop_loss", "commission", "swap"];
export const MAX_ROWS = 50000;
const MAX_ERRORS = 5;
const TIME = /^(\d{4})[-.](\d{2})[-.](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/;

/**
 * Split one CSV line into fields. Handles quoted fields with commas and doubled quotes.
 *
 * @param {string} line
 * @param {string} sep
 * @returns {string[]}
 */
export function splitCsvLine(line, sep = ",") {
  const out = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === sep) {
      out.push(field);
      field = "";
    } else {
      field += ch;
    }
  }
  out.push(field);
  return out.map((f) => f.trim());
}

/**
 * Normalise a time to "YYYY-MM-DD HH:MM:SS", or null when it is not a valid time.
 *
 * @param {string} s
 * @returns {string | null}
 */
export function normaliseTime(s) {
  const m = TIME.exec(s.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, sec = "00"] = m;
  const date = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec));
  if (date.getUTCMonth() !== +mo - 1 || date.getUTCDate() !== +d || +h > 23 || +mi > 59 || +sec > 59) return null;
  return `${y}-${mo}-${d} ${h}:${mi}:${sec}`;
}

/**
 * Money lost if the trade had closed at its stop loss: the stop distance times the money
 * per price unit, which the trade's own profit gives (so no contract size is needed).
 *
 * @param {{side: 1 | -1, openPrice: number, closePrice: number, stopLoss: number | null, profit: number}} t
 * @returns {number | null}
 */
export function riskMoney(t) {
  if (t.stopLoss === null) return null;
  const move = (t.closePrice - t.openPrice) * t.side;
  if (move === 0) return null;
  const perUnit = t.profit / move;
  const stopDistance = (t.openPrice - t.stopLoss) * t.side;
  if (!(perUnit > 0) || !(stopDistance > 0)) return null;
  return stopDistance * perUnit;
}

/**
 * @param {string} s
 * @returns {number}
 */
function num(s) {
  if (s === "") return NaN;
  return Number(s.replace(/\s/g, ""));
}

/**
 * Parse CSV text into trades. Bad rows are skipped and reported; a file without the
 * required columns gives no trades and one error.
 *
 * @param {string} text
 * @returns {ParseResult}
 */
export function parseTradesCsv(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const errors = [];
  /** @type {Trade[]} */
  const trades = [];
  let skipped = 0;
  const headerLine = lines.findIndex((l) => l.trim() !== "");
  if (headerLine < 0) return { trades, errors: ["The file is empty."], skipped };
  const sep = lines[headerLine].includes(";") && !lines[headerLine].includes(",") ? ";" : ",";
  const header = splitCsvLine(lines[headerLine], sep).map((h) => h.toLowerCase().replace(/[\s/]+/g, "_"));
  const missing = REQUIRED.filter((c) => !header.includes(c));
  if (missing.length) {
    return { trades, errors: [`Missing columns: ${missing.join(", ")}. Expected: ${[...REQUIRED, ...OPTIONAL].join(", ")}.`], skipped };
  }
  const col = Object.fromEntries([...REQUIRED, ...OPTIONAL].map((c) => [c, header.indexOf(c)]));
  /** @param {string[]} f @param {string} c */
  const get = (f, c) => (col[c] >= 0 ? f[col[c]] ?? "" : "");

  for (let i = headerLine + 1; i < lines.length; i++) {
    if (lines[i].trim() === "") continue;
    const lineNo = i + 1;
    const fail = (/** @type {string} */ why) => {
      skipped++;
      if (errors.length < MAX_ERRORS) errors.push(`Line ${lineNo}: ${why}`);
    };
    if (trades.length >= MAX_ROWS) {
      fail(`more than ${MAX_ROWS} trades; the rest were not read.`);
      break;
    }
    const f = splitCsvLine(lines[i], sep);
    const openTime = normaliseTime(get(f, "open_time"));
    const closeTime = normaliseTime(get(f, "close_time"));
    if (!openTime || !closeTime) {
      fail("open_time and close_time must look like 2024-03-05 14:30.");
      continue;
    }
    if (closeTime < openTime) {
      fail("close_time is before open_time.");
      continue;
    }
    const sideText = get(f, "side").toLowerCase();
    const side = sideText === "buy" || sideText === "long" ? 1 : sideText === "sell" || sideText === "short" ? -1 : 0;
    if (side === 0) {
      fail('side must be "buy" or "sell".');
      continue;
    }
    const lots = num(get(f, "lots"));
    const openPrice = num(get(f, "open_price"));
    const closePrice = num(get(f, "close_price"));
    const profit = num(get(f, "profit"));
    if (![lots, openPrice, closePrice, profit].every(Number.isFinite) || lots <= 0 || openPrice <= 0 || closePrice <= 0) {
      fail("lots, open_price and close_price must be positive numbers and profit a number.");
      continue;
    }
    const slText = get(f, "stop_loss");
    const sl = slText === "" ? 0 : num(slText);
    const commissionText = get(f, "commission");
    const swapText = get(f, "swap");
    const commission = commissionText === "" ? 0 : num(commissionText);
    const swap = swapText === "" ? 0 : num(swapText);
    if (![sl, commission, swap].every(Number.isFinite) || sl < 0) {
      fail("stop_loss, commission and swap must be numbers when given.");
      continue;
    }
    const base = {
      line: lineNo,
      openTime,
      closeTime,
      symbol: get(f, "symbol") || "?",
      side: /** @type {1 | -1} */ (side),
      lots,
      openPrice,
      closePrice,
      stopLoss: sl > 0 ? sl : null,
      profit,
      commission,
      swap,
      net: profit + commission + swap,
    };
    trades.push({ ...base, riskMoney: riskMoney(base) });
  }
  if (!trades.length && !errors.length) errors.push("The file has a header but no trades.");
  trades.sort((a, b) => (a.closeTime < b.closeTime ? -1 : a.closeTime > b.closeTime ? 1 : a.line - b.line));
  return { trades, errors, skipped };
}
