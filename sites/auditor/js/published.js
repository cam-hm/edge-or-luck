// @ts-check
/**
 * Audit a trades file that another site publishes, from a date on. No page code here: the
 * page (js/app.js, site-actions.js) and the action bridge (bridge/bridge-actions.js) both
 * import it, and the bridge frame has no page. Only summaries leave this module, never
 * the trades.
 */
import { analyze } from "./stats.js";
import { readTradesFile } from "./mt5.js";

/** @typedef {import("./stats.js").Report} Report */
/** @typedef {import("./trades.js").Trade} Trade */

/** Largest file read, in bytes. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Longest wait for the file, in milliseconds. */
export const FETCH_TIMEOUT_MS = 15000;

export const LEVEL_LABEL = {
  "too-few": "Too few trades",
  losing: "Losing",
  luck: "Looks like luck",
  fragile: "Fragile",
  strong: "Likely an edge",
};

/** What the action is, for the page's registration and the bridge's. */
export const AUDIT_PUBLISHED_SPEC = {
  name: "audit_published_trades",
  description:
    "Audit a trades file that another site publishes, by its URL (an absolute http or https URL of a CSV or an MT5 report), counting only trades opened on or after the date `from` (YYYY-MM-DD, optional). Returns the audit of those trades and, when `from` is given, the same summary for the trades opened before it, so a backtest and a forward test can be compared: counts, date ranges, t, p, verdict level and headline, and rows left out. Never the trades. Changes nothing. If the file cannot be read, the result says why (the site holding it may not allow other sites to read it, or may be down).",
  effect: "read",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["url"],
    properties: {
      url: { type: "string", minLength: 1, maxLength: 2000, description: "Absolute http or https URL of the trades file." },
      from: { type: "string", maxLength: 10, description: "Optional date written YYYY-MM-DD: audit trades opened on or after it." },
    },
  },
};

/**
 * @param {string} s
 * @returns {boolean} Whether s is a real calendar date "YYYY-MM-DD".
 */
export function isDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Check the action's input.
 *
 * @param {{url?: unknown, from?: unknown}} args
 * @returns {{ok: true, url: string, from: string | null} | {ok: false, reason: string, field: string}}
 */
export function checkPublishedArgs(args) {
  const raw = args?.url;
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, reason: "Give the URL of a trades file.", field: "url" };
  /** @type {URL} */
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: "The URL must be absolute, such as https://example.com/trades.csv.", field: "url" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: `Only http: and https: URLs are read, not ${url.protocol}`, field: "url" };
  }
  const from = args.from;
  if (from !== undefined && from !== null && from !== "") {
    if (typeof from !== "string" || !isDate(from)) return { ok: false, reason: "The date `from` must be a real date written YYYY-MM-DD.", field: "from" };
    return { ok: true, url: url.href, from };
  }
  return { ok: true, url: url.href, from: null };
}

/**
 * @param {string} url
 * @param {string} [detail]
 */
const unreadable = (url, detail) => ({
  ok: /** @type {const} */ (false),
  reason: `The file at ${url} could not be read${detail ? ` (${detail})` : ""}. The site holding it may not allow other sites to read it (CORS), or it may be down.`,
});

/**
 * Fetch a file with a timeout and the size limit.
 *
 * @param {string} url
 * @param {typeof fetch} fetchImpl
 * @returns {Promise<{ok: true, bytes: Uint8Array} | {ok: false, reason: string}>}
 */
export async function fetchTradesBytes(url, fetchImpl = globalThis.fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { signal: controller.signal, credentials: "omit" });
    if (!res.ok) return unreadable(url, `it answered HTTP ${res.status}`);
    const tooBig = { ok: /** @type {const} */ (false), reason: `The file at ${url} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB, so it was not read.` };
    if (Number(res.headers?.get?.("content-length")) > MAX_FILE_BYTES) return tooBig;
    /** @type {Uint8Array[]} */
    const chunks = [];
    let size = 0;
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_FILE_BYTES) {
          await reader.cancel();
          return tooBig;
        }
        chunks.push(value);
      }
    } else {
      const all = new Uint8Array(await res.arrayBuffer());
      if (all.length > MAX_FILE_BYTES) return tooBig;
      chunks.push(all);
      size = all.length;
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.length;
    }
    return { ok: true, bytes };
  } catch (error) {
    const timedOut = controller.signal.aborted;
    return unreadable(url, timedOut ? `no answer in ${FETCH_TIMEOUT_MS / 1000} seconds` : error instanceof Error ? error.message : undefined);
  } finally {
    clearTimeout(timer);
  }
}

