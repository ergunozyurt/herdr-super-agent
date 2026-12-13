import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { ConflictError, InboxStore, RECONCILE_AFTER } from "../mods/super-agent/lib/store.mjs";
import { SEND_TIMEOUT } from "../mods/super-agent/lib/core.mjs";

const owner = { terminal: "t1", app: "pi", pid: 101 };

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "super-agent-"));
  const store = new InboxStore(join(dir, "inbox.sqlite"));
  return {
    store,
    close() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("enabling a stable Pi session adopts legacy requests and authorizes later commands", () => {
  const f = fixture();
  try {
    const legacy = f.store.createRequest({ origin: owner, title: "Legacy", body: "Before upgrade", now: 1 });
    const identity = { agentKind: "pi", sessionId: "pi-session-1" };
    f.store.beginEnablement({ origin: owner, now: 2 });
    const session = f.store.registerSession({ identity, origin: owner, now: 3 });
    assert.equal(session.enabled, 1);

    const adopted = f.store.request(legacy.id);
    assert.equal(adopted.origin_agent_kind, "pi");
    assert.equal(adopted.origin_session_id, "pi-session-1");

    const resumed = { terminal: "t2", app: "pi", pid: 202 };
    const authorized = f.store.authorizeSession({ identity, origin: resumed, now: 4 });
    const followed = f.store.appendAgent({ id: legacy.id, origin: authorized, body: "After resume", now: 5 });
    assert.equal(followed.request.status, "unread");

    assert.throws(
      () => f.store.appendAgent({
        id: legacy.id,
        origin: { ...resumed, agentKind: "pi", sessionId: "another-session" },
        body: "Wrong session",
        now: 6,
      }),
      (error) => error.code === "wrong_owner",
    );
  } finally {
    f.close();
  }
});

test("request lifecycle supports read, reply, follow-up, and resolution", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Deploy?", body: "Choose a target", now: 1 });
    assert.equal(created.status, "unread");
    assert.equal(created.unread, 1);

    const read = f.store.markRead({ id: created.id, expectedRevision: created.revision, now: 2 });
    assert.equal(read.status, "waiting-human");

    const pending = f.store.beginHumanDelivery({
      id: created.id,
      kind: "message",
      body: "Staging",
      expectedRevision: read.revision,
      now: 3,
    });
    assert.equal(pending.message.delivery_status, "pending");
    assert.equal(f.store.request(created.id).status, "waiting-human");

    const submitted = f.store.finishHumanDelivery({ messageId: pending.message.id, status: "submitted", now: 4 });
    assert.equal(submitted.request.status, "waiting-agent");

    const followed = f.store.appendAgent({ id: created.id, origin: owner, body: "Which region?", now: 5 });
    assert.equal(followed.request.status, "unread");
    assert.equal(followed.request.unread, 1);

    const resolved = f.store.resolveAgent({ id: created.id, origin: owner, now: 6 });
    assert.equal(resolved.status, "resolved");
  } finally {
    f.close();
  }
});

test("choices stay on their own messages across follow-ups and a reopen", () => {
  const f = fixture();
  try {
    const choices = ["Staging", "Production"];
    const { id } = f.store.createRequest({ origin: owner, title: "Deploy", body: "Where?", choices, recommend: 1 });
    f.store.setDraft({ id, body: "Not yet" });
    const regions = ["East", "West", "Both"];
    const { message } = f.store.appendAgent({ id, origin: owner, body: "Which region?", choices: regions });
    assert.deepEqual(message.choices, regions);
    assert.equal(message.recommend, null);
    f.store.appendAgent({ id, origin: owner, body: "Anything else?" });

    const reopened = new InboxStore(f.store.path);
    try {
      const thread = reopened.thread(id);
      assert.equal(thread.draft.body, "Not yet");
      assert.deepEqual(thread.messages.map(({ choices, recommend }) => ({ choices, recommend })), [
        { choices, recommend: 1 },
        { choices: regions, recommend: null },
        { choices: null, recommend: null },
      ]);
      assert.deepEqual(reopened.snapshot().requests[0].messages, thread.messages);
    } finally {
      reopened.close();
    }
  } finally {
    f.close();
  }
});

