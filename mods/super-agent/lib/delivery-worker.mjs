import { parentPort, workerData } from "node:worker_threads";
import { CoreClient } from "./core.mjs";
import { deliverHuman } from "./delivery.mjs";
import { InboxStore } from "./store.mjs";

const store = new InboxStore(workerData.path);
try {
  const core = new CoreClient(workerData);
  parentPort.postMessage(deliverHuman({ store, core, ...workerData.message }));
} finally {
  store.close();
}
