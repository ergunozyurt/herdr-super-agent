import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import test from "node:test";
import { InboxStore } from "../mods/super-agent/lib/store.mjs";
import { deliverHuman, deliverInWorker } from "../mods/super-agent/lib/delivery.mjs";
import { saveClipboardImage } from "../mods/super-agent/lib/clipboard.mjs";
import { attachments, formatMessage, renderMarkdown, runThread } from "../mods/super-agent/lib/thread.mjs";

const owner = { terminal: "t1", app: "pi", pid: 101 };
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
// Waits for a condition instead of a fixed delay, so a slow machine (CI) cannot race the
// thread's asynchronous steps; fails rather than hanging.
async function until(condition, what, ms = 3000) {
  for (const start = Date.now(); !condition(); await tick(5)) {
    if (Date.now() - start > ms) assert.fail(`timed out waiting for ${what}`);
  }
}
const finished = (f) => Promise.race([f.done, tick(3000).then(() => assert.fail("thread did not end"))]);
const stripAnsi = (text) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");

// pi-tui's Terminal, fed one key sequence at a time as its stdin buffer would.
function fakeTerminal() {
  return {
    start(onInput, onResize) { this.onInput = onInput; this.onResize = onResize; },
    stop() {},
    keys(...sequences) {
      for (const sequence of sequences) {
        if (sequence.startsWith("\x1b") || sequence.length === 1) this.onInput(sequence);
        else for (const char of sequence) this.onInput(char);
      }
    },
  };
}