test("migrating a plain thread preserves its history and accepts new choices", () => {
  const f = fixture();
  try {
    const { id, revision } = f.store.createRequest({ origin: owner, title: "Legacy", body: "Before upgrade" });
    f.store.db.exec("DROP TABLE message_choices"); // pre-choices schema
    f.store.migrate();
    assert.equal(f.store.currentRevision(), revision);
    const choices = ["🟢".repeat(100), "B", "C", "D", "E", "F"];
    f.store.appendAgent({ id, origin: owner, body: "After upgrade", choices, recommend: 6 });
    const [before, after] = f.store.thread(id).messages;
    assert.equal(before.body, "Before upgrade");
    assert.equal(before.choices, null);
    assert.equal(before.recommend, null);
    assert.deepEqual(after.choices, choices);
    assert.equal(after.recommend, 6);
  } finally {
    f.close();
  }
});

test("invalid choices and recommendations cannot create or change a request", () => {
  const f = fixture();
  try {
    const ask = { origin: owner, title: "Choose", body: "Which?" };
    const invalid = { code: "usage" };
    for (const choices of [
      null, "not an array", [], ["A"], ["A", "B", "C", "D", "E", "F", "G"],
      ["A", 2], ["A", ""], ["A", "  "], ["A", "\u200b"], ["A", "A"], ["A", " A "], ["A", "b".repeat(101)],
      ["A", "B\n"], ["A", "\rB"], ["A", "B\u2028C"], ["A", "B\u2029C"], ["A", "\tB"],
      ["A", "\0B"], ["A", "\x1b[31mB"], ["A", "B\x7f"], ["A", "B\x85"], ["A", "\u202eB"],
      ["A", " /resolve "], ["A", "Use [image 12] instead"],
    ]) {
      assert.throws(() => f.store.createRequest({ ...ask, choices }), invalid, JSON.stringify(choices));
    }
    assert.throws(() => f.store.createRequest({ ...ask, body: "", choices: ["A", "B"] }), invalid);
    assert.equal(f.store.currentRevision(), 0);
    assert.deepEqual(f.store.snapshot().requests, []);
    const { id } = f.store.createRequest(ask);
    const before = f.store.snapshot();
    const follow = { id, origin: owner, body: "Again?" };
    assert.throws(() => f.store.appendAgent({ ...follow, recommend: 1 }), invalid);
    assert.throws(() => f.store.appendAgent({ ...follow, choices: ["Yes", "Yes"] }), invalid);
    for (const recommend of [0, -1, 3, 1.5, "1", NaN]) {
      assert.throws(() => f.store.appendAgent({ ...follow, choices: ["A", "B"], recommend }), invalid);
    }
    assert.deepEqual(f.store.snapshot(), before);
  } finally {
    f.close();
  }
});

test("a human resolve takes effect and the agent can reopen it", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    const pending = f.store.beginHumanDelivery({
      id: created.id,
      kind: "resolve",
      expectedRevision: created.revision,
      now: 2,
    });
    const resolved = f.store.finishHumanDelivery({ messageId: pending.message.id, status: "submitted", now: 3 });
    assert.equal(resolved.request.status, "resolved");

    const reopened = f.store.appendAgent({ id: created.id, origin: owner, body: "I still need one detail", now: 4 });
    assert.equal(reopened.request.status, "unread");
    assert.equal(reopened.request.resolved_at, null);
  } finally {
    f.close();
  }
});

test("stale UI revisions are rejected", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    f.store.appendAgent({ id: created.id, origin: owner, body: "Update", now: 2 });
    assert.throws(
      () => f.store.markRead({ id: created.id, expectedRevision: created.revision, now: 3 }),
      (error) => error instanceof ConflictError,
    );
  } finally {
    f.close();
  }
});

