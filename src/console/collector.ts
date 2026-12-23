import { createTestEvent } from "../events/factory.js";
import type { EventContext, RawCdpEvent, TestEvent } from "../events/types.js";

export interface ConsoleCollectorClock {
  now?: () => Date;
  nextId: () => string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function formatRemoteObject(value: unknown): string {
  const object = asRecord(value);
  if (!object) return String(value ?? "");
  if ("value" in object) {
    const raw = object.value;
    if (typeof raw === "string") return raw;
    if (raw === null || typeof raw !== "object") return String(raw);
    try {
      return JSON.stringify(raw);
    } catch {
      return String(raw);
    }
  }
  if (typeof object.unserializableValue === "string") return object.unserializableValue;
  if (typeof object.description === "string") return object.description;
  if (object.type === "undefined") return "undefined";
  return typeof object.type === "string" ? `[${object.type}]` : "[object]";
}

function consoleEventType(consoleType: string): TestEvent["type"] {
  switch (consoleType) {
    case "error":
    case "assert":
      return "console.error";
    case "warning":
    case "warn":
      return "console.warning";
    case "info":
    case "debug":
      return "console.info";
    default:
      return "console.log";
  }
}

function timestampFrom(rawTimestamp: unknown, now: () => Date): string {
  const value = asNumber(rawTimestamp);
  if (value !== undefined && value > 1_000_000_000_000) {
    return new Date(value).toISOString();
  }
  return now().toISOString();
}

/**
 * Normalizes CDP Runtime.consoleAPICalled / Runtime.exceptionThrown events.
 * Verified on Ego 0.6.5.39 after `page.cdp("egoAutomated.disable")` followed by
 * `page.cdp("Runtime.enable")`.
 */
export class ConsoleCollector {
  private readonly now: () => Date;

  constructor(private readonly clock: ConsoleCollectorClock) {
    this.now = clock.now ?? (() => new Date());
  }

  handle(raw: RawCdpEvent, context: EventContext): TestEvent[] {
    const params = asRecord(raw.params) ?? {};
    switch (raw.method) {
      case "Runtime.consoleAPICalled":
        return this.onConsoleApi(params, context);
      case "Runtime.exceptionThrown":
        return this.onException(params, context);
      default:
        return [];
    }
  }

  private onConsoleApi(params: Record<string, unknown>, context: EventContext): TestEvent[] {
    const consoleType = asString(params.type) ?? "log";
    const args = Array.isArray(params.args) ? params.args : [];
    const message = args.map(formatRemoteObject).join(" ");
    const stackTrace = asRecord(params.stackTrace);
    const frames = Array.isArray(stackTrace?.callFrames) ? stackTrace.callFrames : [];
    const frame = asRecord(frames[0]);
    const sourceUrl = asString(frame?.url);
    const metadata: Record<string, unknown> = { consoleType };
    if (context.pageLabel) metadata.pageLabel = context.pageLabel;
    if (sourceUrl) metadata.sourceUrl = sourceUrl;
    const lineNumber = asNumber(frame?.lineNumber);
    if (lineNumber !== undefined) metadata.lineNumber = lineNumber;
    const columnNumber = asNumber(frame?.columnNumber);
    if (columnNumber !== undefined) metadata.columnNumber = columnNumber;
    return [
      createTestEvent(this.clock.nextId(), context, consoleEventType(consoleType), {
        timestamp: timestampFrom(params.timestamp, this.now),
        ...(sourceUrl !== undefined ? { url: sourceUrl } : {}),
        message: message || consoleType,
        metadata
      })
    ];
  }

  private onException(params: Record<string, unknown>, context: EventContext): TestEvent[] {
    const details = asRecord(params.exceptionDetails) ?? {};
    const exception = asRecord(details.exception);
    const description = asString(exception?.description);
    const exceptionValue = exception && "value" in exception ? String(exception.value) : undefined;
    const text = asString(details.text) ?? "Uncaught exception";
    const message = description ?? (exceptionValue ? `${text}: ${exceptionValue}` : text);
    const url = asString(details.url);
    const metadata: Record<string, unknown> = { text };
    if (context.pageLabel) metadata.pageLabel = context.pageLabel;
    const lineNumber = asNumber(details.lineNumber);
    if (lineNumber !== undefined) metadata.lineNumber = lineNumber;
    const columnNumber = asNumber(details.columnNumber);
    if (columnNumber !== undefined) metadata.columnNumber = columnNumber;
    const exceptionId = asNumber(details.exceptionId);
    if (exceptionId !== undefined) metadata.exceptionId = exceptionId;
    return [
      createTestEvent(this.clock.nextId(), context, "page.error", {
        timestamp: timestampFrom(params.timestamp, this.now),
        ...(url !== undefined ? { url } : {}),
        message,
        metadata
      })
    ];
  }
}