function fixture({ failSend = false, saveImage, platform = "darwin", withDb = true, deliver = deliverHuman } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "super-agent-thread-"));
  const store = new InboxStore(join(dir, "inbox.sqlite"));
  const request = store.createRequest({ origin: owner, title: "Deploy?", body: "Staging or production?", now: 1 });
  const sent = [];
  const core = {
    validateOriginBinding() {},
    send(_origin, text) {
      if (failSend instanceof Error) throw failSend;
      if (failSend) throw Object.assign(new Error("The originating agent changed; delivery was refused."), { code: "origin_changed" });
      sent.push(text);
    },
  };
  const input = fakeTerminal();
  const output = new PassThrough();
  output.columns = 80;
  let screen = "";
  output.on("data", (chunk) => { screen += chunk; });
  let hides = 0;
  const dbPath = join(dir, "inbox.sqlite");
  // Aborted on close, so a failed assertion cannot leave the thread's timers running
  // (which would keep the test process alive forever).
  const abort = new AbortController();
  const done = runThread({ store, core, deliver, id: request.id, dbPath: withDb ? dbPath : null, terminal: input, output, saveImage, platform, hide: () => { hides += 1; }, pollMs: 20, signal: abort.signal });
  return {
    store, core, request, sent, input, output, done, dir, dbPath, abort,
    get screen() { return screen; },
    get sending() { return screen.split("\x1b[?2026h").at(-1).includes("Sending…"); },
    get hides() { return hides; },
    close() {
      abort.abort();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// Run the real worker, including both hc checks. The fake send waits for an
// explicit release so the test can exercise the terminal during the hold.
function heldThread({ refuse = false } = {}) {
  const f = fixture({ deliver: deliverInWorker });
  f.core.executable = join(f.dir, "hc.mjs");
  const log = join(f.dir, "sends");
  const hold = join(f.dir, "hold");
  writeFileSync(hold, "");
  writeFileSync(f.core.executable, `#!${process.execPath}
import { appendFileSync, existsSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
if (process.argv[2] === "get") {
  console.log(JSON.stringify({ state: "live", status: { app: "pi", state: "working" }, foreground: { pid: 101 } }));
} else {
  appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
  const deadline = Date.now() + 5000;
  while (existsSync(${JSON.stringify(hold)}) && Date.now() < deadline) await setTimeout(10);
  if (${refuse}) { console.error("Origin is blocked."); process.exitCode = 9; }
}
`, { mode: 0o755 });
  f.release = () => rmSync(hold, { force: true });
  f.sends = () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  return f;
}

test("message formatting keeps paragraphs and drops per-message headers", () => {
  const rendered = stripAnsi(formatMessage({
    author: "agent",
    body: "Context\n\n- first option\n- second option",
    kind: "message",
    delivery_status: null,
    created_at: 0,
  }, 100));
  assert.deepEqual(rendered.split("\n").slice(0, 4), ["Context", "", "- first option", "- second option"]);
});

test("your messages are shaded blocks with a blank shaded row above and below", () => {
  const rendered = formatMessage({ author: "human", body: "Staging", kind: "message", delivery_status: null, created_at: 0 }, 40);
  const rows = rendered.split("\n").slice(0, 3);
  assert.ok(rows.every((row) => row.startsWith("\x1b[48;5;236m") && row.includes("\x1b[K")));
  assert.deepEqual(rows.map(stripAnsi), [" ", " Staging", " "]);
});

test("message bodies wrap at words without newlines, so copying keeps one line", () => {
  const body = "the quick brown fox jumps over the lazy dog";
  const line = stripAnsi(formatMessage({ author: "agent", body, kind: "message", delivery_status: null, created_at: 0 }, 12)).split("\n")[0];
  assert.equal(line.replace(/ +/g, " "), body);
  assert.deepEqual(line.match(/.{1,12}/g), ["the quick   ", "brown fox   ", "jumps over  ", "the lazy    ", "dog"]);
});

test("agent markdown renders styled, without its syntax and without wrapping", () => {
  const long = "word ".repeat(40).trim();
  const rendered = renderMarkdown(`## Title\n\n**bold** and \`code\`\n\n${long}`);
  const lines = stripAnsi(rendered).split("\n");
  assert.deepEqual(lines, ["Title", "", "bold and code", "", long]);
  assert.match(rendered, /\x1b\[1mbold\x1b\[22m/);
});

test("image markers expand to their saved files when sent", () => {
  const dir = mkdtempSync(join(tmpdir(), "super-agent-images-"));
  try {
    const images = attachments(join(dir, "inbox.sqlite"), "req_1");
    assert.equal(images.next(), 1);
    writeFileSync(images.path(1), "png");
    assert.equal(images.next(), 2);
    assert.equal(images.expand("see [image 1] and [image 2]"), `see [image 1: ${images.path(1)}] and [image 2]`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("thread shows history, sends a reply, and keeps running after Esc", async () => {
  const f = fixture();
  try {
    assert.match(f.screen, /Deploy\?/);
    assert.match(f.screen, /Staging or production\?/);

    f.input.keys("Staging", "\x1b[13;2u", "for now", "\r");
    await until(() => f.sent.length > 0, "the reply to be sent");
    await until(() => f.hides === 1, "the dialog to hide");
    assert.equal(f.sent.length, 1);
    assert.match(f.sent[0], /^\[super-agent reply request=req_.* message=msg_.*\]\nStaging\nfor now$/);
    assert.equal(f.store.request(f.request.id).status, "waiting-agent");
    assert.match(f.screen, /\x1b\[48;5;236m Staging/);
    assert.equal(f.hides, 1);

    f.input.keys("\x1b");
    assert.equal(f.hides, 2);

    f.store.resolveAgent({ id: f.request.id, origin: owner });
    await finished(f);
    assert.match(f.screen, /Resolved\./);
  } finally {
    f.close();
  }
});

test("drafts persist while typing and /resolve ends the thread at once", async () => {
  const f = fixture();
  try {
    f.input.keys("half an answer");
    await until(() => f.store.getDraft(f.request.id).body === "half an answer", "the draft to save");
    assert.equal(f.store.getDraft(f.request.id).body, "half an answer");

    f.input.keys("\x15", "/resolve", "\r");
    await until(() => f.sent.length > 0, "the reply to be sent");
    assert.match(f.sent[0], /^\[super-agent resolved request=/);
    assert.equal(f.store.request(f.request.id).status, "resolved");
    await finished(f);
    assert.match(f.screen, /You resolved this request\./);
    assert.equal(f.store.getDraft(f.request.id).body, "");
  } finally {
    f.close();
  }
});

test("a failed delivery restores the text and reports why", async () => {
  const f = fixture({ failSend: true });
  try {
    f.input.keys("Production", "\r");
    await until(() => /delivery was refused/.test(f.screen), "the delivery failure");
    assert.match(f.screen, /Not delivered/);
    assert.match(f.screen, /delivery was refused/);
    assert.equal(f.store.getDraft(f.request.id).body, "Production");
    assert.equal(f.hides, 0);
    f.store.resolveAgent({ id: f.request.id, origin: owner });
    await finished(f);
  } finally {
    f.close();
  }
});

test("a held send stays read-only across draft saves, resize and Esc without sending twice", async () => {
  const f = heldThread();
  try {
    const { id } = f.request;
    f.input.keys("Staging", "\r", "\r");
    const draft = f.store.getDraft(id);
    await until(() => f.sends().length, "hc send to start");
    f.input.keys("\x03", "no", "\x16", "\r", "\x1b");
    assert.equal(f.hides, 1);
    f.output.columns = 50;
    f.input.onResize();
    assert.match(stripAnsi(f.screen.slice(f.screen.lastIndexOf("\x1b[2J"))), /Sending… .*Read-only .*Esc hides/);
    await tick(350); // past the draft debounce
    assert.deepEqual(f.store.getDraft(id), draft);
    assert.equal(f.store.thread(id).messages.at(-1).delivery_status, "pending");
    f.release();
    await until(() => f.store.request(id).status === "waiting-agent", "delivery");
    await until(() => !f.sending, "editor to unlock");
    assert.equal(f.hides, 1);
    assert.equal(f.store.getDraft(id).body, "");
    assert.deepEqual(f.sends().map((args) => args.slice(0, 4)), [["send", "--if", "working", "t1"]]);
    await end(f);
  } finally {
    f.close();
  }
});

test("a follow-up remains visible after a held reply is submitted", async () => {
  const f = heldThread();
  try {
    const { id } = f.request;
    f.input.keys("Staging", "\r");
    await until(() => f.sends().length, "hc send to start");
    f.store.appendAgent({ id, origin: owner, body: "Which region?" });
    await until(() => f.screen.includes("Which region?"), "follow-up during the hold");
    f.release();
    await until(() => f.store.thread(id).messages[1].delivery_status === "submitted", "delivery");
    await until(() => !f.sending, "editor to unlock");
    assert.equal(f.hides, 0);
    assert.equal(f.store.request(id).status, "unread");
    assert.equal(f.store.getDraft(id).body, "");
    assert.match(stripAnsi(f.screen.slice(f.screen.lastIndexOf("\x1b[2J"))), /Staging\s+Which region\?/);
    await end(f);
  } finally {
    f.close();
  }
});

test("a stale view cannot send and a newer draft survives the refusal", async () => {
  const f = heldThread();
  try {
    const { id } = f.request;
    // The watcher hasn't displayed the follow-up yet when Enter arrives.
    f.store.appendAgent({ id, origin: owner, body: "Which region?" });
    f.input.keys("Staging", "\r");
    const newer = f.store.setDraft({ id, body: "Ireland" });
    await until(() => f.screen.includes("request changed"), "the stale view refusal");
    assert.deepEqual(f.sends(), []);
    assert.equal(f.hides, 0);
    assert.match(f.screen, /Ireland/);
    assert.deepEqual(f.store.getDraft(id), newer);
    await end(f);
  } finally {
    f.close();
  }
});

test("exit during a hold waits for finalization and keeps the draft on refusal", async () => {
  const f = heldThread({ refuse: true });
  try {
    const { id } = f.request;
    f.input.keys("Staging", "\r");
    await until(() => f.sends().length, "hc send to start");
    f.abort.abort();
    assert.equal(f.store.getDraft(id).body, "Staging");
    f.release();
    await finished(f);
    assert.equal(f.store.thread(id).messages.at(-1).delivery_status, "failed");
    assert.equal(f.store.getDraft(id).body, "Staging");
    assert.equal(f.hides, 0);
  } finally {
    f.close();
  }
});

test("a lost finalization warns before retry and blocks a second choice send", async () => {
  const f = fixture();
  try {
    await offer(f);
    f.store.finishHumanDelivery = () => { throw new Error("database is locked"); };
    f.input.keys(down, enter);
    await until(() => f.screen.includes("Delivery not confirmed"), "interruption warning");
    const draft = f.store.getDraft(f.request.id);
    assert.equal(draft.body, "Production");
    assert.equal(f.store.thread(f.request.id).messages.at(-1).delivery_status, "pending");
    f.input.keys(enter);
    assert.match(f.screen, /Check the agent before retrying/);
    assert.deepEqual(f.store.getDraft(f.request.id), draft);
    assert.equal(f.sent.length, 1);
    f.store.reconcilePending({ olderThanMs: 0 });
    await until(() => f.screen.includes("may still arrive"), "reconciliation warning");
    await end(f);
  } finally {
    f.close();
  }
});

test("unknown delivery warns against retry and restores the draft", async () => {
  const f = fixture({ failSend: Object.assign(new Error("Core timeout"), { code: "timeout" }) });
  try {
    f.input.keys("Production", "\r");
    await until(() => f.screen.includes("may still arrive"), "the timeout warning");
    assert.equal(f.store.thread(f.request.id).messages.at(-1).delivery_status, "unknown");
    f.input.keys("!", "\x1b");
    assert.equal(f.store.getDraft(f.request.id).body, "Production!");
    await end(f);
  } finally {
    f.close();
  }
});

test("a width change clears the screen and reprints the conversation", async () => {
  const f = fixture();
  try {
    f.output.columns = 40;
    f.input.onResize();
    await tick(5);
    const after = f.screen.slice(f.screen.lastIndexOf("\x1b[2J\x1b[3J\x1b[H"));
    assert.match(after, /Deploy\?/);
    assert.match(after, /Staging or production\?/);
    // The hint is re-wrapped for 40 columns: its first row is padded to exactly 40.
    const hint = stripAnsi(after).split("\r\n")[1];
    assert.ok(hint.length > 40);
    assert.match(hint.slice(0, 40), /\s$/);
    f.store.resolveAgent({ id: f.request.id, origin: owner });
    await finished(f);
  } finally {
    f.close();
  }
});

test("Ctrl+V saves a clipboard image and the reply names its file", async () => {
  const f = fixture({ saveImage: async (path) => { writeFileSync(path, "png"); return true; } });
  try {
    f.input.keys("look ", "\x16");
    await until(() => f.screen.includes("[image 1]"), "the image marker");
    f.input.keys("\r");
    await until(() => f.sent.length > 0, "the reply to be sent");
    const file = join(f.dir, "attachments", f.request.id, "1.png");
    assert.equal(f.sent.length, 1);
    assert.match(f.sent[0], new RegExp(`\\nlook \\[image 1: ${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]$`));
    f.store.resolveAgent({ id: f.request.id, origin: owner });
    await finished(f);
  } finally {
    f.close();
  }
});

test("Ctrl+V with no image says so and leaves the draft alone", async () => {
  const f = fixture({ saveImage: async () => false });
  try {
    f.input.keys("draft", "\x16");
    await until(() => stripAnsi(f.screen).includes("No image on the clipboard."), "the no-image note");
    f.input.keys("\r");
    await until(() => f.sent.length > 0, "the reply to be sent");
    assert.match(f.sent[0], /\ndraft$/);
    f.store.resolveAgent({ id: f.request.id, origin: owner });
    await finished(f);
  } finally {
    f.close();
  }
});

const end = async (f) => {
  f.store.resolveAgent({ id: f.request.id, origin: owner });
  await finished(f);
};

test("a second Ctrl+V while one is saving is ignored, so numbers never repeat", async () => {
  let release;
  const f = fixture({ saveImage: (path) => new Promise((resolve) => { release = () => { writeFileSync(path, "png"); resolve(true); }; }) });
  try {
    f.input.keys("\x16", "\x16");
    release();
    await until(() => f.screen.includes("[image 1]"), "the first image marker");
    f.input.keys("\x16");
    release();
    await until(() => f.screen.includes("[image 2]"), "the second image marker");
    f.input.keys("\r");
    await until(() => f.sent.length > 0, "the reply to be sent");
    assert.match(f.sent[0], /\[image 1: .*1\.png\]\[image 2: .*2\.png\]$/);
    await end(f);
  } finally {
    f.close();
  }
});

const up = "\x1b[A";
const down = "\x1b[B";
const enter = "\r";
const esc = "\x1b";

async function offer(f) {
  f.store.appendAgent({ id: f.request.id, origin: owner, body: "Which target?", choices: ["Staging", "Production"], recommend: 2 });
  await until(() => f.screen.includes("Custom reply"), "choice picker");
}

test("arrows only highlight, then one Enter sends the exact option once", async () => {
  const f = fixture();
  try {
    await offer(f);
    assert.match(stripAnsi(f.screen), /› Staging\s+Production  \(recommended\)/);
    f.input.keys(down, "\x1b[13;1:2u", esc); // Kitty key repeat, not a fresh keypress
    assert.match(stripAnsi(f.screen), /› Production  \(recommended\)/);
    assert.equal(f.store.getDraft(f.request.id).body, "");
    assert.deepEqual(f.sent, []);
    f.input.keys(enter, enter);
    await until(() => f.hides === 2, "automatic hide after submission");
    assert.equal(f.sent.length, 1);
    assert.match(f.sent[0], /\nProduction$/);
    assert.equal(f.store.getDraft(f.request.id).body, "");
    await end(f);
  } finally {
    f.close();
  }
});

test("failed one-key choice delivery keeps its text as an editable draft", async () => {
  const f = fixture({ failSend: true });
  try {
    await offer(f);
    f.input.keys(enter);
    await until(() => f.screen.includes("delivery was refused"), "choice refusal");
    f.input.keys(" please", esc);
    assert.equal(f.store.getDraft(f.request.id).body, "Staging please");
    await end(f);
  } finally {
    f.close();
  }
});

test("typing and pasting focus the normal reply box below the gold divider", async () => {
  const f = fixture();
  const id = f.request.id;
  try {
    await offer(f);
    f.input.keys(down, "N", "either", up, esc);
    assert.match(f.screen, /\x1b\[33m──/);
    assert.match(stripAnsi(f.screen), /› Custom reply ─+\r\nNeither *\r\n─+/);
    assert.doesNotMatch(stripAnsi(f.screen), /› Neither/);
    assert.equal(f.store.getDraft(id).body, "Neither");
    f.input.keys("\x03", "\x1b[200~Custom paste\x1b[201~", esc);
    assert.equal(f.store.getDraft(id).body, "Custom paste");
    f.store.appendAgent({ id, origin: owner, body: "Revised targets", choices: ["Sandbox", "Preview"] });
    await until(() => f.screen.includes("Revised targets"), "new choices");
    f.input.keys("\x1b[13;2u", "second line", enter);
    await until(() => f.sent.length === 1, "custom reply");
    assert.match(f.sent[0], /\nCustom paste\nsecond line$/);
    await end(f);
  } finally {
    f.close();
  }
});

test("the custom row wraps both ways and Enter does nothing while it is empty", async () => {
  const f = fixture();
  try {
    await offer(f);
    f.input.keys(up, down, down, down);
    assert.match(stripAnsi(f.screen), /› Custom reply/);
    f.input.keys(enter, "Next week", enter);
    await until(() => f.sent.length === 1, "custom reply");
    assert.match(f.sent[0], /\nNext week$/);
    await end(f);
  } finally {
    f.close();
  }
});

test("Enter never sends an unseen follow-up or reuses choices after plain text", async () => {
  const f = fixture();
  const id = f.request.id;
  try {
    await offer(f);
    f.input.keys(down);
    f.store.appendAgent({ id, origin: owner, body: "Time?", choices: ["Today", "Tomorrow"] });
    f.input.keys(enter, esc);
    assert.equal(f.store.getDraft(id).body, "");
    assert.equal(f.sent.length, 0);
    assert.match(stripAnsi(f.screen), /› Today/);
    f.store.appendAgent({ id, origin: owner, body: "Write another time." });
    await until(() => f.screen.includes("Write another time."), "plain follow-up");
    f.output.columns = 40;
    f.input.onResize();
    const transcript = stripAnsi(f.screen.slice(f.screen.lastIndexOf("\x1b[2J")));
    assert.equal(transcript.match(/Tomorrow/g)?.length, 1);
    assert.doesNotMatch(transcript, /Custom reply/);
    f.input.keys(down, enter, "Next week", esc);
    assert.equal(f.store.getDraft(id).body, "Next week");
    assert.equal(f.sent.length, 0);
    await end(f);
  } finally {
    f.close();
  }
});

test("Enter on a /resolve suggestion only fills it in", async () => {
  const f = fixture();
  try {
    f.input.keys("/re");
    await until(() => stripAnsi(f.screen).includes("Resolve this request"), "the /resolve suggestion");
    f.input.keys("\r");
    await until(() => stripAnsi(f.screen).includes("/resolve"), "the filled-in command");
    await tick(50);
    assert.equal(f.sent.length, 0);
    assert.notEqual(f.store.request(f.request.id).status, "resolved");
    f.input.keys("\r");
    await until(() => f.sent.length > 0, "the resolve to be sent");
    assert.match(f.sent[0], /^\[super-agent resolved request=/);
    await finished(f);
  } finally {
    f.close();
  }
});

test("Esc closes suggestions before it hides the thread", async () => {
  const f = fixture();
  try {
    f.input.keys("/");
    await until(() => stripAnsi(f.screen).includes("Resolve this request"), "the /resolve suggestion");
    f.input.keys("\x1b");
    assert.equal(f.hides, 0);
    f.input.keys("\x1b");
    assert.equal(f.hides, 1);
    await end(f);
  } finally {
    f.close();
  }
});

test("Ctrl+C clears the reply", async () => {
  const f = fixture();
  try {
    f.input.keys("oops", "\x03", "fine", "\r");
    await until(() => f.sent.length > 0, "the reply to be sent");
    assert.match(f.sent[0], /\nfine$/);
    await end(f);
  } finally {
    f.close();
  }
});

test("a failed send keeps the [image N] marker, not the expanded path", async () => {
  const f = fixture({ failSend: true, saveImage: async (path) => { writeFileSync(path, "png"); return true; } });
  try {
    f.input.keys("see ", "\x16");
    await until(() => f.screen.includes("[image 1]"), "the image marker");
    f.input.keys("\r");
    await until(() => /delivery was refused/.test(f.screen), "the delivery failure");
    assert.equal(f.store.getDraft(f.request.id).body, "see [image 1]");
    await end(f);
  } finally {
    f.close();
  }
});

test("Ctrl+V reports clipboard errors and unavailable paste", async () => {
  const failing = fixture({ saveImage: async () => { throw new Error("Image paste is only available on macOS for now."); } });
  try {
    failing.input.keys("\x16");
    await until(() => stripAnsi(failing.screen).includes("only available on macOS"), "the clipboard error");
    assert.match(stripAnsi(failing.screen), /only available on macOS/);
    await end(failing);
  } finally {
    failing.close();
  }
  const noStore = fixture({ withDb: false });
  try {
    noStore.input.keys("\x16");
    await until(() => stripAnsi(noStore.screen).includes("isn't available here"), "the unavailable note");
    assert.match(stripAnsi(noStore.screen), /Image paste isn't available here\./);
    await end(noStore);
  } finally {
    noStore.close();
  }
  await assert.rejects(saveClipboardImage("/tmp/x.png", { platform: "linux" }), /only available on macOS/);
});

test("the Ctrl+V hint shows only where image paste works", async () => {
  const f = fixture({ platform: "linux" });
  try {
    assert.doesNotMatch(stripAnsi(f.screen), /Ctrl\+V/);
    await end(f);
  } finally {
    f.close();
  }
});

test("a failed draft save stays on screen until a save succeeds", async () => {
  const f = fixture();
  const setDraft = f.store.setDraft.bind(f.store);
  try {
    f.store.setDraft = () => { throw new Error("database is locked"); };
    f.input.keys("x");
    await until(() => stripAnsi(f.screen).includes("Draft not saved"), "the draft error");
    assert.match(stripAnsi(f.screen), /Draft not saved: database is locked/);
    const before = f.screen.length;
    f.input.keys("y");
    await tick(5);
    assert.match(stripAnsi(f.screen.slice(before)), /Draft not saved/);
    f.store.setDraft = setDraft;
    await until(() => f.store.getDraft(f.request.id).body === "xy", "the draft to save");
    await end(f);
  } finally {
    f.close();
  }
});

test("a fully typed /resolve + Enter resolves even with its suggestion showing", async () => {
  const f = fixture();
  try {
    f.input.keys("/resolve");
    await until(() => stripAnsi(f.screen).includes("Resolve this request"), "the /resolve suggestion");
    f.input.keys("\r");
    await finished(f);
    assert.equal(f.store.request(f.request.id).status, "resolved");
  } finally {
    f.close();
  }
});
