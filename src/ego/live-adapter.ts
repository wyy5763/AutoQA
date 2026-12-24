import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  EgoCdpEvent,
  EgoMonitoringOptions,
  EgoPageAdapter,
  EgoRuntimeAdapter,
  EgoScrollOptions,
  EgoSelectValue,
  EgoTaskSpaceAdapter,
  EgoWaitState
} from "./contracts.js";
import { inspectEgoRuntime } from "./runtime-info.js";
import { normalizeTarget, parseCountTarget } from "./targets.js";

export interface EgoLiveRuntimeOptions {
  egoPath?: string;
  serverName?: string;
  runtimeVersion?: string;
  startTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

interface BridgeErrorShape {
  message: string;
  name?: string;
  code?: string;
  stack?: string;
}

const DEFAULT_START_TIMEOUT_MS = 15_000;

export class EgoLiveRuntime implements EgoRuntimeAdapter {
  readonly runtimeName = "ego" as const;
  readonly runtimeVersion: string;

  private readonly options: EgoLiveRuntimeOptions;
  private readonly readyFile = path.join(
    tmpdir(),
    `autoqa-ego-bridge-${process.pid}-${randomUUID()}.json`
  );
  private readonly tasks = new Set<EgoLiveTaskSpace>();
  private readonly pending = new Map<number, PendingRequest>();
  private child: ChildProcessWithoutNullStreams | undefined;
  private socket: net.Socket | undefined;
  private sequence = 0;
  private output = "";
  private spawnError: Error | undefined;
  private closePromise: Promise<void> | undefined;

  private constructor(runtimeVersion: string, options: EgoLiveRuntimeOptions) {
    this.runtimeVersion = runtimeVersion;
    this.options = options;
  }

  static async create(options: EgoLiveRuntimeOptions = {}): Promise<EgoLiveRuntime> {
    let runtimeVersion = options.runtimeVersion;
    if (!runtimeVersion) {
      const info = await inspectEgoRuntime();
      runtimeVersion = info.version ?? "unknown";
    }
    const runtime = new EgoLiveRuntime(runtimeVersion, options);
    await runtime.start();
    return runtime;
  }

  private async start(): Promise<void> {
    const bridgePath = fileURLToPath(new URL("./ego-bridge.js", import.meta.url));
    const bridgeSource = await readFile(bridgePath, "utf8");
    const source = `globalThis.__AUTOQA_CONFIG__ = ${JSON.stringify({ readyFile: toForwardSlashes(this.readyFile) })};\n${bridgeSource}`;

    const egoPath = this.options.egoPath ?? process.env.AUTOQA_EGO_PATH ?? "ego-browser";
    const serverName = this.options.serverName ?? process.env.AUTOQA_EGO_SERVER_NAME;
    const args = [
      ...(serverName ? [`--ego-server-name=${serverName}`] : []),
      "nodejs"
    ];

    const child = spawn(egoPath, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    child.stdout.on("data", (chunk: Buffer) => this.appendOutput(chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => this.appendOutput(chunk.toString()));
    child.on("error", (cause) => {
      this.spawnError = cause;
      this.failAllPending(
        new Error(`Failed to launch Ego bridge (${egoPath}): ${cause.message}`)
      );
    });
    child.on("exit", () => {
      this.failAllPending(new Error(`Ego bridge exited unexpectedly. ${this.diagnostics()}`));
    });
    child.stdin.on("error", () => {
      // Child might exit before consuming stdin; exit/error handlers report it.
    });
    child.stdin.write(source);
    child.stdin.end();

    const port = await this.waitForReady(this.options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS);
    await this.connect(port);
  }

  private appendOutput(text: string): void {
    this.output = (this.output + text).slice(-8000);
  }

  private diagnostics(): string {
    const trimmed = this.output.trim();
    return trimmed ? `Bridge output: ${trimmed}` : "No bridge output was captured.";
  }

  private async waitForReady(timeoutMs: number): Promise<number> {
    const errorFile = this.readyFile.replace(/\.json$/i, ".error.txt");
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.spawnError) throw this.spawnError;
      if (this.child?.exitCode !== null && this.child?.exitCode !== undefined) {
        throw new Error(`Ego bridge exited before it became ready. ${this.diagnostics()}`);
      }
      if (existsSync(errorFile)) {
        const message = await readFile(errorFile, "utf8").catch(() => "");
        await rm(errorFile, { force: true }).catch(() => {});
        throw new Error(`Ego bridge failed to start: ${message}`);
      }
      if (existsSync(this.readyFile)) {
        const content = await readFile(this.readyFile, "utf8").catch(() => "");
        let parsed: { port?: unknown } | undefined;
        try {
          parsed = JSON.parse(content) as { port?: unknown };
        } catch {
          parsed = undefined;
        }
        if (typeof parsed?.port === "number") {
          await rm(this.readyFile, { force: true }).catch(() => {});
          return parsed.port;
        }
      }
      await delay(50);
    }
    this.killChild();
    throw new Error(`Timed out waiting for the Ego bridge to start. ${this.diagnostics()}`);
  }

