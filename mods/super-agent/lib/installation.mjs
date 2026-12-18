// All destinations are derived here, never taken from a receipt or a directory walk.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const lib = dirname(fileURLToPath(import.meta.url));
export const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const hash = /^[a-f0-9]{64}$/;
export const stat = path => lstatSync(path, { throwIfNoEntry: false, bigint: true });
export function component(name) {
  if (typeof name !== "string" || !name || name === "." || name === ".." || /[\x00-\x1f\/\\]/.test(name)) {
    throw new Error(`Unsafe name: ${JSON.stringify(name)}`);
  }
  return name;
}

function check(path, directory) {
  const s = stat(path);
  if (s && (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1n)) throw new Error(`Unsafe file or link: ${path}`);
  return s;
}

// lstat each component, including missing destinations' existing parents, so
// no link anywhere on the path is followed. The proof is the inode and birth
// time alone: the device number can change on restart and macOS replaces "/" on
// each update, so neither can be part of it (ADR-0021).
export function identity(path, directory = false) {
  for (let dir = dirname(path), last = path; dir !== last; last = dir, dir = dirname(dir)) check(dir, true);
  const s = check(path, directory);
  return s ? digest(`${s.ino}:${s.birthtimeNs}`) : null;
}

export function proof(path) {
  const id = identity(path);
  return id && { id, sha256: digest(readFileSync(path)) };
}
export const matches = (a, b) => Boolean(a && b && a.id === b.id && a.sha256 === b.sha256);

export function atomic(path, contents, mode = 0o600) {
  identity(path);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${randomUUID()}`;
  writeFileSync(temporary, contents, { flag: "wx", mode });
  try { renameSync(temporary, path); } catch (error) { unlinkSync(temporary); throw error; }
}

export function installation({ appHome, modName, home = homedir() }) {
  component(modName);
  if (!isAbsolute(appHome) || !isAbsolute(home) || [home, appHome].some(p => p.split("/").includes(".."))) {
    throw new Error("Use absolute HOME and HERDR_APP_HOME paths without '..'.");
  }
  appHome = resolve(appHome);
  home = resolve(home);
  const mod = join(appHome, "mods", modName);
  const data = join(appHome, "data", modName);
  const layouts = join(appHome, "layouts");
  const bases = join(data, "layout-bases");
  return {
    appHome, modName, home, mod, data, layouts, bases,
    layout: name => join(layouts, `${component(name)}.json`),
    base: name => join(bases, `${component(name)}.json`),
    db: join(data, "inbox.sqlite"), receipt: join(data, "installation.json"),
    link: join(home, ".local/bin/herdr-super-agent"), cli: join(mod, "bin/super-agent.mjs"),
    skills: [".pi/agent", ".claude", ".codex"].map(root => join(home, root, "skills/super-agent/SKILL.md")),
  };
}

export function launcher(paths, node = process.execPath) {
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh\nHERDR_APP_HOME=${quote(paths.appHome)} exec ${quote(node)} --no-warnings=ExperimentalWarning ${quote(paths.cli)} "$@"\n`;
}

export function releaseFiles(modName, legacy = false) {
  const file = legacy ? "lib/v0.5.0.json" : "lib/inventory.json";
  const bytes = readFileSync(join(dirname(lib), file));
  const { files, manifest } = JSON.parse(bytes);
  for (const [relative, sha] of Object.entries(files)) {
    relative.split("/").forEach(component);
    if (!hash.test(sha)) throw new Error(`Bad inventory entry: ${relative}`);
  }
  if (!legacy) files[file] = digest(bytes);
  if (component(modName) !== "super-agent") {
    // Both pinned manifests contain only shipped actions. Match setup's
    // catalog rewriting, including the feedback action added after v0.5.0.
    for (const item of manifest.palette) item.command = item.command.replace(/^super-agent\./, () => `${modName}.`);
    files["mod.json"] = digest(`${JSON.stringify(manifest, null, 2)}\n`);
  }
  return files;
}

function roots(p) {
  return Object.fromEntries([p.home, p.mod, p.layouts, p.data].map(path => [path, identity(path, true)]));
}

export function newReceipt(p) {
  return { version: 2, roots: roots(p), files: {}, layouts: [], skillDirs: {}, database: null, node: process.execPath };
}

function validate(p, r) {
  const invalid = () => { throw new Error(`Invalid or substituted receipt: ${p.receipt}`); };
  if (r.version !== 2 || JSON.stringify(r.roots) !== JSON.stringify(roots(p)) || !isAbsolute(r.node)
    || !Array.isArray(r.layouts) || !r.files || !r.skillDirs || Array.isArray(r.files) || Array.isArray(r.skillDirs)
    || (r.database !== null && !hash.test(r.database))) invalid();
  const legal = new Set([p.link, ...p.skills, ...Object.keys(releaseFiles(p.modName)).map(key => join(p.mod, key))]);
  const seen = new Set();
  for (const { name, source } of r.layouts) {
    const prefix = `super-agent-${component(source)}`;
    if (seen.has(name) || !(name === prefix || (name.startsWith(`${prefix}-`) && /^(?:[2-9]|[1-9]\d+)$/.test(name.slice(prefix.length + 1))))) invalid();
    seen.add(name);
    if (!r.files[p.layout(name)] || !r.files[p.base(name)]) invalid();
    legal.add(p.layout(name));
    legal.add(p.base(name));
  }
  for (const [path, entry] of Object.entries(r.files)) {
    if (!legal.has(path) || !hash.test(entry.id) || !hash.test(entry.sha256)) invalid();
  }
  for (const [path, id] of Object.entries(r.skillDirs)) {
    if (!p.skills.some(file => dirname(file) === path) || !hash.test(id)) invalid();
  }
}

