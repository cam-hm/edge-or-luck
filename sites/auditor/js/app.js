// @ts-check
/**
 * The audit page. One page object, App.page, holds the loaded trades and the report; the
 * page's own controls and the assistant's actions (site-actions.js) call the same methods.
 * The trades never leave this page: the assistant reads only the summary from getState().
 */
import { SAMPLES } from "./samples.js";
import { MIN_TRADES, R_COVERAGE, analyze } from "./stats.js";
import { FORMAT_LABEL, readTradesFile } from "./mt5.js";
import { LEVEL_LABEL, MAX_FILE_BYTES, auditPublished, summarise } from "./published.js";

/** @typedef {import("./stats.js").Report} Report */
/** @typedef {import("./mt5.js").FileFormat} FileFormat */
/** @typedef {{kind: "sample" | "file" | "published", name: string, title: string, format?: FileFormat}} Source */

export { MAX_FILE_BYTES };

/**
 * @param {number} x
 * @param {number} digits
 */
const round = (x, digits) => (Number.isFinite(x) ? Number(x.toFixed(digits)) : x);
/** @param {number} x */
const money = (x) => x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** @param {number} x */
const pct = (x) => `${(x * 100).toFixed(1)} %`;

export class AuditPage {
  /**
   * @param {Document} doc
   */
  constructor(doc) {
    this.doc = doc;
    /** Increments on every change of the loaded trades. */
    this.version = 0;
    /** @type {Source | null} */
    this.source = null;
    /** @type {Report | null} */
    this.report = null;
    /** @type {string[]} */
    this.readErrors = [];
    this.skipped = 0;
    /** Reads a sample file; tests replace it. @type {(url: URL) => Promise<Uint8Array>} */
    this.fetchBytes = async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return new Uint8Array(await res.arrayBuffer());
    };
    /** Fetches a published trades file; tests replace it. @type {typeof fetch | undefined} */
    this.fetchImpl = undefined;
    /** What the page says about a published file, or null. @type {{url: string, from: string | null, before: object | null, after: object} | null} */
    this.published = null;
    this.el = {
      published: /** @type {HTMLElement} */ (doc.getElementById("published")),
      publishedSource: /** @type {HTMLElement} */ (doc.getElementById("published-source")),
      publishedFrom: /** @type {HTMLElement} */ (doc.getElementById("published-from")),
      compareRows: /** @type {HTMLElement} */ (doc.getElementById("compare-rows")),
      fileInput: /** @type {HTMLInputElement} */ (doc.getElementById("file-input")),
      sampleList: /** @type {HTMLElement} */ (doc.getElementById("sample-list")),
      loadStatus: /** @type {HTMLElement} */ (doc.getElementById("load-status")),
      report: /** @type {HTMLElement} */ (doc.getElementById("report")),
      verdict: /** @type {HTMLElement} */ (doc.getElementById("verdict")),
      verdictLevel: /** @type {HTMLElement} */ (doc.getElementById("verdict-level")),
      verdictHeadline: /** @type {HTMLElement} */ (doc.getElementById("verdict-headline")),
      verdictReasons: /** @type {HTMLElement} */ (doc.getElementById("verdict-reasons")),
      keyNumbers: /** @type {HTMLElement} */ (doc.getElementById("key-numbers")),
      yearRows: /** @type {HTMLElement} */ (doc.getElementById("year-rows")),
    };
    this.renderSampleButtons();
    this.el.fileInput.addEventListener("change", () => void this.onFileChosen());
  }

  /** @returns {string[]} */
  sampleIds() {
    return SAMPLES.map((s) => s.id);
  }

  /**
   * What the page shows, as plain JSON for the assistant. The trades themselves are left
   * out on purpose: only the summary goes to the visitor's AI provider.
   */
  getState() {
    const r = this.report;
    return {
      version: this.version,
      loaded: this.source ? { ...this.source, trades: r ? r.trades : 0 } : null,
      publishedFile: this.published ? { url: this.published.url, auditedFrom: this.published.from, audited: this.published.after, before: this.published.before } : null,
      readProblems: this.readErrors.length ? { skippedRows: this.skipped, firstErrors: [...this.readErrors] } : null,
      samples: SAMPLES.map(({ id, title, description }) => ({ id, title, description })),
      fileFormats: [
        "CSV, one closed trade a row: open_time, close_time, symbol, side, lots, open_price, close_price, profit; optional stop_loss, commission, swap.",
        "A MetaTrader 5 Strategy Tester report or account history report saved as HTML (Report, then HTML). Not the Excel version.",
      ],
      report: r
        ? {
            currency: "account currency",
            period: { firstClose: r.firstClose, lastClose: r.lastClose },
            trades: r.trades,
            winRate: pct(r.winRate),
            netProfit: money(r.net),
            grossProfit: money(r.grossProfit),
            grossLoss: money(r.grossLoss),
            profitFactor: r.profitFactor === null ? null : round(r.profitFactor, 2),
            commissionAndSwap: money(r.costs),
            meanPerTrade: money(r.meanTrade),
            maxDrawdown: money(r.maxDrawdown),
            inR: r.r ? { tradesWithStopLoss: r.r.trades, share: pct(r.r.coverage), meanR: round(r.r.mean, 3), sdR: round(r.r.sd, 3), t: round(r.r.t, 2) } : null,
            top5TradesShareOfNet: r.top5Share === null ? null : pct(r.top5Share),
            perYear: r.perYear.map((y) => ({ year: y.year, trades: y.trades, net: money(y.net), meanR: y.meanR === null ? null : round(y.meanR, 3) })),
            luck: {
              basis: r.luck.basis,
              t: round(r.luck.t, 2),
              pIfNoEdge: Number(r.luck.p.toPrecision(2)),
              versionsTriedBeforeItIsLuck: Number.isFinite(r.luck.variantsToLoseIt) ? r.luck.variantsToLoseIt : "more than a million",
            },
            verdict: { level: r.verdict.level, label: LEVEL_LABEL[r.verdict.level], headline: r.verdict.headline, reasons: [...r.verdict.reasons] },
          }
        : null,
      method: [
        `Each trade's R is its net result divided by what it would have lost at its stop loss. The audit uses R when at least ${R_COVERAGE * 100} % of trades have a stop loss, otherwise money.`,
        `t = mean / standard deviation × √(number of trades). Fewer than ${MIN_TRADES} trades: too few. t below 2: looks like luck. 2 to 3: fragile. 3 or more: likely an edge.`,
        "pIfNoEdge: how often a strategy with no edge would do at least this well (normal approximation).",
        "versionsTriedBeforeItIsLuck: if the seller tried this many versions and showed the best, luck alone explains the result (5 % level).",
        "The audit sees only the trades in the file. It cannot tell whether they are real, complete or include every cost.",
      ],
    };
  }

  /**
   * Load one of the made-up examples.
   *
   * @param {string} id
   */
  async loadSample(id) {
    const sample = SAMPLES.find((s) => s.id === id);
    if (!sample) {
      return { ok: false, reason: `There is no example "${id}". Examples: ${this.sampleIds().join(", ")}.`, field: "id" };
    }
    const bytes = await this.fetchBytes(new URL(`../${sample.file}`, import.meta.url));
    return this.loadBytes(bytes, { kind: "sample", name: sample.id, title: sample.title });
  }

  /**
   * Read trades from text (CSV, or an MT5 report as HTML) and audit them.
   *
   * @param {string} text
   * @param {Source} source
   */
  loadText(text, source) {
    return this.loadBytes(new TextEncoder().encode(text), source);
  }

  /**
   * Read trades from a file's bytes and audit them. A file with no readable trade is
   * refused and the trades already loaded stay.
   *
   * @param {Uint8Array} bytes
   * @param {Source} source
   */
  loadBytes(bytes, source) {
    const parsed = readTradesFile(bytes);
    if (!parsed.trades.length) {
      const reason = `No trades could be read from ${source.title}. ${parsed.errors.join(" ")}`.trim();
      this.el.loadStatus.textContent = reason;
      this.el.loadStatus.dataset.kind = "error";
      return { ok: false, reason };
    }
    this.published = null;
    this.source = { ...source, format: parsed.format };
    this.readErrors = parsed.errors;
    this.skipped = parsed.skipped;
    this.report = analyze(parsed.trades);
    this.version++;
    this.render();
    return this.getState();
  }

  /**
   * Show an error in the status line.
   *
   * @param {string} reason
   */
  showError(reason) {
    this.el.loadStatus.textContent = reason;
    this.el.loadStatus.dataset.kind = "error";
    return { ok: false, reason };
  }

  /**
   * Read ?trades=<url>&from=<date> and, when there is a trades parameter, audit that file
   * from that date. Bad parameters give a plain message. Without the parameters, nothing
   * changes.
   *
   * @param {string} search  such as location.search
   */
  async loadFromQuery(search) {
    const params = new URLSearchParams(search);
    const url = params.get("trades");
    const from = params.get("from");
    if (url === null && from === null) return null;
    if (url === null) return this.showError("The link gives a date but no trades file. Add ?trades=<file URL> or choose a file below.");
    return this.loadPublished(url, from === null || from === "" ? undefined : from);
  }

  /**
   * Fetch a published trades file, audit the trades opened on or after a date, and show
   * the result with the comparison to the trades before it.
   *
   * @param {string} url
   * @param {string} [from]
   */
  async loadPublished(url, from) {
    this.el.loadStatus.textContent = "Reading the published file…";
    this.el.loadStatus.dataset.kind = "ok";
    const result = await auditPublished({ url, from }, { fetchImpl: this.fetchImpl });
    if (!result.ok) return this.showError(result.reason);
    this.loadTrades(result);
    return this.getState();
  }

  /**
   * Show an audit made by auditPublished.
   *
   * @param {import("./published.js").PublishedAudit} result
   */
  loadTrades(result) {
    this.source = { kind: "published", name: result.url, title: result.url, format: /** @type {FileFormat} */ (result.format) };
    this.readErrors = result.errors;
    this.skipped = result.skipped;
    this.report = result.after.report;
    this.published = { url: result.url, from: result.from, after: summarise(result.after), before: result.before ? summarise(result.before) : null };
    this.version++;
    this.render();
  }

  async onFileChosen() {
    const file = this.el.fileInput.files?.[0];
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      this.el.loadStatus.textContent = `${file.name} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`;
      this.el.loadStatus.dataset.kind = "error";
      return;
    }
    this.loadBytes(new Uint8Array(await file.arrayBuffer()), { kind: "file", name: file.name, title: file.name });
  }

  renderSampleButtons() {
    const buttons = SAMPLES.map((s) => {
      const b = this.doc.createElement("button");
      b.type = "button";
      b.className = "sample";
      b.textContent = s.title;
      b.title = s.description;
      b.addEventListener("click", () => void this.loadSample(s.id));
      return b;
    });
    this.el.sampleList.replaceChildren(...buttons);
  }

  /** The note on which file was read and from which date, and the before and after table. */
  renderPublished() {
    const p = this.published;
    this.el.published.hidden = !p;
    if (!p) return;
    this.el.publishedSource.textContent = `File read: ${p.url}`;
    this.el.publishedFrom.textContent = p.from
      ? `Only trades opened on or after ${p.from} were audited (the date the link gave). The verdict below is for those trades. The table compares them with the trades opened before that date.`
      : "The link gave no date, so every trade in the file was audited.";
    /** @type {[string, any][]} */
    const rows = [];
    if (p.from) rows.push([`Before ${p.from}`, p.before ?? { trades: 0 }]);
    rows.push([p.from ? `From ${p.from} (audited)` : "All trades", p.after]);
    this.el.compareRows.replaceChildren(
      ...rows.map(([label, s]) => {
        const tr = this.doc.createElement("tr");
        const opened = s.trades ? `${s.openedFrom} to ${s.openedTo}` : "–";
        for (const [i, value] of [label, s.trades.toLocaleString("en-US"), opened, s.trades ? String(s.t) : "–", s.trades ? s.verdict.label : "No trades"].entries()) {
          const cell = this.doc.createElement(i === 0 ? "th" : "td");
          if (i === 0) cell.setAttribute("scope", "row");
          cell.textContent = value;
          tr.append(cell);
        }
        return tr;
      }),
    );
  }

  render() {
    const r = this.report;
    if (!r || !this.source) return;
    const format = this.source.format && this.source.format !== "csv" ? ` (${FORMAT_LABEL[this.source.format]})` : "";
    const status = `Loaded ${this.source.kind === "sample" ? "example" : this.source.kind === "published" ? "published file" : "file"}: ${this.source.title}${format}, ${r.trades.toLocaleString("en-US")} trades.`;
    this.el.loadStatus.textContent = this.skipped ? `${status} ${this.skipped} left out: ${this.readErrors.join(" ")}` : status;
    this.el.loadStatus.dataset.kind = this.skipped ? "warning" : "ok";
    this.renderPublished();
    this.el.report.hidden = false;
    this.el.verdict.dataset.level = r.verdict.level;
    this.el.verdictLevel.textContent = LEVEL_LABEL[r.verdict.level];
    this.el.verdictHeadline.textContent = r.verdict.headline;
    this.el.verdictReasons.replaceChildren(
      ...r.verdict.reasons.map((text) => {
        const li = this.doc.createElement("li");
        li.textContent = text;
        return li;
      }),
    );

    /** @type {[string, string][]} */
    const numbers = [
      ["Trades", r.trades.toLocaleString("en-US")],
      ["Period", `${r.firstClose.slice(0, 10)} to ${r.lastClose.slice(0, 10)}`],
      ["Net profit", money(r.net)],
      ["Win rate", pct(r.winRate)],
      ["Profit factor", r.profitFactor === null ? "no losing trade" : r.profitFactor.toFixed(2)],
      ["Commission and swap", money(r.costs)],
      ["Max drawdown", money(r.maxDrawdown)],
    ];
    if (r.r) numbers.push(["Mean per trade", `${r.r.mean.toFixed(3)} R (${pct(r.r.coverage)} of trades have a stop loss)`]);
    else numbers.push(["Mean per trade", money(r.meanTrade)]);
    numbers.push([`t (${r.luck.basis})`, r.luck.t.toFixed(2)]);
    if (r.top5Share !== null) numbers.push(["Profit from the 5 best trades", pct(r.top5Share)]);
    this.el.keyNumbers.replaceChildren(
      ...numbers.flatMap(([label, value]) => {
        const dt = this.doc.createElement("dt");
        dt.textContent = label;
        const dd = this.doc.createElement("dd");
        dd.textContent = value;
        return [dt, dd];
      }),
    );

    this.el.yearRows.replaceChildren(
      ...r.perYear.map((y) => {
        const tr = this.doc.createElement("tr");
        for (const value of [y.year, y.trades.toLocaleString("en-US"), money(y.net), y.meanR === null ? "–" : `${y.meanR.toFixed(3)} R`]) {
          const td = this.doc.createElement("td");
          td.textContent = value;
          tr.append(td);
        }
        return tr;
      }),
    );
  }
}

export class App {
  static page = new AuditPage(document);
}

// In a browser, a link such as ?trades=<url>&from=<date> audits that file at once.
if (typeof window !== "undefined" && window.location.search) {
  App.page.loadFromQuery(window.location.search).catch((error) => {
    console.error("The linked file could not be audited", error);
    App.page.showError("The linked trades file could not be audited.");
  });
}
