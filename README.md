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
npm run serve        # http://localhost:8090
```

## The assistant

The visitor chooses an LLM provider and pastes their own key in the chat settings; the key
stays in their browser. The assistant reads the page through two actions: `get_audit`
(summary numbers only) and `load_example`. Without a key the page works on its own.

## License

Apache 2.0 (`LICENSE`). The vendored skill and `sites/auditor/runtime/` come from
cognizant-ai-labs/agentic-web under the same license (`tools/agentify-website/VENDORED.txt`).
