import { copyFileSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectLayout, installPalette } from "./follow.mjs";
import { identity, launcher, matches, newReceipt, proof, readReceipt, releaseFiles, saveReceipt, stat } from "./installation.mjs";

export async function withSetupLock(appHome, action, undo = []) {
  identity(appHome, true);
  const lock = join(appHome, ".super-agent-setup");
  try { mkdirSync(lock, { mode: 0o700 }); } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error(`Setup in progress or interrupted. Inspect ${lock} before retrying.`);
  }
  let keep = false;
  const operation = { lock, undo };
  try {
    await action(operation);
  } catch (error) {
    for (const restore of undo.reverse()) {
      try { restore(); } catch (failure) {
        keep = true;
        console.error(`Rollback incomplete: ${failure.message}. Inspect ${lock}`);
      }
    }
    throw error;
  } finally {
    operation.db?.close();
    if (!keep) {
      try { rmSync(lock, { recursive: true }); }
      catch (error) { console.error(`Check setup leftovers at ${lock}: ${error.message}`); }
    }
  }
}

function shown(p, layout) {
  const file = p.layout(layout);
  if (identity(file)) {
    const view = inspectLayout(JSON.parse(readFileSync(file)), p.modName);
    if (view.installed) return view.agentBlock.content.props;
  }
  throw new Error(`Show the Super Agent layout for ${p.modName} before updating.`);
}

function planUpdate(p, source, status) {
  const root = identity(p.mod, true);
  if (!root || root === identity(source, true) || source.startsWith(`${p.mod}/`) || p.mod.startsWith(`${source}/`)) {
    throw new Error(`Use a separate checkout and an existing installed folder: ${p.mod}`);
  }
  if (process.env.SUPER_AGENT_DB && process.env.SUPER_AGENT_DB !== p.db) throw new Error("Unset SUPER_AGENT_DB before updating.");
  const receipt = proof(p.receipt);
  const old = readReceipt(p);
  const db = identity(p.db);
  if (!db || (old?.database && old.database !== db)) throw new Error(`Missing or replaced inbox: ${p.db}`);
  for (const suffix of ["-wal", "-shm", "-journal", ".revision"]) identity(p.db + suffix);

  const shipped = releaseFiles("super-agent");
  const next = releaseFiles(p.modName);
  const legacy = old ? null : releaseFiles(p.modName, true);
  const changes = [];
  const files = new Map();
  for (const [key, sha] of Object.entries(shipped)) {
    const from = join(source, key);
    if (proof(from)?.sha256 !== sha) throw new Error(`Missing or modified checkout file: ${from}`);
    const path = join(p.mod, key);
    const before = proof(path);
    const owned = old?.files[path];
    const expected = legacy ? legacy[key] : owned?.sha256;
    if (before?.sha256 !== expected || (owned && !matches(before, owned))) {
      throw new Error(`Edited, missing or unverified installed file: ${path}`);
    }
    files.set(path, before);
    if (before?.sha256 !== next[key]) changes.push({ key: `mod/${key}`, path, from, before, sha: next[key] });
  }
  if (old && ![p.cli, join(p.mod, "setup.mjs"), join(p.mod, "lib/inventory.json")].every(path => old.files[path])) {
    throw new Error("Incomplete Super Agent installation receipt.");
  }
  for (const [i, path] of p.skills.entries()) {
    const owned = old?.files[path];
    if (old && !owned) continue; // Not opted in, or a shared skill.
    const before = proof(path);
    if (legacy) {
      if (before && before.sha256 !== legacy["skill/SKILL.md"]) throw new Error(`Edited or shared skill: ${path}`);
    } else {
      if (!matches(before, owned)) throw new Error(`Edited or missing skill: ${path}`);
      files.set(path, before);
      const sha = shipped["skill/SKILL.md"];
      if (before.sha256 !== sha) changes.push({ key: `skills/${i}`, path, from: join(source, "skill/SKILL.md"), before, sha });
    }
  }
  const layout = status().layout;
  const props = shown(p, layout);
  // The pin is data for an exact comparison, never a program to run.
  const node = old?.node ?? props.node;
  const link = proof(p.link);
  if (!link || !isAbsolute(node) || readFileSync(p.link, "utf8") !== launcher(p, node) ||
      (old?.files[p.link] && !matches(link, old.files[p.link]))) {
    throw new Error(`Conflicting launcher: ${p.link}. Check its pinned Node and installed folder.`);
  }
  // Add dependencies before switching the modules that import them.
  changes.sort((a, b) => Number(Boolean(a.before)) - Number(Boolean(b.before)));
  return { old, node, changes, layout, receipt, db, link, files };
}

