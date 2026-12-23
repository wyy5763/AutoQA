/**
 * Standalone bridge that runs inside Ego's embedded Node runtime via:
 *   ego-browser nodejs < compiled-ego-bridge.js
 *
 * AutoQA prepends `globalThis.__AUTOQA_CONFIG__ = { readyFile }` and talks to
 * this script over a localhost TCP JSON-lines protocol. Keep this file free of
 * relative imports: it is executed as a single stdin script.
 */
const net = await import("node:net");
const fs = await import("node:fs");
const path = await import("node:path");

interface BridgeConfig {
  readyFile: string;
}

interface RpcRequest {
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

interface EgoPageLike {
  label: string;
  goto(url: string, options?: Record<string, unknown>): Promise<unknown>;
  snapshot(options?: Record<string, unknown>): Promise<string>;
  evaluate(fn: unknown, arg?: unknown): Promise<unknown>;
  click(selector: string, options?: Record<string, unknown>): Promise<unknown>;
  fill(selector: string, value: string, options?: Record<string, unknown>): Promise<unknown>;
  waitForSelector(selector: string, options?: Record<string, unknown>): Promise<unknown>;
  cdp(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeout?: number }
  ): Promise<Record<string, unknown> | undefined>;
  close(): Promise<unknown>;
  title(): Promise<string>;
  url(): Promise<string>;
}

interface EgoTaskLike {
  spaceId: number;
  name?: string;
  page(label: string): EgoPageLike;
  finish(options: { keep: "all" | string[] }): Promise<unknown>;
}

declare const createTaskSpace: (name: string, options?: Record<string, unknown>) => Promise<EgoTaskLike>;
declare const useTaskSpace: (nameOrId: string) => Promise<EgoTaskLike>;

const config = (globalThis as unknown as { __AUTOQA_CONFIG__?: BridgeConfig }).__AUTOQA_CONFIG__;
if (!config?.readyFile) {
  throw new Error("AUTOQA_CONFIG.readyFile is missing; start the bridge through AutoQA");
}

const spaces = new Map<string, EgoTaskLike>();

function getTask(space: string): EgoTaskLike {
  const task = spaces.get(space);
  if (!task) throw new Error(`Unknown Ego TaskSpace: ${space}`);
  return task;
}

function getPage(space: string, label: string): EgoPageLike {
  return getTask(space).page(label);
}

function summarize(task: EgoTaskLike, fallbackName: string): { id: string; name: string } {
  return { id: String(task.spaceId), name: task.name ?? fallbackName };
}

function serializeError(cause: unknown): { message: string; name?: string; code?: string; stack?: string } {
  if (cause && typeof cause === "object") {
    const error = cause as { message?: string; name?: string; code?: string; stack?: string };
    const result: { message: string; name?: string; code?: string; stack?: string } = {
      message: error.message ?? String(cause)
    };
    if (error.name !== undefined) result.name = error.name;
    if (error.code !== undefined) result.code = error.code;
    if (error.stack !== undefined) result.stack = error.stack;
    return result;
  }
  return { message: String(cause) };
}

