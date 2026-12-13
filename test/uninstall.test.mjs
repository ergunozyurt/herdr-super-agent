import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import { InboxStore } from "../mods/super-agent/lib/store.mjs";
import { digest } from "../mods/super-agent/lib/installation.mjs";
import { applyUninstall, inspectInstallation, uninstall } from "../mods/super-agent/lib/uninstall.mjs";
import { fixture } from "./installation.test.mjs";

function installed(t, name) {
  const f = fixture(t, name);
  const setup = f.setup();
  assert.equal(setup.status, 0, setup.stderr);
  const clone = f.layout(JSON.parse(setup.stdout).layout);
  const run = (args = [], input = "", env = {}) => f.run([f.cli, "uninstall", ...args], env, input);
  const commands = () => readFileSync(f.log, "utf8").trim().split("\n");
  writeFileSync(f.log, "");
  return { ...f, run, clone, commands };
}

function tree(f) {
  const paths = {};
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (path === f.log) continue;
      if (entry.isDirectory()) { paths[path] = "dir"; visit(path); }
      else paths[path] = entry.isSymbolicLink() ? "link" : digest(readFileSync(path));
    }
  }
  visit(f.dir);
  return paths;
}

function unchanged(f, args, input, env, status = 1) {
  const before = tree(f);
  const result = f.run(args, input, env);
  assert.equal(result.status, status, result.stderr + result.stdout);
  assert.deepEqual(tree(f), before);
  return result.stdout;
}

test("preview and cancellation do not write, reconcile, switch or send", t => {
  const f = installed(t, "named");
  const extra = join(f.mod, "notes");
  writeFileSync(extra, "unowned");
  writeFileSync(f.skills[0], "edited");
  const preview = JSON.parse(unchanged(f, ["--dry-run"], "", {}, 0));
  assert.deepEqual(preview.restore.map(r => [r.from, r.to]), [["super-agent-main", "main"]]);
  assert.ok(preview.remove.some(r => r.path === f.clone));
  for (const path of [extra, f.skills[0], f.db]) assert.ok(preview.keep.some(r => r.path === path));
  assert.match(unchanged(f, [], "no\n", {}, 0), /Cancelled/);
  for (const flag of ["--force", "--layout", "what"]) assert.match(unchanged(f, [flag]), /Unexpected uninstall/);
  assert.match(unchanged(f, [], "", { SUPER_AGENT_DB: join(f.dir, "other") }), /external SUPER_AGENT_DB/);
  assert.deepEqual(f.commands(), ["status", "status"]);
});

test("terminal preview summarises stock files and removal respects an update in progress", async t => {
  const f = installed(t);
  let text = "";
  const output = { isTTY: true, write: s => { text += s; } };
  const before = tree(f);
  await uninstall({ p: f, herdrApp: fakeApp(f), dryRun: true, output });
  assert.match(text, /Preview/);
  assert.match(text, /verified release files/);
  assert.match(text, /inbox data/);
  assert.doesNotMatch(text, /vendor\/|Type UNINSTALL/);
  assert.deepEqual(tree(f), before);
  mkdirSync(join(f.appHome, ".super-agent-setup"));
  assert.match(unchanged(f, [], "UNINSTALL\n"), /Setup in progress/);
});

test("pending delivery, stale binding and uncertain Core block without reconciliation", t => {
  const f = installed(t);
  const db = new DatabaseSync(f.db);
  db.exec(`PRAGMA foreign_keys=OFF;
    INSERT INTO messages VALUES('m','r','message','human','reply','pending',NULL,1,1);
    INSERT INTO agent_sessions VALUES('pi','session',1,1,1);
    INSERT INTO session_bindings VALUES('pi','session','t1','pi',123,1);`);
  db.close();
  const out = unchanged(f, ["--dry-run"]);
  assert.match(JSON.parse(out).block.join("\n"), /Pending delivery/);
  assert.match(out, /unknown.*Disable Super Agent/);
  assert.deepEqual(f.commands(), ["status", "get t1 --json"]);
});