  private connect(port: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({ host: "127.0.0.1", port });
      let buffer = "";
      const onConnectError = (cause: Error) => reject(cause);
      socket.once("error", onConnectError);
      socket.once("connect", () => {
        socket.removeListener("error", onConnectError);
        socket.setEncoding("utf8");
        this.socket = socket;
        socket.on("data", (chunk: string | Buffer) => {
          buffer += String(chunk);
          let index: number;
          while ((index = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (line) this.handleResponseLine(line);
          }
        });
        socket.on("error", (cause) => {
          this.failAllPending(new Error(`Ego bridge transport error: ${cause.message}`));
        });
        socket.on("close", () => {
          this.failAllPending(new Error(`Ego bridge connection closed. ${this.diagnostics()}`));
        });
        resolve();
      });
    });
  }

  private handleResponseLine(line: string): void {
    let message: { id?: number | null; ok?: boolean; result?: unknown; error?: BridgeErrorShape };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      this.appendOutput(line);
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.ok) {
      pending.resolve(message.result);
      return;
    }
    const error = new Error(message.error?.message ?? "Ego bridge request failed");
    if (message.error?.name) error.name = message.error.name;
    const coded = error as Error & { code?: string };
    if (message.error?.code) coded.code = message.error.code;
    pending.reject(error);
  }

  private failAllPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private assertOpen(): void {
    if (!this.socket) throw new Error("Ego runtime is not connected");
  }

  /** @internal Transport used by live TaskSpace/Page adapters. */
  request<T>(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
    this.assertOpen();
    const socket = this.socket;
    if (!socket) throw new Error("Ego runtime is not connected");
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Ego bridge request timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer
      });
      try {
        socket.write(`${JSON.stringify({ id, method, params })}\n`);
      } catch (cause) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    });
  }

  async createTaskSpace(name: string): Promise<EgoTaskSpaceAdapter> {
    this.assertOpen();
    const result = await this.request<{ id: string; name: string }>(
      "task.create",
      { name },
      20_000
    );
    const task = new EgoLiveTaskSpace(this, result.id, result.name);
    this.tasks.add(task);
    return task;
  }

  async useTaskSpace(nameOrId: string): Promise<EgoTaskSpaceAdapter> {
    this.assertOpen();
    const result = await this.request<{ id: string; name: string }>(
      "task.use",
      { name: nameOrId },
      20_000
    );
    const task = new EgoLiveTaskSpace(this, result.id, result.name);
    this.tasks.add(task);
    return task;
  }

  notifyTaskFinished(task: EgoLiveTaskSpace): void {
    this.tasks.delete(task);
  }

  close(): Promise<void> {
    if (!this.closePromise) this.closePromise = this.doClose();
    return this.closePromise;
  }

  forceClose(): Promise<void> {
    if (!this.closePromise) this.closePromise = this.doForceClose();
    return this.closePromise;
  }

  private async doForceClose(): Promise<void> {
    this.failAllPending(new Error("Ego runtime was force-closed"));
    if (this.socket) {
      this.socket.destroy();
      this.socket = undefined;
    }
    this.killChild();
    this.child = undefined;
    await Promise.all([
      rm(this.readyFile, { force: true }).catch(() => {}),
      rm(this.readyFile.replace(/\.json$/i, ".error.txt"), { force: true }).catch(() => {})
    ]);
  }

  private async doClose(): Promise<void> {
    for (const task of Array.from(this.tasks)) {
      try {
        await task.finish({ keep: [] });
      } catch {
        // Continue shutting down the bridge even if one space failed to finish.
      }
    }
    if (this.socket) {
      try {
        await this.request("shutdown", {}, 5_000);
      } catch {
        // Best effort; transport is destroyed below.
      }
      this.socket.destroy();
      this.socket = undefined;
    }
    this.failAllPending(new Error("Ego runtime was closed"));
    await this.stopChild();
    await Promise.all([
      rm(this.readyFile, { force: true }).catch(() => {}),
      rm(this.readyFile.replace(/\.json$/i, ".error.txt"), { force: true }).catch(() => {})
    ]);
  }

  private async stopChild(): Promise<void> {
    const child = this.child;
    if (!child) return;
    if (child.exitCode === null && !child.killed) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          this.killChild();
          finish();
        }, 3_000);
        child.once("exit", finish);
      });
    }
    this.child = undefined;
  }

  private killChild(): void {
    try {
      this.child?.kill();
    } catch {
      // Ignore kill failures.
    }
  }
}

