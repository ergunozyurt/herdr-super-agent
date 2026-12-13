// Delivers one human message to the request's origin agent: reserve, send, finalize.

import { Worker } from "node:worker_threads";

// Keep both origin checks and the entire bounded hc send off the terminal's event
// loop. Run the same delivery as the CLI, with a separate SQLite connection.
export function deliverInWorker({ store, core, ...message }) {
  return new Promise((resolve, reject) => {
    if (!core.executable) throw new Error("Missing Herdr Core executable.");
    const worker = new Worker(new URL("./delivery-worker.mjs", import.meta.url), {
      workerData: { path: store.path, executable: core.executable, timeout: core.timeout, message },
    });
    let result;
    let failure;
    worker.once("message", (value) => { result = value; });
    worker.once("error", (error) => { failure = error; });
    worker.once("exit", (code) => {
      if (failure) reject(failure);
      else if (code === 0 && result) resolve(result);
      else reject(new Error("Delivery interrupted; check the agent before sending again."));
    });
  });
}

export function publicError(error) {
  return { code: error.code ?? "error", message: error.message ?? String(error) };
}

function envelope(id, kind, messageId, body) {
  if (kind === "message") return `[super-agent reply request=${id} message=${messageId}]\n${body}`;
  return [
    `[super-agent resolved request=${id} message=${messageId}]`,
    "The user marked this request resolved. Nothing more is needed.",
    `If you still need their input, reopen it with: herdr-super-agent append ${id} --body "..."`,
  ].join("\n");
}

/**
 * kind "message" sends `body`; kind "resolve" resolves the request once the agent is told
 * (the agent can reopen it by appending).
 * Returns { request, message, delivery, error }; delivery is "submitted", "failed" or "unknown".
 * Throws ConflictError when the request changed or another delivery is pending.
 */
export function deliverHuman({ store, core, id, kind, body = "", expectedRevision, draftRevision = null }) {
  const request = store.requireRequest(id);
  const origin = { terminal: request.origin_terminal, app: request.origin_app, pid: request.origin_pid };
  // Do not create a human message when there is no recipient. The send validates
  // again after reservation to keep the existing exit/replacement race fenced.
  core.validateOriginBinding(origin);
  const pending = store.beginHumanDelivery({ id, kind, body, expectedRevision, draftRevision });
  let delivery = "submitted";
  let error = null;
  try {
    core.send(origin, envelope(id, kind, pending.message.id, body));
  } catch (caught) {
    delivery = caught.code === "timeout" ? "unknown" : "failed";
    error = publicError(caught);
  }
  try {
    const result = store.finishHumanDelivery({ messageId: pending.message.id, status: delivery });
    return { request: result.request, message: result.message, delivery, error };
  } catch (cause) {
    // hc may have submitted the message even though SQLite couldn't record
    // the outcome. Never repeat the send to recover from a storage error.
    throw new Error(`Delivery not confirmed. Check the agent before retrying. ${cause.message}`, { cause });
  }
}
