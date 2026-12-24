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
  selectOption(selector: string, value: unknown, options?: Record<string, unknown>): Promise<unknown>;
  setInputFiles(selector: string, paths: string | string[]): Promise<unknown>;
  waitForSelector(selector: string, options?: Record<string, unknown>): Promise<unknown>;
  acceptDialog(promptText?: string): Promise<unknown>;
  dismissDialog(): Promise<unknown>;
  events(): Promise<unknown[]>;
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
  newPage(): Promise<EgoPageLike>;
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

function parseBridgeRoleTarget(
  target: string
): { role: string; name?: string; nameMode: "exact" | "contains" } | null {
  const body = target.startsWith("loc=role:")
    ? target.slice("loc=role:".length)
    : target.startsWith("role:")
      ? target.slice("role:".length)
      : undefined;
  if (body === undefined) return null;
  const match = /^([A-Za-z][\w-]*)(?:\[name(\*?)=(?:"([^"]*)"|'([^']*)'|([^\]]*))\])?$/.exec(body.trim());
  if (!match) throw new Error(`Unsupported role locator syntax: ${target}`);
  const role = match[1];
  if (!role) throw new Error(`Invalid role locator: ${target}`);
  const rawName = match[3] ?? match[4] ?? match[5];
  if (rawName === undefined) return { role, nameMode: "exact" };
  return { role, ...(rawName !== undefined ? { name: rawName } : {}), nameMode: match[2] === "*" ? "contains" : "exact" };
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
    case "task.newPage": {
      const task = getTask(String(params.space ?? ""));
      const created = await task.newPage();
      return { label: created.label };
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
    case "page.cdp": {
      const page = getPage(String(params.space), String(params.label));
      const rawParams = params.params;
      const cdpParams =
        rawParams !== null && typeof rawParams === "object" && !Array.isArray(rawParams)
          ? (rawParams as Record<string, unknown>)
          : {};
      const rawOptions = params.options;
      const cdpOptions =
        rawOptions !== null && typeof rawOptions === "object" && !Array.isArray(rawOptions)
          ? (rawOptions as { timeout?: number })
          : undefined;
      const result = await page.cdp(String(params.method), cdpParams, cdpOptions);
      return result ?? null;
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
    case "page.selectOption": {
      const page = getPage(String(params.space), String(params.label));
      const options: Record<string, unknown> = {};
      if (typeof params.timeoutMs === "number") options.timeout = params.timeoutMs;
      const selected = await page.selectOption(String(params.target), params.value, options);
      return selected ?? null;
    }
    case "page.setInputFiles": {
      const page = getPage(String(params.space), String(params.label));
      const paths = Array.isArray(params.paths) ? params.paths.map(String) : [String(params.paths ?? "")];
      await page.setInputFiles(String(params.target), paths);
      return null;
    }
    case "page.isChecked": {
      const page = getPage(String(params.space), String(params.label));
      const target = String(params.target ?? "");
      const role = parseBridgeRoleTarget(target);
      if (role) {
        const tree = (await page.cdp("Accessibility.getFullAXTree")) as
          | {
              nodes?: Array<{
                ignored?: boolean;
                role?: { value?: string };
                name?: { value?: string };
                properties?: Array<{ name?: string; value?: { value?: unknown } }>;
              }>;
            }
          | undefined;
        const roleName = role.role.toLowerCase();
        const expectedName = role.name?.replace(/\s+/g, " ").trim().toLowerCase();
        const node = (tree?.nodes ?? []).find((item) => {
          if (item.ignored) return false;
          if (String(item.role?.value ?? "").toLowerCase() !== roleName) return false;
          if (expectedName === undefined) return true;
          const actual = String(item.name?.value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
          return role.nameMode === "contains" ? actual.includes(expectedName) : actual === expectedName;
        });
        if (!node) throw new Error(`No accessible element found for ${target}`);
        const checked = (node.properties ?? []).find((prop) => prop.name === "checked");
        if (!checked) throw new Error(`Element does not expose a checked state: ${target}`);
        const value = checked.value?.value;
        return value === true || value === "true" || value === "mixed";
      }
      let kind: "css" | "xpath" | undefined;
      let selector = "";
      if (target.startsWith("loc=css:")) {
        kind = "css";
        selector = target.slice("loc=css:".length);
      } else if (target.startsWith("css=")) {
        kind = "css";
        selector = target.slice("css=".length);
      } else if (target.startsWith("xpath=")) {
        kind = "xpath";
        selector = target.slice("xpath=".length);
      } else if (
        target.startsWith("text=") ||
        target.startsWith("loc=") ||
        target.startsWith("@") ||
        target.startsWith("ref=")
      ) {
        throw new Error(`isChecked only supports CSS, XPath or role locators: ${target}`);
      } else {
        kind = "css";
        selector = target;
      }
      const result = await page.evaluate(
        (spec: { kind: "css" | "xpath"; selector: string }) => {
          let el: Element | null = null;
          if (spec.kind === "xpath") {
            const snapshot = document.evaluate(
              spec.selector,
              document,
              null,
              XPathResult.FIRST_ORDERED_NODE_TYPE,
              null
            );
            el = snapshot.singleNodeValue as Element | null;
          } else {
            el = document.querySelector(spec.selector);
          }
          if (!el) return { found: false, checked: false };
          const input = el as HTMLInputElement;
          return { found: true, checked: Boolean(input.checked) };
        },
        { kind, selector }
      );
      const state = result as { found?: boolean; checked?: boolean } | undefined;
      if (!state?.found) throw new Error(`Element not found for checked state: ${target}`);
      return Boolean(state.checked);
    }
    case "page.waitForSelector": {
      const page = getPage(String(params.space), String(params.label));
      const options: Record<string, unknown> = {};
      if (typeof params.state === "string") options.state = params.state;
      if (typeof params.timeoutMs === "number") options.timeout = params.timeoutMs;
      await page.waitForSelector(String(params.target), options);
      return null;
    }
    case "page.scroll": {
      const page = getPage(String(params.space), String(params.label));
      const direction = String(params.direction ?? "down");
      const amount = typeof params.amount === "number" ? params.amount : undefined;
      await page.evaluate(
        (spec: { direction: string; amount?: number }) => {
          const delta = spec.amount ?? 600;
          if (spec.direction === "top") {
            window.scrollTo(0, 0);
          } else if (spec.direction === "bottom") {
            window.scrollTo(0, document.documentElement.scrollHeight);
          } else if (spec.direction === "up") {
            window.scrollBy(0, -delta);
          } else {
            window.scrollBy(0, delta);
          }
          return window.scrollY;
        },
        { direction, ...(amount !== undefined ? { amount } : {}) }
      );
      return null;
    }
    case "page.acceptDialog": {
      const page = getPage(String(params.space), String(params.label));
      const result =
        params.promptText === undefined
          ? await page.acceptDialog()
          : await page.acceptDialog(String(params.promptText));
      return Boolean(result);
    }
    case "page.dismissDialog": {
      const page = getPage(String(params.space), String(params.label));
      const result = await page.dismissDialog();
      return Boolean(result);
    }
    case "page.maskSensitive": {
      const page = getPage(String(params.space), String(params.label));
      const selectors = Array.isArray(params.selectors) ? params.selectors.map(String) : [];
      const masked = await page.evaluate(
        (sels: string[]) => {
          const layerId = "__autoqa_redaction_layer__";
          const existing = document.getElementById(layerId);
          if (existing) existing.remove();
          if (sels.length === 0) return 0;
          const layer = document.createElement("div");
          layer.id = layerId;
          layer.setAttribute("aria-hidden", "true");
          layer.style.cssText =
            "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
          let count = 0;
          for (const selector of sels) {
            let nodes: Element[] = [];
            try {
              nodes = Array.from(document.querySelectorAll(selector));
            } catch {
              continue;
            }
            for (const node of nodes) {
              const rect = node.getBoundingClientRect();
              const left = Math.max(0, rect.left);
              const top = Math.max(0, rect.top);
              const right = Math.min(window.innerWidth, rect.right);
              const bottom = Math.min(window.innerHeight, rect.bottom);
              if (right <= left || bottom <= top) continue;
              const box = document.createElement("div");
              box.style.cssText =
                "position:fixed;background:#111;pointer-events:none;z-index:2147483647;" +
                `left:${left}px;top:${top}px;width:${right - left}px;height:${bottom - top}px;`;
              layer.appendChild(box);
              count += 1;
            }
          }
          if (count > 0) document.documentElement.appendChild(layer);
          return count;
        },
        selectors
      );
      return Number(masked ?? 0);
    }
    case "page.unmaskSensitive": {
      const page = getPage(String(params.space), String(params.label));
      await page.evaluate(() => {
        const existing = document.getElementById("__autoqa_redaction_layer__");
        if (existing) existing.remove();
        return true;
      });
      return null;
    }
    case "page.startMonitoring": {
      const page = getPage(String(params.space), String(params.label));
      if (params.console !== false) {
        // Ego hides page console events from CDP by default; disabling the
        // automation signal and enabling Runtime exposes console/exception
        // events through page.events(). Verified on Ego 0.6.5.39.
        await page.cdp("egoAutomated.disable");
        await page.cdp("Runtime.enable");
      }
      if (params.network !== false) {
        await page.cdp("Network.enable");
      }
      // Drop setup events so monitoring starts with page activity.
      await page.events();
      return null;
    }
    case "page.events": {
      const page = getPage(String(params.space), String(params.label));
      const buffered = await page.events();
      return Array.isArray(buffered) ? buffered : [];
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
