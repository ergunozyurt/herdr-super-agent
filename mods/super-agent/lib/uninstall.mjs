import { closeSync, copyFileSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { DatabaseSync } from "node:sqlite";
import { CoreClient } from "./core.mjs";
import { inspectLayout } from "./follow.mjs";
import { withSetupLock } from "./update.mjs";
import { digest, identity, launcher, matches, proof, readReceipt, releaseFiles, stat } from "./installation.mjs";

// Even SQLite read-only connections can create -shm files or change WAL locks.
// Inspect an isolated copy, verifying the input set did not change underneath it.
function inspectInbox(p, snapshot, purge) {
  const dir = mkdtempSync(join(tmpdir(), "super-agent-inspect-"));
  const file = join(dir, "inbox.sqlite");
  let db;
  try {
    for (const suffix of ["", "-wal"]) {
      if (snapshot[p.db + suffix]) copyFileSync(p.db + suffix, file + suffix);
    }
    for (const [path, expected] of Object.entries(snapshot)) {
      if (expected ? !matches(proof(path), expected) : identity(path)) throw new Error(`Inbox changed: ${path}. Retry when idle.`);
    }
    db = new DatabaseSync(file);
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
    const bindings = db.prepare(`SELECT b.terminal, b.pid, b.app FROM agent_sessions s
      LEFT JOIN session_bindings b USING(agent_kind,session_id) WHERE s.enabled=1`).all();
    const pending = db.prepare("SELECT count(*) AS n FROM messages WHERE delivery_status='pending'").get().n;
    const enabling = db.prepare("SELECT terminal, app, pid FROM pending_enablements").all();
    const inbox = { bindings, pending, enabling };
    if (purge) {
      const schema = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(row => row.name);
      if (schema.join() !== "agent_sessions,changes,drafts,message_choices,messages,metadata,pending_enablements,requests,session_bindings,sqlite_sequence" ||
        db.prepare("PRAGMA journal_mode").get().journal_mode !== "wal" || db.prepare("PRAGMA quick_check").get().quick_check !== "ok") {
        throw new Error("Cannot verify inbox schema or integrity; keep the data.");
      }
      inbox.revision = db.prepare("SELECT coalesce(max(revision),0) AS n FROM changes").get().n;
      inbox.images = attachmentProof(p, db);
    }
    return inbox;
  } finally {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// A filename alone is never proof. A saved marker must belong to this request
// in the inbox, and sent paths must match the destination derived here.
function attachmentProof(p, db) {
  const root = join(p.data, "attachments");
  const images = {};
  if (!identity(root, true)) return images;
  const request = db.prepare("SELECT id FROM requests WHERE id=?");
  const draft = db.prepare("SELECT body FROM drafts WHERE request_id=?");
  const sent = db.prepare("SELECT 1 FROM messages WHERE request_id=? AND author='human' AND instr(body,?)>0");
  for (const id of readdirSync(root).sort()) {
    const folder = join(root, id);
    if (!/^req_[a-f0-9-]{36}$/.test(id) || !request.get(id) || !identity(folder, true)) throw new Error(`Unknown attachment target: ${folder}`);
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      const number = /^([1-9]\d*)\.png$/.exec(name)?.[1];
      const current = proof(path);
      if (!number || !current || (!draft.get(id)?.body.includes(`[image ${number}]`) && !sent.get(id, `[image ${number}: ${path}]`)) ||
          readFileSync(path).subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error(`Unverified attachment: ${path}`);
      images[path] = current;
    }
  }
  return images;
}

function validateData(p, data, inbox) {
  const wal = `${p.db}-wal`;
  const shm = `${p.db}-shm`;
  const revision = `${p.db}.revision`;
  if (data[revision] && data[revision].sha256 !== digest(`${inbox.revision}\n`)) throw new Error(`Unverified revision: ${revision}`);
  if (data[wal]) {
    const bytes = readFileSync(wal);
    const page = bytes.length >= 32 && bytes.readUInt32BE(8);
    if (bytes.length && (!page || ![0x377f0682, 0x377f0683].includes(bytes.readUInt32BE(0)) ||
      bytes.readUInt32BE(4) !== 3007000 || (bytes.length - 32) % (page + 24))) throw new Error(`Unverified WAL: ${wal}`);
  }
  if (data[shm]) {
    const bytes = readFileSync(shm);
    if (!data[wal] || bytes.length < 32768 || bytes.length % 32768 || bytes.readUInt32LE(0) !== 3007000 ||
        !bytes.subarray(0, 48).equals(bytes.subarray(48, 96))) throw new Error(`Unverified SQLite shared memory: ${shm}`);
  }
  for (const name of readdirSync(p.data)) {
    if (name.startsWith("inbox.sqlite") && !data[join(p.data, name)]) throw new Error(`Unknown inbox target: ${name}`);
  }
}

function bindingState(binding) {
  const { terminal, app, pid } = binding;
  if (!terminal || !app || !Number.isInteger(pid)) return "unknown";
  try {
    const info = new CoreClient().get(terminal);
    if (info.address !== terminal) return "unknown";
    if (info.state === "finished") return "finished";
    if (info.state !== "live" || !info.status?.app || !Number.isInteger(info.foreground?.pid)) return "unknown";
    return info.status.app === app && info.foreground.pid === pid ? "live" : "replaced";
  } catch { return "unknown"; }
}

function references(value, mod) {
  if (typeof value === "string") return value === mod || value.startsWith(`${mod}.`) || value.includes(`mods/${mod}/`);
  return value && typeof value === "object" && Object.values(value).some(child => references(child, mod));
}

function readLayouts(p) {
  const layouts = {};
  for (const entry of readdirSync(p.layouts).sort()) {
    if (!entry.endsWith(".json")) continue;
    const name = entry.slice(0, -5);
    const path = p.layout(name);
    const current = proof(path);
    const layout = JSON.parse(readFileSync(path));
    if (!layout || typeof layout !== "object" || Array.isArray(layout)) throw new Error(`Invalid layout: ${path}`);
    let panel;
    try { panel = inspectLayout(layout, p.modName); } catch { /* unrelated layouts need not show Agents */ }
    layouts[path] = { name, current, source: layout.cloned_from?.name, references: references(layout, p.modName), installed: panel?.installed };
  }
  return layouts;
}

function extras(root, known) {
  const paths = [];
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) paths.push(...extras(path, known));
    else if (!known.has(path)) paths.push(path);
  }
  return paths;
}

export function inspectInstallation(p, herdrApp, purge = false) {
  const receipt = readReceipt(p);
  if (!receipt) return { p, legacy: true };
  const status = JSON.parse(herdrApp(["status"]));
  if (!Array.isArray(status.errors) || status.errors.length) throw new Error("Check herdr-app status and resolve its errors first.");
  const active = p.layout(status.layout);
  const layouts = readLayouts(p);
  if (!layouts[active]) throw new Error("Cannot verify the shown layout. Check herdr-app status.");
  const release = releaseFiles(p.modName);
  const expected = Object.fromEntries(Object.entries(release).map(([name, sha]) => [join(p.mod, name), sha]));
  const other = extras(p.mod, new Set(Object.keys(expected)));
  expected[p.link] = digest(launcher(p, receipt.node));
  for (const path of p.skills) expected[path] = release["skill/SKILL.md"];
  const files = {};
  for (const path of [...Object.keys(expected), ...receipt.layouts.map(({ name }) => p.base(name)), p.receipt]) files[path] = proof(path);
  const data = {};
  for (const suffix of ["", "-wal", "-shm", "-journal", ".revision"]) data[p.db + suffix] = proof(p.db + suffix);
  if (data[`${p.db}-journal`] || !data[p.db]) throw new Error(`Cannot verify inbox. Restore ${p.db} or recover manually.`);
  const inbox = inspectInbox(p, data, purge);
  if (purge) {
    validateData(p, data, inbox);
    Object.assign(data, inbox.images);
  }
  for (const name of readdirSync(p.data).sort()) {
    const path = join(p.data, name);
    if (name.startsWith(".uninstall-")) throw new Error(`Recover interrupted uninstall from ${path}/restore.json first.`);
    if (![p.receipt, p.bases, join(p.data, "attachments")].includes(path) && !data[path]) other.push(path);
  }
  const bindings = [...inbox.bindings, ...inbox.enabling].map((b, i) => ({
    terminal: b.terminal, state: bindingState(b), pending: i >= inbox.bindings.length,
  }));
  const directories = {};
  for (const [path, entry] of Object.entries(files)) {
    if (!entry || !matches(entry, receipt.files[path])) continue;
    for (let dir = dirname(path); dir === p.mod || dir.startsWith(`${p.mod}/`); dir = dirname(dir)) directories[dir] = identity(dir, true);
    if (p.skills.includes(path) && receipt.skillDirs[dirname(path)] === identity(dirname(path), true)) directories[dirname(path)] = receipt.skillDirs[dirname(path)];
  }
  const children = Object.fromEntries(Object.keys(directories).map(dir => [dir, readdirSync(dir).sort().map(name => join(dir, name))]));
  return { p, active, receipt, layouts, expected, other, files, data, inbox, bindings, directories, children };
}

// Pure: a plan can describe blocked work, but cannot execute it. The caller
// compares the entire observation (including identities) again after consent.
export function planUninstall(snapshot, purge = false) {
  const { p, active, receipt, layouts, files, data, expected, other, inbox, bindings } = snapshot;
  const plan = { restore: [], remove: [], keep: [], block: [], warnings: [], purge: [] };
  const keep = (path, reason) => plan.keep.push({ path, reason });
  const remove = (path, reason) => plan.remove.push({ path, reason });
  if (!receipt) {
    for (const path of [p.mod, p.layouts, p.link, ...p.skills, p.data]) keep(path, "candidate only; ownership unknown");
    plan.block.push(`Missing ${p.receipt}. For v0.5.0 or a lost receipt, review layout references, switch back manually and back up before removing verified files.`);
    return plan;
  }
  if (inbox.pending) plan.block.push("Pending delivery. Let it finish and check the origin before retrying.");
  for (const { terminal, state, pending } of bindings) {
    const message = `${pending ? "Pending activation" : "Enabled session"} (${terminal ?? "no binding"}: ${state}).`;
    plan.warnings.push(message);
    if (state === "live" || state === "unknown") plan.block.push(`${message} Check Core, resume if necessary and use Agents → Disable Super Agent first.`);
  }
  for (const [path, layout] of Object.entries(layouts)) {
    const pair = receipt.layouts.find(pair => pair.name === layout.name);
    if (!pair || !matches(layout.current, receipt.files[path]) || !layout.installed || pair.source !== layout.source) {
      if (pair || layout.references) keep(path, "edited or unowned layout");
      if (layout.references) plan.block.push(`Remove the reference to ${p.modName} in ${path} manually first.`);
      continue;
    }
    const source = p.layout(pair.source);
    if (layouts[source]?.installed !== false || layouts[source].references) {
      plan.block.push(`Restore or repair the source layout ${source} first.`);
      continue;
    }
    if (active === path) plan.restore.push({ from: layout.name, to: pair.source, reason: "shown Super Agent layout" });
    remove(path, "verified Super Agent layout");
    const base = p.base(pair.name);
    if (matches(files[base], receipt.files[base])) remove(base, "recorded source snapshot");
    else if (files[base]) keep(base, "changed source snapshot");
  }
  for (const [path, sha] of Object.entries(expected)) {
    if (!files[path]) continue;
    if (matches(files[path], receipt.files[path]) && files[path].sha256 === sha) remove(path, "unchanged installation file");
    else keep(path, "edited, shared or not installed by setup");
  }
  for (const path of other) keep(path, "not shipped by this release");
  if (purge) {
    if (!inbox.images || receipt.database !== data[p.db].id) plan.block.push("Unverified database ownership. Keep the data and review it manually.");
    else for (const [path, current] of Object.entries(data)) {
      if (current) plan.purge.push({ path, reason: inbox.images[path] ? "referenced image" : "inbox data" });
    }
  } else {
    for (const [path, current] of Object.entries(data)) if (current) keep(path, "inbox data");
    keep(join(p.data, "attachments"), "saved images");
  }
  remove(p.receipt, "installation record");
  const removed = new Set(plan.remove.map(entry => entry.path));
  for (const dir of Object.keys(snapshot.directories).sort((a, b) => b.length - a.length)) {
    if (snapshot.children[dir].every(child => removed.has(child))) {
      removed.add(dir);
      plan.remove.push({ path: dir, reason: "empty installation directory", directory: true });
    }
  }
  return plan;
}

// Ordinary removal never touches inbox contents. Idle SQLite connections may
// checkpoint the WAL or drop sidecars as Herdr closes the Agents panel.
function fence(snapshot, purge) {
  const { p, active, data, ...rest } = snapshot;
  return JSON.stringify({ ...rest, data: purge ? data : data?.[p.db]?.id });
}

function verify(snapshot, herdrApp, purge, active = snapshot.active) {
  const now = inspectInstallation(snapshot.p, herdrApp, purge);
  if (now.active !== active || fence(now, purge) !== fence(snapshot, purge)) {
    throw new Error("Installation or shown layout changed. Run uninstall --dry-run again.");
  }
}

// Hold SQLite's exclusive database-file lock (not just a WAL writer slot)
// through staging. Closing ANY descriptor of the database inode on Unix can
// release process locks, so keep the verification descriptor open as well.
function withExclusiveInbox(snapshot, action) {
  const { p, data } = snapshot;
  if (!matches(proof(p.db), data[p.db])) throw new Error("Database changed before purge.");
  const fd = openSync(p.db, "r");
  let db;
  try {
    db = new DatabaseSync(p.db);
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE");
    if (db.prepare("PRAGMA locking_mode").get().locking_mode !== "exclusive" || identity(p.db) !== data[p.db].id ||
        digest(readFileSync(fd)) !== data[p.db].sha256) throw new Error("Could not lock the verified inbox.");
    // Opening WAL mode on a cleanly closed database creates a temporary, empty WAL.
    const wal = `${p.db}-wal`;
    const temporary = !data[wal] && proof(wal);
    if (temporary && temporary.sha256 !== digest("")) throw new Error("New WAL; retry purge when idle.");
    action(temporary ? { [wal]: temporary } : {});
  } finally {
    db?.close();
    closeSync(fd);
  }
}

function stage(snapshot, plan, output, transient = {}) {
  const { p, files, layouts, directories } = snapshot;
  const last = [p.cli, p.link, p.receipt];
  const moves = plan.remove.filter(entry => !entry.directory).map(entry => entry.path)
    .sort((a, b) => last.indexOf(a) - last.indexOf(b));
  moves.push(...Object.keys(transient), ...plan.purge.map(entry => entry.path).filter(path => path !== p.db));
  if (plan.purge.length) moves.push(p.db);
  const stage = mkdtempSync(join(p.data, ".uninstall-"));
  const journal = join(stage, "restore.json");
  const moved = [];
  let committed = false;
  try {
    writeFileSync(journal, JSON.stringify(moves, null, 2), { flag: "wx", mode: 0o600 });
    output.write(`If interrupted, restore numbered files from ${stage} to the corresponding paths in restore.json (from 0). Do not overwrite newer files.\n`);
    for (const [index, path] of moves.entries()) {
      const expected = files[path] ?? layouts[path]?.current ?? snapshot.data[path] ?? transient[path];
      const parent = identity(dirname(path), true);
      if (path === p.db ? identity(path) !== expected.id : !matches(proof(path), expected)) throw new Error(`Changed before removal: ${path}`);
      const to = join(stage, String(index));
      renameSync(path, to);
      moved.push({ path, to, parent });
      if (path !== p.db && proof(to)?.sha256 !== expected.sha256) throw new Error(`Changed during move: ${path}`);
    }
    committed = true;
    for (const { to } of moved) unlinkSync(to);
    for (const { path, directory } of plan.remove) {
      if (!directory || identity(path, true) !== directories[path]) continue;
      if (!readdirSync(path).length) rmdirSync(path);
    }
    unlinkSync(journal);
    rmdirSync(stage);
  } catch (error) {
    if (!committed) {
      const failed = [];
      for (const { path, to, parent } of moved.reverse()) {
        try {
          if (identity(dirname(path), true) !== parent || identity(path)) throw new Error("destination exists");
          renameSync(to, path);
        } catch { failed.push(path); }
      }
      if (!failed.length) {
        if (stat(journal)) unlinkSync(journal);
        rmdirSync(stage);
        throw new Error(`${error.message} Staged files restored; verify the shown layout.`);
      }
    }
    throw new Error(`${error.message} Partial cleanup. Inspect ${stage} and restore remaining files using restore.json.`);
  }
}

export function applyUninstall(snapshot, herdrApp, purge, output) {
  const plan = planUninstall(snapshot, purge);
  if (plan.block.length) throw new Error("Uninstall blocked.");
  verify(snapshot, herdrApp, purge);
  const restore = plan.restore[0];
  if (restore) {
    herdrApp(["do", "layout.switch", "--name", restore.to]);
    verify(snapshot, herdrApp, purge, snapshot.p.layout(restore.to));
  }
  if (purge) withExclusiveInbox(snapshot, transient => stage(snapshot, plan, output, transient));
  else stage(snapshot, plan, output);
}

function printPlan(plan, p, output, dryRun) {
  if (!output.isTTY) return output.write(`${JSON.stringify(plan, null, 2)}\n`);
  if (dryRun) output.write("Preview only. Nothing will be removed. Redirect --dry-run to a file for the complete JSON list.\n");
  for (const { from, to } of plan.restore) output.write(`Restore ${JSON.stringify(to)} from ${JSON.stringify(from)}\n`);
  const stock = plan.remove.filter(entry => entry.path.startsWith(`${p.mod}/`) && !entry.directory);
  output.write(`Remove ${stock.length} verified release files in ${JSON.stringify(p.mod)} and empty installation directories.\n`);
  for (const action of ["remove", "keep", "purge"]) {
    for (const entry of plan[action]) {
      if (!stock.includes(entry) && !entry.directory) output.write(`${action}: ${JSON.stringify(entry.path)} — ${entry.reason}\n`);
    }
  }
  for (const warning of [...plan.warnings, ...plan.block]) output.write(`${JSON.stringify(warning)}\n`);
}

export async function uninstall({ p, herdrApp, dryRun, purge, input = process.stdin, output = process.stdout }) {
  if (process.env.SUPER_AGENT_DB && process.env.SUPER_AGENT_DB !== p.db) throw new Error("Unset external SUPER_AGENT_DB and verify the installed inbox first.");
  const snapshot = inspectInstallation(p, herdrApp, purge);
  const plan = planUninstall(snapshot, purge);
  printPlan(plan, p, output, dryRun);
  if (plan.block.length) {
    if (output.isTTY) output.write("Uninstall blocked. No files removed.\n");
    return false; // The plan already contains the reasons. Do not append a second JSON document.
  }
  if (dryRun) return;
  if (purge && (!input.isTTY || !output.isTTY)) throw new Error("Purge needs a TTY and explicit confirmation.");
  const prompt = createInterface({ input, output });
  try {
    if (await prompt.question("Type UNINSTALL to continue: ") !== "UNINSTALL") return output.write("Cancelled.\n");
    if (purge && await prompt.question("Permanently delete the listed inbox data? Type PURGE: ") !== "PURGE") return output.write("Cancelled.\n");
  } finally { prompt.close(); }
  await withSetupLock(p.appHome, () => applyUninstall(snapshot, herdrApp, purge, output));
  output.write(purge ? "Uninstalled. Listed inbox data purged.\n" : "Uninstalled. Inbox data kept.\n");
}
