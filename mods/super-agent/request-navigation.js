// The sidebar only needs the presence of a draft, not the text or thread history.
export function sidebarRequest({ draft, messages, ...request }) {
  return { ...request, hasDraft: Boolean(draft?.body) };
}

export function bindingLive(terminal, app, pid) {
  const currentApp = terminal?.report?.app ?? terminal?.app ?? terminal?.program?.key ?? null;
  return Boolean(terminal?.state === "live" && terminal.status &&
    currentApp === app && terminal.foreground?.pid === pid);
}

export function requestAvailable(request, listed) {
  const terminal = listed.get(request.origin_terminal);
  return bindingLive(terminal, request.origin_app, request.origin_pid) &&
    !terminal.parent && !terminal.address.includes("/");
}

export function needsReply(request) {
  return request.status === "unread" || request.status === "waiting-human";
}

// Reading a request moves it to the front of the snapshot. Keep a queue of IDs instead
// of following that order (or the rendered rows, which can be folded or on the rail).
export class RequestCycle {
  constructor() {
    this.queue = [];
    this.last = null;
  }

  next(requests, listed) {
    const waiting = new Map();
    for (const request of requests) {
      if (needsReply(request) && requestAvailable(request, listed)) waiting.set(request.id, request);
    }
    // Keep everyone's place, append newcomers, then move the last open thread to the
    // back. A row or toast may have opened it before the first palette action.
    const ids = new Set([...this.queue, ...waiting.keys()]);
    this.queue = [...ids].filter(id => waiting.has(id) && id !== this.last);
    if (waiting.has(this.last)) this.queue.push(this.last);
    return waiting.get(this.queue[0]);
  }

  opened(id) {
    this.last = id;
  }
}
