import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { digest, installation, matches, proof, readReceipt, releaseFiles, stat } from "../mods/super-agent/lib/installation.mjs";

// Rewrite a receipt as v0.6.0 recorded it after the device number changed and
// "/" was replaced: unknown root hashes above each anchor and another device.
function asVersion1(f, receipt, dev = stat(f.data).dev + 3n, files = receipt.files) {
  const anchors = [f.home, f.mod, f.layouts, f.data];
  const roots = Object.fromEntries(anchors.map(root => [root, digest(`old ${root}`)]));
  const old = path => {
    const anchor = anchors.filter(root => path.startsWith(`${root}/`)).sort((a, b) => b.length - a.length)[0];
    let at = anchor;
    return path.slice(anchor.length + 1).split("/").reduce((id, part) => {
      const s = stat(at = join(at, part));
      return digest(`${id}:${dev}:${s.ino}:${s.birthtimeNs}`);
    }, roots[anchor]);
  };
  const v1 = {
    ...receipt, version: 1, roots,
    files: Object.fromEntries(Object.entries(files).map(([path, entry]) => [path, { ...entry, id: old(path) }])),
    skillDirs: Object.fromEntries(Object.keys(receipt.skillDirs).map(path => [path, old(path)])),
    database: receipt.database && old(f.db),
  };
  writeFileSync(f.receipt, JSON.stringify({ receipt: v1, checksum: digest(JSON.stringify(v1)) }));
  return v1;
}

