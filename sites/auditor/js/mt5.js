// @ts-check
/**
 * Reads the trades in a file the visitor chooses: CSV (trades.js), or a MetaTrader 5
 * report saved as HTML.
 *
 * MT5 reports come in two kinds:
 * - the Strategy Tester report has an Orders table and a Deals table. A trade is an
 *   "in" deal and the "out" deal that closes it; the stop loss is on the entry order.
 * - the account History report has a Positions table with one row per closed trade,
 *   with its stop loss.
 * Both are found by their header rows, so extra sections and columns do not matter.
 *
 * The report is read as text with a small tokenizer, never put into the page, so nothing
 * in it can run. Everything here runs in the visitor's browser.
 */
import { MAX_ERRORS, MAX_ROWS, buildTrade, normaliseTime, parseTradesCsv, sortTrades } from "./trades.js";

/** @typedef {import("./trades.js").Trade} Trade */
/** @typedef {import("./trades.js").ParseResult} ParseResult */
/** @typedef {import("./trades.js").RawTrade} RawTrade */
/** @typedef {"csv" | "mt5-tester" | "mt5-history" | "unknown"} FileFormat */
/** @typedef {ParseResult & {format: FileFormat}} FileResult */

export const FORMAT_LABEL = {
  csv: "CSV",
  "mt5-tester": "MT5 Strategy Tester report",
  "mt5-history": "MT5 account history report",
  unknown: "unknown",
};

/**
 * Turn a file's bytes into text. MT5 saves its HTML reports as UTF-16 with a byte order
 * mark; CSV files are usually UTF-8.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function decodeBytes(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  // UTF-16 without a byte order mark: ASCII text then has a zero in every other byte.
  const n = Math.min(bytes.length, 4000);
  let zeros = 0;
  for (let i = 1; i < n; i += 2) if (bytes[i] === 0) zeros++;
  if (n >= 20 && zeros > n / 4) return new TextDecoder("utf-16le").decode(bytes);
  return new TextDecoder("utf-8").decode(bytes);
}

const ENTITIES = /** @type {Record<string, string>} */ ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " });

/** @param {string} s */
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[e.toLowerCase()] ?? match;
  });
}

/**
 * The rows of every table in an HTML document, as the text of their cells. A cell with
 * colspan=n is followed by n-1 empty cells, so columns line up with the header.
 *
 * @param {string} html
 * @returns {string[][]}
 */