test("edited, ambiguous and legacy layouts, switched ancestors and missing proof fail closed", t => {
  const f = installed(t);
  const original = readFileSync(f.clone);
  writeFileSync(f.clone, JSON.stringify({ ...JSON.parse(original), padding: 3 }));
  assert.match(unchanged(f, []), /edited or unowned/);
  writeFileSync(f.clone, original);
  const extra = f.layout("personal");
  writeFileSync(extra, JSON.stringify({ link_handlers: [f.modName] }));
  assert.match(unchanged(f, []), /personal.json/);
  rmSync(extra);
  renameSync(f.main, `${f.main}.old`);
  assert.match(unchanged(f, []), /repair the source/);
  renameSync(`${f.main}.old`, f.main);
  const lib = join(f.mod, "skill");
  renameSync(lib, `${lib}-old`);
  symlinkSync(`${lib}-old`, lib);
  assert.match(unchanged(f, []), /Unsafe/);
  rmSync(lib);
  renameSync(`${lib}-old`, lib);
  rmSync(f.receipt);
  assert.match(unchanged(f, []), /v0.5.0/);
  assert.ok(f.commands().every(cmd => cmd === "status"));
});

function fakeApp(f, onSwitch = () => {}) {
  return args => {
    if (args[1] === "layout.switch") {
      writeFileSync(f.active, args.at(-1));
      onSwitch();
      return "{}";
    }
    return JSON.stringify({ layout: readFileSync(f.active, "utf8"), errors: [] });
  };
}

test("failed switch, unreliable status and stale confirmation leave files alone", t => {
  const f = installed(t);
  for (const flag of ["BAD_STATUS", "FAIL_SWITCH", "NO_SWITCH"]) unchanged(f, [], "UNINSTALL\n", { [flag]: "1" });
  const app = fakeApp(f);
  const before = inspectInstallation(f, app);
  writeFileSync(f.skills[1], "new");
  const after = tree(f);
  assert.throws(() => applyUninstall(before, app, false), /changed/);
  assert.deepEqual(tree(f), after);
});

test("interrupted staging restores earlier moves without overwriting edits", t => {
  const f = installed(t);
  const app = fakeApp(f);
  const before = inspectInstallation(f, app);
  const output = { write() { writeFileSync(f.skills[1], "changed during staging"); } };
  assert.throws(() => applyUninstall(before, app, false, output), /Staged files restored/);
  for (const path of [f.clone, f.cli, f.link, f.receipt, f.base("super-agent-main")]) assert.ok(existsSync(path));
  assert.equal(readFileSync(f.skills[1], "utf8"), "changed during staging");
  assert.ok(!readdirSync(f.data).some(name => name.startsWith(".uninstall-")));
});

test("default switches only from the owned layout, preserves edits, extras and data; reinstall keeps history", t => {
  const f = installed(t);
  const extra = join(f.mod, "extra");
  const backup = `${f.clone}.old-42`;
  for (const path of [extra, backup, f.skills[1]]) writeFileSync(path, "mine");
  const source = digest(readFileSync(f.main));
  const image = addDraft(f);
  const history = digest(readFileSync(f.db));
  const result = f.run([], "UNINSTALL\n");
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(f.commands(), ["status", "status", "do layout.switch --name main", "status"]);
  for (const path of [f.clone, f.cli, f.link, f.receipt, f.base("super-agent-main"), f.skills[0]]) assert.ok(!existsSync(path), path);
  for (const path of [extra, backup, f.skills[1]]) assert.equal(readFileSync(path, "utf8"), "mine");
  assert.equal(digest(readFileSync(f.main)), source);
  assert.equal(digest(readFileSync(f.db)), history);
  f.copy();
  assert.match(unchanged(f, ["--dry-run"]), /Missing/);
  rmSync(f.skills[1]);
  assert.equal(f.setup().status, 0);
  assert.ok(existsSync(image));
  assert.equal(digest(readFileSync(f.db)), history);
});

test("unrelated active layout stays shown; empty release directories go away", t => {
  const f = installed(t);
  writeFileSync(f.active, "main");
  const result = f.run([], "UNINSTALL\n");
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(f.commands(), ["status", "status"]);
  assert.ok(!existsSync(f.mod));
  assert.ok(existsSync(f.db));
});

