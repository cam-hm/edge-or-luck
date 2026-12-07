// @ts-check
/**
 * The audit: plain statistics on a list of closed trades, and a verdict worked out from
 * them by fixed rules. No model is involved; the assistant only explains these numbers.
 */

/** @typedef {import("./trades.js").Trade} Trade */

/**
 * @typedef {object} Verdict
 * @property {"too-few" | "losing" | "luck" | "fragile" | "strong"} level
 * @property {string} headline
 * @property {string[]} reasons
 */

/**
 * @typedef {object} Report
 * @property {number} trades
 * @property {string} firstClose
 * @property {string} lastClose
 * @property {number} winRate                 0..1
 * @property {number} net
 * @property {number} grossProfit
 * @property {number} grossLoss                <= 0
 * @property {number | null} profitFactor     null when there is no losing trade
 * @property {number} costs                    commission + swap, usually <= 0
 * @property {number} meanTrade
 * @property {number} sdTrade
 * @property {number} tMoney
 * @property {{coverage: number, trades: number, mean: number, sd: number, t: number} | null} r
 * @property {number} maxDrawdown              >= 0, of the closed-trade balance
 * @property {{year: string, trades: number, net: number, meanR: number | null}[]} perYear
 * @property {number | null} top5Share         share of the net profit made by the 5 best trades
 * @property {{basis: "R" | "money", t: number, p: number, variantsToLoseIt: number}} luck
 * @property {Verdict} verdict
 */

/** Share of trades with a known risk needed to judge in R rather than money. */
export const R_COVERAGE = 0.9;
/** Fewest trades for any verdict. */
export const MIN_TRADES = 30;

/**
 * Complementary error function (Numerical Recipes erfcc, fractional error < 1.2e-7).
 *
 * @param {number} x
 * @returns {number}
 */
export function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? r : 2 - r;
}

/**
 * One-sided p-value of a t statistic, normal approximation.
 *
 * @param {number} t
 * @returns {number}
 */
export function pValue(t) {
  return 0.5 * erfc(t / Math.SQRT2);
}

/**
 * How many equally good-looking versions of a strategy someone could have tried before
 * this result stops being better than luck at the 5 % level (Šidák: 1 - (1 - p)^N > 0.05).
 *
 * @param {number} p
 * @returns {number}  1 when the result is not significant even on its own.
 */
export function variantsToLoseIt(p) {
  if (!(p < 0.05)) return 1;
  if (p <= 0) return Infinity;
  return Math.max(1, Math.ceil(Math.log(0.95) / Math.log1p(-p)));
}

/**
 * Mean, sample standard deviation and t statistic.
 *
 * @param {number[]} xs
 * @returns {{mean: number, sd: number, t: number}}
 */
export function meanSdT(xs) {
  const n = xs.length;
  if (n === 0) return { mean: 0, sd: 0, t: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, sd: 0, t: 0 };
  const sd = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1));
  return { mean, sd, t: sd > 0 ? (mean / sd) * Math.sqrt(n) : 0 };
}

/**
 * Audit a list of trades sorted by close time.
 *
 * @param {Trade[]} trades
 * @returns {Report}
 */
