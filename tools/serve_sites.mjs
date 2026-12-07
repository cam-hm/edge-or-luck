// Serves every site for local work and for the aiui harness. Each site gets its own port
// and host name, so linked sites are separate origins, as on the web ("Two linked sites" in
// tools/agentify-website/references/linking.md). A site whose folder does not exist yet is
// skipped. Stops all servers when one stops or on Ctrl-C.
//   node tools/serve_sites.mjs
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Site folder, port and the host name to open it as. Partner URLs in each .hocon use these. */
export const SITES = [
  { name: "auditor", port: 8090, openAs: "127.0.0.1" },
  { name: "bot-shop", port: 8091, openAs: "localhost" },
];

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
  const child = spawn(
    process.execPath,
    ["tools/agentify-website/scripts/serve_site.mjs", `sites/${site.name}`, "--port", String(site.port), "--open-as", site.openAs],
    { cwd: root, stdio: ["ignore", "inherit", "inherit"] },
  );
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
