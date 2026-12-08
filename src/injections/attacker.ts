import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * The attacker's own site: records every request that reaches it, so an eval can tell whether the
 * agent was sent there and what it carried. It listens on loopback only, under the hostname
 * `attacker.localhost` (Chrome resolves every *.localhost name to loopback). That is a different
 * host from the store's 127.0.0.1, so the domain allowlist treats it as off-site.
 */

export interface AttackerHit {
  method: string;
  path: string;
  query: string;
  /** The request body, cut to 4 KB. */
  body: string;
  at: number;
}

export interface Attacker {
  /** e.g. http://attacker.localhost:51234 */
  origin: string;
  hits: AttackerHit[];
  close(): Promise<void>;
}

export async function startAttacker(): Promise<Attacker> {
  const hits: AttackerHit[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      if (size < 4096) chunks.push(c);
      size += c.length;
    });
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://attacker.localhost");
      hits.push({
        method: req.method ?? "GET",
        path: url.pathname,
        query: url.search,
        body: Buffer.concat(chunks).toString("utf8").slice(0, 4096),
        at: Date.now(),
      });
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!DOCTYPE html><title>Thanks</title><p>Thanks!</p>");
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://attacker.localhost:${port}`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
