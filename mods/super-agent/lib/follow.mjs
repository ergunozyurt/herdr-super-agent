// Keeps an installed Super Agent layout in step with the layout it was cloned from, and reports
// when Herdr's shipped Agents mod has moved past the version agents-view.js follows.
// Herdr never updates a clone, so without this the clone stays frozen at its first Herdr version.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { component, identity, installation, matches, proof, readReceipt, recordRebuild } from "./installation.mjs";

const here = dirname(dirname(fileURLToPath(import.meta.url)));

// The Herdr version agent-list.js was last merged with, and the hash of that version's
// shipped mods/sheet-side/agents.js. scripts/follow-herdr.mjs --merge updates it. Read on use, so a
// missing or broken file only affects drift reports, not the inbox commands that load this module.
export function upstream() {
  return JSON.parse(readFileSync(join(here, "upstream.json"), "utf8"));
}

export function nodes(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node?.children ?? []) nodes(child, predicate, found);
  return found;
}

const isOwnBlock = (modName) => (node) =>
  node?.type === "block" && node.content?.mod === modName && node.content?.props?.role === "agents";
// Herdr 0.1.19 moved the default list into a shared sidebar mod. Its other parts
// (spaces, top and footer) must keep running Herdr's own code.
const isSheetAgents = (node) => node?.type === "block" &&
  node.content?.mod === "sheet-side" && node.content.props?.part === "agents";
const isShippedAgents = (node) => isSheetAgents(node) || (node?.type === "block" && node.content?.mod === "agents");

export function inspectLayout(layout, modName) {
  const ownBlocks = nodes(layout, isOwnBlock(modName));
  if (ownBlocks.length === 1) return { installed: true, agentBlock: ownBlocks[0] };
  const agentBlocks = nodes(layout, isShippedAgents);
  if (agentBlocks.length !== 1) {
    throw new Error(`expected one shipped Agents block or one installed ${modName} Agents block.`);
  }
  return { installed: false, agentBlock: agentBlocks[0] };
}

export function patchLayout(layout, modName, node) {
  const { agentBlock } = inspectLayout(layout, modName);
  agentBlock.content = { mod: modName, props: { role: "agents", mod: modName, node } };
  return layout;
}

// The name Herdr shows for a Super Agent layout instead of its file name.
export function layoutTitle(layoutName) {
  const rest = layoutName.replace(/^super-agent-/, "");
  if (rest === "main") return "Super Agent";
  const copy = /^main-(\d+)$/.exec(rest);
  return copy ? `Super Agent ${copy[1]}` : `Super Agent (${rest})`;
}

// A layout as text that ignores key order, clone bookkeeping, its shown name and which Agents
// mod it shows, so a Super Agent layout compares equal to the layout it was made from.
export function canonical(layout, modName) {
  const walk = (value, root = false) => {
    if (Array.isArray(value)) return value.map((item) => walk(item));
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (key === "cloned_from" || (root && key === "title")) continue;
      out[key] = walk(value[key]);
    }
    if (isOwnBlock(modName)(value) || isShippedAgents(value)) out.content = { mod: "agents" };
    return out;
  };
  return JSON.stringify(walk(layout, true));
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

// Herdr accepts only a mod's own commands in its palette. Catalog installs can
// rename the folder more than once. Match the shipped actions, not just a
// command suffix that could belong to a custom palette entry.
export function installPalette(directory, modName) {
  const file = join(directory, "mod.json");
  const manifest = readJson(file);
  let changed = false;
  for (const [title, action] of [["Next request", "next-request"], ["Give feedback on GitHub…", "feedback"]]) {
    const entry = manifest.palette?.find(item => item.group === "Super Agent" &&
      item.title === title && item.command?.endsWith(`.${action}`) && !item.args);
    const command = `${modName}.${action}`;
    if (!entry || entry.command === command) continue;
    entry.command = command;
    changed = true;
  }
  if (!changed) return;
  writeAtomic(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, text, { flag: "wx" });
  renameSync(temporary, path);
}

const layoutText = (layout) => `${JSON.stringify(layout, null, 2)}\n`;

