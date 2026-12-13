// One request's conversation in a terminal: messages print once into native scrollback,
// and pi-tui's Editor stays pinned below them for the reply. Esc only hides the overlay
// showing this terminal; the thread ends when the agent resolves the request (or it is
// retired). /resolve (or the header's ✓) resolves it; the agent can reopen it.
//
// pi-tui (vendored in ../vendor) owns key decoding, paste and editing. Its own renderer
// is not used: it hard-wraps every line, which would break copying a paragraph. So
// messages print as logical lines, word-wrapped by padding (wrap.mjs), and the editor's
// rendered rows are redrawn below them.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, watch } from "node:fs";
import { basename, dirname, join } from "node:path";
import * as pi from "../vendor/node_modules/@earendil-works/pi-tui/dist/index.js";
import { saveClipboardImage } from "./clipboard.mjs";
import { deliverInWorker } from "./delivery.mjs";
import { padWrap } from "./wrap.mjs";

const sgr = (open, close) => (text) => `\x1b[${open}m${text}\x1b[${close}m`;
const dim = sgr(2, 22);
const bold = sgr(1, 22);
const cyan = sgr(36, 39);
const red = sgr(31, 39);
const crlf = (text) => text.replace(/\r?\n/g, "\r\n");

const DRAFT_DELAY = 300;
const POLL = 2000;
// The APC marker pi-tui puts at its cursor; we place the hardware cursor there instead.
const PI_MARKER = /\x1b_pi:[^\x07]*\x07/g;
const CURSOR = "\x1b_pi:c\x07";

function deliveryNote(message) {
  if (message.delivery_status === "failed") return red("Not delivered. The agent may have exited, changed, or be blocked.");
  if (message.delivery_status === "unknown") return red("Delivery timed out; it may still arrive. Check the agent before sending again.");
  return null;
}

// Standard ANSI colours, so the person's Herdr theme decides the actual shades.
const MARKDOWN_THEME = {
  heading: sgr("1;36", "22;39"),
  link: sgr(4, 24),
  linkUrl: dim,
  code: cyan,
  codeBlock: (text) => text,
  codeBlockBorder: dim,
  quote: sgr(3, 23),
  quoteBorder: dim,
  hr: dim,
  listBullet: cyan,
  bold,
  italic: sgr(3, 23),
  strikethrough: sgr(9, 29),
  underline: sgr(4, 24),
};
// Wide enough that pi-tui never wraps a paragraph; padWrap wraps it instead. pi-tui pads
// every row to that width, so the padding is trimmed.
const UNWRAPPED = 10000;

/** Renders an agent's markdown as styled logical lines. Throws if pi-tui cannot. */
export function renderMarkdown(body) {
  return new pi.Markdown(body, 0, 0, MARKDOWN_THEME).render(UNWRAPPED)
    .map((line) => line.replace(/ +((?:\x1b\[[0-9;]*m)*)$/, "$1"))
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}

// Your messages sit on a shaded block, the agent's render as markdown; no per-message header.
const SHADE = "\x1b[48;5;236m";
const UNSHADE = "\x1b[49m";

// One shaded row per logical line, filled to the edge with erase-in-line. A row the text
// fills exactly is skipped: erasing there (pending wrap) would remove its last character.
function shaded(text, width) {
  return text.split("\n").map((line) => {
    const row = padWrap(` ${line}`, width);
    const used = pi.visibleWidth(row);
    return `${SHADE}${row}${used % width ? "\x1b[K" : ""}${UNSHADE}`;
  });
}

// Bodies print as logical lines, word-wrapped by padding rather than newlines, so copying
// a wrapped paragraph from the thread gives back one line. If markdown cannot render, the
// plain text is shown and `onError` hears why.
export function formatMessage(message, width = 100, onError = () => {}) {
  const lines = [];
  if (message.body) {
    if (message.author === "human") lines.push(...shaded(`\n${message.body}\n`, width));
    else {
      let text = message.body;
      try {
        text = renderMarkdown(message.body);
      } catch (error) {
        onError(error);
      }
      lines.push(...text.split("\n").map((line) => padWrap(line, width)));
    }
  }
  if (message.choices) {
    lines.push("");
    message.choices.forEach((choice, index) => {
      const number = index + 1;
      const recommendation = number === message.recommend ? cyan("  (recommended)") : "";
      lines.push(padWrap(`  ${cyan(number)}  ${choice.trim()}${recommendation}`, width));
    });
  }
  if (message.kind === "resolve" && message.delivery_status === "submitted") lines.push(dim("You resolved this request."));
  const note = deliveryNote(message);
  if (note) lines.push(note);
  return `${lines.join("\n")}\n\n`;
}

// Pasted images live beside the store, one folder per request, numbered in paste order:
// the draft keeps "[image N]" and the sent reply names the file, which agents can open.
const IMAGE_MARKER = /\[image (\d+)\]/g;

export function attachments(dbPath, id) {
  if (!dbPath) return null;
  const dir = join(dirname(dbPath), "attachments", id);
  const path = (n) => join(dir, `${n}.png`);
  return {
    path,
    next() {
      mkdirSync(dir, { recursive: true });
      const taken = readdirSync(dir).map((name) => Number.parseInt(name, 10)).filter(Number.isInteger);
      return Math.max(0, ...taken) + 1;
    },
    expand(text) {
      return text.replace(IMAGE_MARKER, (marker, n) => existsSync(path(n)) ? `[image ${n}: ${path(n)}]` : marker);
    },
  };
}

// Only /resolve is a command; pi-tui's file completion is not wanted here.
const COMMANDS = [{ value: "resolve", label: "/resolve", description: "Resolve this request" }];
const slashCommands = {
  triggerCharacters: ["/"],
  async getSuggestions(lines, cursorLine, cursorCol) {
    const before = lines[cursorLine].slice(0, cursorCol);
    if (cursorLine !== 0 || !/^\/\w*$/.test(before)) return null;
    const items = COMMANDS.filter((item) => item.value.startsWith(before.slice(1)));
    return items.length ? { items, prefix: before } : null;
  },
  applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
    const line = lines[cursorLine];
    const start = cursorCol - prefix.length;
    const next = [...lines];
    next[cursorLine] = `${line.slice(0, start)}/${item.value}${line.slice(cursorCol)}`;
    return { lines: next, cursorLine, cursorCol: start + item.value.length + 1 };
  },
};