export class EgoLiveTaskSpace implements EgoTaskSpaceAdapter {
  readonly id: string;
  readonly name: string;
  private finished = false;
  private readonly pages = new Map<string, EgoLivePage>();

  constructor(
    private readonly runtime: EgoLiveRuntime,
    id: string,
    name: string
  ) {
    this.id = id;
    this.name = name;
  }

  page(label = "p1"): EgoPageAdapter {
    if (this.finished) {
      throw new Error(`TaskSpace "${this.name}" is already finished`);
    }
    let page = this.pages.get(label);
    if (!page) {
      page = new EgoLivePage(this.runtime, this.name, label);
      this.pages.set(label, page);
    }
    return page;
  }

  async newPage(): Promise<EgoPageAdapter> {
    if (this.finished) {
      throw new Error(`TaskSpace "${this.name}" is already finished`);
    }
    const created = await this.runtime.request<{ label?: unknown }>(
      "task.newPage",
      { space: this.name },
      20_000
    );
    const label = typeof created?.label === "string" && created.label ? created.label : undefined;
    if (!label) {
      throw new Error("Ego task.newPage did not return a page label");
    }
    const existing = this.pages.get(label);
    if (existing) return existing;
    const page = new EgoLivePage(this.runtime, this.name, label);
    this.pages.set(label, page);
    return page;
  }

  async finish(options: { keep?: "all" | string[] } = {}): Promise<void> {
    if (this.finished) return;
    await this.runtime.request<void>(
      "task.finish",
      { space: this.name, keep: options.keep ?? [] },
      20_000
    );
    this.finished = true;
    this.runtime.notifyTaskFinished(this);
  }
}

export class EgoLivePage implements EgoPageAdapter {
  private closed = false;

  constructor(
    private readonly runtime: EgoLiveRuntime,
    private readonly space: string,
    private readonly label: string
  ) {}

  private assertOpen(): void {
    if (this.closed) {
      throw new Error(`Ego Page "${this.label}" in TaskSpace "${this.space}" is closed`);
    }
  }

  private params(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { space: this.space, label: this.label, ...extra };
  }

