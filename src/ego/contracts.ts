/**
 * AutoQA depends on this small contract, not on a particular Ego API version.
 * The live implementation in ./live-adapter.ts targets the verified Ego Lite
 * TaskSpace v2 API (see docs/architecture.md).
 */
export interface EgoPageAdapter {
  goto(
    url: string,
    options?: { timeoutMs?: number; waitUntil?: "commit" | "domcontentloaded" | "load" | "networkidle" }
  ): Promise<void>;
  snapshot(options?: {
    scope?: "full_page" | "only_within_viewport" | "subtree";
    root?: string;
    includeActionMarks?: boolean;
    includeStableLocator?: boolean;
  }): Promise<string>;
  getText(): Promise<string>;
  title?(): Promise<string>;
  click(target: string, options?: { timeoutMs?: number }): Promise<void>;
  fill(target: string, value: string, options?: { timeoutMs?: number }): Promise<void>;
  select?(
    target: string,
    value: EgoSelectValue,
    options?: { timeoutMs?: number }
  ): Promise<void>;
  setInputFiles?(target: string, paths: string[]): Promise<void>;
  isChecked?(target: string): Promise<boolean>;
  waitForSelector?(
    target: string,
    options?: { state?: EgoWaitState; timeoutMs?: number }
  ): Promise<void>;
  scroll?(options?: EgoScrollOptions): Promise<void>;
  acceptDialog?(promptText?: string): Promise<boolean>;
  dismissDialog?(): Promise<boolean>;
  /** Draws an opaque overlay over sensitive elements before screenshots. */
  maskSensitive?(selectors: string[]): Promise<number>;
  unmaskSensitive?(): Promise<void>;
  /** Enables CDP network/console buffering on this page (Ego page.events()). */
  startMonitoring?(options?: EgoMonitoringOptions): Promise<void>;
  /** Reads and clears buffered CDP events for this page. */
  events?(): Promise<EgoCdpEvent[]>;
  isVisible(target: string): Promise<boolean>;
  count(target: string): Promise<number>;
  /**
   * Runs a self-contained function or expression in the page and returns
   * JSON-serializable data. Used by the Intelligent Explorer for structured
   * DOM extraction; keep callbacks free of outer closures.
   */
  evaluate?<T = unknown>(
    script: string | ((...args: any[]) => T),
    arg?: unknown
  ): Promise<T>;
  /** Runs a raw CDP command bound to this page (e.g. Security.setIgnoreCertificateErrors). */
  cdp?(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeout?: number }
  ): Promise<Record<string, unknown> | undefined>;
  currentUrl(): Promise<string>;
  screenshot(path: string): Promise<void>;
  close?(): Promise<void>;
}

export type EgoSelectValue =
  | string
  | string[]
  | { value?: string; label?: string; index?: number };

export type EgoWaitState = "attached" | "detached" | "visible" | "hidden";

export interface EgoScrollOptions {
  direction?: "up" | "down" | "top" | "bottom";
  amount?: number;
}

export interface EgoMonitoringOptions {
  network?: boolean;
  console?: boolean;
}

export interface EgoCdpEvent {
  method: string;
  params?: Record<string, unknown>;
  sessionId?: string;
}

export interface EgoTaskSpaceAdapter {
  readonly id: string;
  readonly name?: string;
  page(label?: string): EgoPageAdapter;
  newPage?(): Promise<EgoPageAdapter>;
  /**
   * Ends the Ego goal. In Ego this maps to `task.finish({ keep })`; it closes
   * agent-owned Pages and releases the TaskSpace. It is not equivalent to
   * closing a single Page.
   */
  finish(options?: { keep?: "all" | string[] }): Promise<void>;
}

export interface EgoRuntimeAdapter {
  readonly runtimeName: "ego";
  readonly runtimeVersion: string;
  createTaskSpace(name: string): Promise<EgoTaskSpaceAdapter>;
  useTaskSpace?(nameOrId: string): Promise<EgoTaskSpaceAdapter>;
  /** Releases the adapter transport/process. Does not belong to runner logic. */
  close?(): Promise<void>;
  /**
   * Emergency shutdown for hard cancellation: closes the transport and child
   * process immediately without waiting for graceful task.finish. Ego has no
   * public API to cancel an in-flight action, so graceful cleanup may queue.
   */
  forceClose?(): Promise<void>;
}

export interface EgoRuntimeInfo {
  installed: boolean;
  version?: string;
  executable?: string;
  chromiumVersion?: string;
  nodeVersion?: string;
  skillGuideVersion?: string;
  checkedAt: string;
  notes: string[];
}
