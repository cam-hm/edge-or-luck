// @ts-check
// Registers this page's operations with the agent runtime. agent-manifest.json loads this
// module through "actions.module"; the names in "actions.agentTools" become the model's
// website_<name> tools. The rules stay in js/app.js: this file only wraps them.
// The page script is imported by the same URL index.html loads it from, so both share
// one page object.
import { App } from "./js/app.js";
import { AUDIT_PUBLISHED_SPEC, runAuditPublishedTrades } from "./js/published.js";

class SiteActions {
  /**
   * @param {{register: (definition: object) => void}} actions
   */
  static registerActions(actions) {
    actions.register(SiteActions.readAuditAction());
    actions.register(SiteActions.loadExampleAction());
    actions.register(SiteActions.auditPublishedAction());
  }

  static readAuditAction() {
    return {
      name: "get_audit",
      description:
        "Read the audit on this page: which trades are loaded, the verdict with its reasons, the key numbers, results by year, the made-up examples the page offers, and how the verdict is worked out (method). It never contains individual trades. Call it before answering about the audit, and again in each turn that needs it: the visitor can load another file at any time.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  /** A read: it fetches and summarises a published file and leaves the page as it is. */
  static auditPublishedAction() {
    return {
      ...AUDIT_PUBLISHED_SPEC,
      execute: (/** @type {{url?: unknown, from?: unknown}} */ args) => runAuditPublishedTrades(args, { fetchImpl: App.page.fetchImpl }),
    };
  }

  static loadExampleAction() {
    return {
      name: "load_example",
      description:
        "Load one of the page's made-up example trade lists and audit it. This replaces what the page shows, so call it only when the visitor asks for an example. Returns the new audit, as website_get_audit does, or ok false with a reason. It cannot load the visitor's own file: they choose it with the page's file button.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: {
            type: "string",
            enum: App.page.sampleIds(),
            description: "Example id, from the samples list of website_get_audit.",
          },
        },
      },
      /** @param {{id: string}} args */
      execute: (args) => App.page.loadSample(args.id),
    };
  }
}

export const registerActions = SiteActions.registerActions;