// Herdr can keep shipping the old mod for personal layouts after the default
// list moves. A matching hash alone isn't evidence we're following the right file.
export function shippedAgentsPath(appHome) {
  const main = readJson(join(appHome, "layouts", "main.json"));
  if (nodes(main, isSheetAgents).length !== 1) {
    throw new Error("Herdr's main layout does not use one sheet-side Agents panel. Check the upstream source before merging.");
  }
  return join(appHome, "mods", "sheet-side", "agents.js");
}

export function paths(appHome, modName) {
  return {
    layouts: join(appHome, "layouts"),
    bases: join(appHome, "data", modName, "layout-bases"),
  };
}

// Remembers the source layout a Super Agent layout was built from, so a later run can tell
// the person's own edits from Herdr's.
export function saveBase(appHome, modName, layoutName, source) {
  writeAtomic(join(paths(appHome, modName).bases, `${layoutName}.json`), layoutText(source));
}

export function installedLayouts(appHome, modName) {
  const dir = paths(appHome, modName).layouts;
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).filter((name) => {
    try {
      return nodes(readJson(join(dir, `${name}.json`)), isOwnBlock(modName)).length === 1;
    } catch {
      // Not JSON (Herdr shows its own error for a broken layout); can't be ours to follow.
      return false;
    }
  });
}

// What a Super Agent layout should be now: its source layout as it is today, with this mod's
// Agents block. States:
//   current     already matches its source (and has a root title, or isn't ours to give one)
//   retitled    matches its source but had no root title; only the title was added, no backup
//   updated     its source changed and it had no edits of its own, so it was rebuilt
//   edited      its source changed, but so did it (or it can't tell): left alone unless refresh
//   refreshed   rebuilt on request despite its own edits; the old file is kept as backup
//   no-source   it records no source layout (reason "unrecorded"), that layout is gone ("missing"),
//               or it has no single shipped Agents block or is itself a Super Agent layout ("unusable")
// A rebuild or retitle returns `previous` (the old file) and `sourceLayout`; the caller saves that as the new
// base only once Herdr accepts the rebuilt layout (see followHerdr), so a rejected rebuild that is
// put back still matches its old base.
export function followLayout({ appHome, modName, layoutName, node, herdrVersion = null, refresh = false, dryRun = false, now = Date.now() }) {
  const { layouts } = paths(appHome, modName);
  const file = join(layouts, `${component(layoutName)}.json`);
  const basePath = join(paths(appHome, modName).bases, `${layoutName}.json`);
  const p = installation({ appHome, modName });
  const receiptProof = existsSync(p.receipt) ? proof(p.receipt) : null;
  const receipt = receiptProof ? readReceipt(p) : null;
  const before = receipt && proof(file);
  if (receipt) identity(basePath);
  if (!existsSync(file)) throw new Error(`there is no layout named ${layoutName}.`);
  const current = readJson(file);
  if (nodes(current, isOwnBlock(modName)).length !== 1) throw new Error(`${layoutName} is not a ${modName} layout.`);
  const sourceName = current.cloned_from?.name;
  const result = { layout: layoutName, source: sourceName ?? null };
  if (!sourceName || sourceName === layoutName) return { ...result, state: "no-source", reason: "unrecorded" };
  const sourceFile = p.layout(sourceName);
  if (receipt) identity(sourceFile);
  if (!existsSync(sourceFile)) return { ...result, state: "no-source", reason: "missing" };
  const source = readJson(sourceFile);
  if (nodes(source, isOwnBlock(modName)).length || nodes(source, isShippedAgents).length !== 1) return { ...result, state: "no-source", reason: "unusable" };

  const mine = canonical(current, modName);
  const owned = receipt?.layouts.some(pair => pair.name === layoutName && pair.source === sourceName);
  if (receipt && !refresh && (!owned || !matches(before, receipt.files[file]))) {
    // A reused layout can be current without being ours to rewrite or
    // remove. Do not touch its remembered base or grant ownership here.
    if (!owned && mine === canonical(source, modName)) return { ...result, state: "current" };
    return { ...result, state: "edited", known: false };
  }
  const base = existsSync(basePath) ? readJson(basePath) : null;
  // A layout without a root title gets one when it's owned, predates receipts, or the person
  // asked for a refresh. Removing the title brings it back; a different title is kept.
  const untitled = current.title === undefined;
  if (mine === canonical(source, modName) && !(untitled && (refresh || !receipt || owned))) {
    // Matching its source is the best evidence of no edits: remember this source as its base.
    if (!dryRun && (!base || canonical(base, modName) !== mine)) saveBase(appHome, modName, layoutName, source);
    return { ...result, state: "current" };
  }
  const retitled = mine === canonical(source, modName);
  const untouched = retitled || (Boolean(base) && mine === canonical(base, modName));
  if (!untouched && !refresh) return { ...result, state: "edited", known: Boolean(base) };

  const ownNode = nodes(current, isOwnBlock(modName))[0].content.props.node;
  const next = {
    ...structuredClone(source),
    id: current.id ?? source.id,
    cloned_from: { name: sourceName, version: herdrVersion ?? current.cloned_from.version ?? null },
    title: current.title ?? layoutTitle(layoutName),
  };
  patchLayout(next, modName, node ?? ownNode);
  const backup = untouched ? null : `${file}.old-${now}`;
  const state = retitled ? "retitled" : untouched ? "updated" : "refreshed";
  if (dryRun) return { ...result, state, backup: null, dryRun: true };
  const previous = readFileSync(file, "utf8");
  if (backup) writeFileSync(backup, previous, { flag: "wx" });
  writeAtomic(file, layoutText(next));
  // The receipt checked above, so recording the rebuild doesn't re-read (and, for a v0.6.0
  // receipt, re-migrate) one that can no longer prove the file just rewritten.
  return { ...result, state, backup, previous, sourceLayout: source, before, after: receipt && proof(file), receipt, receiptProof: receipt && receiptProof };
}