export function fixture(t, modName = "super-agent") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "installation-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const p = installation({ home: join(dir, "user"), appHome: join(dir, "custom app"), modName });
  mkdirSync(p.home);
  mkdirSync(p.layouts, { recursive: true });
  // Model a fresh checkout, not the local type files Herdr may add to it.
  const copy = () => cpSync(resolve("mods/super-agent"), p.mod, {
    recursive: true, filter: path => !/\/(gpui-kit\.d\.ts|jsconfig\.json)$/.test(path),
  });
  copy();
  const main = p.layout("main");
  const active = join(dir, "active");
  const log = join(dir, "commands");
  const source = { type: "block", content: { mod: "agents" } };
  writeFileSync(main, JSON.stringify(source));
  writeFileSync(active, "main");
  const app = join(dir, "herdr-app");
  writeFileSync(app, `#!${process.execPath}
const fs = require('node:fs');
const [op,cmd,,name,,clone] = process.argv.slice(2);
const file = name => process.env.HERDR_APP_HOME+'/layouts/'+name+'.json';
const active = process.env.ACTIVE;
fs.appendFileSync(process.env.LOG, process.argv.slice(2).join(' ')+'\\n');
if (op === '--version') console.log('0.1.21');
else if (op === 'status') {
  const layout = fs.readFileSync(active,'utf8');
  if (process.env.BAD_STATUS) process.exit(1);
  console.log(JSON.stringify({layout,errors:process.env.REJECT ? [layout] : []}));
} else if (cmd === 'layout.clone') {
  const layout = JSON.parse(fs.readFileSync(file(name)));
  if (layout.veil != null) layout.veil = Math.fround(layout.veil);
  fs.writeFileSync(file(clone),JSON.stringify({...layout,cloned_from:{name}}),{flag:'wx'});
  fs.writeFileSync(active,clone);
  console.log('{}');
} else if (cmd === 'layout.switch') {
  if (process.env.FAIL_SWITCH) process.exit(1);
  if (!process.env.NO_SWITCH) fs.writeFileSync(active,name);
  console.log('{}');
} else process.exit(1);
`, { mode: 0o755 });
  const env = { HOME: p.home, HERDR_APP_HOME: p.appHome, PATH: `${dir}:${dirname(process.execPath)}`,
    SUPER_AGENT_HERDR_APP: app, SUPER_AGENT_HC: app, ACTIVE: active, LOG: log };
  const run = (args, extra = {}, input = "") => spawnSync(process.execPath, ["--no-warnings=ExperimentalWarning", ...args], {
    encoding: "utf8", env: { ...env, ...extra }, input,
  });
  const setup = (extra = {}) => run([join(p.mod, "setup.mjs"), "--install-skill"], extra);
  return { ...p, active, log, main, source, copy, setup, run, env, dir };
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  test("renamed install: exact inventory, numbered layout, shared skill and verified rerun", t => {
    const f = fixture(t, "renamed");
    const extra = join(f.mod, "local.txt");
    writeFileSync(extra, "mine");
    writeFileSync(f.layout("super-agent-main"), "{}");
    mkdirSync(dirname(f.skills[0]), { recursive: true });
    cpSync(join(f.mod, "skill/SKILL.md"), f.skills[0]);
    assert.equal(readReceipt(f), null);
    const first = f.setup();
    assert.equal(first.status, 0, first.stderr);
    const receipt = readReceipt(f);
    assert.deepEqual(receipt.layouts, [{ name: "super-agent-main-2", source: "main" }]);
    for (const [key, sha] of Object.entries(releaseFiles(f.modName))) assert.equal(receipt.files[join(f.mod, key)]?.sha256, sha, key);
    assert.equal(receipt.files[extra], undefined);
    assert.equal(receipt.files[f.skills[0]], undefined);
    assert.ok(receipt.files[f.skills[1]] && receipt.files[f.link] && receipt.database);
    const again = f.setup();
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(readReceipt(f), receipt);
    writeFileSync(f.skills[1], "edited");
    assert.match(f.setup().stderr, /Edited or shared/);
    assert.equal(readFileSync(f.skills[1], "utf8"), "edited");
    assert.deepEqual(readReceipt(f), receipt);
  });

  test("clone serialization cannot turn a new installation into an edited layout", t => {
    const f = fixture(t);
    writeFileSync(f.main, JSON.stringify({ ...f.source, veil: 0.15 }));
    const installed = f.setup();
    assert.equal(installed.status, 0, installed.stderr);
    const follow = () => JSON.parse(f.run([f.cli, "follow-herdr", "--dry-run"]).stdout).layouts[0].state;
    assert.equal(follow(), "current");
    const file = f.layout("super-agent-main");
    const layout = JSON.parse(readFileSync(file));
    assert.equal(layout.veil, 0.15);
    writeFileSync(file, JSON.stringify({ ...layout, veil: Math.fround(0.15) }));
    assert.equal(follow(), "edited", "even a small subsequent edit must be protected");
  });

  test("setup rolls back a rejected clone and its base without claiming existing files", t => {
    const f = fixture(t);
    assert.equal(f.setup({ REJECT: "1" }).status, 1);
    assert.equal(readFileSync(f.active, "utf8"), "main");
    for (const path of [f.layout("super-agent-main"), f.base("super-agent-main"), f.receipt, f.link, ...f.skills]) assert.ok(!existsSync(path));
    assert.deepEqual(JSON.parse(readFileSync(f.main)), f.source);
  });

  test("late failure rolls back launcher, skills, clone and palette", t => {
    const f = fixture(t, "renamed");
    const file = join(f.mod, "NOTICE");
    rmSync(file);
    symlinkSync(f.main, file);
    const before = readFileSync(join(f.mod, "mod.json"));
    assert.match(f.setup().stderr, /Unsafe file or link/);
    assert.deepEqual(readFileSync(join(f.mod, "mod.json")), before);
    for (const path of [f.layout("super-agent-main"), f.base("super-agent-main"), f.receipt, f.link, ...f.skills]) assert.ok(!existsSync(path));
  });

  test("reject substituted, malformed and escaped receipts and swapped parents", t => {
    const f = fixture(t);
    const g = fixture(t);
    assert.equal(f.setup().status, 0);
    mkdirSync(g.data, { recursive: true });
    cpSync(f.receipt, g.receipt);
    assert.throws(() => readReceipt(g), /substituted/);
    const receipt = readReceipt(f);
    receipt.files[join(f.home, "outside")] = receipt.files[f.cli];
    writeFileSync(f.receipt, JSON.stringify({ receipt, checksum: digest(JSON.stringify(receipt)) }));
    assert.throws(() => readReceipt(f), /Invalid/);
    writeFileSync(f.receipt, "{}");
    assert.throws(() => readReceipt(f), /Damaged/);
    renameSync(f.data, `${f.data}.old`);
    symlinkSync(`${f.data}.old`, f.data);
    assert.throws(() => readReceipt(f), /Unsafe/);
    assert.throws(() => f.layout("../escape"), /Unsafe/);
  });

  test("a v0.6.0 receipt keeps every claim after a restart or OS update", t => {
    const f = fixture(t);
    assert.equal(f.setup().status, 0);
    const current = readReceipt(f);
    assert.equal(current.version, 2);
    assert.ok(current.database && current.layouts.length && Object.keys(current.skillDirs).length);
    const v1 = asVersion1(f, current);
    assert.deepEqual(readReceipt(f), current);
    assert.equal(JSON.parse(readFileSync(f.receipt)).receipt.version, 1, "reading never writes");

    // Same bytes in a new file is not the file setup created.
    const notice = join(f.mod, "NOTICE");
    const bytes = readFileSync(notice);
    rmSync(notice);
    writeFileSync(notice, bytes);
    const migrated = readReceipt(f);
    assert.equal(migrated.files[notice].id, "0".repeat(64));
    assert.equal(migrated.files[notice].sha256, current.files[notice].sha256);
    assert.ok(matches(migrated.files[f.cli], proof(f.cli)));

    // A copied old receipt cannot prove anything about another installation.
    const g = fixture(t);
    assert.equal(g.setup().status, 0);
    writeFileSync(g.receipt, JSON.stringify({ receipt: v1, checksum: digest(JSON.stringify(v1)) }));
    assert.throws(() => readReceipt(g), /Invalid or substituted/);

    // The next setup records version 2 with the same ownership.
    rmSync(notice);
    writeFileSync(notice, bytes, { flag: "wx" });
    asVersion1(f, current);
    const rerun = f.setup();
    assert.equal(rerun.status, 0, rerun.stderr);
    const saved = JSON.parse(readFileSync(f.receipt)).receipt;
    assert.equal(saved.version, 2);
    assert.deepEqual(saved.layouts, current.layouts);
    assert.ok(saved.database && Object.keys(saved.skillDirs).length);
  });

  test("v0.6.0 migration finds Linux device numbers and falls back to other claims", t => {
    const f = fixture(t);
    assert.equal(f.setup().status, 0);
    const current = readReceipt(f);
    const makedev = (major, minor) => ((minor & ~0xffn) << 12n) | ((major & 0xfffn) << 8n) | (minor & 0xffn);
    for (const dev of [stat(f.data).dev, 0x801n, makedev(259n, 1n), makedev(0n, 300n)]) {
      asVersion1(f, current, dev);
      assert.deepEqual(readReceipt(f), current, String(dev));
    }
    // Claims recreated since v0.6.0 don't stop the others proving on a likely device.
    asVersion1(f, current, stat(f.data).dev);
    for (const path of [f.cli, ...Object.keys(current.files).slice(0, 4)]) {
      const bytes = readFileSync(path);
      rmSync(path);
      writeFileSync(path, bytes);
    }
    const migrated = readReceipt(f);
    assert.equal(migrated.files[f.cli].id, "0".repeat(64));
    assert.ok(matches(migrated.files[join(f.mod, "NOTICE")], proof(join(f.mod, "NOTICE"))));
    // Nothing provable: rejected with a reason.
    asVersion1(f, current, 0x7777777777n);
    assert.throws(() => readReceipt(f), /Invalid or substituted receipt \(no recorded file could be re-proven\)/);
  });

  test("renaming a v0.6.0 layout before updating keeps it owned", t => {
    const f = fixture(t);
    assert.equal(f.setup().status, 0);
    const file = f.layout("super-agent-main");
    const { title, ...untitled } = JSON.parse(readFileSync(file));
    rmSync(file);
    writeFileSync(file, JSON.stringify(untitled, null, 2));
    const current = readReceipt(f);
    current.files[file] = proof(file);
    asVersion1(f, current);
    const dry = JSON.parse(f.run([f.cli, "follow-herdr", "--dry-run"]).stdout).layouts[0];
    assert.equal(dry.state, "retitled");
    assert.equal(JSON.parse(readFileSync(file)).title, undefined, "a dry run writes nothing");
    const run = f.run([f.cli, "follow-herdr"]);
    assert.equal(JSON.parse(run.stdout).layouts[0].state, "retitled", run.stdout);
    assert.ok(!run.stdout.includes("receipt\""), "the receipt is not printed");
    const saved = JSON.parse(readFileSync(f.receipt)).receipt;
    assert.equal(saved.version, 2);
    assert.ok(matches(readReceipt(f).files[file], proof(file)));
    assert.equal(JSON.parse(f.run([f.cli, "follow-herdr", "--dry-run"]).stdout).layouts[0].state, "current");
  });

  test("one run records every renamed layout", t => {
    const f = fixture(t);
    assert.equal(f.setup().status, 0);
    writeFileSync(f.layout("work"), JSON.stringify({ ...f.source, terminal_padding: [4, 4] }));
    writeFileSync(f.active, "work");
    assert.equal(f.setup().status, 0);
    const files = ["super-agent-main", "super-agent-work"].map(name => f.layout(name));
    const receipt = readReceipt(f);
    assert.equal(receipt.layouts.length, 2);
    for (const file of files) {
      const { title, ...rest } = JSON.parse(readFileSync(file));
      rmSync(file);
      writeFileSync(file, JSON.stringify(rest, null, 2));
      receipt.files[file] = proof(file);
    }
    asVersion1(f, receipt);
    const run = f.run([f.cli, "follow-herdr"]);
    assert.equal(run.status, 0, run.stdout);
    assert.deepEqual(JSON.parse(run.stdout).layouts.map(l => l.state), ["retitled", "retitled"]);
    const saved = readReceipt(f);
    for (const file of files) assert.ok(matches(saved.files[file], proof(file)), file);
    assert.deepEqual(readdirSync(f.layouts).filter(name => name.endsWith(".json")).sort(),
      ["main.json", "super-agent-main.json", "super-agent-work.json", "work.json"], "renamed in place, no copies");
  });

  test("proofs do not depend on the folders above an installation", t => {
    const f = fixture(t);
    assert.equal(f.setup().status, 0);
    const before = readReceipt(f);
    const moved = `${f.dir}-moved`;
    renameSync(f.dir, moved);
    t.after(() => rmSync(moved, { recursive: true, force: true }));
    const g = installation({ home: join(moved, "user"), appHome: join(moved, "custom app"), modName: f.modName });
    assert.equal(proof(g.cli).id, before.files[f.cli].id);
  });

  test("setup names its layout; older layouts get the name only when owned or on request", t => {
    const f = fixture(t);
    assert.equal(f.setup().status, 0);
    const file = f.layout("super-agent-main");
    assert.equal(JSON.parse(readFileSync(file)).title, "Super Agent");
    const untitle = () => {
      const { title, ...rest } = JSON.parse(readFileSync(file));
      rmSync(file);
      writeFileSync(file, JSON.stringify(rest, null, 2));
    };
    const save = receipt => writeFileSync(f.receipt, JSON.stringify({ receipt, checksum: digest(JSON.stringify(receipt)) }));
    untitle();
    const receipt = readReceipt(f);
    receipt.files[file] = proof(file);
    save(receipt);
    const owned = f.run([f.cli, "follow-herdr"]);
    assert.equal(owned.status, 0, owned.stdout);
    assert.equal(JSON.parse(owned.stdout).layouts[0].state, "retitled");
    assert.equal(JSON.parse(readFileSync(file)).title, "Super Agent");
    assert.ok(matches(readReceipt(f).files[file], proof(file)), "the rewrite is recorded");

    // A layout this installation doesn't own keeps its file name until asked.
    rmSync(f.receipt);
    assert.equal(f.setup().status, 0);
    assert.deepEqual(readReceipt(f).layouts, []);
    untitle();
    const dry = JSON.parse(f.run([f.cli, "follow-herdr"]).stdout).layouts[0];
    assert.equal(dry.state, "current");
    assert.equal(JSON.parse(readFileSync(file)).title, undefined);
    const asked = JSON.parse(f.run([f.cli, "follow-herdr", "--refresh-layout"]).stdout).layouts[0];
    assert.equal(asked.state, "retitled");
    assert.equal(JSON.parse(readFileSync(file)).title, "Super Agent");
    assert.deepEqual(readReceipt(f).layouts, [], "asking does not grant ownership");
  });

  test("only accepted automatic rebuilds update proof; reused layouts stay unowned", t => {
    const f = fixture(t);
    assert.equal(f.setup().status, 0);
    const clone = f.layout("super-agent-main");
    const old = readReceipt(f);
    writeFileSync(f.main, JSON.stringify({ ...f.source, padding: 12 }));
    const result = f.run([f.cli, "follow-herdr"]);
    assert.equal(result.status, 0, result.stdout);
    const accepted = readReceipt(f);
    assert.notDeepEqual(accepted.files[clone], old.files[clone]);
    assert.ok(matches(accepted.files[clone], proof(clone)));
    writeFileSync(f.main, JSON.stringify(f.source));
    assert.equal(f.run([f.cli, "follow-herdr"], { REJECT: "1" }).status, 1);
    assert.deepEqual(readReceipt(f), accepted);
    rmSync(f.receipt);
    assert.equal(f.setup().status, 0);
    const reused = readReceipt(f);
    assert.deepEqual(reused.layouts, []);
    assert.equal(reused.database, null);
    assert.equal(reused.files[f.link], undefined);
    // A v0.5.0 layout that already matches the source is current even when
    // the installer cannot establish that it is safe to remove.
    writeFileSync(f.main, JSON.stringify({ ...f.source, padding: 12 }));
    assert.equal(JSON.parse(f.run([f.cli, "follow-herdr", "--dry-run"]).stdout).layouts[0].state, "current");
    assert.deepEqual(readReceipt(f).layouts, []);
  });
}
