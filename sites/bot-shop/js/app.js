// @ts-check
/**
 * The Bot Shop page. One page object, App.page, holds the bots, the hash checks and the
 * reservations; the page's own controls and the assistant's actions (site-actions.js) call
 * the same methods. Every bot, seller and number is made up. Nothing is sold or charged,
 * and the assistant never receives a trade: only counts and date ranges.
 */

/**
 * @typedef {{backtestReturnPct: number, winRatePct: number, maxDrawdownPct: number}} Claims
 * @typedef {{
 *   id: string, name: string, seller: string, priceUsdPerMonth: number, sellerClaims: Claims,
 *   description: string, tradesFile: string,
 *   registration: {registeredAt: string, rulesFile: string, rulesHash: string}
 * }} Bot
 * @typedef {{count: number, from: string | null, to: string | null}} Span
 * @typedef {"pending" | "match" | "changed" | "error"} HashStatus
 * @typedef {{status: HashStatus, text: string, hashNow: string | null}} HashCheck
 * @typedef {{
 *   rules: string | null, hash: HashCheck, before: Span | null, after: Span | null,
 *   code: string | null,
 *   el: {hash: HTMLElement, hashNow: HTMLElement, trades: HTMLElement, rules: HTMLElement, reserveButton: HTMLButtonElement, reserveStatus: HTMLElement}
 * }} Card
 */

export const HASH_TEXT = {
  pending: "Checking the rules…",
  match: "Rules match the registered hash",
  changed: "Rules changed since registration",
  error: "Could not check the rules",
};
const HASH_MARK = { pending: "…", match: "✓", changed: "✗", error: "!" };

/**
 * Where Edge or Luck? is. The one place to change when the sites are deployed: the cards'
 * links and get_shop use it, and so must the partner URL in bot_shop.hocon (README, "Linked site").
 */
export const AUDITOR_PAGE = "http://127.0.0.1:8090/";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** @param {string} hash */
export const shortHash = (hash) => `${hash.slice(0, 8)}…${hash.slice(-8)}`;
/** @param {number} price */
export const priceText = (price) => `$${price.toLocaleString("en-US")} a month`;
/** @param {Span | null} span */
const spanText = (span) => {
  if (!span) return "Loading…";
  if (!span.count) return "No trades";
  return `${span.count.toLocaleString("en-US")} trades\n${span.from} to ${span.to}`;
};

/**
 * SHA-256 of some bytes, as lower-case hex, with the browser's Web Crypto.
 *
 * @param {Uint8Array} bytes
 * @returns {Promise<string>}
 */
export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", /** @type {BufferSource} */ (bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Count a trades CSV's rows before and after a registration date, by the day each trade
 * was opened. A trade opened on the registration day or later is in the forward test.
 *
 * @param {string} csv
 * @param {string} registeredAt  "YYYY-MM-DD"
 * @returns {{before: Span, after: Span}}
 */
export function splitTrades(csv, registeredAt) {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim());
  const column = lines[0].split(",").indexOf("open_time");
  if (column < 0) throw new Error("The trades file has no open_time column.");
  /** @type {{before: Span, after: Span}} */
  const out = { before: { count: 0, from: null, to: null }, after: { count: 0, from: null, to: null } };
  for (const line of lines.slice(1)) {
    const day = line.split(",")[column].slice(0, 10);
    const span = day < registeredAt ? out.before : out.after;
    span.count++;
    if (span.from === null || day < span.from) span.from = day;
    if (span.to === null || day > span.to) span.to = day;
  }
  return out;
}

