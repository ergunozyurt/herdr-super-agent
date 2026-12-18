#!/usr/bin/env -S node --no-warnings=ExperimentalWarning

import { mkdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { update, withSetupLock } from "./lib/update.mjs";
import { followHerdr, followWarnings, inspectLayout, installPalette, layoutTitle, patchLayout } from "./lib/follow.mjs";
import { atomic, digest, identity, installation, launcher, matches, newReceipt, proof, readReceipt, releaseFiles, saveReceipt, stat } from "./lib/installation.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const p = installation({ appHome: process.env.HERDR_APP_HOME ?? join(homedir(), ".config/herdr-app"), modName: basename(here) });
const { appHome, modName, cli, link } = p;
const args = process.argv.slice(2);
const skills = args.includes("--install-skill") ? p.skills : [];
const refresh = args.includes("--refresh-layout");
const undo = [];

function command(program, args) {
  const result = spawnSync(program, args, { encoding: "utf8", env: { ...process.env, HERDR_APP_HOME: appHome } });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr.trim() || `${program} exited with ${result.status}.`);
  return result.stdout;
}
const herdrApp = args => command("herdr-app", args);
const status = () => JSON.parse(herdrApp(["status"]));

function availableClone(source) {
  for (let i = 1; ; i++) {
    const name = `super-agent-${source}${i === 1 ? "" : `-${i}`}`;
    if (!stat(p.layout(name)) && !identity(p.base(name)) && !identity(join(p.layouts, ".state", `${name}.json`))) return name;
  }
}

function rollbackFile(path, previous = null) {
  const created = proof(path);
  undo.push(() => {
    if (!matches(created, proof(path))) throw new Error(`Changed during setup; inspect ${path}`);
    if (previous === null) unlinkSync(path);
    else atomic(path, previous, 0o644);
  });
  return created;
}

function create(path, bytes, mode = 0o644) {
  identity(path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes, { flag: "wx", mode });
  return rollbackFile(path);
}

// Also called from the installed copy after staging an update. This path
// cannot create a clone, follow a layout, or opt into any new skills.
export function verifySetup(target, inbox) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  const after = status();
  const errors = (after.errors ?? []).filter(error => JSON.stringify(error).includes(target) || JSON.stringify(error).includes(modName));
  if (after.layout !== target || errors.length) throw new Error(`Check the shown layout ${target}: ${JSON.stringify(errors)}`);
  // An update already holds the inbox writer lock. Exercise the installed
  // CLI without migrating or reconciling, and probe the schema read-only.
  if (inbox) inbox.prepare("SELECT id, revision FROM requests LIMIT 1").get();
  JSON.parse(command(process.execPath, ["--no-warnings=ExperimentalWarning", cli, inbox ? "help" : "snapshot"]));
}

function main() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 19)) throw new Error(`Node >=22.19 is required; found ${process.versions.node}.`);
  if (args[0] === "--update" && args.length === 2 && !args[1].startsWith("-")) {
    const target = installation({ appHome, modName: args[1] });
    return withSetupLock(appHome, operation => update(target, here, status, operation));
  }
  if (args.some(arg => !["--install-skill", "--refresh-layout"].includes(arg))) {
    throw new Error("Usage: setup.mjs [--install-skill] [--refresh-layout] or setup.mjs --update <installed-folder-name>");
  }
  if (here !== p.mod || !identity(cli)) throw new Error(`Run setup in the installed folder ${p.mod}.`);
  if (process.env.SUPER_AGENT_DB && process.env.SUPER_AGENT_DB !== p.db) throw new Error("Unset SUPER_AGENT_DB before setup.");
  return withSetupLock(appHome, setup, undo);
}

