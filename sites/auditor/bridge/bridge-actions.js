// The actions this site shares with other agent sites, through its action bridge.
// The build names this file in bridge/agent-manifest.json. When another site's assistant
// calls this site, the bridge loads it in a hidden frame on this site's origin, which has
// no page. Only the names in the manifest's "actions.agentTools" reach a partner's agents.
// Nothing here reads the page: it imports js/published.js, which has no page code.
import { AUDIT_PUBLISHED_SPEC, runAuditPublishedTrades } from "../js/published.js";

/**
 * Shares one read with the partner sites that call this site's network: the audit of a
 * published trades file from a date. It runs here, on this site's origin, with this
 * site's own audit code, and returns summaries, never trades.
 */
class BridgeActions {
  /** The sites allowed to call these reads, as exact origins with the port. */
  static CALLERS = ["http://localhost:8091"];

  /**
   * @param {{register: (definition: object) => void}} actions
   */
  static registerActions(actions) {
    actions.register({
      ...AUDIT_PUBLISHED_SPEC,
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      execute: (/** @type {{url?: unknown, from?: unknown}} */ args) => runAuditPublishedTrades(args),
    });
  }
}

export const registerActions = BridgeActions.registerActions;