test("agent commands are fenced by app and foreground pid", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    assert.throws(
      () => f.store.appendAgent({ id: created.id, origin: { ...owner, pid: 202 }, body: "Wrong session", now: 2 }),
      (error) => error.code === "wrong_owner",
    );
  } finally {
    f.close();
  }
});

test("failed delivery preserves state and draft", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    f.store.setDraft({ id: created.id, body: "Partial answer", expectedRevision: 0, now: 2 });
    const pending = f.store.beginHumanDelivery({
      id: created.id,
      kind: "message",
      body: "Partial answer",
      expectedRevision: created.revision,
      now: 3,
    });
    f.store.finishHumanDelivery({ messageId: pending.message.id, status: "failed", now: 4 });
    assert.equal(f.store.request(created.id).status, "unread");
    assert.equal(f.store.getDraft(created.id).body, "Partial answer");
  } finally {
    f.close();
  }
});

test("delivery reservation rejects a second stale reply", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    f.store.beginHumanDelivery({ id: created.id, kind: "message", body: "First", expectedRevision: created.revision, now: 2 });
    assert.throws(
      () => f.store.beginHumanDelivery({ id: created.id, kind: "message", body: "Second", expectedRevision: created.revision, now: 3 }),
      (error) => error instanceof ConflictError,
    );
  } finally {
    f.close();
  }
});

test("delivery finalization does not overwrite a newer agent follow-up", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    const pending = f.store.beginHumanDelivery({ id: created.id, kind: "message", body: "Answer", expectedRevision: created.revision, now: 2 });
    f.store.appendAgent({ id: created.id, origin: owner, body: "Newer follow-up", now: 3 });
    const finished = f.store.finishHumanDelivery({ messageId: pending.message.id, status: "submitted", now: 4 });
    assert.equal(finished.request.status, "unread");
    assert.equal(finished.request.unread, 1);
  } finally {
    f.close();
  }
});

test("submitted delivery preserves a draft edited after reservation", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    const firstDraft = f.store.setDraft({ id: created.id, body: "Answer", expectedRevision: 0, now: 2 });
    const pending = f.store.beginHumanDelivery({ id: created.id, kind: "message", body: "Answer", expectedRevision: created.revision, now: 3 });
    f.store.setDraft({ id: created.id, body: "New text", expectedRevision: firstDraft.revision, now: 4 });
    f.store.finishHumanDelivery({ messageId: pending.message.id, status: "submitted", now: 5 });
    assert.equal(f.store.getDraft(created.id).body, "New text");
  } finally {
    f.close();
  }
});

test("notification claims are atomic and exclude the open request", () => {
  const f = fixture();
  try {
    const first = f.store.createRequest({ origin: owner, title: "One", body: "First", now: 1 });
    const second = f.store.createRequest({ origin: owner, title: "Two", body: "Second", now: 2 });
    const claimed = f.store.claimNotifications({ openRequest: first.id });
    assert.deepEqual(claimed.map((row) => row.request_id), [second.id]);
    assert.deepEqual(f.store.claimNotifications(), []);
  } finally {
    f.close();
  }
});

test("draft saves publish only presence changes, leaving the request and notifications alone", () => {
  const f = fixture();
  try {
    const { store } = f;
    const created = store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    const { id, revision } = created;
    store.claimNotifications();
    const check = (body, expected, now) => {
      store.setDraft({ id, body, now });
      assert.equal(store.currentRevision(), expected);
      assert.equal(Number(readFileSync(store.revisionPath, "utf8")), expected);
      assert.equal(store.thread(id).draft.body, body);
      assert.deepEqual(store.request(id), created);
      assert.deepEqual(store.claimNotifications(), []);
    };
    check("", revision, 2);
    check("typing", revision + 1, 3);
    check("edited", revision + 1, 4);
    assert.throws(() => store.setDraft({ id, body: "", expectedRevision: 0 }), ConflictError);
    assert.equal(store.currentRevision(), revision + 1);
    check("", revision + 2, 5);
    check("", revision + 2, 6);
    check("new draft", revision + 3, 7);
    assert.equal(store.markRead({ id, expectedRevision: revision }).status, "waiting-human");
  } finally {
    f.close();
  }
});