export function analyze(trades) {
  const nets = trades.map((t) => t.net);
  const wins = nets.filter((x) => x > 0);
  const losses = nets.filter((x) => x < 0);
  const grossProfit = wins.reduce((a, b) => a + b, 0);
  const grossLoss = losses.reduce((a, b) => a + b, 0);
  const net = grossProfit + grossLoss;
  const money = meanSdT(nets);

  const withRisk = trades.filter((t) => t.riskMoney !== null);
  const coverage = trades.length ? withRisk.length / trades.length : 0;
  const rs = withRisk.map((t) => t.net / /** @type {number} */ (t.riskMoney));
  const rStats = meanSdT(rs);
  const r = withRisk.length ? { coverage, trades: withRisk.length, ...rStats } : null;

  let peak = 0;
  let balance = 0;
  let maxDrawdown = 0;
  for (const x of nets) {
    balance += x;
    peak = Math.max(peak, balance);
    maxDrawdown = Math.max(maxDrawdown, peak - balance);
  }

  /** @type {Map<string, {trades: number, net: number, rs: number[]}>} */
  const years = new Map();
  for (const t of trades) {
    const y = t.closeTime.slice(0, 4);
    const row = years.get(y) ?? { trades: 0, net: 0, rs: [] };
    row.trades++;
    row.net += t.net;
    if (t.riskMoney !== null) row.rs.push(t.net / t.riskMoney);
    years.set(y, row);
  }
  const perYear = [...years.entries()].map(([year, row]) => ({
    year,
    trades: row.trades,
    net: row.net,
    meanR: r && coverage >= R_COVERAGE && row.rs.length ? meanSdT(row.rs).mean : null,
  }));

  const best5 = [...nets].sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + b, 0);
  const top5Share = net > 0 ? best5 / net : null;

  const basis = r && coverage >= R_COVERAGE ? "R" : "money";
  const t = basis === "R" && r ? r.t : money.t;
  const p = pValue(t);
  const luck = { basis: /** @type {"R" | "money"} */ (basis), t, p, variantsToLoseIt: variantsToLoseIt(p) };

  /** @type {Omit<Report, "verdict">} */
  const report = {
    trades: trades.length,
    firstClose: trades[0]?.closeTime ?? "",
    lastClose: trades[trades.length - 1]?.closeTime ?? "",
    winRate: trades.length ? wins.length / trades.length : 0,
    net,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss < 0 ? grossProfit / -grossLoss : null,
    costs: trades.reduce((a, t) => a + t.commission + t.swap, 0),
    meanTrade: money.mean,
    sdTrade: money.sd,
    tMoney: money.t,
    r,
    maxDrawdown,
    perYear,
    top5Share,
    luck,
  };
  return { ...report, verdict: verdictOf(report) };
}

/**
 * The verdict, by fixed rules on the report's numbers.
 *
 * @param {Omit<Report, "verdict">} r
 * @returns {Verdict}
 */
export function verdictOf(r) {
  const reasons = [];
  const { t, variantsToLoseIt: v, basis } = r.luck;
  if (basis === "money") {
    reasons.push("Most trades have no stop loss, so the risk per trade is unknown; the numbers are in money, not in R.");
  }
  if (r.top5Share !== null && r.top5Share > 0.5) {
    reasons.push(`The 5 best trades made ${Math.round(r.top5Share * 100)} % of the net profit.`);
  }
  const losingYears = r.perYear.filter((y) => y.net < 0).length;
  if (r.perYear.length > 1 && losingYears > 0) {
    reasons.push(`${losingYears} of ${r.perYear.length} calendar years lost money.`);
  }
  if (r.trades < MIN_TRADES) {
    return { level: "too-few", headline: `Too few trades to tell (${r.trades}; at least ${MIN_TRADES} are needed).`, reasons };
  }
  if (r.net <= 0 || t <= 0) {
    return { level: "losing", headline: "It lost money over this period.", reasons };
  }
  if (t < 2) {
    reasons.unshift(`t = ${t.toFixed(2)}: a strategy with no edge at all does this well about ${Math.round(r.luck.p * 100)} % of the time.`);
    return { level: "luck", headline: "Indistinguishable from luck.", reasons };
  }
  if (t < 3) {
    reasons.unshift(`t = ${t.toFixed(2)}: better than luck only if fewer than ${v} versions of it were tried. Backtests are usually picked from many more.`);
    return { level: "fragile", headline: "Better than luck only if this was one of very few versions tried.", reasons };
  }
  reasons.unshift(`t = ${t.toFixed(2)}: luck would need ${Number.isFinite(v) ? v.toLocaleString("en-US") : "millions of"} tried versions to produce this.`);
  return { level: "strong", headline: "Unlikely to be luck alone, if these trades are real and include every cost.", reasons };
}
