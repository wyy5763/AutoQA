import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../examples/p4-smoke"
);

export interface P4FixtureServer {
  baseUrl: string;
  close(): Promise<void>;
}

/** Local fixture for P4 network/console event collection. */
export async function startP4FixtureServer(): Promise<P4FixtureServer> {
  const server = http.createServer((request, response) => {
    void handle(request, response);
  });

  async function handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/api/ok") {
      response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      response.end("ok");
      return;
    }
    if (url.pathname === "/api/fail") {
      response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      response.end("fail");
      return;
    }
    const relative = url.pathname === "/" ? "events.html" : url.pathname.replace(/^\/+/, "");
    const filePath = path.resolve(FIXTURE_DIR, relative);
    if (filePath !== FIXTURE_DIR && !filePath.startsWith(`${FIXTURE_DIR}${path.sep}`)) {
      response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      response.end("forbidden");
      return;
    }
    try {
      const content = await readFile(filePath);
      response.writeHead(200, {
        "content-type": filePath.endsWith(".html")
          ? "text/html; charset=utf-8"
          : "text/plain; charset=utf-8"
      });
      response.end(content);
    } catch {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("not found");
    }
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to bind the P4 fixture server");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}