function setup() {
  const old = readReceipt(p);
  const fresh = !identity(p.db);
  for (const suffix of ["-wal", "-shm", "-journal", ".revision"]) {
    if (identity(p.db + suffix) && fresh) throw new Error(`Unexpected data: ${p.db + suffix}`);
  }
  const script = launcher(p);
  if (identity(link) && readFileSync(link, "utf8") !== script) throw new Error(`${link} already exists and is not this installation.`);
  const sourceSkill = join(here, "skill/SKILL.md");
  const inventory = releaseFiles(modName);
  const skill = skills.length && identity(sourceSkill) && readFileSync(sourceSkill);
  if (skills.length && (!skill || digest(skill) !== inventory["skill/SKILL.md"])) throw new Error("Unexpected skill source.");
  for (const target of skills) {
    const current = proof(target);
    if (current && !matches(current, old?.files[target]) && current.sha256 !== digest(skill)) {
      throw new Error(`Edited or shared skill: ${target}. Review it or omit --install-skill.`);
    }
  }
  const source = status().layout;
  const sourceFile = p.layout(source);
  if (!identity(sourceFile)) throw new Error(`Cannot find ${sourceFile}.`);
  const layout = JSON.parse(readFileSync(sourceFile));
  const follow = { appHome, modName, herdrApp, node: process.execPath, refresh };
  let target = source;
  let followed;
  const created = {};
  if (!inspectLayout(layout, modName).installed) {
    target = availableClone(source);
    const file = p.layout(target);
    JSON.parse(herdrApp(["do", "layout.clone", "--name", source, "--as", target]));
    if (!identity(file)) throw new Error(`Missing clone: ${file}`);
    const clone = JSON.parse(readFileSync(file));
    if (clone.cloned_from?.name !== source) throw new Error(`Wrong source in ${file}; inspect manually.`);
    let expected = proof(file);
    undo.push(() => {
      if (status().layout === target) JSON.parse(herdrApp(["do", "layout.switch", "--name", source]));
      if (status().layout !== source || !matches(expected, proof(file))) throw new Error(`Inspect ${file} manually.`);
      unlinkSync(file);
    });
    // Like Follow Herdr, start from the original JSON. layout.clone round-trips
    // some numbers through f32 (e.g. veil: 0.15), which looks like an edit.
    const installed = { ...structuredClone(layout), id: clone.id ?? layout.id, cloned_from: clone.cloned_from, title: layoutTitle(target) };
    patchLayout(installed, modName, process.execPath);
    atomic(file, `${JSON.stringify(installed, null, 2)}\n`, 0o644);
    created[file] = expected = proof(file);
    created[p.base(target)] = create(p.base(target), `${JSON.stringify(layout, null, 2)}\n`);
  } else if (old?.layouts.some(pair => pair.name === source)) {
    followed = followHerdr({ ...follow, layouts: [source] });
  }

  verifySetup(target);
  const receipt = readReceipt(p) ?? newReceipt(p);
  if (fresh) receipt.database = identity(p.db);
  if (target !== source) receipt.layouts.push({ name: target, source });
  Object.assign(receipt.files, created);

  for (const path of skills) {
    const current = proof(path);
    if (!current) {
      const dir = dirname(path);
      if (!identity(dir, true)) {
        mkdirSync(dirname(dir), { recursive: true });
        mkdirSync(dir);
        undo.push(() => rmdirSync(dir));
        receipt.skillDirs[dir] = identity(dir, true);
      }
      receipt.files[path] = create(path, skill);
    } else if (matches(current, receipt.files[path]) && current.sha256 !== digest(skill)) {
      const previous = readFileSync(path);
      atomic(path, skill, 0o644);
      receipt.files[path] = rollbackFile(path, previous);
    }
  }
  if (!identity(link)) {
    receipt.files[link] = create(link, script, 0o755);
    receipt.node = process.execPath;
  }
  const result = followed ?? followHerdr({ ...follow, layouts: [], dryRun: true });
  const manifest = join(here, "mod.json");
  if (modName !== "super-agent" && proof(manifest)?.sha256 === releaseFiles("super-agent")["mod.json"]) {
    const previous = readFileSync(manifest);
    installPalette(here, modName);
    rollbackFile(manifest, previous);
  }
  for (const [relative, sha] of Object.entries(inventory)) {
    const path = join(here, relative);
    const current = proof(path);
    if (current?.sha256 === sha) receipt.files[path] = current;
  }
  saveReceipt(p, receipt);
  undo.length = 0;
  console.log(JSON.stringify({ layout: target, mod: modName, cli: link, skills,
    follow: { layout: result.layouts[0] ?? { layout: target, state: "current" }, agents: result.agents },
  }, null, 2));
  for (const warning of followWarnings(result)) console.error(`Super Agent: ${warning}`);
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) {
    console.error(`Super Agent setup stopped: ${error.message}`);
    process.exitCode = 1;
  }
}