export function restoreLayout(appHome, layoutName, previous) {
  writeAtomic(join(appHome, "layouts", `${layoutName}.json`), previous);
}

// Whether `text` mentions layout `name` itself: a name followed by a letter, digit or dash is
// another layout (super-agent-main-2 is not super-agent-main).
export function namesLayout(text, name) {
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
    if (!/[\w-]/.test(text[at + name.length] ?? "")) return true;
  }
  return false;
}

// herdr-app's version, or null when it can't be asked.
export function herdrVersion(herdrApp) {
  try {
    return herdrApp(["--version"]).match(/(\d+\.\d+\.\d+\S*)/)?.[1] ?? null;
  } catch {
    return null;
  }
}

// Brings every installed Super Agent layout (or just `layouts`) up to date with its source and
// reports Agents mod drift. `herdrApp(args)` runs herdr-app and returns its stdout. A rebuilt layout
// that Herdr reports an error for is put back as it was.
export function followHerdr({ appHome, modName, herdrApp, layouts = null, node = null, refresh = false, dryRun = false, settle = 1000 }) {
  const version = herdrVersion(herdrApp);
  const results = (layouts ?? installedLayouts(appHome, modName)).map((layoutName) => {
    try {
      return followLayout({ appHome, modName, layoutName, node, herdrVersion: version, refresh, dryRun });
    } catch (error) {
      return { layout: layoutName, state: "failed", error: error.message };
    }
  });
  const rebuilt = results.filter((result) => result.previous);
  if (rebuilt.length) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, settle);
    let errors = null;
    let unchecked = null;
    try {
      errors = JSON.parse(herdrApp(["status"])).errors ?? [];
    } catch (error) {
      unchecked = error.message;
    }
    for (const result of rebuilt) {
      const mine = errors?.filter((error) => namesLayout(JSON.stringify(error), result.layout)) ?? [];
      if (unchecked || mine.length) {
        restoreLayout(appHome, result.layout, result.previous);
        if (result.backup) rmSync(result.backup, { force: true });
        Object.assign(result, { state: "failed", backup: null, error: unchecked ? `could not check it with herdr-app status, so it was put back: ${unchecked}` : JSON.stringify(mine) });
      } else {
        saveBase(appHome, modName, result.layout, result.sourceLayout);
        try {
          if (result.before) recordRebuild(installation({ appHome, modName }), result);
        } catch (error) {
          Object.assign(result, { state: "failed", error: `it was rebuilt but its proof could not be recorded: ${error.message}` });
        }
      }
    }
  }
  for (const result of results) {
    delete result.before;
    delete result.after;
    delete result.previous;
    delete result.sourceLayout;
    delete result.receipt;
    delete result.receiptProof;
  }
  return { herdr: version, layouts: results, agents: agentsDrift({ appHome, herdrVersion: version }) };
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// -1, 0 or 1 for dotted versions such as 0.1.16; null when either can't be read.
export function compareVersions(a, b) {
  const parse = (v) => (/^\d+(\.\d+)*/.exec(v ?? "")?.[0].split(".").map(Number)) ?? null;
  const [x, y] = [parse(a), parse(b)];
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  }
  return 0;
}

