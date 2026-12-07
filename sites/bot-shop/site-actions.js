// @ts-check
// Registers this page's operations with the agent runtime. agent-manifest.json loads this
// module through "actions.module"; the names in "actions.agentTools" become the model's
// website_<name> tools. The rules stay in js/app.js: this file only wraps them.
// The page script is imported by the same URL index.html loads it from, so both share
// one page object.
import { App } from "./js/app.js";

class SiteActions {
  /**
   * @param {{register: (definition: object) => void}} actions
   * @returns {Promise<void>}
   */
  static async registerActions(actions) {
    // The shop's data comes from data/*.json, so wait until the page has read it.
    await App.page.ensureLoaded();
    actions.register(SiteActions.readShopAction());
    actions.register(SiteActions.reserveLicenceAction());
  }

  static readShopAction() {
    return {
      name: "get_shop",
      description:
        "Read the shop on this page: the made-up bots with monthly prices (USD), the seller's own claims (unchecked), registration facts (date and rules hash), the result of the page's hash check of each rules file, how many trades each bot has before and after registration with their date ranges, and the licences reserved on this page. It never contains the trades. Call it before answering about the shop, and again in each turn that needs it: the visitor can also use the page.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  static reserveLicenceAction() {
    return {
      name: "reserve_licence",
      description:
        "Reserve a licence for one bot, with the id from website_get_shop. Call it only when the visitor asks to reserve a bot. It is a demo: nothing is charged and no personal details are needed. The browser shows the visitor a confirmation with the bot's name and monthly price. The site refuses an unknown bot or one already reserved on this page, with the reason, and then no confirmation opens. Returns the reservation code.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: {
            type: "string",
            minLength: 1,
            maxLength: 80,
            description: `Bot id from website_get_shop, one of: ${App.page.botIds().join(", ")}.`,
          },
        },
      },
      /** @param {{id: string}} args */
      execute: (args) => App.page.reserve(args.id),
    };
  }
}

export const registerActions = SiteActions.registerActions;