/**
 * Runs the thread UI until the request is resolved or gone. Resolves when it has
 * restored the terminal; the caller then closes the store. `terminal` (pi-tui's
 * Terminal: start/stop), `deliver` and `saveImage` are injectable for tests; `signal` stops it.
 */
export function runThread({
  store,
  core,
  id,
  dbPath,
  mod = "super-agent",
  output = process.stdout,
  terminal = null,
  saveImage = saveClipboardImage,
  deliver = deliverInWorker,
  hide = null,
  platform = process.platform,
  pollMs = POLL,
  agentName = null,
  signal = null,
}) {
  const ownsTerminal = !terminal;
  hide ??= defaultHide(mod, id, (error) => {
    status = red(`Couldn't hide the thread: ${error.message}`);
    render();
  });
  terminal ??= new pi.ProcessTerminal();
  // The Editor only needs the terminal height and a way to ask for a repaint.
  const host = { terminal: { get rows() { return output.rows || 24; } }, requestRender: () => render() };
  const editor = new pi.Editor(host, {
    borderColor: dim,
    selectList: { selectedPrefix: cyan, selectedText: cyan, description: dim, scrollInfo: dim, noMatch: dim },
  });
  editor.focused = true;
  editor.setAutocompleteProvider(slashCommands);
  const images = attachments(dbPath, id);
  // Everything above the editor, so a width change can reprint it: the terminal reflows
  // rows on resize (a hidden thread is resized when first shown), which leaves the old
  // editor region impossible to erase in place and the padding in the wrong places.
  let shown = [];
  let pending = null;
  let header = "";
  let lastWidth = 0;
  let request = null;
  let status = "";
  let cursorInRegion = 0;
  let drawn = false;
  let draftTimer = null;
  let savedDraft = "";
  let finished = false;
  let restoring = false;
  let pasting = false;
  let draftFailed = false;
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });

  const width = () => output.columns || 100;
  const write = (text) => output.write(`\x1b[?2026h${text}\x1b[?2026l`);
  const value = () => editor.getExpandedText();

  // Historical choices stay readable, but only the latest question can fill an empty editor.
  function choiceMessage() {
    const latest = request?.messages.at(-1);
    if (latest?.choices && !pending && !pasting && !value()) return latest;
  }

  function eraseRegion() {
    if (!drawn) return "";
    drawn = false;
    return `${cursorInRegion ? `\x1b[${cursorInRegion}A` : ""}\r\x1b[J`;
  }

  function regionText() {
    if (finished) return "";
    const w = width();
    const rendered = editor.render(Math.max(2, w - 1));
    const note = pending ? cyan("Sending… · Read-only · Esc hides · Herdr Core may wait for unsent text") : status;
    const lines = note ? [rendered[0], pi.truncateToWidth(note, w - 1), ...rendered.slice(1)] : rendered;
    const offered = choiceMessage();
    if (offered) lines.unshift(pi.truncateToWidth(dim(`F1–F${offered.choices.length} fills a reply · Edit before sending or type your own`), w - 1));
    let row = lines.findIndex((line) => line.includes(CURSOR));
    let col = 0;
    if (row === -1) row = lines.length - 1;
    else col = pi.visibleWidth(lines[row].slice(0, lines[row].indexOf(CURSOR)).replace(PI_MARKER, ""));
    const clean = lines.map((line) => line.replace(PI_MARKER, ""));
    const up = clean.length - 1 - row;
    cursorInRegion = row;
    drawn = true;
    return `${clean.join("\r\n")}${up ? `\x1b[${up}A` : ""}\x1b[${col + 1}G`;
  }

  const render = () => { if (!finished) write(eraseRegion() + regionText()); };
  const print = (text) => write(eraseRegion() + crlf(text) + regionText());
  const markdownFailed = (error) => { status = red(`Markdown not rendered: ${error.message}`); };
  const transcript = () => crlf(header + shown.map((message) => formatMessage(message, width(), markdownFailed)).join(""));

  function resized() {
    if (finished) return;
    if (width() === lastWidth) return render();
    reprint();
  }

  function reprint() {
    lastWidth = width();
    drawn = false;
    header = heading();
    editor.invalidate();
    write(`\x1b[2J\x1b[3J\x1b[H${transcript()}${regionText()}`);
  }

  function saveDraft() {
    clearTimeout(draftTimer);
    draftTimer = null;
    // pi-tui cleared the editor on Enter. That empty value isn't a new draft.
    if (pending) return;
    const body = value();
    if (body === savedDraft || !request || request.status === "resolved") return;
    try {
      store.setDraft({ id, body });
      savedDraft = body;
      if (draftFailed) status = "";
      draftFailed = false;
    } catch (error) {
      // Kept on screen until a save succeeds, so the person knows the draft is at risk.
      draftFailed = true;
      status = red(`Draft not saved: ${error.message}`);
    }
    render();
  }

  function stop(reason) {
    if (finished) return;
    saveDraft();
    finished = true;
    clearTimeout(draftTimer);
    clearInterval(poller);
    watcher?.close();
    write(eraseRegion() + (reason ? crlf(`${dim(reason)}\n`) : ""));
    terminal.stop();
    output.write("\x1b[?25h");
    if (ownsTerminal) process.stdin.pause();
    // Don't abandon an hc send or close out the thread before finalization.
    finish(pending?.done);
  }

  function refresh() {
    if (finished) return;
    let thread;
    try {
      thread = store.thread(id);
    } catch (error) {
      status = red(error.message);
      return render();
    }
    if (!thread) return stop("This request no longer exists.");
    request = thread;
    // Don't print a pending reply as submitted. If a follow-up arrived during
    // the hold, insert the finalized reply before it in the transcript.
    const previous = shown;
    shown = thread.messages.filter((message) => message.delivery_status !== "pending");
    if (previous.length && previous.at(-1).id !== shown[previous.length - 1]?.id) reprint();
    else if (shown.length > previous.length) {
      print(shown.slice(previous.length).map((message) => formatMessage(message, width(), markdownFailed)).join(""));
    }
    if (thread.status === "resolved") stop("Resolved.");
    return thread;
  }

  // pi-tui's Editor has already cleared itself (and its undo stack) when this runs.
  function send(submitted) {
    const text = submitted.replace(/\s+$/, "");
    if (!text.trim() || !request || pending) return;
    if (pasting) {
      restore(text);
      status = dim("Pasting an image; press Enter when it finishes.");
      return;
    }
    const suggestResolve = text.trim() === "/resolve";
    let draft;
    try {
      // "/resolve" is a command, not a draft: clear it rather than keep it as one.
      draft = store.setDraft({ id, body: suggestResolve ? "" : text });
      savedDraft = draft.body;
      draftFailed = false;
    } catch (error) {
      restore(text);
      status = red(error.message);
      return render();
    }
    pending = { hidden: false };
    pending.done = submit(draft, suggestResolve).catch((error) => stop(error.message));
  }

  async function submit(draft, suggestResolve) {
    let result;
    try {
      result = await deliver({
        store,
        core,
        id,
        kind: suggestResolve ? "resolve" : "message",
        body: images ? images.expand(draft.body) : draft.body,
        expectedRevision: request.revision,
        draftRevision: draft.revision,
      });
    } catch (error) {
      // A changed request or origin can refuse the send before reservation.
      result = { error };
    }
    if (finished) return;
    const current = refresh();
    if (finished) return;
    const { hidden } = pending;
    pending = null;
    const submitted = result.delivery === "submitted";
    status = submitted ? "" : red(result.error?.message ?? "Not delivered.");
    // Finalization deletes only the sent revision. Keep a newer draft, even
    // when the send succeeded, and never hide a follow-up or a reopened dialog.
    savedDraft = current?.draft.body ?? (submitted ? "" : draft.body);
    if (savedDraft) restore(savedDraft);
    render();
    if (submitted && !suggestResolve && !hidden && !savedDraft && current?.status === "waiting-agent" &&
        current.revision === result.request.revision) hide();
  }

  function restore(text) {
    restoring = true;
    editor.setText(text);
    restoring = false;
  }

  // One paste at a time: the number is chosen before the clipboard is read.
  async function pasteImage() {
    if (pasting) return;
    if (!images) {
      status = red("Image paste isn't available here.");
      return render();
    }
    pasting = true;
    try {
      const n = images.next();
      if (await saveImage(images.path(n), { platform })) {
        if (finished) return;
        editor.insertTextAtCursor(`[image ${n}]`);
        status = "";
      } else {
        status = dim("No image on the clipboard.");
      }
    } catch (error) {
      status = red(error.message);
    } finally {
      pasting = false;
    }
    render();
  }

  function onInput(data) {
    if (finished || pi.isKeyRelease(data)) return;
    if (pending) {
      if (pi.matchesKey(data, "escape")) {
        pending.hidden = true;
        hide();
      }
      return;
    }
    const offered = choiceMessage();
    if (offered) {
      const index = offered.choices.findIndex((_, i) => pi.matchesKey(data, `f${i + 1}`));
      if (index !== -1) {
        // A follow-up may already be in SQLite but not on screen. Never pick from it unseen.
        const current = refresh();
        if (current && !finished && offered.id === choiceMessage()?.id) editor.insertTextAtCursor(offered.choices[index].trim());
        return render();
      }
    }
    // With suggestions open, Esc closes them and Enter on a partial command only accepts
    // the suggestion (as Tab does), so "/re" + Enter fills in "/resolve" rather than
    // resolving at once. A fully typed "/resolve" + Enter still resolves.
    const suggesting = editor.capturesViewportInput && value().trim() !== "/resolve";
    if (pi.matchesKey(data, "escape") && !suggesting) {
      saveDraft();
      hide();
      return;
    }
    if (pi.matchesKey(data, "enter") && suggesting) data = "\t";
    if (pi.matchesKey(data, "ctrl+v")) {
      pasteImage();
      return;
    }
    if (pi.matchesKey(data, "ctrl+c")) {
      restore("");
      render();
      return;
    }
    editor.handleInput(data);
    render();
  }

  editor.onSubmit = send;
  editor.onChange = () => {
    if (!restoring && !draftFailed) status = "";
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, DRAFT_DELAY);
  };

  // Header, history, and the saved draft.
  const first = store.thread(id);
  if (!first) {
    output.write("This request no longer exists.\r\n");
    return Promise.resolve();
  }
  const agent = agentName || first.origin_app;
  const hint = ["From " + agent, "Esc hides this", ...(platform === "darwin" ? ["Ctrl+V pastes an image"] : []), "/resolve resolves it"].join(" · ");
  const heading = () => `${padWrap(bold(first.title), width())}\n${padWrap(dim(hint), width())}\n\n`;
  header = heading();
  lastWidth = width();
  output.write(crlf(header));
  editor.setText(first.draft?.body ?? "");
  savedDraft = value();

  terminal.start(onInput, resized);

  let watcher = null;
  if (dbPath) {
    try {
      const revisionFile = basename(`${dbPath}.revision`);
      watcher = watch(dirname(dbPath), (_event, name) => { if (name === revisionFile) refresh(); });
    } catch (error) {
      // Polling still picks up new messages, only more slowly.
      status = dim(`Watching for changes failed (${error.message}); checking every ${pollMs / 1000}s.`);
    }
  }
  const poller = setInterval(refresh, pollMs);
  refresh();
  render();

  const signals = ["SIGTERM", "SIGHUP", "SIGINT"];
  const quit = () => stop();
  for (const name of signals) process.on(name, quit);
  signal?.addEventListener("abort", quit, { once: true });
  return done.finally(() => {
    for (const name of signals) process.off(name, quit);
    signal?.removeEventListener("abort", quit);
  });
}

function defaultHide(mod, id, onError) {
  return () => {
    spawn("herdr-app", ["do", `${mod}.hide-${id}`], { stdio: "ignore", detached: true })
      .on("error", onError)
      .unref();
  };
}