async function handle(method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case "task.create": {
      const name = String(params.name ?? "");
      if (!name) throw new Error("task.create requires name");
      if (spaces.has(name)) return summarize(spaces.get(name)!, name);
      let task: EgoTaskLike;
      try {
        task = await createTaskSpace(name);
      } catch (cause) {
        const error = cause as { code?: string; message?: string };
        if (
          error.code === "EGO_TASK_SPACE_NAME_IN_USE" ||
          String(error.message ?? "").includes("EGO_TASK_SPACE_NAME_IN_USE")
        ) {
          task = await useTaskSpace(name);
        } else {
          throw cause;
        }
      }
      spaces.set(name, task);
      return summarize(task, name);
    }
    case "task.use": {
      const name = String(params.name ?? "");
      if (!name) throw new Error("task.use requires name");
      const existing = spaces.get(name);
      if (existing) return summarize(existing, name);
      const task = await useTaskSpace(name);
      spaces.set(name, task);
      return summarize(task, name);
    }
    case "task.finish": {
      const space = String(params.space ?? "");
      const keepParam = params.keep;
      const keep: "all" | string[] =
        keepParam === "all" ? "all" : Array.isArray(keepParam) ? keepParam.map(String) : [];
      const task = getTask(space);
      await task.finish({ keep });
      spaces.delete(space);
      return null;
    }
    case "page.goto": {
      const page = getPage(String(params.space), String(params.label));
      const options: Record<string, unknown> = {};
      if (typeof params.timeoutMs === "number") options.timeout = params.timeoutMs;
      if (typeof params.waitUntil === "string") options.waitUntil = params.waitUntil;
      await page.goto(String(params.url), options);
      return null;
    }
    case "page.snapshot": {
      const page = getPage(String(params.space), String(params.label));
      const options: Record<string, unknown> = {};
      for (const key of ["scope", "root", "includeActionMarks", "includeStableLocator"] as const) {
        if (params[key] !== undefined) options[key] = params[key];
      }
      return page.snapshot(options);
    }
    case "page.getText": {
      const page = getPage(String(params.space), String(params.label));
      const text = await page.evaluate(() => (document.body ? document.body.innerText : ""));
      return typeof text === "string" ? text : String(text ?? "");
    }
    case "page.evaluate": {
      const page = getPage(String(params.space), String(params.label));
      const source = String(params.script ?? "");
      let fn: unknown;
      try {
        // Function sources are self-contained callbacks; string expressions
        // fall through to Ego's own string evaluation path.
        fn = (0, eval)(`(${source})`);
      } catch {
        fn = undefined;
      }
      if (typeof fn === "function") {
        return params.arg === undefined ? await page.evaluate(fn) : await page.evaluate(fn, params.arg);
      }
      return params.arg === undefined ? await page.evaluate(source) : await page.evaluate(source, params.arg);
    }
    case "page.title": {
      return getPage(String(params.space), String(params.label)).title();
    }
    case "page.currentUrl": {
      return getPage(String(params.space), String(params.label)).url();
    }
    case "page.click": {
      const page = getPage(String(params.space), String(params.label));
      const options: Record<string, unknown> = {};
      if (typeof params.timeoutMs === "number") options.timeout = params.timeoutMs;
      await page.click(String(params.target), options);
      return null;
    }
    case "page.fill": {
      const page = getPage(String(params.space), String(params.label));
      const options: Record<string, unknown> = {};
      if (typeof params.timeoutMs === "number") options.timeout = params.timeoutMs;
      await page.fill(String(params.target), String(params.value ?? ""), options);
      return null;
    }
    case "page.isVisible": {
      const page = getPage(String(params.space), String(params.label));
      const timeout = typeof params.timeoutMs === "number" ? params.timeoutMs : 150;
      try {
        await page.waitForSelector(String(params.target), { state: "visible", timeout });
        return true;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        if (/timed out/i.test(message)) return false;
        throw cause;
      }
    }
    case "page.countCss": {
      const page = getPage(String(params.space), String(params.label));
      const count = await page.evaluate(
        (selector: string) => document.querySelectorAll(selector).length,
        String(params.selector)
      );
      return Number(count);
    }
    case "page.countXpath": {
      const page = getPage(String(params.space), String(params.label));
      const count = await page.evaluate(
        (expression: string) =>
          document.evaluate(
            expression,
            document,
            null,
            XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
            null
          ).snapshotLength,
        String(params.expression)
      );
      return Number(count);
    }
    case "page.countRole": {
      const page = getPage(String(params.space), String(params.label));
      const tree = (await page.cdp("Accessibility.getFullAXTree")) as
        | { nodes?: Array<{ ignored?: boolean; role?: { value?: string }; name?: { value?: string } }> }
        | undefined;
      const role = String(params.role ?? "").toLowerCase();
      const nameFilter = typeof params.name === "string" ? params.name.replace(/\s+/g, " ").trim().toLowerCase() : undefined;
      const contains = params.nameMode === "contains";
      let count = 0;
      for (const node of tree?.nodes ?? []) {
        if (node.ignored) continue;
        if (String(node.role?.value ?? "").toLowerCase() !== role) continue;
        if (nameFilter !== undefined) {
          const actual = String(node.name?.value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
          if (contains ? !actual.includes(nameFilter) : actual !== nameFilter) continue;
        }
        count += 1;
      }
      return count;
    }
    case "page.countText": {
      const page = getPage(String(params.space), String(params.label));
      const spec = {
        text: String(params.text ?? ""),
        exact: params.exact === true,
        caseSensitive: params.caseSensitive === true
      };
      const count = await page.evaluate((target: { text: string; exact: boolean; caseSensitive: boolean }) => {
        const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
        const needle = target.caseSensitive ? normalize(target.text) : normalize(target.text).toLowerCase();
        const match = (node: Element): boolean => {
          const raw = normalize(node.textContent ?? "");
          const hay = target.caseSensitive ? raw : raw.toLowerCase();
          return target.exact ? hay === needle : hay.includes(needle);
        };
        const elements = Array.from(document.querySelectorAll("body *")).filter((el) => {
          const tag = el.tagName.toLowerCase();
          return tag !== "script" && tag !== "style" && tag !== "noscript";
        });
        const matched = elements.filter(match);
        const matchedSet = new Set(matched);
        return matched.filter((el) => !Array.from(el.children).some((child) => matchedSet.has(child))).length;
      }, spec);
      return Number(count);
    }
    case "page.screenshot": {
      const page = getPage(String(params.space), String(params.label));
      const filePath = String(params.path ?? "");
      if (!filePath) throw new Error("page.screenshot requires path");
      // Ego 0.6.5.39 page.screenshot waits up to 15s for a fresh compositor
      // frame and can stall when the browser window is occluded. Use short
      // bounded Page.captureScreenshot attempts from the Page surface (never
      // fromSurface: false, which captures the whole browser window and may
      // include unrelated user tabs). Evidence must not block a test for 15s.
      let lastError: unknown;
      let data: string | undefined;
      try {
        await page.cdp("Page.bringToFront");
      } catch {
        // Capture attempts still target this Page's own surface.
      }
      for (let attempt = 0; attempt < 10 && !data; attempt++) {
        try {
          const shot = (await page.cdp(
            "Page.captureScreenshot",
            { format: "png", fromSurface: true },
            { timeout: 1_200 }
          )) as { data?: string } | undefined;
          if (shot?.data) data = shot.data;
        } catch (cause) {
          lastError = cause;
        }
        if (!data) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      if (!data) {
        const message = lastError instanceof Error ? lastError.message : String(lastError ?? "unknown error");
        throw new Error(`Page.captureScreenshot failed after retries: ${message}`);
      }
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, Buffer.from(data, "base64"));
      return filePath;
    }
    case "page.close": {
      await getPage(String(params.space), String(params.label)).close();
      return null;
    }
    case "shutdown": {
      for (const task of spaces.values()) {
        try {
          await task.finish({ keep: [] });
        } catch {
          // Best-effort cleanup before transport shutdown.
        }
      }
      spaces.clear();
      return null;
    }
    default:
      throw new Error(`Unsupported bridge method: ${method}`);
  }
}