function unchanged(path, expected) {
  const current = proof(path);
  if (current || expected) {
    if (!matches(current, expected)) throw new Error(`Changed during update: ${path}`);
  }
}

function stage(p, lock, changes) {
  writeFileSync(join(lock, "changes.json"), JSON.stringify(changes, null, 2));
  for (const change of changes) {
    const { key, path, from, sha } = change;
    const staged = join(lock, "new", key);
    const backup = join(lock, "old", key);
    if (stat(dirname(path))?.dev !== stat(lock).dev) throw new Error(`Expected same filesystem and existing parent: ${path}`);
    mkdirSync(dirname(staged), { recursive: true });
    mkdirSync(dirname(backup), { recursive: true });
    copyFileSync(from, staged);
    if (key === "mod/mod.json") installPalette(dirname(staged), p.modName);
    if (proof(staged).sha256 !== sha) throw new Error(`Bad staged file: ${staged}`);
    Object.assign(change, { staged, backup });
  }
}

// Leave the watched directory, unchanged files and unrelated entries in place.
// Hard-link backups preserve the original file identities for the old receipt.
function publish({ path, before, staged, backup, sha }, undo) {
  unchanged(path, before);
  if (before) {
    linkSync(path, backup);
    renameSync(staged, path);
  } else {
    linkSync(staged, path); // exclusive creation, never overwrite a new arrival
    unlinkSync(staged);
  }
  const installed = proof(path);
  undo.push(() => {
    unchanged(path, installed);
    if (before) renameSync(backup, path);
    else unlinkSync(path);
  });
  if (installed.sha256 !== sha) throw new Error(`Changed staged file: ${path}`);
  return installed;
}

export async function update(p, source, status, operation) {
  const { lock, undo } = operation;
  const plan = planUpdate(p, source, status);
  const { changes, files, layout } = plan;
  stage(p, lock, changes);
  const { DatabaseSync } = await import("node:sqlite");
  if (identity(p.db) !== plan.db) throw new Error("Inbox changed during update.");
  // Hold the writer lock through installed setup and any rollback. Never
  // change inbox data or run migrations from inside the update.
  operation.db = new DatabaseSync(p.db);
  operation.db.exec("BEGIN IMMEDIATE");
  if (operation.db.prepare("SELECT 1 FROM messages WHERE delivery_status = 'pending' LIMIT 1").get()) {
    throw new Error("Wait for pending delivery to finish before updating.");
  }
  for (const change of changes) files.set(change.path, publish(change, undo));
  for (const [path, expected] of files) unchanged(path, expected);
  const installed = await import(pathToFileURL(join(p.mod, "setup.mjs")));
  installed.verifySetup(layout, operation.db);
  shown(p, layout);
  unchanged(p.link, plan.link);
  unchanged(p.receipt, plan.receipt);
  const receipt = plan.old ?? newReceipt(p);
  receipt.node = plan.node;
  for (const [path, expected] of files) {
    unchanged(path, expected);
    receipt.files[path] = expected;
  }
  saveReceipt(p, receipt);
  undo.length = 0;
  console.log(JSON.stringify({ mod: p.modName, layout, updated: changes.length }));
}