test("ordinary uninstall tolerates idle WAL sidecars disappearing on switch", t => {
  const f = installed(t);
  const db = new DatabaseSync(f.db);
  db.prepare("SELECT count(*) FROM messages").get();
  assert.ok(existsSync(f.db + "-shm"));
  const app = fakeApp(f, () => db.close());
  const snapshot = inspectInstallation(f, app);
  applyUninstall(snapshot, app, false, { write() {} });
  assert.ok(!existsSync(f.db + "-shm"));
  assert.ok(existsSync(f.db));
  assert.ok(!existsSync(f.cli));
});

function addDraft(f) {
  const store = new InboxStore(f.db);
  const { id } = store.createRequest({ origin: { terminal: "t1", pid: 55, app: "demo" }, title: "Q", body: "?" });
  store.setDraft({ id, body: "draft [image 1]" });
  store.close();
  const dir = join(f.data, "attachments", id);
  mkdirSync(dir, { recursive: true });
  const image = join(dir, "1.png");
  writeFileSync(image, Buffer.from("89504e470d0a1a0a", "hex"));
  return image;
}

async function typedPurge(f, answer = "PURGE") {
  const input = new PassThrough();
  const output = new PassThrough();
  input.isTTY = output.isTTY = true;
  let text = "";
  output.on("data", bytes => {
    text += bytes;
    if (bytes.includes("Type UNINSTALL")) setImmediate(() => input.write("UNINSTALL\n"));
    if (bytes.includes("Type PURGE")) setImmediate(() => input.write(answer + "\n"));
  });
  await uninstall({ p: f, herdrApp: fakeApp(f), input, output, purge: true });
  return text;
}

test("purge previews exact data and accepts only a separate typed TTY confirmation", async t => {
  const f = installed(t);
  const image = addDraft(f);
  const sentinel = join(f.data, "mine");
  writeFileSync(sentinel, "unrelated");
  const plan = JSON.parse(unchanged(f, ["--dry-run", "--purge"], "", {}, 0));
  assert.deepEqual(plan.purge.map(item => item.path).sort(), [f.db, f.db + ".revision", image].sort());
  assert.match(unchanged(f, ["--purge"], "UNINSTALL\nPURGE\n"), /TTY/);
  const before = tree(f);
  assert.match(await typedPurge(f, "no"), /Cancelled/);
  assert.deepEqual(tree(f), before);
  assert.match(await typedPurge(f), /purged/);
  for (const { path } of [...plan.purge, ...plan.remove]) assert.ok(!existsSync(path), path);
  assert.equal(readFileSync(sentinel, "utf8"), "unrelated");
  assert.equal(digest(readFileSync(f.main)), before[f.main]);
  assert.ok(!existsSync(f.db + "-wal") && !existsSync(f.db + "-shm"));
});

test("purge rejects uncertain ownership, unknown images, links and foreign revision data", t => {
  const f = installed(t);
  const image = addDraft(f);
  const unknown = image.replace("1.png", "2.png");
  writeFileSync(unknown, readFileSync(image));
  assert.match(unchanged(f, ["--purge"]), /Unverified attachment/);
  rmSync(unknown);
  symlinkSync(image, unknown);
  assert.match(unchanged(f, ["--purge"]), /Unsafe/);
  rmSync(unknown);
  const revision = f.db + ".revision";
  const previous = readFileSync(revision);
  writeFileSync(revision, "mine");
  assert.match(unchanged(f, ["--purge"]), /Unverified revision/);
  writeFileSync(revision, previous);
  renameSync(f.db, join(f.dir, "original"));
  writeFileSync(f.db, readFileSync(join(f.dir, "original")));
  assert.match(unchanged(f, ["--purge"]), /Unverified database/);
});

test("exclusive purge refuses a busy writer and lists SQLite sidecars", async t => {
  const f = installed(t);
  writeFileSync(f.active, "main");
  const db = new DatabaseSync(f.db);
  try {
    db.exec("BEGIN IMMEDIATE");
    const plan = JSON.parse(unchanged(f, ["--dry-run", "--purge"], "", {}, 0));
    assert.deepEqual(plan.purge.map(entry => entry.path).sort(), [f.db, f.db + "-shm", f.db + "-wal"].sort());
    const before = tree(f);
    await assert.rejects(typedPurge(f), /locked|busy/);
    assert.deepEqual(tree(f), before);
  } finally { db.close(); }
});