test("a draft presence change does not invalidate an in-flight delivery", () => {
  const f = fixture();
  try {
    const { store } = f;
    const { id } = store.createRequest({ origin: owner, title: "Question", body: "Need input" });
    const pending = store.beginHumanDelivery({ id, kind: "message", body: "Answer" });
    store.setDraft({ id, body: "Next answer" });
    const finished = store.finishHumanDelivery({ messageId: pending.message.id, status: "submitted" });
    assert.equal(finished.request.status, "waiting-agent");
    assert.equal(store.getDraft(id).body, "Next answer");
  } finally {
    f.close();
  }
});

test("retiring hides requests but keeps history until it is old", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    assert.deepEqual(f.store.retireRequests([created.id], { now: 10, keepMs: 100 }), { retired: 1, removed: 0 });
    const kept = f.store.thread(created.id);
    assert.equal(kept.status, "resolved");
    assert.equal(kept.messages.length, 1);
    const images = join(dirname(f.store.path), "attachments", created.id);
    mkdirSync(images, { recursive: true });
    writeFileSync(join(images, "1.png"), "png");
    assert.deepEqual(f.store.retireRequests([], { now: 200, keepMs: 100 }), { retired: 0, removed: 1 });
    assert.equal(f.store.thread(created.id), null);
    assert.equal(existsSync(images), false);
  } finally {
    f.close();
  }
});

test("a human resolve leaves the draft alone", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    f.store.setDraft({ id: created.id, body: "half-written reply", now: 2 });
    const pending = f.store.beginHumanDelivery({ id: created.id, kind: "resolve", expectedRevision: null, now: 3 });
    f.store.finishHumanDelivery({ messageId: pending.message.id, status: "submitted", now: 4 });
    assert.equal(f.store.getDraft(created.id).body, "half-written reply");
  } finally {
    f.close();
  }
});

test("a human resolve that fails to reach the agent leaves the request open", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    const pending = f.store.beginHumanDelivery({ id: created.id, kind: "resolve", expectedRevision: null, now: 2 });
    const failed = f.store.finishHumanDelivery({ messageId: pending.message.id, status: "failed", now: 3 });
    assert.equal(failed.request.status, "unread");
  } finally {
    f.close();
  }
});

test("a reply Herdr Core is still holding is not reconciled under its send", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    const pending = f.store.beginHumanDelivery({
      id: created.id,
      kind: "message",
      body: "Yes",
      expectedRevision: created.revision,
      now: 2,
    });
    // Another CLI run while the send is still waiting for the person's draft.
    assert.equal(f.store.reconcilePending({ now: 2 + SEND_TIMEOUT }), 0);
    const done = f.store.finishHumanDelivery({ messageId: pending.message.id, status: "submitted", now: 3 + SEND_TIMEOUT });
    assert.equal(done.message.delivery_status, "submitted");
  } finally {
    f.close();
  }
});

test("a delivery whose sender died is reconciled as unknown", () => {
  const f = fixture();
  try {
    const created = f.store.createRequest({ origin: owner, title: "Question", body: "Need input", now: 1 });
    const pending = f.store.beginHumanDelivery({
      id: created.id,
      kind: "message",
      body: "Yes",
      expectedRevision: created.revision,
      now: 2,
    });
    assert.equal(f.store.reconcilePending({ now: 2 + RECONCILE_AFTER }), 1);
    assert.throws(
      () => f.store.finishHumanDelivery({ messageId: pending.message.id, status: "submitted", now: 3 + RECONCILE_AFTER }),
      ConflictError,
    );
  } finally {
    f.close();
  }
});