  async goto(
    url: string,
    options?: { timeoutMs?: number; waitUntil?: "commit" | "domcontentloaded" | "load" | "networkidle" }
  ): Promise<void> {
    this.assertOpen();
    const params = this.params({ url });
    if (options?.timeoutMs !== undefined) params.timeoutMs = options.timeoutMs;
    if (options?.waitUntil !== undefined) params.waitUntil = options.waitUntil;
    const timeout = (options?.timeoutMs ?? 30_000) + 10_000;
    await this.runtime.request<void>("page.goto", params, timeout);
  }

  async snapshot(options?: {
    scope?: "full_page" | "only_within_viewport" | "subtree";
    root?: string;
    includeActionMarks?: boolean;
    includeStableLocator?: boolean;
  }): Promise<string> {
    this.assertOpen();
    const params = this.params();
    if (options?.scope !== undefined) params.scope = options.scope;
    if (options?.root !== undefined) params.root = options.root;
    if (options?.includeActionMarks !== undefined) params.includeActionMarks = options.includeActionMarks;
    if (options?.includeStableLocator !== undefined) params.includeStableLocator = options.includeStableLocator;
    return this.runtime.request<string>("page.snapshot", params, 30_000);
  }

  async getText(): Promise<string> {
    this.assertOpen();
    return this.runtime.request<string>("page.getText", this.params(), 15_000);
  }

  async title(): Promise<string> {
    this.assertOpen();
    return this.runtime.request<string>("page.title", this.params(), 15_000);
  }

  async click(target: string, options?: { timeoutMs?: number }): Promise<void> {
    this.assertOpen();
    const params = this.params({ target: normalizeTarget(target) });
    if (options?.timeoutMs !== undefined) params.timeoutMs = options.timeoutMs;
    const timeout = (options?.timeoutMs ?? 3_000) + 10_000;
    await this.runtime.request<void>("page.click", params, timeout);
  }

  async fill(target: string, value: string, options?: { timeoutMs?: number }): Promise<void> {
    this.assertOpen();
    const params = this.params({ target: normalizeTarget(target), value });
    if (options?.timeoutMs !== undefined) params.timeoutMs = options.timeoutMs;
    const timeout = (options?.timeoutMs ?? 3_000) + 10_000;
    await this.runtime.request<void>("page.fill", params, timeout);
  }

  async select(
    target: string,
    value: EgoSelectValue,
    options?: { timeoutMs?: number }
  ): Promise<void> {
    this.assertOpen();
    const params = this.params({ target: normalizeTarget(target), value });
    if (options?.timeoutMs !== undefined) params.timeoutMs = options.timeoutMs;
    const timeout = (options?.timeoutMs ?? 3_000) + 10_000;
    await this.runtime.request<unknown>("page.selectOption", params, timeout);
  }

  async setInputFiles(target: string, paths: string[]): Promise<void> {
    this.assertOpen();
    if (!Array.isArray(paths) || paths.length === 0) {
      throw new Error("setInputFiles requires at least one file path");
    }
    await this.runtime.request<void>(
      "page.setInputFiles",
      this.params({ target: normalizeTarget(target), paths }),
      30_000
    );
  }

  async isChecked(target: string): Promise<boolean> {
    this.assertOpen();
    return this.runtime.request<boolean>(
      "page.isChecked",
      this.params({ target: normalizeTarget(target) }),
      10_000
    );
  }

  async waitForSelector(
    target: string,
    options?: { state?: EgoWaitState; timeoutMs?: number }
  ): Promise<void> {
    this.assertOpen();
    const params = this.params({ target: normalizeTarget(target) });
    if (options?.state !== undefined) params.state = options.state;
    if (options?.timeoutMs !== undefined) params.timeoutMs = options.timeoutMs;
    const timeout = (options?.timeoutMs ?? 10_000) + 10_000;
    await this.runtime.request<void>("page.waitForSelector", params, timeout);
  }

  async scroll(options?: EgoScrollOptions): Promise<void> {
    this.assertOpen();
    const params = this.params();
    if (options?.direction !== undefined) params.direction = options.direction;
    if (options?.amount !== undefined) params.amount = options.amount;
    await this.runtime.request<void>("page.scroll", params, 10_000);
  }

