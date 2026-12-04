import { randomBytes } from "node:crypto";
import { loadCatalog } from "./catalog.js";
import { startStore } from "./server.js";

// Standalone store, for browsing by hand or for `docker compose up`.
// The eval runner starts its own store in-process, so it does not need this.
const port = Number(process.env.STORE_PORT ?? 4100);
const host = process.env.STORE_HOST ?? "127.0.0.1";
const adminToken = process.env.STORE_ADMIN_TOKEN || randomBytes(16).toString("hex");

const store = await startStore({ catalog: loadCatalog(), adminToken, port, host });
console.log(`Kettle & Crumb test store on ${store.url}`);
if (!process.env.STORE_ADMIN_TOKEN) console.log(`Admin token for this run: ${adminToken}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    store.close().finally(() => process.exit(0));
  });
}
