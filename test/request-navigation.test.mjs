import assert from "node:assert/strict";
import test from "node:test";
import { RequestCycle, sidebarRequest } from "../mods/super-agent/request-navigation.js";

function terminal(address, pid, extra = {}) {
  return [address, { address, state: "live", status: "working", report: { app: "pi" }, foreground: { pid }, ...extra }];
}

function request(id, status = "unread", origin = "t1", pid = 101) {
  return { id, status, origin_terminal: origin, origin_app: "pi", origin_pid: pid };
}

test("Next cycles across agents and requests even when reading reorders the inbox", () => {
  const cycle = new RequestCycle();
  const listed = new Map([terminal("t1", 101), terminal("t2", 202)]);
  let rows = [request("a"), request("b", "waiting-human"), request("c", "unread", "t2", 202)];
  for (const id of ["a", "b", "c", "a", "b", "c"]) {
    const selected = cycle.next(rows, listed);
    assert.equal(selected.id, id);
    cycle.opened(id);
    rows = [{ ...selected, status: "waiting-human" }, ...rows.filter(row => row !== selected)];
  }
});

test("a row or toast counts as a visit, new arrivals don't cut the line, and removed requests drop out", () => {
  const cycle = new RequestCycle();
  const listed = new Map([terminal("t1", 101)]);
  cycle.opened("a");
  const rows = [request("a"), request("b"), request("c"), request("d")];
  assert.equal(cycle.next(rows, listed).id, "b");
  cycle.opened("b");
  const changed = [request("e"), request("a"), request("b"), request("c", "waiting-agent"), request("d")];
  assert.equal(cycle.next(changed, listed).id, "d");
  // An unsuccessful open doesn't consume the request.
  assert.equal(cycle.next(changed, listed).id, "d");
  cycle.opened("d");
  assert.equal(cycle.next([request("e"), request("d")], listed).id, "e");
  cycle.opened("e");
  assert.equal(cycle.next([request("e")], listed).id, "e");
});

test("Next skips unavailable origins, children, remote agents and non-actionable requests", () => {
  const cycle = new RequestCycle();
  const listed = new Map([
    terminal("t1", 101),
    terminal("t2", 101, { parent: "t1" }),
    terminal("t3", 101, { state: "exited" }),
    terminal("t4", 101, { report: { app: "codex" } }),
    terminal("t5", 101, { status: null }),
    terminal("remote/t6", 101),
  ]);
  const skipped = [
    request("resolved", "resolved"),
    request("sent", "waiting-agent"),
    request("replaced", "unread", "t1", 999),
    ...["missing", "t2", "t3", "t4", "t5", "remote/t6"].map(address => request(address, "waiting-human", address)),
  ];
  assert.equal(cycle.next(skipped, listed), undefined);
  assert.equal(cycle.next([...skipped, request("live")], listed).id, "live");
  listed.delete("t1");
  assert.equal(cycle.next([request("live")], listed), undefined);
});

test("the sidebar retains only draft presence, not private text or thread history", () => {
  const row = request("a");
  for (const draft of [null, { body: "" }, { body: "private text", revision: 3 }]) {
    assert.deepEqual(sidebarRequest({ ...row, draft, messages: [{ body: "private" }] }), {
      ...row, hasDraft: Boolean(draft?.body),
    });
  }
});
