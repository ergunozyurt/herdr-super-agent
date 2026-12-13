import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { identity, launcher, proof, readReceipt, saveReceipt } from "../mods/super-agent/lib/installation.mjs";
import { InboxStore } from "../mods/super-agent/lib/store.mjs";
import { fixture } from "./installation.test.mjs";

const source = resolve("mods/super-agent");
const setup = join(source, "setup.mjs");
const update = (f, env) => f.run([setup, "--update", f.modName], env);
const ok = result => assert.equal(result.status, 0, result.stderr);

function tree(root) {
  return readdirSync(root, { withFileTypes: true }).map(entry => {
    const path = join(root, entry.name);
    return [path, entry.isDirectory() ? tree(path) : entry.isSymbolicLink() ? "link" : proof(path)];
  });
}

test("bad update arguments, other mods, symlinks and self-copy never enter setup", t => {
  const f = fixture(t);
  const mods = join(f.appHome, "mods");
  mkdirSync(join(mods, "other"));
  symlinkSync(f.mod, join(mods, "alias"));
  const before = [tree(f.dir), tree(source)];
  for (const args of [[], ["."], [".."], ["../other"], ["a\\b"], ["missing"], ["alias"], ["other"], ["--install-skill"], [f.modName, "--refresh-layout"]]) {
    assert.equal(f.run([setup, "--update", ...args]).status, 1);
  }
  assert.match(f.run([join(f.mod, "setup.mjs"), "--update", f.modName]).stderr, /separate checkout/);
  assert.deepEqual([tree(f.dir), tree(source)], before);
});

test("reject incomplete checkout, installed edits, launcher conflict and wrong shown layout", t => {
  const f = fixture(t);
  ok(f.setup());
  const copy = join(f.dir, "checkout");
  cpSync(source, copy, { recursive: true });
  rmSync(join(copy, "NOTICE"));
  const unchanged = () => [tree(f.appHome), tree(f.home), tree(copy)];
  let before = unchanged();
  assert.match(f.run([join(copy, "setup.mjs"), "--update", f.modName]).stderr, /checkout file/);
  writeFileSync(f.active, "main");
  assert.match(update(f).stderr, /Show the Super Agent layout/);
  assert.deepEqual(unchanged(), before);
  writeFileSync(f.active, "super-agent-main");
  writeFileSync(f.link, "another launcher");
  before = unchanged();
  assert.match(update(f).stderr, /Conflicting launcher/);
  assert.deepEqual(unchanged(), before);
  writeFileSync(f.cli, "local edit");
  before = unchanged();
  assert.match(update(f).stderr, /unverified installed file/);
  assert.deepEqual(unchanged(), before);
  rmSync(f.cli);
  symlinkSync(f.main, f.cli);
  assert.match(update(f).stderr, /Unsafe file or link/);
  assert.equal(readFileSync(f.log, "utf8").match(/layout.clone/g).length, 1);
});

// Simulate a previous receipted release with different shipped bytes.
function previous(f, path, contents) {
  const receipt = readReceipt(f);
  writeFileSync(path, contents);
  receipt.files[path] = proof(path);
  saveReceipt(f, receipt);
}

test("renamed update preserves directory, generated files, edited layout and a different launcher pin", t => {
  const f = fixture(t, "inbox-2");
  ok(f.setup());
  const local = join(f.mod, "personal.txt");
  const generated = join(f.mod, "gpui-kit.d.ts");
  const layout = f.layout("super-agent-main");
  writeFileSync(local, "unrelated");
  writeFileSync(generated, "generated");
  writeFileSync(layout, JSON.stringify({ ...JSON.parse(readFileSync(layout)), padding: 16 }));
  const pinned = join(f.dir, "other node");
  writeFileSync(pinned, "#!/bin/sh\\nexit 99\\n", { mode: 0o755 });
  const receipt = readReceipt(f);
  receipt.node = pinned;
  writeFileSync(f.link, launcher(f, pinned));
  receipt.files[f.link] = proof(f.link);
  saveReceipt(f, receipt);
  previous(f, f.cli, "old CLI");
  previous(f, f.skills[0], "old policy");
  const preserved = () => [identity(f.mod, true), identity(f.db), ...[local, generated, layout, f.link, f.skills[1]].map(proof)];
  const before = preserved();
  ok(update(f));
  assert.deepEqual(preserved(), before);
  assert.equal(proof(f.cli).sha256, proof(join(source, "bin/super-agent.mjs")).sha256);
  assert.equal(proof(f.skills[0]).sha256, proof(join(source, "skill/SKILL.md")).sha256);
  const accepted = readReceipt(f);
  assert.equal(accepted.files[local], undefined);
  assert.equal(accepted.files[generated], undefined);
  assert.deepEqual(accepted.files[layout], receipt.files[layout]);
  assert.deepEqual(accepted.files[f.skills[0]], proof(f.skills[0]));
  ok(update(f));
  assert.deepEqual(readReceipt(f), accepted);
  assert.deepEqual(preserved(), before);
});

