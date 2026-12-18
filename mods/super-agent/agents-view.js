// Super Agent's sidebar, menus and thread lifecycle. The list itself follows
// Herdr's sheet-side/agents.js in agent-list.js.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, machines, run, settings, theme, shared, setShared, openOverlay, closeOverlay, nextCommand, props, layout, notify, playSound, hc, checking, setBadge, exec, window as appWindow } from "herdr";
import { FeedbackDialog, FEEDBACK_URL } from "./feedback.js";
import { AgentList } from "./agent-list.js";
import { InboxClient } from "./inbox-client.js";
import { HEARTBEAT } from "./thread-bar.js";
import { RequestCycle, bindingLive, needsReply, requestAvailable, sidebarRequest } from "./request-navigation.js";

const listedTerminals = () => new Map(terminals().map(terminal => [terminal.address, terminal]));

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// The rail's expand button uses the width remembered by the shipped sidebar.
function expandSidebar() {
  const width = shared(JSON.stringify(["sidebar.width", shared("layout")])) ?? shared("sidebar.width");
  run("layout.resize", { id: "sidebar", px: width >= 160 ? width : 268 });
}

const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];

export class AgentsController {
  // Commands reach every shown copy. Share one dialog and one opener across copies
  // of this mod, not across restarts. A hidden thread keeps its own live editor.
  static cycle = new RequestCycle();
  static feedback = new FeedbackDialog();
  static opening = null;
  static shownThread = null;

