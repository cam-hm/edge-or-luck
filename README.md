# Edge or Luck?

Before you pay for a trading bot, check whether its backtest shows an edge or just luck.

An open agentic website (MVP Profile 0.3 of the Open Agentic Web spec): the audit runs in
the visitor's browser, and an assistant explains it with the visitor's own LLM key. The
statistics and the verdict are worked out by fixed rules in code; the model only explains
them and never sees individual trades.

## Layout

| Path | What |
|---|---|
| `sites/auditor/` | The audit site: `index.html`, page code in `js/`, agent network `edge_or_luck.hocon`, `agent-manifest.json`, `site-actions.js` |
| `sites/auditor/js/stats.js` | t statistic, p-value, "versions tried before it is luck", verdict rules |
| `sites/auditor/js/trades.js` | CSV reader, and the rules every trade must pass |
| `sites/auditor/js/mt5.js` | MetaTrader 5 reports saved as HTML: Strategy Tester (Orders + Deals) and account history (Positions) |
| `sites/auditor/samples/` | Made-up example trade lists and MT5 reports, written by `tools/make_samples.mjs` |
| `tools/sample_formats.mjs` | The made-up trades, as CSV and as MT5 reports |
| `sites/auditor/runtime/` | The agent runtime, copied unchanged from the skill |
| `tools/agentify-website/` | Vendored agentify-website skill (Apache 2.0, see `VENDORED.txt`) |

Generated, do not edit by hand: `sites/auditor/edge_or_luck.network.json`, `agent-mcp.json`,
`.well-known/`, `bridge/` (from `npm run build`) and `js/samples.js`, `samples/` (from `npm run samples`).

The MT5 layouts in `tools/sample_formats.mjs` are written from what MT5's reports contain,
not copied from a real export. Check the reader against a real report before relying on it.

## Commands

Node 22 or later.

```shell
npm install          # TypeScript, for the typecheck only
npm run samples      # rewrite the example trade lists (deterministic)
npm run build        # HOCON -> network JSON, validate, write discovery files
npm test             # network, actions and statistics; no LLM call
npm run typecheck
npm run serve        # auditor http://127.0.0.1:8090, Bot Shop http://localhost:8091
```

## The assistant

The visitor chooses an LLM provider and pastes their own key in the chat settings; the key
stays in their browser. The assistant reads the page through two actions: `get_audit`
(summary numbers only) and `load_example`. Without a key the page works on its own.

## Audit a published trades file

Edge or Luck? opens on `?trades=<url>&from=<YYYY-MM-DD>`: it fetches the file, audits only the
trades opened on or after the date, says which file and date it used, and shows the same
numbers for the trades before it. The action `audit_published_trades` (`{url, from}`, in
`sites/auditor/js/published.js`) does the same for an assistant. It is registered on the page
and shared in `bridge/bridge-actions.js` with `callerOrigins` `http://localhost:8091` (Bot
Shop). It returns summaries, never trades. The file's site must send
`Access-Control-Allow-Origin: *`.

## Bot Shop

`sites/bot-shop/`: a made-up shop of trading bots whose sellers registered their rules. Each
card links to Edge or Luck? on that bot's trades from its registration date. The one constant
`AUDITOR_PAGE` in `sites/bot-shop/js/app.js` is the auditor's base URL; change it, and the
partner URL in `bot_shop.hocon`, when the sites are deployed.

The trades files need `Access-Control-Allow-Origin: *`: `npm run serve` sends it on
`data/trades/` (`tools/serve_sites.mjs`), and `sites/bot-shop/_headers` does the same on
Cloudflare Pages and Netlify.

### Linked site

Bot Shop's assistant calls Edge or Luck?'s network `http://127.0.0.1:8090/edge_or_luck` as a
partner. The two sites need different host names, so `npm run serve` serves the auditor as
`127.0.0.1:8090` and Bot Shop as `localhost:8091` (the runtime's key cookie would otherwise
reach both).

- The consent card shows the partner's label (Edge or Luck?), its host and the first 140
  characters of the request, before anything is sent. **Always allow** skips the card for every
  partner on that host until the page is reloaded.
- A request names the bot, its trades file URL and its registration date. The assistant is
  told never to put names, emails, phone numbers or booking codes in it, though the runtime
  does not filter it, so the visitor checks it on the card.
- The partner's network runs in this browser on the visitor's key, with only the action its
  bridge shares with Bot Shop (`audit_published_trades`). A call costs more than the card's
  token estimate (about 2,500 tokens in a test).
- Bot Shop reports the answer as Edge or Luck?'s, never as its own judgment.

## License

Apache 2.0 (`LICENSE`). The vendored skill and `sites/auditor/runtime/` come from
cognizant-ai-labs/agentic-web under the same license (`tools/agentify-website/VENDORED.txt`).