/** @param {Trade} t */
const openDay = (t) => t.openTime.slice(0, 10);

/**
 * Split trades by the day they were opened.
 *
 * @param {Trade[]} trades
 * @param {string | null} from  "YYYY-MM-DD"
 * @returns {{before: Trade[], after: Trade[]}}
 */
export function splitByOpenDate(trades, from) {
  if (!from) return { before: [], after: trades };
  return { before: trades.filter((t) => openDay(t) < from), after: trades.filter((t) => openDay(t) >= from) };
}

/**
 * @typedef {{
 *   ok: true, url: string, from: string | null, format: string, skipped: number, errors: string[],
 *   totalTrades: number, after: {report: Report, trades: Trade[]}, before: {report: Report, trades: Trade[]} | null,
 *   beforeCount: number
 * }} PublishedAudit
 */

/**
 * Fetch a published trades file and audit it from a date on.
 *
 * @param {{url?: unknown, from?: unknown}} args
 * @param {{fetchImpl?: typeof fetch}} [options]
 * @returns {Promise<PublishedAudit | {ok: false, reason: string, field?: string}>}
 */
export async function auditPublished(args, options = {}) {
  const checked = checkPublishedArgs(args);
  if (!checked.ok) return checked;
  const got = await fetchTradesBytes(checked.url, options.fetchImpl);
  if (!got.ok) return got;
  const parsed = readTradesFile(got.bytes);
  if (!parsed.trades.length) {
    return { ok: false, reason: `No trades could be read from ${checked.url}. ${parsed.errors.join(" ")}`.trim() };
  }
  const { before, after } = splitByOpenDate(parsed.trades, checked.from);
  if (!after.length) {
    const days = parsed.trades.map(openDay);
    return {
      ok: false,
      reason: `No trade in ${checked.url} was opened on or after ${checked.from}. Its ${parsed.trades.length} trades were opened from ${days[0]} to ${days.at(-1)}.`,
      field: "from",
    };
  }
  return {
    ok: true,
    url: checked.url,
    from: checked.from,
    format: parsed.format,
    skipped: parsed.skipped,
    errors: parsed.errors,
    totalTrades: parsed.trades.length,
    after: { report: analyze(after), trades: after },
    before: before.length ? { report: analyze(before), trades: before } : null,
    beforeCount: before.length,
  };
}

/** @param {number} x @param {number} digits */
const round = (x, digits) => (Number.isFinite(x) ? Number(x.toFixed(digits)) : x);

/**
 * A summary of one group of trades: counts, dates, t, p, verdict. Never the trades.
 *
 * @param {{report: Report, trades: Trade[]}} part
 */
export function summarise({ report: r, trades }) {
  const days = trades.map(openDay).sort();
  return {
    trades: r.trades,
    openedFrom: days[0],
    openedTo: days.at(-1),
    winRate: `${(r.winRate * 100).toFixed(1)} %`,
    netProfit: round(r.net, 2),
    meanR: r.r ? round(r.r.mean, 3) : null,
    basis: r.luck.basis,
    t: round(r.luck.t, 2),
    pIfNoEdge: Number(r.luck.p.toPrecision(2)),
    verdict: { level: r.verdict.level, label: LEVEL_LABEL[r.verdict.level], headline: r.verdict.headline, reasons: [...r.verdict.reasons] },
  };
}

/**
 * The action's result: summaries only.
 *
 * @param {PublishedAudit | {ok: false, reason: string, field?: string}} result
 */
export function publishedResult(result) {
  if (!result.ok) return result;
  return {
    ok: true,
    file: { url: result.url, format: result.format, tradesRead: result.totalTrades, rowsLeftOut: result.skipped, firstRowProblems: [...result.errors] },
    from: result.from,
    audited: { ...(result.from ? { openedOnOrAfter: result.from } : {}), ...summarise(result.after) },
    before: result.from ? (result.before ? { openedBefore: result.from, ...summarise(result.before) } : { openedBefore: result.from, trades: 0 }) : undefined,
    note: "Computed in code from the trades in the file. It cannot tell whether the trades are real, complete or include every cost.",
  };
}

/**
 * The action itself, as the page and the bridge run it.
 *
 * @param {{url?: unknown, from?: unknown}} args
 * @param {{fetchImpl?: typeof fetch}} [options]
 */
export async function runAuditPublishedTrades(args, options) {
  return publishedResult(await auditPublished(args, options));
}
