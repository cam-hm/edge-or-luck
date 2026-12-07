// Serves every site for local work and for the aiui harness. Each site gets its own port
// and host name, so linked sites are separate origins, as on the web ("Two linked sites" in
// tools/agentify-website/references/linking.md). A site whose folder does not exist yet is
// skipped. Stops all servers when one stops or on Ctrl-C.
//   node tools/serve_sites.mjs
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";

/**
 * Site folder, port and the host name to open it as. Partner URLs in each .hocon use these.
 * corsPaths: path prefixes that also get Access-Control-Allow-Origin: * on top of what
 * serve_site.mjs sends, because another site reads them. Bot Shop's trades files are read by
 * Edge or Luck? (the same header is in sites/bot-shop/_headers for hosting).
 */
export const SITES = [
  { name: "auditor", port: 8090, openAs: "127.0.0.1" },
  { name: "bot-shop", port: 8091, openAs: "localhost", corsPaths: ["/data/trades/"] },
];

/** Port of the skill's server behind the extra-header front of a site with corsPaths. */
const INNER_OFFSET = 10000;

/**
 * Listen on the site's public port and forward every request to the skill's server on its
 * inner port, adding the CORS header on the site's corsPaths.
 *
 * @param {{port: number, corsPaths: string[]}} site
 */
export function startHeaderFront(site) {
  const cors = (/** @type {string | undefined} */ url) => site.corsPaths.some((p) => (url ?? "").startsWith(p));
  const server = http.createServer((req, res) => {
    const extra = cors(req.url) ? { "Access-Control-Allow-Origin": "*" } : {};
    if (req.method === "OPTIONS" && cors(req.url)) {
      res.writeHead(204, { ...extra, "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS", "Access-Control-Allow-Headers": "*" });
      res.end();
      return;
    }
    const upstream = http.request({ host: "127.0.0.1", port: site.port + INNER_OFFSET, path: req.url, method: req.method, headers: req.headers }, (inner) => {
      res.writeHead(inner.statusCode ?? 502, { ...inner.headers, ...extra });
      inner.pipe(res);
    });
    upstream.on("error", () => {
      res.writeHead(502);
      res.end("The site's server is not ready.");
    });
    req.pipe(upstream);
  });
  server.listen(site.port, "127.0.0.1");
  return server;
}

const root = fileURLToPath(new URL("..", import.meta.url));
const children = [];
const stopAll = (code) => {
  for (const child of children) child.kill("SIGTERM");
  process.exit(code);
};
for (const site of SITES) {
  if (!existsSync(`${root}/sites/${site.name}/index.html`)) {
    console.log(`${site.name}: no sites/${site.name}/index.html yet, not served`);
    continue;
  }
  const front = site.corsPaths ? startHeaderFront({ port: site.port, corsPaths: site.corsPaths }) : null;
  const child = spawn(
    process.execPath,
    ["tools/agentify-website/scripts/serve_site.mjs", `sites/${site.name}`, "--port", String(site.port + (front ? INNER_OFFSET : 0)), "--open-as", site.openAs],
    { cwd: root, stdio: ["ignore", front ? "pipe" : "inherit", "inherit"] },
  );
  // The skill's server prints its own port; say the public one.
  if (front) child.stdout?.on("data", (chunk) => process.stdout.write(String(chunk).replaceAll(`:${site.port + INNER_OFFSET}`, `:${site.port}`)));
  child.on("exit", (code) => {
    console.log(`${site.name}: server stopped (${code})`);
    stopAll(code ?? 1);
  });
  children.push(child);
}
if (!children.length) {
  console.log("No site to serve.");
  process.exit(1);
}
process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));