// Never matches a real identity: keeps an unprovable v1 claim recorded but unverified.
const UNPROVEN = "0".repeat(64);

// v0.6.0 (version 1) hashed every ancestor up to "/" with the device number,
// so its proofs break after a restart or OS update. Each recorded root still
// anchors the chain below it, which leaves only the old device number unknown.
// Find it by checking the recorded claims against likely device numbers, then
// re-prove every claim exactly: anything that no longer matches stays claimed
// but unproven, and a path that is now unsafe (a link) still fails the read.
// Nothing is written here: the next save (setup, update or an accepted rebuild)
// records version 2.
function migrate(p, r) {
  const invalid = () => { throw new Error(`Invalid or substituted receipt: ${p.receipt}`); };
  const anchors = [p.home, p.mod, p.layouts, p.data];
  if (JSON.stringify(Object.keys(r.roots ?? {})) !== JSON.stringify(anchors) || !r.files || Array.isArray(r.files)
    || !r.skillDirs || Array.isArray(r.skillDirs)) invalid();
  const steps = new Map();
  const below = path => {
    if (!steps.has(path)) {
      const anchor = anchors.filter(root => path.startsWith(`${root}/`)).sort((a, b) => b.length - a.length)[0];
      let at = anchor;
      const parts = anchor && hash.test(r.roots[anchor]) ? path.slice(anchor.length + 1).split("/").map(part => stat(at = join(at, part))) : [null];
      steps.set(path, parts.includes(undefined) || parts.includes(null) ? null : { anchor, parts });
    }
    return steps.get(path);
  };
  const chain = (path, dev) => {
    const found = below(path);
    return found && found.parts.reduce((id, s) => digest(`${id}:${dev}:${s.ino}:${s.birthtimeNs}`), r.roots[found.anchor]);
  };
  const claims = [p.cli, ...Object.keys(r.files)].filter((path, i, all) => r.files[path] && all.indexOf(path) === i);
  const current = stat(p.data)?.dev;
  // Likely devices first, tried against every claim; the wide Linux ranges only against a few.
  const near = function* () {
    if (current !== undefined) yield current;
    // macOS numbers APFS volumes from 0x1000000.
    for (let dev = 0x1000000n; dev < 0x1001000n; dev++) yield dev;
  };
  const linux = function* () {
    // glibc's makedev: every major below 512 with a minor below 256, then minors up to
    // 0xffff for anonymous devices (major 0, e.g. btrfs) and this volume's own major.
    for (let dev = 0n; dev < 0x20000n; dev++) yield dev;
    const major = current === undefined ? 0n : ((current >> 8n) & 0xfffn) | ((current >> 32n) & ~0xfffn);
    for (const m of new Set([0n, major])) {
      for (let minor = 0x100n; minor <= 0xffffn; minor++) yield ((minor & ~0xffn) << 12n) | ((m & 0xfffn) << 8n) | (minor & 0xffn);
    }
  };
  const find = (devices, probes) => {
    for (const candidate of devices) for (const path of probes) if (chain(path, candidate) === r.files[path].id) return candidate;
    return null;
  };
  // Release files change least (follow rewrites layouts and bases), so sample those first.
  const sample = [...claims.filter(path => path.startsWith(`${p.mod}/`)), ...claims].filter((path, i, all) => all.indexOf(path) === i).slice(0, 8);
  const dev = find(near(), claims) ?? find(linux(), sample);
  if (dev === null) throw new Error(`Invalid or substituted receipt (no recorded file could be re-proven): ${p.receipt}`);
  const prove = (path, old, directory = false) => (chain(path, dev) === old && identity(path, directory)) || UNPROVEN;
  return {
    ...r,
    version: 2,
    roots: roots(p),
    files: Object.fromEntries(Object.entries(r.files).map(([path, entry]) => [path, { ...entry, id: prove(path, entry.id) }])),
    skillDirs: Object.fromEntries(Object.entries(r.skillDirs).map(([path, id]) => [path, prove(path, id, true)])),
    database: r.database === null ? null : prove(p.db, r.database),
  };
}

export function readReceipt(p) {
  if (!identity(p.receipt)) return null;
  let { receipt, checksum } = JSON.parse(readFileSync(p.receipt, "utf8"));
  if (!receipt || digest(JSON.stringify(receipt)) !== checksum) throw new Error(`Damaged receipt: ${p.receipt}`);
  if (receipt.version === 1) receipt = migrate(p, receipt);
  validate(p, receipt);
  return receipt;
}

export function saveReceipt(p, receipt) {
  validate(p, receipt);
  atomic(p.receipt, `${JSON.stringify({ receipt, checksum: digest(JSON.stringify(receipt)) }, null, 2)}\n`);
}

// Never promote a reused layout, edited clone, or different source to owned.
export function recordRebuild(p, result) {
  // Use the receipt checked before the rebuild while it's still the one on disk; once
  // anything (such as recording another layout in the same run) has saved it, read it again.
  const unchanged = result.receipt && matches(proof(p.receipt), result.receiptProof);
  const receipt = unchanged ? structuredClone(result.receipt) : readReceipt(p);
  if (!receipt?.layouts.some(({ name, source }) => name === result.layout && source === result.source)) return;
  const file = p.layout(result.layout);
  if (!["updated", "retitled"].includes(result.state) || !matches(receipt.files[file], result.before)) return;
  const current = proof(file);
  if (!matches(current, result.after)) throw new Error(`Layout changed during rebuild: ${file}`);
  receipt.files[file] = current;
  receipt.files[p.base(result.layout)] = proof(p.base(result.layout));
  saveReceipt(p, receipt);
}
