import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A tiny S3/R2 stand-in over real HTTP: PUT needs the signed x-amz-checksum-sha256 and the bytes
 * must match it, like R2. GET serves what was stored. `tamper` lets a test corrupt a stored chunk.
 */
export async function storageServer() {
  const objects = new Map<string, Buffer>();
  const expected = new Map<string, string>();
  const server = createServer((req, res) => {
    const key = decodeURIComponent((req.url ?? "/").slice(1));
    if (req.method === "GET") {
      const body = objects.get(key);
      res.writeHead(body ? 200 : 404).end(body);
      return;
    }
    if (req.method !== "PUT") return void res.writeHead(405).end();
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      const got = createHash("sha256").update(body).digest("base64");
      const want = expected.get(key);
      if (!want || req.headers["x-amz-checksum-sha256"] !== want || got !== want) {
        return void res.writeHead(400).end("checksum mismatch");
      }
      objects.set(key, body);
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    objects,
    close: () => new Promise<void>((r) => server.close(() => r())),
    tamper: (key: string) => objects.set(key, Buffer.from("tampered")),
    storage: {
      async uploadUrl(key: string, sha256Hex: string) {
        const checksum = Buffer.from(sha256Hex, "hex").toString("base64");
        expected.set(key, checksum);
        return {
          url: `${base}/${encodeURIComponent(key)}`,
          headers: { "x-amz-checksum-sha256": checksum },
        };
      },
      async downloadUrl(key: string) {
        return { url: `${base}/${encodeURIComponent(key)}`, headers: {} };
      },
      async exists(key: string) {
        return objects.has(key);
      },
    },
  };
}