  async acceptDialog(promptText?: string): Promise<boolean> {
    this.assertOpen();
    const params = this.params();
    if (promptText !== undefined) params.promptText = promptText;
    return this.runtime.request<boolean>("page.acceptDialog", params, 10_000);
  }

  async dismissDialog(): Promise<boolean> {
    this.assertOpen();
    return this.runtime.request<boolean>("page.dismissDialog", this.params(), 10_000);
  }

  async maskSensitive(selectors: string[]): Promise<number> {
    this.assertOpen();
    return this.runtime.request<number>(
      "page.maskSensitive",
      this.params({ selectors }),
      10_000
    );
  }

  async unmaskSensitive(): Promise<void> {
    this.assertOpen();
    await this.runtime.request<void>("page.unmaskSensitive", this.params(), 10_000);
  }

  async startMonitoring(options?: EgoMonitoringOptions): Promise<void> {
    this.assertOpen();
    const params = this.params();
    if (options?.network !== undefined) params.network = options.network;
    if (options?.console !== undefined) params.console = options.console;
    await this.runtime.request<void>("page.startMonitoring", params, 15_000);
  }

  async events(): Promise<EgoCdpEvent[]> {
    this.assertOpen();
    const buffered = await this.runtime.request<unknown>("page.events", this.params(), 15_000);
    if (!Array.isArray(buffered)) return [];
    return buffered.filter(
      (item): item is EgoCdpEvent =>
        Boolean(item) && typeof item === "object" && typeof (item as { method?: unknown }).method === "string"
    );
  }

  async isVisible(target: string): Promise<boolean> {
    this.assertOpen();
    return this.runtime.request<boolean>(
      "page.isVisible",
      this.params({ target: normalizeTarget(target) }),
      10_000
    );
  }

  async cdp(
    method: string,
    params: Record<string, unknown> = {},
    options?: { timeout?: number }
  ): Promise<Record<string, unknown> | undefined> {
    this.assertOpen();
    const payload = this.params({ method, params });
    if (options !== undefined) payload.options = options;
    const result = await this.runtime.request<Record<string, unknown> | null>(
      "page.cdp",
      payload,
      (options?.timeout ?? 15_000) + 5_000
    );
    return result ?? undefined;
  }

  async count(target: string): Promise<number> {
    this.assertOpen();
    const selector = parseCountTarget(normalizeTarget(target));
    switch (selector.kind) {
      case "role": {
        const params = this.params({
          role: selector.role,
          nameMode: selector.nameMode
        });
        if (selector.name !== undefined) params.name = selector.name;
        return this.runtime.request<number>("page.countRole", params, 15_000);
      }
      case "css":
        return this.runtime.request<number>(
          "page.countCss",
          this.params({ selector: selector.selector }),
          15_000
        );
      case "xpath":
        return this.runtime.request<number>(
          "page.countXpath",
          this.params({ expression: selector.expression }),
          15_000
        );
      case "text":
        return this.runtime.request<number>(
          "page.countText",
          this.params({
            text: selector.text,
            exact: selector.exact,
            caseSensitive: selector.caseSensitive
          }),
          15_000
        );
    }
  }

  async currentUrl(): Promise<string> {
    this.assertOpen();
    return this.runtime.request<string>("page.currentUrl", this.params(), 15_000);
  }

  async evaluate<T = unknown>(
    script: string | ((...args: any[]) => T),
    arg?: unknown
  ): Promise<T> {
    this.assertOpen();
    const source = typeof script === "function" ? script.toString() : script;
    const params = this.params({ script: source });
    if (arg !== undefined) params.arg = arg;
    return this.runtime.request<T>("page.evaluate", params, 30_000);
  }

  async screenshot(path: string): Promise<void> {
    this.assertOpen();
    await this.runtime.request<string>("page.screenshot", this.params({ path }), 30_000);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.runtime.request<void>("page.close", this.params(), 15_000);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toForwardSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}