  init(_props, cx) {
    this.options = props() ?? {};
    if (this.options.feedback) return;
    this.client = new InboxClient(this.options);
    if (this.options.sortMenu || this.options.agentMenu || this.options.enableConfirm || this.options.disableConfirm) return;
    this.inbox = { revision: 0, requests: [], sessions: [], pendingEnablements: [] };
    this.list = new AgentList(cx, !checking(), this);
    this.missingSince = new Map();
    // Terminal → "enable" or "disable", while that command runs (the agent menu shows it).
    this.toggling = new Map();
    this.startedAt = Date.now();
    this.badge = null;
    // `herdr-app check` runs init for real: claiming notifications would eat their toasts, and
    // follow-herdr could rewrite a layout. Draw the empty sidebar and do nothing else.
    if (checking()) return;
    cx.spawn(async (cx) => {
      await this.refresh(cx, true);
      for (;;) {
        await this.client.waitForChange();
        await this.refresh(cx, true);
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "feedback") {
          AgentsController.feedback.show(this.options.mod, openOverlay);
          continue;
        }
        // Sent by a thread terminal on Esc: hide it, keep it running.
        if (command.startsWith("hide-")) {
          this.hideThread(command.slice(5));
          continue;
        }
        // From the enable and disable dialogs, which close at once: Herdr Core may hold the
        // message for up to a minute while the agent's prompt has unsent text.
        if (command.startsWith("enable-") || command.startsWith("disable-")) {
          const [action, ...rest] = command.split("-");
          cx.spawn(async (cx) => this.toggle(action, rest.join("-"), cx));
          continue;
        }
        // Only explicit actions change threads, never an inbox refresh.
        if (command === "next-request" || command.startsWith("open-")) {
          const id = command === "next-request" ? null : command.slice(5);
          cx.spawn(async (cx) => this.showThread(id, cx));
        }
      }
    });
    // Once a start: rebuild a Super Agent layout Herdr's update left behind, and say what it
    // could not follow. The same warning shows once per Herdr version.
    cx.spawn(async (cx) => {
      await cx.sleep(5000);
      let result;
      try {
        result = await this.client.followHerdr();
      } catch (error) {
        // A failed layout exits 1 but still reports; anything else is shown once per message.
        result = error.payload?.layouts ? error.payload : { herdr: null, layouts: [], warnings: [`Super Agent could not check whether its layout follows Herdr: ${error.message}`] };
      }
      // A rebuild or rename is news each time; a warning that needs the person once per Herdr version.
      const rebuilt = new Set(result.layouts.filter((item) => ["updated", "refreshed", "retitled"].includes(item.state)).map((item) => item.layout));
      const news = result.warnings.filter((body) => [...rebuilt].some((name) => body.startsWith(`${name} was rebuilt`) || body.startsWith(`${name} now shows`)));
      const warnings = result.warnings.filter((body) => !news.includes(body));
      const seen = `${result.herdr}:${warnings.join("|")}`;
      const fresh = warnings.length && localStorage.getItem("followNotice") !== seen;
      if (fresh) localStorage.setItem("followNotice", seen);
      for (const body of news) notify({ title: "Super Agent follows Herdr", body, level: "info" });
      for (const body of fresh ? warnings : []) notify({ title: "Super Agent and Herdr", body, level: "warning" });
    });
    cx.timer.every(5000, (cx) => {
      if (this.error) cx.spawn(async (cx) => this.refresh(cx, true));
      cx.spawn(async (cx) => this.prune(cx));
      // A request's agent can come and go without the inbox changing.
      this.updateBadge();
      cx.notify();
    });
  }

  // The Dock badge (macOS): how many requests wait on the person. Set only when it changes.
  updateBadge() {
    const listed = listedTerminals();
    const waiting = this.inbox.requests.filter(
      (request) => needsReply(request) && requestAvailable(request, listed),
    ).length;
    const text = waiting ? String(waiting) : null;
    if (text === this.badge) return;
    this.badge = text;
    setBadge(text);
  }

  close() {
    if (this.options.feedback) AgentsController.feedback.closed(this.options.overlay);
    if (AgentsController.opening === this) AgentsController.opening = null;
    if (this.badge) setBadge(null);
  }

  async toggle(action, terminal, cx) {
    if (this.toggling.has(terminal)) return;
    this.toggling.set(terminal, action);
    cx.notify();
    try {
      await (action === "enable" ? this.client.enable(terminal) : this.client.disable(terminal));
    } catch (error) {
      const agent = agents().find((item) => item.address === terminal);
      const name = agent?.space_name || agent?.tab_name || agent?.program?.name || terminal;
      notify({
        title: `Super Agent was not ${action}d for ${name}`,
        body: error.message,
        level: "error",
      });
    } finally {
      this.toggling.delete(terminal);
      await this.refresh(cx, false);
    }
  }

  async snapshot() {
    const snapshot = await this.client.snapshot();
    return { ...snapshot, requests: snapshot.requests.map(sidebarRequest) };
  }

  async refresh(cx, alerts) {
    try {
      const next = await this.snapshot();
      const changed = next.revision !== this.inbox.revision;
      let notifications = [];
      if (alerts && changed) notifications = (await this.client.claimNotifications(null)).notifications;
      if (changed) this.inbox = next;
      // A thread on screen is being read: no toast for it, and new messages count as read.
      this.loaded = true;
      const listed = listedTerminals();
      notifications = notifications.filter((item) => {
        if (this.onScreen(item.request_id)) return false;
        const request = next.requests.find((candidate) => candidate.id === item.request_id);
        return request && requestAvailable(request, listed);
      });
      for (const request of this.inbox.requests) {
        if (request.status === "unread" && this.onScreen(request.id)) await this.client.read(request).catch(() => {});
      }
      for (const item of notifications) {
        notify({
          title: item.title,
          body: item.body,
          level: "warning",
          action: { name: `${this.options.mod}.open-${item.request_id}` },
        });
        if (settings().sounds?.enabled !== false) playSound("blocked");
      }
      this.error = null;
      this.updateBadge();
    } catch (error) {
      this.error = error.message;
    }
    cx.notify();
  }

  async prune(cx) {
    if (Date.now() - this.startedAt < 10000 || this.pruning) return;
    await this.endFinishedThreads();
    const requests = this.inbox.requests.filter((request) => request.status !== "resolved");
    if (!requests.length) return;
    const local = machines().find((machine) => machine.name == null);
    if (!local || local.layout !== "ready") {
      this.missingSince.clear();
      return;
    }
    this.pruning = true;
    try {
      const listed = listedTerminals();
      for (const request of requests) {
        if (requestAvailable(request, listed)) {
          this.missingSince.delete(request.id);
          continue;
        }
        const since = this.missingSince.get(request.id) ?? Date.now();
        this.missingSince.set(request.id, since);
        if (Date.now() - since < 10000) continue;
        this.hideThread(request.id);
        const thread = this.threadTerminal(request.id);
        if (thread) await hc(["kill", thread]).catch(() => {});
      }
    } catch (error) {
      this.error = error.message;
      cx.notify();
    } finally {
      this.pruning = false;
    }
  }

  // The live terminal running a request's thread, if any.
  threadTerminal(requestId) {
    return terminals().find((terminal) => terminal.labels?.["super-agent.request"] === requestId && terminal.state === "live")?.address ?? null;
  }

  // The name the sidebar shows for a request's agent.
  agentName(request) {
    const agent = agents().find((item) => item.address === request.origin_terminal);
    return agent?.space_name || agent?.tab_name || agent?.program?.name || request.origin_app;
  }

  // A row or toast supplies an ID; Next request selects from a fresh snapshot.
  async showThread(id, cx) {
    if (AgentsController.opening) return;
    AgentsController.opening = this;
    try {
      const next = id === null;
      const inbox = next ? await this.snapshot() : this.inbox;
      const listed = listedTerminals();
      const request = next
        ? AgentsController.cycle.next(inbox.requests, listed)
        : inbox.requests.find(item => item.id === id);
      if (next && !request) notify({ title: "No requests need your reply", level: "info" });
      if (!request || request.status === "resolved" || !requestAvailable(request, listed)) return;
      const agent = this.agentName(request);
      let address = this.threadTerminal(request.id);
      // The app's terminal list can lag core by a moment after a thread ends; ask core.
      if (address && !(await this.isLive(address))) address = null;
      if (!address) {
        const result = await hc([
          "run", "--bg", "--json", "--no-parent", "--rm",
          "--name", `sa-${request.id.replace(/^req_/, "").slice(0, 8)}`,
          "--label", `super-agent.request=${request.id}`,
          "--", this.client.node, "--no-warnings=ExperimentalWarning", this.client.cli, "thread", request.id, "--agent-name", agent,
        ]);
        if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not start the thread terminal.");
        address = JSON.parse(result.stdout).address;
        // The app hears about a new terminal shortly after core starts it.
        for (let i = 0; i < 60 && !terminals().some((terminal) => terminal.address === address); i += 1) await cx.sleep(50);
      }
      // Don't switch away from the current editor if the target changed or disappeared
      // while its terminal was starting. Closing the old dialog does not end its terminal.
      const current = this.inbox.revision > inbox.revision
        ? this.inbox.requests.find(item => item.id === request.id)
        : request;
      const live = listedTerminals();
      if (!current || current.status === "resolved" || (next && !needsReply(current)) || !requestAvailable(current, live)) return;
      if (live.get(address)?.state !== "live") throw new Error("The thread terminal is not available.");
      if (AgentsController.shownThread) this.hideThread(AgentsController.shownThread.id);
      const overlay = openOverlay({
        kind: "dialog",
        key: `super-agent-${request.id}`,
        width: 760,
        height: 0.8,
        layout: {
          type: "column",
          children: [
            {
              type: "block",
              size: { px: 30 },
              content: {
                mod: this.options.mod,
                props: { role: "thread-bar", mod: this.options.mod, node: this.options.node, request: request.id, title: request.title, agent, terminal: address },
              },
            },
            { type: "block", content: { terminal: address } },
          ],
        },
      });
      AgentsController.shownThread = { id: request.id, overlay };
      AgentsController.cycle.opened(request.id);
      if (current.status === "unread") await this.client.read(current).catch(() => {});
      this.error = null;
    } catch (error) {
      this.error = error.message;
    } finally {
      if (AgentsController.opening === this) AgentsController.opening = null;
      cx.notify();
    }
  }

  // Whether a thread's dialog is open: its header bar's heartbeat is recent.
  onScreen(requestId) {
    const at = shared(`${this.options.mod}.visible`)?.[requestId] ?? 0;
    return Date.now() - at < 2 * HEARTBEAT;
  }

  async isLive(address) {
    const result = await hc(["get", address, "--json"]).catch(() => null);
    if (result?.code !== 0) return false;
    try {
      return JSON.parse(result.stdout).state === "live";
    } catch {
      return false;
    }
  }

  hideThread(requestId) {
    const shown = AgentsController.shownThread;
    if (shown?.id !== requestId) return;
    AgentsController.shownThread = null;
    try { closeOverlay(shown.overlay); } catch {}
    // A follow-up to the previous thread must not count as read during its last heartbeat.
    const key = `${this.options.mod}.visible`;
    const visible = shared(key);
    if (visible?.[requestId]) {
      const { [requestId]: removed, ...remaining } = visible;
      setShared(key, remaining);
    }
  }

  // Ends thread terminals whose request is no longer active (resolved, retired, or gone).
  async endFinishedThreads() {
    if (!this.loaded) return;
    const active = new Set(this.inbox.requests.filter((request) => request.status !== "resolved").map((request) => request.id));
    for (const terminal of terminals()) {
      const requestId = terminal.labels?.["super-agent.request"];
      if (!requestId || terminal.state !== "live" || active.has(requestId)) continue;
      this.hideThread(requestId);
      await hc(["kill", terminal.address]).catch(() => {});
    }
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  agentMenu(t) {
    const item = this.options.agentMenu;
    const label = !item.supported
      ? "Super Agent unavailable"
      : item.busy
        ? `${item.busy === "enable" ? "Enabling" : "Disabling"}: waiting for the agent…`
        : item.enabled
        ? "Disable Super Agent"
        : item.pending
          ? "Send instructions again"
          : "Enable Super Agent";
    return h_flex()
      .id("super-agent-enable")
      .size_full()
      .p(7)
      .gap(9)
      .items_center()
      .bg(t.popover)
      .text_color(!item.supported || item.busy ? t.muted : t.foreground)
      .when(item.supported && !item.busy, (el) => el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => {
          closeOverlay(props().overlay);
          openOverlay({
            mod: this.options.mod,
            kind: "dialog",
            modal: true,
            width: 430,
            height: 250,
            props: item.enabled
              ? { ...this.options, agentMenu: null, disableConfirm: { terminal: item.terminal, name: item.name } }
              : { ...this.options, agentMenu: null, enableConfirm: { terminal: item.terminal, name: item.name } },
          });
        }))
      .child(div()
        .size(26)
        .flex_none()
        .rounded(7)
        .border(1)
        .border_color("#2453a6")
        .bg("#c8102e")
        .text_color("#ffd54a")
        .font_bold()
        .flex()
        .items_center()
        .justify_center()
        .child("S"))
      .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(12.5).child(label));
  }

  dialogButton(t, id, label, primary, action) {
    return div()
      .id(id)
      .h(31)
      .px(13)
      .rounded(7)
      .flex()
      .items_center()
      .justify_center()
      .cursor_pointer()
      .bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .hover((s) => s.bg(primary ? t.accent : t.hover))
      .on_click(action)
      .child(label);
  }

  feedbackConfirm(t) {
    const { overlay } = this.options;
    const open = (_event, cx) => cx.spawn(async (cx) => {
      const opened = await AgentsController.feedback.confirm(overlay, cx, appWindow()?.platform, exec);
      if (opened) closeOverlay(overlay);
      if (opened === false) {
        this.feedbackFailed = true;
        cx.notify();
      }
    });
    return v_flex().size_full().p(18).gap(10).bg(t.popover).text_size(13)
      .child(div().text_size(17).font_semibold().text_color(t.foreground)
        .child(this.feedbackFailed ? "Couldn’t open GitHub. Open this link in your browser:" : "Give feedback on GitHub?"))
      .child(div().text_color(t.muted).child("Issues are public. Leave out private code, paths, names, requests and credentials. Super Agent sends no report."))
      .child(div().text_color(t.foreground).child(FEEDBACK_URL))
      .child(div().flex_1())
      .child(h_flex().justify_end().gap(8)
        .child(this.dialogButton(t, "feedback-close", this.feedbackFailed ? "Close" : "Cancel", false, () => closeOverlay(overlay)))
        .when(!this.feedbackFailed, el => el.child(this.dialogButton(t, "feedback-open", "Open GitHub", true, open))));
  }

  enableConfirm(t, cx) {
    const target = this.options.enableConfirm;
    const overlay = props().overlay;
    return v_flex()
      .size_full()
      .p(18)
      .gap(12)
      .bg(t.popover)
      .text_size(13)
      .child(div().text_size(17).font_semibold().text_color(t.foreground).child("Enable Super Agent?"))
      // The sidebar's label can carry the agent's session title: one line, cut short.
      .child(div().w_full().min_w(0).truncate().font_semibold().text_color(t.foreground).child(target.name))
      .child(div().text_color(t.muted).child("Super Agent will tell this agent how to open requests. While it is enabled, answer its questions in request threads instead of typing into its terminal."))
      .child(div().flex_1())
      .child(h_flex().justify_end().gap(8)
        .child(this.dialogButton(t, "super-agent-enable-cancel", "Cancel", false, () => closeOverlay(overlay)))
        .child(this.dialogButton(t, "super-agent-enable-confirm", "Enable", true, () => {
          closeOverlay(overlay);
          run(`${this.options.mod}.enable-${target.terminal}`);
        })));
  }

  disableConfirm(t, cx) {
    const target = this.options.disableConfirm;
    const overlay = props().overlay;
    const button = (id, label, destructive, action) => div()
      .id(id)
      .h(31)
      .px(13)
      .rounded(7)
      .flex()
      .items_center()
      .justify_center()
      .cursor_pointer()
      .bg(destructive ? t.blocked : t.raised)
      .text_color(destructive ? t.background : t.foreground)
      .hover((s) => s.bg(destructive ? "#e5484d" : t.hover))
      .on_click(action)
      .child(label);
    return v_flex()
      .size_full()
      .p(18)
      .gap(12)
      .bg(t.popover)
      .text_size(13)
      .child(div().text_size(17).font_semibold().text_color(t.foreground).child("Disable Super Agent?"))
      .child(div().w_full().min_w(0).truncate().font_semibold().text_color(t.foreground).child(target.name))
      .child(div().text_color(t.muted).child("The agent is told to stop using Super Agent first. Its active requests are retired and hidden, and every later Super Agent command is rejected until you enable this session again."))
      .child(div().flex_1())
      .child(h_flex().justify_end().gap(8)
        .child(button("super-agent-disable-cancel", "Cancel", false, () => closeOverlay(overlay)))
        .child(button("super-agent-disable-confirm", "Disable", true, () => {
          closeOverlay(overlay);
          run(`${this.options.mod}.disable-${target.terminal}`);
        })));
  }

  // State is a colored mark, in the agents list's own colors: a filled "needs you" dot for a
  // new message, a "needs you" ring once read, a "working" ring while the agent has the turn.
  requestRow(t, request, branch) {
    const unread = request.status === "unread";
    const waitingHuman = request.status === "waiting-human";
    const color = unread || waitingHuman ? t.blocked : t.working;
    const label = unread ? "New message" : waitingHuman ? "Needs your reply" : "Waiting for the agent";
    return h_flex()
      .id(`request-${request.id}`)
      .pl(28)
      .pr(8)
      .h(29)
      .flex_none()
      .gap(8)
      .items_center()
      .rounded(8)
      .cursor_pointer()
      .hover((el) => el.bg(t.hover))
      .tooltip(label)
      .on_click((_event, cx) => cx.spawn(async (cx) => this.showThread(request.id, cx)))
      .child(div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(branch), (el) => el.border_l(1.5).border_color(t.input))
        .when(branch === "└" || branch === "├", (el) => el.border_b(1.5).rounded_bl(6)))
      .child(unread
        ? div().size(8).flex_none().rounded(4).bg(color)
        : div().size(8).flex_none().rounded(4).border(1.5).border_color(color))
      .child(div().flex_1().min_w(0).truncate()
        .when(unread, (el) => el.font_semibold())
        .text_color(unread || waitingHuman ? t.foreground : t.muted)
        .child(request.title))
      .when(request.hasDraft, el => el.child(div().flex_none().text_size(11).text_color(t.muted).child("Draft")));
  }

  // Take one snapshot for both the status marks and the request rows. Never
  // offer enablement for a child terminal, even if it has a pinned agent row.
  agentItems(all) {
    const listed = new Map(all.map(terminal => [terminal.address, terminal]));
    const items = new Map();
    for (const terminal of all) {
      if (terminal.parent || terminal.state !== "live" || terminal.address.includes("/")) continue;
      items.set(terminal.address, { requests: [], enabled: false, pending: false, needsYou: false });
    }
    for (const session of this.inbox.sessions) {
      const item = items.get(session.terminal);
      if (item && session.enabled && bindingLive(listed.get(session.terminal), session.app, session.pid)) item.enabled = true;
    }
    for (const pending of this.inbox.pendingEnablements) {
      const item = items.get(pending.terminal);
      if (item && bindingLive(listed.get(pending.terminal), pending.app, pending.pid)) item.pending = true;
    }
    for (const request of this.inbox.requests) {
      const item = items.get(request.origin_terminal);
      if (!item || request.status === "resolved" || !requestAvailable(request, listed)) continue;
      item.requests.push(request);
      if (needsReply(request)) item.needsYou = true;
    }
    return items;
  }

  openAgentMenu(agent, name, item) {
    const app = agent.report?.app ?? agent.app ?? agent.program?.key;
    openOverlay({
      mod: this.options.mod,
      kind: "popup",
      width: 230,
      height: 50,
      props: {
        ...this.options,
        agentMenu: {
          terminal: agent.address,
          name,
          supported: ["pi", "claude-code", "codex"].includes(app),
          enabled: item.enabled,
          pending: item.pending,
          busy: this.toggling.get(agent.address) ?? null,
        },
      },
    });
  }

  badgeMark(t, enabled) {
    return div().h(17).px(5).rounded(5).flex_none().text_size(9.5).font_semibold()
      .bg(enabled ? "#c8102e" : t.raised)
      .when(enabled, badge => badge.border(1).border_color("#2453a6"))
      .text_color(enabled ? "#ffd54a" : t.dim)
      .tooltip(enabled ? "Super Agent enabled" : "Super Agent is waiting for registration")
      .child(enabled ? "S" : "…");
  }

  railCount(t, item) {
    const color = item.needsYou ? t.blocked : t.working;
    return h_flex().min_w(14).h(16).px(2).rounded(5).bg(color + "26").text_size(10).text_color(color)
      .items_center().justify_center().child(String(item.requests.length));
  }

  render(cx) {
    const t = theme();
    if (this.options.feedback) return this.feedbackConfirm(t);
    if (this.options.sortMenu) return this.sortMenu(t);
    if (this.options.agentMenu) return this.agentMenu(t);
    if (this.options.enableConfirm) return this.enableConfirm(t, cx);
    if (this.options.disableConfirm) return this.disableConfirm(t, cx);
    const collapsed = narrow();
    const sort = sortOf();
    const all = terminals();
    const items = this.agentItems(all);
    const list = agents();
    const needs = sort.id === "grouped"
      ? list.filter(agent => agent.status === "blocked" || items.get(agent.address)?.needsYou).length : 0;
    const heading = h_flex().gap(6).items_center().child("Agents")
      .when(list.length > 0, el => el.child(div().opacity(0.8).child(String(list.length))))
      .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "needs" : "need"} you`)));
    return v_flex().size_full().min_h(0).text_size(13)
      .when(!collapsed, el => el.child(h_flex().h(30).flex_none().px(8).mx(8).mt(6).items_center().justify_between()
        .text_size(11.5).font_medium().text_color(t.dim).child(heading)
        .child(h_flex().id("ag-sort").size(26).items_center().justify_center().rounded(7)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
          .on_click(() => openOverlay({ mod: this.options.mod, kind: "popup", width: 200, height: 140, props: { ...this.options, sortMenu: true } }))
          .tooltip(`Sort agents: ${sort.label}`)
          .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(15)))))
      .when(Boolean(this.error) && !collapsed, el => el.child(
        div().mx(12).mb(6).p(8).rounded(7).bg(t.blocked + "18").text_size(11).text_color(t.blocked).child(this.error)))
      .when(list.length === 0 && !collapsed, el => el.child(div().px(16).text_size(12).line_height("18px").text_color(t.dim)
        .tooltip("Older versions and agents inside tmux may not report it.")
        .child("Agents show up here once they report their status.")))
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8)
        .overflow_y_scrollbar().mode("hover").children(this.list.rows(t, collapsed, items, all, list)))
      .when(collapsed, el => el.child(h_flex().h(28).flex_none().items_center().justify_center()
        .child(div().id("collapse").text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Expand sidebar")
          .on_click(expandSidebar).child("»"))));
  }
}
