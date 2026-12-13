#!/usr/bin/env node
// Compare our list with the one in Herdr's default layout. With --merge, merge
// against the untouched upstream copy and record the new merge base and hash.
// HERDR_APP_HOME picks the Herdr home to read the shipped mod from.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { shippedAgentsPath } from "../mods/super-agent/lib/follow.mjs";

const root = resolve(import.meta.dirname, "..");
const appHome = process.env.HERDR_APP_HOME ?? join(homedir(), ".config", "herdr-app");
const shipped = shippedAgentsPath(appHome);
const base = join(root, "upstream", "sheet-side-agents.js");
const fork = join(root, "mods", "super-agent", "agent-list.js");
const upstreamJson = join(root, "mods", "super-agent", "upstream.json");
const notice = join(root, "mods", "super-agent", "NOTICE");

const upstream = JSON.parse(readFileSync(upstreamJson, "utf8"));
const shippedText = readFileSync(shipped, "utf8");
const sha = createHash("sha256").update(shippedText).digest("hex");
const version = spawnSync("herdr-app", ["--version"], { encoding: "utf8" }).stdout?.match(/(\d+\.\d+\.\d+\S*)/)?.[1];

if (sha === upstream.agents_sha256) {
  console.log(`agent-list.js follows Herdr ${upstream.herdr}, the Agents mod this Herdr (${version ?? "unknown version"}) ships.`);
  process.exit(0);
}

if (!process.argv.includes("--merge")) {
  console.log(`Herdr ${version ?? "(unknown version)"} ships a different Agents mod than ${upstream.herdr}, which agent-list.js follows.`);
  console.log(spawnSync("git", ["diff", "--no-index", "--stat", base, shipped], { encoding: "utf8" }).stdout.trim());
  console.log("Run npm run follow-herdr -- --merge to merge it.");
  process.exit(1);
}

if (!version) throw new Error("herdr-app --version gave no version; cannot record what was merged.");
const merge = spawnSync("git", ["merge-file", "-L", "agent-list.js", "-L", `herdr ${upstream.herdr}`, "-L", `herdr ${version}`, fork, base, shipped], { encoding: "utf8" });
// git merge-file exits with the number of conflicts (capped at 127), or 255 on error.
if (merge.error || merge.status === null || merge.status >= 128) {
  throw merge.error ?? new Error(`git merge-file failed (${merge.signal ?? `exit ${merge.status}`}): ${merge.stderr.trim()}`);
}
writeFileSync(base, shippedText);
writeFileSync(upstreamJson, `${JSON.stringify({ herdr: version, agents_sha256: sha }, null, 2)}\n`);
writeFileSync(notice, readFileSync(notice, "utf8").replace(/shipped \`sheet-side\` mod, version [^.\s]+(\.[0-9]+)*\./, `shipped \`sheet-side\` mod, version ${version}.`));
if (merge.status > 0) {
  console.log(`Merged Herdr ${upstream.herdr} → ${version} into agent-list.js with ${merge.status} conflict(s); resolve the <<<<<<< markers, then test in Herdr.`);
  process.exit(1);
}
console.log(`Merged Herdr ${upstream.herdr} → ${version} into agent-list.js cleanly; review the diff and test in Herdr.`);