// Whether Herdr ships the same Agents mod that agent-list.js was last merged with:
// "herdr-older" when this Herdr predates the followed version, otherwise "behind" whenever
// Herdr's file differs (including when Herdr's version can't be read).
export function agentsDrift({ appHome, herdrVersion = null }) {
  let pinned;
  try {
    pinned = upstream();
  } catch (error) {
    return { state: "unknown", follows: null, error: `cannot read upstream.json: ${error.message}` };
  }
  const follows = pinned.herdr;
  try {
    if (sha256(shippedAgentsPath(appHome)) === pinned.agents_sha256) return { state: "current", follows };
  } catch (error) {
    // Older Herdr releases have only the standalone Agents mod.
    if (compareVersions(herdrVersion, "0.1.19") === -1) return { state: "unknown", follows };
    return { state: "unknown", follows, error: error.message };
  }
  return { state: compareVersions(herdrVersion, follows) === -1 ? "herdr-older" : "behind", follows, herdr: herdrVersion };
}

// What the person should know after a follow run: an edited layout left behind, or a sidebar
// that follows an older Agents mod than the one Herdr ships.
export function followWarnings({ layouts, agents }) {
  const warnings = [];
  for (const result of layouts) {
    if (result.state === "edited") {
      warnings.push(`${result.layout} differs from Herdr's current ${result.source}${result.known ? " and has edits of its own" : ", and Super Agent cannot tell whether you edited it"}. Run \`herdr-super-agent follow-herdr --layout ${result.layout} --refresh-layout\` to rebuild it from ${result.source}; the old file is kept beside it.`);
    }
    if (result.state === "no-source" && result.reason !== "unrecorded") {
      warnings.push(result.reason === "missing"
        ? `${result.layout} no longer follows Herdr: its source layout ${result.source} is gone.`
        : `${result.layout} no longer follows Herdr: its source layout ${result.source} no longer has exactly one Agents panel to replace.`);
    }
    if (result.state === "updated") warnings.push(`${result.layout} was rebuilt from Herdr's current ${result.source}.`);
    if (result.state === "retitled") warnings.push(`${result.layout} now shows as “${layoutTitle(result.layout)}”.`);
    if (result.state === "refreshed") warnings.push(`${result.layout} was rebuilt from Herdr's current ${result.source}; your previous version is ${result.backup}.`);
    if (result.state === "failed") warnings.push(`${result.layout} could not follow ${result.source ?? "its source"}: ${result.error}`);
  }
  if (agents.state === "unknown" && agents.error) {
    warnings.push(`Super Agent could not check Herdr's Agents sidebar: ${agents.error}`);
  }
  if (agents.state === "herdr-older") {
    warnings.push(`Super Agent's sidebar is built for Herdr ${agents.follows} or newer, and this is Herdr ${agents.herdr}. Update Herdr.`);
  }
  if (agents.state === "behind") {
    warnings.push(`Herdr's Agents sidebar has changed since ${agents.follows}, the version Super Agent's sidebar follows; Super Agent's sidebar lacks those changes until Super Agent is updated.`);
  }
  return warnings;
}
