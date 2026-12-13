import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FeedbackDialog, FEEDBACK_URL } from "../mods/super-agent/feedback.js";

const chooser = "https://github.com/ergunozyurt/herdr-super-agent/issues/new/choose";

test("feedback is a separate palette action, leaving Next request unchanged", () => {
  const { palette } = JSON.parse(readFileSync("mods/super-agent/mod.json", "utf8"));
  assert.deepEqual(palette[0], {
    title: "Next request", group: "Super Agent", command: "super-agent.next-request", words: "super agent inbox unread reply",
  });
  assert.equal(palette[1].title, "Give feedback on GitHub…");
  assert.equal(palette[1].group, "Super Agent");
  assert.equal(palette[1].command, "super-agent.feedback");
});

test("two shown panels share one confirmation; only an explicit click opens the fixed chooser once", async () => {
  const dialog = new FeedbackDialog();
  const overlays = [];
  const calls = [];
  const cx = { open_url: (...args) => calls.push(args) };
  const exec = (...args) => calls.push(args);
  const listener = () => dialog.show("renamed", spec => `overlay-${overlays.push(spec)}`);
  listener();
  listener();
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].mod, "renamed");
  assert.deepEqual(overlays[0].props, { feedback: true });
  assert.deepEqual(calls, []);
  const click = () => dialog.confirm("overlay-1", cx, "macos", exec);
  await Promise.all([click(), click()]);
  assert.deepEqual(calls, [[chooser]]);
  dialog.closed("overlay-1");
  listener();
  assert.equal(overlays.length, 2);
  assert.equal(await dialog.confirm("overlay-2", cx, "linux", exec), true);
  assert.deepEqual(calls, [[chooser], [chooser]]);
});

test("dismissing the dialog cancels it and stale clicks cannot confirm a later invocation", async () => {
  const dialog = new FeedbackDialog();
  const calls = [];
  dialog.show("mod", () => "first");
  dialog.closed("first");
  dialog.show("mod", () => "second");
  await dialog.confirm("first", { open_url: url => calls.push(url) }, "linux", () => calls.push("exec"));
  assert.deepEqual(calls, []);
});

test("without native support only local openers receive the chooser as a single argument", async () => {
  for (const [platform, command] of [["macos", "open"], ["linux", "xdg-open"]]) {
    const dialog = new FeedbackDialog();
    dialog.show("mod", () => "id");
    const calls = [];
    const opened = await dialog.confirm("id", {}, platform, (...args) => {
      calls.push(args);
      return { code: 0 };
    });
    assert.equal(opened, true);
    assert.deepEqual(calls, [[command, [chooser]]]);
  }
});

test("failed or unsupported opening leaves the manual URL and never tries a second opener", async () => {
  assert.equal(FEEDBACK_URL, chooser);
  for (const [cx, platform, outcome, expectedCalls] of [
    [{ open_url() { throw new Error("native failure"); } }, "macos", null, 0],
    [{}, "windows", null, 0],
    [{}, "linux", { code: 1 }, 1],
    [{}, "macos", null, 1],
  ]) {
    const dialog = new FeedbackDialog();
    dialog.show("mod", () => "id");
    let calls = 0;
    const opened = await dialog.confirm("id", cx, platform, async () => {
      calls++;
      if (!outcome) throw new Error("not installed");
      return outcome;
    });
    assert.equal(opened, false);
    assert.equal(calls, expectedCalls);
  }
});