test("no skills means no opt-in; refuse an edited owned skill", t => {
  const f = fixture(t);
  ok(f.run([join(f.mod, "setup.mjs")]));
  ok(update(f));
  assert.ok(f.skills.every(path => !existsSync(path)));
  ok(f.setup());
  writeFileSync(f.skills[1], "mine");
  const before = [tree(f.home), tree(f.appHome)];
  assert.match(update(f).stderr, /Edited or missing skill/);
  assert.deepEqual([tree(f.home), tree(f.appHome)], before);
});

test("setup lock and pending delivery each exclude an update", t => {
  const f = fixture(t);
  ok(f.setup());
  const lock = join(f.appHome, ".super-agent-setup");
  mkdirSync(lock);
  assert.match(update(f).stderr, /in progress/);
  assert.match(f.setup().stderr, /in progress/);
  rmSync(lock, { recursive: true });
  const store = new InboxStore(f.db);
  try {
    const { id } = store.createRequest({ origin: { terminal: "t1", app: "pi", pid: 1 }, title: "Q", body: "?" });
    store.beginHumanDelivery({ id, kind: "message", body: "reply" });
    const before = proof(f.receipt);
    assert.match(update(f).stderr, /pending delivery/);
    assert.deepEqual(proof(f.receipt), before);
    assert.equal(store.thread(id).messages.at(-1).delivery_status, "pending");
  } finally { store.close(); }
});

test("interrupted staging and rejected installed setup leave original identities and receipt intact", t => {
  const f = fixture(t);
  ok(f.setup());
  previous(f, f.cli, "old CLI");
  previous(f, f.skills[0], "old skill");
  const state = () => [tree(f.mod), tree(f.home), proof(f.receipt), identity(f.db)];
  const before = state();
  const interrupt = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    const copy = fs.copyFileSync;
    fs.copyFileSync = (from, to) => {
      if (to.endsWith('/skills/0')) throw new Error('copy interrupted');
      copy(from, to);
    };
    syncBuiltinESMExports();`;
  const result = f.run(["--import", "data:text/javascript," + encodeURIComponent(interrupt), setup, "--update", f.modName]);
  assert.match(result.stderr, /copy interrupted/);
  assert.deepEqual(state(), before);
  assert.match(update(f, { REJECT: "1" }).stderr, /Check the shown layout/);
  assert.deepEqual(state(), before);
  assert.ok(!existsSync(join(f.appHome, ".super-agent-setup")));
});

test("verified v0.5.0 keeps its numbered layout and draft without claiming legacy resources", t => {
  const release = "8820b80:mods/super-agent";
  const env = { ...process.env, GIT_NO_LAZY_FETCH: "1" };
  if (spawnSync("git", ["cat-file", "-e", release], { env }).status !== 0) return t.skip("needs local v0.5.0 history");
  const f = fixture(t, "renamed");
  const input = execFileSync("git", ["archive", release], { env, maxBuffer: 8 << 20 });
  rmSync(f.mod, { recursive: true });
  mkdirSync(f.mod);
  execFileSync("tar", ["-xf", "-", "-C", f.mod], { input });
  writeFileSync(f.layout("super-agent-main"), "{}");
  ok(f.setup());
  assert.equal(readReceipt(f), null);
  const store = new InboxStore(f.db);
  const { id } = store.createRequest({ origin: { terminal: "t1", app: "pi", pid: 1 }, title: "Q", body: "?" });
  store.setDraft({ id, body: "saved" });
  store.close();
  const notice = join(f.mod, "NOTICE");
  const original = readFileSync(notice);
  writeFileSync(notice, "unsupported");
  const unsupported = tree(f.appHome);
  assert.match(update(f).stderr, /unverified installed file/);
  assert.deepEqual(tree(f.appHome), unsupported);
  writeFileSync(notice, original);
  const layout = "super-agent-main-2";
  const external = [f.link, ...f.skills, f.layout(layout), f.base(layout)];
  const before = external.map(proof);
  const db = identity(f.db);
  ok(update(f));
  assert.equal(identity(f.db), db);
  assert.equal(readFileSync(f.active, "utf8"), layout);
  assert.deepEqual(external.map(proof), before);
  const snapshot = f.run([f.cli, "snapshot"]);
  ok(snapshot);
  assert.equal(JSON.parse(snapshot.stdout).requests[0].draft.body, "saved");
  const receipt = readReceipt(f);
  assert.deepEqual(receipt.layouts, []);
  assert.equal(receipt.database, null);
  for (const path of external) assert.equal(receipt.files[path], undefined);
  assert.deepEqual(receipt.files[f.cli], proof(f.cli));
});