export class ShopPage {
  /**
   * @param {Document} doc
   */
  constructor(doc) {
    this.doc = doc;
    /** Increments on every reservation. */
    this.version = 0;
    /** @type {Bot[]} */
    this.bots = [];
    this.madeUp = "";
    /** @type {Map<string, Card>} */
    this.cards = new Map();
    /** @type {Promise<void> | null} */
    this.loading = null;
    /** Reads a file; tests replace it. @type {(url: URL) => Promise<Uint8Array>} */
    this.fetchBytes = async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return new Uint8Array(await res.arrayBuffer());
    };
    /** Makes a reservation code such as DEMO-4F7K; tests replace it. @type {() => string} */
    this.randomCode = () => {
      const bytes = crypto.getRandomValues(new Uint8Array(4));
      return `DEMO-${[...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("")}`;
    };
    /**
     * Asks the visitor to confirm a reservation. site.js sets it to the site's own dialog.
     * Without it nothing is reserved. @type {(item: {action: string, origin: string, effect: string, arguments: object}) => Promise<boolean>}
     */
    this.confirmReservation = async () => false;
    this.el = {
      list: /** @type {HTMLElement} */ (doc.getElementById("bot-list")),
      status: /** @type {HTMLElement} */ (doc.getElementById("shop-status")),
    };
  }

  /** The folder that holds data/, as a URL. */
  get base() {
    return new URL("../", import.meta.url);
  }

  /**
   * The absolute URL of a bot's trades file, from this page's own location.
   *
   * @param {Bot} bot
   */
  tradesUrl(bot) {
    return new URL(bot.tradesFile, this.doc.URL).href;
  }

  /**
   * The link that opens Edge or Luck? on a bot's trades from its registration date.
   *
   * @param {Bot} bot
   */
  auditLink(bot) {
    const url = new URL(AUDITOR_PAGE);
    url.searchParams.set("trades", this.tradesUrl(bot));
    url.searchParams.set("from", bot.registration.registeredAt);
    return url.href;
  }

  /** @returns {string[]} */
  botIds() {
    return this.bots.map((b) => b.id);
  }

  /**
   * Load the bots, draw the cards, then fetch each bot's trades and rules, count the
   * trades and check the rules hash. Runs once; later calls wait for the same work.
   *
   * @returns {Promise<void>}
   */
  ensureLoaded() {
    this.loading ??= this.load();
    return this.loading;
  }

  async load() {
    const bytes = await this.fetchBytes(new URL("data/bots.json", this.base));
    const data = JSON.parse(new TextDecoder().decode(bytes));
    this.madeUp = data.madeUp;
    this.bots = data.bots;
    for (const bot of this.bots) this.cards.set(bot.id, this.renderCard(bot));
    this.el.list.replaceChildren(...this.bots.map((b) => /** @type {Card & {root: HTMLElement}} */ (this.cards.get(b.id)).root));
    this.el.status.textContent = "";
    await Promise.all(this.bots.map((b) => this.inspect(b)));
  }

  /**
   * Fetch one bot's trades and rules file; count the trades and hash the rules.
   *
   * @param {Bot} bot
   */
  async inspect(bot) {
    const card = /** @type {Card} */ (this.cards.get(bot.id));
    const { registeredAt, rulesFile, rulesHash } = bot.registration;
    try {
      const csv = new TextDecoder().decode(await this.fetchBytes(new URL(bot.tradesFile, this.base)));
      const { before, after } = splitTrades(csv, registeredAt);
      card.before = before;
      card.after = after;
      this.showTrades(card);
    } catch (error) {
      console.error(`Could not read the trades of ${bot.id}`, error);
      card.el.trades.replaceChildren(...this.pairs([["Trades", "The trades could not be read."]]));
    }
    try {
      const bytes = await this.fetchBytes(new URL(rulesFile, this.base));
      card.rules = new TextDecoder().decode(bytes);
      card.el.rules.textContent = card.rules;
      const now = await sha256Hex(bytes);
      card.hash = { status: now === rulesHash ? "match" : "changed", text: now === rulesHash ? HASH_TEXT.match : HASH_TEXT.changed, hashNow: now };
    } catch (error) {
      console.error(`Could not check the rules of ${bot.id}`, error);
      card.hash = { status: "error", text: HASH_TEXT.error, hashNow: null };
    }
    this.showHash(card);
  }

  /** @param {Card} card */
  showTrades(card) {
    card.el.trades.replaceChildren(...this.pairs([
      ["Before registration (backtest)", spanText(card.before)],
      ["After registration (forward test)", spanText(card.after)],
    ]));
  }

  /**
   * @param {Card} card
   */
  showHash(card) {
    card.el.hash.textContent = `${HASH_MARK[card.hash.status]} ${card.hash.text}`;
    card.el.hash.setAttribute("data-status", card.hash.status);
    card.el.hashNow.textContent = card.hash.hashNow ? `Hash of the rules file now: ${card.hash.hashNow}` : "";
    card.el.hashNow.hidden = !card.hash.hashNow;
  }

  /**
   * Build a list of label and value elements.
   *
   * @param {[string, string][]} rows
   * @returns {HTMLElement[]}
   */
  pairs(rows) {
    return rows.flatMap(([label, value]) => {
      const dt = this.doc.createElement("dt");
      dt.textContent = label;
      const dd = this.doc.createElement("dd");
      dd.textContent = value;
      return [dt, dd];
    });
  }

  /**
   * @param {string} tag
   * @param {string} [className]
   * @param {string} [text]
   * @returns {HTMLElement}
   */
  make(tag, className, text) {
    const el = this.doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /**
   * @param {string} className
   * @param {...(HTMLElement | string)} children
   * @returns {HTMLElement}
   */
  wrap(className, ...children) {
    const el = this.make("div", className);
    el.append(...children);
    return el;
  }

  /**
   * A button that shows or hides a panel: aria-expanded and aria-controls, and the panel
   * stays in the page with the hidden attribute.
   *
   * @param {string} showLabel
   * @param {string} hideLabel
   * @param {HTMLElement} panel  with an id
   * @returns {HTMLButtonElement}
   */
  disclosure(showLabel, hideLabel, panel) {
    const button = /** @type {HTMLButtonElement} */ (this.make("button", "link-button", showLabel));
    button.type = "button";
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", panel.id);
    panel.hidden = true;
    button.addEventListener("click", () => {
      const open = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(open));
      button.textContent = open ? hideLabel : showLabel;
      panel.hidden = !open;
    });
    return button;
  }

  /**
   * Draw one bot's card.
   *
   * @param {Bot} bot
   * @returns {Card & {root: HTMLElement}}
   */
  renderCard(bot) {
    const root = this.make("article", "card bot");
    root.id = `bot-${bot.id}`;
    root.setAttribute("aria-labelledby", `bot-${bot.id}-name`);
    const name = this.make("h2", "bot-name", bot.name);
    name.id = `bot-${bot.id}-name`;
    const head = this.make("div", "bot-head");
    head.append(name, this.make("p", "bot-seller", `Seller: ${bot.seller}`), this.make("p", "bot-price", priceText(bot.priceUsdPerMonth)));

    const claims = this.make("div", "bot-section");
    const claimList = this.make("dl", "facts");
    const c = bot.sellerClaims;
    claimList.append(...this.pairs([
      ["Backtest return", `${c.backtestReturnPct} %`],
      ["Win rate", `${c.winRatePct} %`],
      ["Max drawdown", `${c.maxDrawdownPct} %`],
    ]));
    claims.append(this.make("h3", "", "The seller's claims"), this.make("p", "note", "Not checked by this shop."), claimList);

    const links = this.make("p", "downloads");
    for (const [label, href] of /** @type {[string, string][]} */ ([["Download rules (.txt)", bot.registration.rulesFile], ["Download trades (.csv)", bot.tradesFile]])) {
      const a = /** @type {HTMLAnchorElement} */ (this.make("a", "", label));
      a.href = href;
      a.setAttribute("download", "");
      links.append(a);
    }

    const audit = /** @type {HTMLAnchorElement} */ (this.make("a", "audit-link", "Audit the forward test with Edge or Luck?"));
    audit.href = this.auditLink(bot);
    const auditNote = this.make("p", "note", `Opens Edge or Luck? on this bot's trades opened on or after ${bot.registration.registeredAt}. This shop does not judge the bot.`);

    const registration = this.make("div", "bot-section");
    const regList = this.make("dl", "facts");
    regList.append(...this.pairs([["Registered", bot.registration.registeredAt]]));
    const hashTerm = this.make("dt", "", "Rules hash (SHA-256)");
    const hashValue = this.make("dd", "hash-value");
    const hashFull = this.make("code", "hash-full", bot.registration.rulesHash);
    hashFull.id = `bot-${bot.id}-hash`;
    const hashNow = this.make("p", "hash-now");
    hashNow.hidden = true;
    const hashBox = this.make("div");
    hashBox.id = `bot-${bot.id}-hash-box`;
    hashBox.append(this.make("p", "", "Registered:"), hashFull, hashNow);
    hashValue.append(this.make("code", "", shortHash(bot.registration.rulesHash)), " ", this.disclosure("Show full hash", "Hide full hash", hashBox), hashBox);
    regList.append(hashTerm, hashValue);
    const hashStatus = this.make("p", "hash-check", `${HASH_MARK.pending} ${HASH_TEXT.pending}`);
    hashStatus.setAttribute("role", "status");
    hashStatus.setAttribute("data-status", "pending");
    const rules = this.make("pre", "rules");
    rules.id = `bot-${bot.id}-rules`;
    rules.setAttribute("tabindex", "0");
    rules.setAttribute("aria-label", `Rules of ${bot.name}`);
    registration.append(this.make("h3", "", "Registration"), regList, hashStatus, this.disclosure("Show rules", "Hide rules", rules), rules);

    const trades = this.make("div", "bot-section");
    const tradeList = this.make("dl", "facts");
    tradeList.append(...this.pairs([["Before registration (backtest)", "Loading…"], ["After registration (forward test)", "Loading…"]]));
    trades.append(this.make("h3", "", "Trades"), tradeList);
    // The counts are drawn into this element, which replaces the list when they arrive.
    const tradesHolder = tradeList;

    const reserve = this.make("div", "bot-reserve");
    const button = /** @type {HTMLButtonElement} */ (this.make("button", "primary", "Reserve a licence"));
    button.type = "button";
    button.setAttribute("aria-describedby", `bot-${bot.id}-reserve-note`);
    const reserveNote = this.make("p", "note", "Demo reservation: nothing is charged and no personal details are asked.");
    reserveNote.id = `bot-${bot.id}-reserve-note`;
    const reserveStatus = this.make("p", "reserve-status");
    reserveStatus.setAttribute("role", "status");
    reserveStatus.setAttribute("tabindex", "-1");
    reserve.append(button, reserveNote, reserveStatus);
    button.addEventListener("click", () => void this.onReserveClick(bot.id));

    root.append(head, this.make("p", "bot-description", bot.description), claims, links, registration, trades, this.wrap("bot-section audit", audit, auditNote), reserve);
    /** @type {Card & {root: HTMLElement}} */
    const card = {
      root,
      rules: null,
      hash: { status: "pending", text: HASH_TEXT.pending, hashNow: null },
      before: null,
      after: null,
      code: null,
      el: { hash: hashStatus, hashNow, trades: tradesHolder, rules, reserveButton: button, reserveStatus },
    };
    return card;
  }

  /**
   * Whether a bot can be reserved now. The one check the page, the dialog and the
   * assistant's action share.
   *
   * @param {string} id
   * @returns {{ok: true, bot: Bot} | {ok: false, reason: string, field: string}}
   */
  checkReserve(id) {
    const bot = this.bots.find((b) => b.id === id);
    if (!bot) return { ok: false, reason: `There is no bot "${id}" in this shop. Bots: ${this.botIds().join(", ")}.`, field: "id" };
    const code = this.cards.get(id)?.code;
    if (code) return { ok: false, reason: `${bot.name} is already reserved on this page (code ${code}).`, field: "id" };
    return { ok: true, bot };
  }

  /**
   * Reserve a licence for one bot: a demo, nothing is charged. The caller has already
   * asked the visitor to confirm. Does not move focus.
   *
   * @param {string} id
   * @returns {{ok: true, reservation: {id: string, name: string, priceUsdPerMonth: number, code: string}, note: string} | {ok: false, reason: string, field: string}}
   */
  reserve(id) {
    const check = this.checkReserve(id);
    if (!check.ok) return check;
    const taken = new Set([...this.cards.values()].map((c) => c.code));
    let code = this.randomCode();
    while (taken.has(code)) code = this.randomCode();
    const card = /** @type {Card} */ (this.cards.get(id));
    card.code = code;
    this.version++;
    this.showReservation(card, check.bot);
    return {
      ok: true,
      reservation: { id, name: check.bot.name, priceUsdPerMonth: check.bot.priceUsdPerMonth, code },
      note: "Demo reservation only: nothing was charged.",
    };
  }

  /**
   * @param {Card} card
   * @param {Bot} bot
   */
  showReservation(card, bot) {
    card.el.reserveButton.disabled = true;
    card.el.reserveButton.textContent = "Reserved";
    card.el.reserveStatus.textContent = `Licence reserved for ${bot.name}. Your demo code: ${card.code}`;
  }

  /**
   * The card's own button: check, ask with the site's dialog, then reserve and move focus
   * to the confirmation line.
   *
   * @param {string} id
   */
  async onReserveClick(id) {
    const check = this.checkReserve(id);
    const card = /** @type {Card} */ (this.cards.get(id));
    if (!check.ok) {
      card.el.reserveStatus.textContent = check.reason;
      return;
    }
    const confirmed = await this.confirmReservation({ action: "reserve_licence", origin: new URL(this.doc.URL).origin, effect: "irreversible", arguments: { id } });
    if (!confirmed) return;
    const result = this.reserve(id);
    if (!result.ok) {
      card.el.reserveStatus.textContent = result.reason;
      return;
    }
    card.el.reserveStatus.focus();
  }

  /**
   * What the page shows, as plain JSON for the assistant. The trades are left out on
   * purpose: only counts and date ranges.
   */
  getState() {
    return {
      version: this.version,
      madeUp: this.madeUp,
      bots: this.bots.map((bot) => {
        const card = /** @type {Card} */ (this.cards.get(bot.id));
        return {
          id: bot.id,
          name: bot.name,
          seller: bot.seller,
          priceUsdPerMonth: bot.priceUsdPerMonth,
          sellerClaims: { ...bot.sellerClaims },
          description: bot.description,
          tradesFileUrl: this.tradesUrl(bot),
          auditLink: this.auditLink(bot),
          registration: {
            registeredAt: bot.registration.registeredAt,
            rulesHash: bot.registration.rulesHash,
            hashCheck: { status: card.hash.status, result: card.hash.text },
          },
          trades: { beforeRegistration: card.before && { ...card.before }, afterRegistration: card.after && { ...card.after } },
          reservationCode: card.code,
        };
      }),
      reservations: this.bots.flatMap((bot) => {
        const code = this.cards.get(bot.id)?.code;
        return code ? [{ id: bot.id, name: bot.name, code }] : [];
      }),
      notes: [
        "The seller's claims are the sellers' own and are not checked here.",
        "Trade counts split at the registration date: a trade opened on that day or later is in the forward test.",
        "This shop does not judge whether a bot has an edge; that is the job of Edge or Luck?. auditLink opens Edge or Luck? on the bot's trades file from its registration date.",
      ],
    };
  }
}

export class App {
  static page = new ShopPage(document);
}

// In a browser, load the shop at once. Node tests load it themselves after setting fetchBytes.
if (typeof window !== "undefined") {
  App.page.ensureLoaded().catch((error) => {
    console.error("The shop could not load", error);
    App.page.el.status.textContent = "The shop could not load. Please reload the page.";
  });
}