export function tableRows(html) {
  const rows = [];
  const chunks = html.split(/<tr\b/i).slice(1);
  for (const chunk of chunks) {
    const body = chunk.split(/<\/tr\s*>|<\/table\s*>/i)[0];
    /** @type {string[]} */
    const cells = [];
    const cellRe = /<t([dh])\b([^>]*)>([\s\S]*?)(?=<t[dh]\b|$)/gi;
    for (const m of body.matchAll(cellRe)) {
      const text = decodeEntities(m[3].replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
      cells.push(text);
      const span = /colspan\s*=\s*["']?(\d+)/i.exec(m[2]);
      for (let i = 1; i < Math.min(Number(span?.[1] ?? 1), 50); i++) cells.push("");
    }
    rows.push(cells);
  }
  return rows;
}

/** @param {string} s */
const key = (s) => s.toLowerCase().replace(/\s+/g, "");

/**
 * The table a header row starts, if it is one this reader knows.
 *
 * @param {string[]} cells
 * @returns {"deals" | "orders" | "positions" | null}
 */
function headerKind(cells) {
  const h = cells.map(key);
  if (h.includes("deal") && h.includes("direction")) return "deals";
  if (h.includes("position") && h.includes("s/l") && h.filter((x) => x === "price").length >= 2) return "positions";
  if (h.includes("order") && h.includes("s/l") && h.includes("state")) return "orders";
  return null;
}

/**
 * Look up a column by its header text; nth picks a repeated name, such as the second
 * "Time" (the close time) in the Positions table.
 *
 * @param {string[]} header
 */
function columns(header) {
  /** @type {Map<string, number[]>} */
  const at = new Map();
  header.forEach((c, i) => {
    const list = at.get(key(c)) ?? [];
    list.push(i);
    at.set(key(c), list);
  });
  /** @param {string[]} row @param {string} name @param {number} [nth] */
  return (row, name, nth = 0) => {
    const i = at.get(name)?.[nth];
    return i === undefined ? "" : (row[i] ?? "").trim();
  };
}

/**
 * Split the report into its known tables: data rows start with a time and end at the
 * first row that does not (a total, a blank row or the next section's title).
 *
 * @param {string[][]} rows
 */
function findTables(rows) {
  /** @type {Record<"deals" | "orders" | "positions", {col: ReturnType<typeof columns>, rows: {row: string[], index: number}[]} | undefined>} */
  const tables = { deals: undefined, orders: undefined, positions: undefined };
  /** @type {"deals" | "orders" | "positions" | null} */
  let current = null;
  rows.forEach((row, index) => {
    const kind = headerKind(row);
    if (kind) {
      current = tables[kind] ? null : kind;
      if (current) tables[current] = { col: columns(row), rows: [] };
      return;
    }
    if (!current) return;
    if (normaliseTime(row[0] ?? "")) tables[current]?.rows.push({ row, index });
    else current = null;
  });
  return tables;
}

/** The first number of a cell such as "0.10 / 0.10". @param {string} s */
const firstPart = (s) => s.split("/")[0].trim();
/** @param {string} s */
const num = (s) => Number(s.replace(/\s/g, ""));
/** Volumes and prices have a few decimals; this drops float noise such as 0.30 - 0.10. @param {number} x */
const round8 = (x) => Math.round(x * 1e8) / 1e8;

/**
 * Read a MetaTrader 5 report saved as HTML, or return null when it has neither a
 * Positions table nor a Deals table.
 *
 * @param {string} html
 * @returns {FileResult | null}
 */
export function parseMt5Html(html) {
  const tables = findTables(tableRows(html));
  /** @type {Trade[]} */
  const trades = [];
  /** @type {string[]} */
  const errors = [];
  let skipped = 0;
  /** @param {string} why */
  const fail = (why) => {
    skipped++;
    if (errors.length < MAX_ERRORS) errors.push(why);
  };
  /** @param {RawTrade} raw @param {number} line @param {string} where */
  const add = (raw, line, where) => {
    if (trades.length >= MAX_ROWS) return fail(`${where}: more than ${MAX_ROWS} trades; the rest were not read.`);
    const built = buildTrade(raw, line);
    if ("error" in built) fail(`${where}: ${built.error}`);
    else trades.push(built.trade);
  };

  if (tables.positions) {
    const { col, rows } = tables.positions;
    for (const { row, index } of rows) {
      add(
        {
          open_time: col(row, "time", 0),
          close_time: col(row, "time", 1),
          symbol: col(row, "symbol"),
          side: col(row, "type"),
          lots: firstPart(col(row, "volume")),
          open_price: col(row, "price", 0),
          close_price: col(row, "price", 1),
          stop_loss: col(row, "s/l"),
          profit: col(row, "profit"),
          commission: col(row, "commission"),
          swap: col(row, "swap"),
        },
        index + 1,
        `Position ${col(row, "position") || index + 1}`,
      );
    }
    if (!trades.length && !errors.length) errors.push("The report's Positions table has no closed trades.");
    return { trades: sortTrades(trades), errors, skipped, format: "mt5-history" };
  }

  if (!tables.deals) return null;

  // Stop loss and take profit of each order, to give each trade the stop of its entry.
  /** @type {Map<string, {sl: string, tp: string}>} */
  const orders = new Map();
  if (tables.orders) {
    const { col, rows } = tables.orders;
    for (const { row } of rows) orders.set(col(row, "order"), { sl: col(row, "s/l"), tp: col(row, "t/p") });
  }

  /**
   * @typedef {object} Entry
   * @property {string} time
   * @property {1 | -1} side
   * @property {number} price
   * @property {number} volume
   * @property {number} left
   * @property {number} commission
   * @property {string} sl
   * @property {string} tp
   */
  /** @type {Map<string, Entry[]>} open entries by symbol, oldest first */
  const open = new Map();
  const { col, rows } = tables.deals;
  for (const { row, index } of rows) {
    const type = col(row, "type").toLowerCase();
    const direction = key(col(row, "direction"));
    if (type !== "buy" && type !== "sell") continue; // balance, credit, charges
    const side = type === "buy" ? 1 : -1;
    const symbol = col(row, "symbol");
    const volume = num(firstPart(col(row, "volume")));
    const price = num(col(row, "price"));
    const commission = col(row, "commission") === "" ? 0 : num(col(row, "commission"));
    const where = `Deal ${col(row, "deal") || index + 1}`;
    if (!(volume > 0) || !(price > 0) || !Number.isFinite(commission)) {
      fail(`${where}: volume and price must be positive numbers.`);
      continue;
    }
    const queue = open.get(symbol) ?? [];
    open.set(symbol, queue);
    const opens = () => {
      const order = orders.get(col(row, "order"));
      return { time: row[0], side: /** @type {1 | -1} */ (side), price, volume, left: volume, commission, sl: order?.sl ?? "", tp: order?.tp ?? "" };
    };
    if (direction === "in") {
      queue.push(opens());
      continue;
    }
    if (direction !== "out" && direction !== "in/out" && direction !== "outby") continue;

    // The deal closes positions on the other side. Prefer the one whose stop loss or take
    // profit the deal's comment names ("sl 1990.00"), then the oldest.
    const closing = queue.filter((e) => e.side === -side && e.left > 1e-9);
    const hit = /^(sl|tp)\s+([\d.]+)/i.exec(col(row, "comment"));
    if (hit) {
      const level = Number(hit[2]);
      const match = closing.find((e) => num(hit[1].toLowerCase() === "sl" ? e.sl : e.tp) === level);
      if (match) closing.sort((a, b) => (a === match ? -1 : b === match ? 1 : 0));
    }
    let need = direction === "in/out" ? Math.min(volume, closing.reduce((a, e) => a + e.left, 0)) : volume;
    const closed = need;
    /** @type {Entry | null} */
    let first = null;
    let priceVolume = 0;
    let entryCommission = 0;
    for (const e of closing) {
      if (need <= 1e-9) break;
      const take = Math.min(e.left, need);
      first ??= e;
      priceVolume += e.price * take;
      entryCommission += e.commission * (take / e.volume);
      e.left = round8(e.left - take);
      need = round8(need - take);
    }
    if (!first || need > 1e-9) {
      fail(`${where}: ${first ? "closes more volume than the report opens" : "closes a position the report never opens"}.`);
    } else {
      add(
        {
          open_time: first.time,
          close_time: row[0],
          symbol,
          side: side === 1 ? "sell" : "buy",
          lots: String(closed),
          open_price: String(round8(priceVolume / closed)),
          close_price: String(price),
          stop_loss: first.sl,
          profit: col(row, "profit"),
          commission: String(entryCommission + commission),
          swap: col(row, "swap"),
        },
        index + 1,
        where,
      );
    }
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].left <= 1e-9) queue.splice(i, 1);
    if (direction === "in/out" && volume - closed > 1e-9) {
      queue.push({ ...opens(), volume: round8(volume - closed), left: round8(volume - closed), commission: 0 });
    }
  }
  const stillOpen = [...open.values()].reduce((a, q) => a + q.length, 0);
  if (stillOpen) {
    skipped += stillOpen;
    if (errors.length < MAX_ERRORS) errors.push(`${stillOpen} position(s) were still open at the end of the report; they are left out.`);
  }
  if (!trades.length && !errors.length) errors.push("The report's Deals table has no closed trades.");
  return { trades: sortTrades(trades), errors, skipped, format: "mt5-tester" };
}

/**
 * Read the trades in a file: an MT5 report saved as HTML, or CSV.
 *
 * @param {Uint8Array} bytes
 * @returns {FileResult}
 */
export function readTradesFile(bytes) {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    return {
      trades: [],
      errors: ["This looks like an Excel file. Save the MT5 report as HTML instead, or the trades as CSV."],
      skipped: 0,
      format: "unknown",
    };
  }
  const text = decodeBytes(bytes);
  if (/<table\b/i.test(text)) {
    return (
      parseMt5Html(text) ?? {
        trades: [],
        errors: ["This HTML file has no MT5 Deals or Positions table. Save the Strategy Tester report or the account history as HTML."],
        skipped: 0,
        format: "unknown",
      }
    );
  }
  return { ...parseTradesCsv(text), format: "csv" };
}