let shuttingDown = false;

function sendResponse(socket: import("node:net").Socket, response: unknown, closeAfter: boolean): void {
  const payload = JSON.stringify(response) + "\n";
  socket.write(payload, () => {
    if (closeAfter) {
      socket.end();
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 200).unref?.();
    }
  });
}

async function processLine(socket: import("node:net").Socket, line: string): Promise<void> {
  let request: RpcRequest;
  try {
    request = JSON.parse(line) as RpcRequest;
  } catch (cause) {
    sendResponse(socket, { id: null, ok: false, error: serializeError(cause) }, false);
    return;
  }
  try {
    const result = await handle(request.method, request.params ?? {});
    const isShutdown = request.method === "shutdown";
    if (isShutdown) shuttingDown = true;
    sendResponse(socket, { id: request.id, ok: true, result }, isShutdown);
  } catch (cause) {
    sendResponse(socket, { id: request.id, ok: false, error: serializeError(cause) }, false);
  }
}

const server = net.createServer((socket: import("node:net").Socket) => {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      void processLine(socket, line);
    }
  });
  socket.on("error", () => {
    // Client disappeared; Ego cleanup is handled by the adapter or shutdown.
  });
});

server.on("error", (cause) => {
  try {
    fs.writeFileSync(config.readyFile.replace(/\.json$/i, ".error.txt"), serializeError(cause).message);
  } catch {
    // Nothing else can report the failure.
  }
  process.exit(1);
});

await new Promise<void>((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => resolve());
});

const address = server.address();
if (!address || typeof address === "string") {
  throw new Error("Failed to obtain bridge TCP port");
}
fs.writeFileSync(config.readyFile, JSON.stringify({ port: address.port }));

void shuttingDown;
