// Builds every site's agent network with the vendored skill's build script: for each
// sites/<site>/ that has agent-manifest.json, each <network>.hocon in it. With --check, only
// checks that the generated files are up to date.
//   node tools/build_sites.mjs [--check]
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const check = process.argv.includes("--check");
let failed = 0;
let built = 0;
for (const site of readdirSync(`${root}/sites`, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
  const dir = `sites/${site}`;
  if (!existsSync(`${root}/${dir}/agent-manifest.json`)) continue;
  for (const hocon of readdirSync(`${root}/${dir}`).filter((f) => f.endsWith(".hocon")).sort()) {
    console.log(`\n== ${dir}/${hocon}`);
    const args = ["tools/agentify-website/scripts/build_network.mjs", `${dir}/${hocon}`, "--manifest", `${dir}/agent-manifest.json`];
    if (check) args.push("--check");
    const res = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
    built++;
    if (res.status !== 0) failed++;
  }
}
console.log(`\n${built} network(s), ${failed} failed.`);
process.exit(failed || !built ? 1 : 0);
