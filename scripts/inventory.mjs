// The checkout, never the installed directory, defines the release. Regenerate
// after changing the mod. The pinned legacy snapshot needs git history only once.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const legacy = process.argv.includes("--legacy");
const root = "mods/super-agent/";
const output = `${root}lib/${legacy ? "v0.5.0" : "inventory"}.json`;
const git = (...args) => execFileSync("git", args, { maxBuffer: 8 << 20 });
const list = legacy ? git("ls-tree", "-rz", "--name-only", "8820b80", root)
  : git("ls-files", "-z", root);
const files = {};
let manifest;
for (const path of list.toString().split("\0").filter(Boolean).sort()) {
  if (path === output) continue;
  const bytes = legacy ? git("show", `8820b80:${path}`) : readFileSync(path);
  if (path === `${root}mod.json`) manifest = JSON.parse(bytes);
  files[path.slice(root.length)] = createHash("sha256").update(bytes).digest("hex");
}
const text = `${JSON.stringify({ manifest, files }, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if (readFileSync(output, "utf8") !== text) throw new Error(`Stale ${output}; run npm run inventory.`);
} else writeFileSync(output, text);
