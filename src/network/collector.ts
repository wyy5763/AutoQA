import { createTestEvent } from "../events/factory.js";
import type { EventContext, RawCdpEvent, TestEvent } from "../events/types.js";

interface PendingRequest {
  url: string;
  method: string;
  resourceType?: string;
  monotonicStart?: number;
  wallTimeMs?: number;
}

export interface CollectorClock {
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

/**
 * CDP requestIds are only unique within one Page/session, so pending requests
 * are keyed by page label plus requestId. Otherwise interleaved requests on
 * multiple pages (for example p1 and p2 both using requestId "1") would be
 * matched to the wrong URL, method or timing.
 */
function pendingKey(context: EventContext, requestId: string): string {
  return `${context.pageLabel ?? ""}:${requestId}`;
}

/**
 * Normalizes raw CDP Network events (from Ego `page.events()`) into TestEvents.
 * Verified against Ego 0.6.5.39: requestWillBeSent, responseReceived,
 * loadingFailed and loadingFinished are buffered per Page.
 */
export class NetworkCollector {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly now: () => Date;

  constructor(private readonly clock: CollectorClock) {
    this.now = clock.now ?? (() => new Date());
  }

  handle(raw: RawCdpEvent, context: EventContext): TestEvent[] {
    const params = asRecord(raw.params) ?? {};
    switch (raw.method) {
      case "Network.requestWillBeSent":
        return this.onRequest(params, context);
      case "Network.responseReceived":
        return this.onResponse(params, context);
      case "Network.loadingFailed":
        return this.onFailed(params, context);
      case "Network.loadingFinished": {
        const requestId = asString(params.requestId);
        if (requestId) this.pending.delete(pendingKey(context, requestId));
        return [];
      }
      default:
        return [];
    }
  }

  private onRequest(params: Record<string, unknown>, context: EventContext): TestEvent[] {
    const request = asRecord(params.request);
    const requestId = asString(params.requestId);
    const url = asString(request?.url) ?? asString(params.documentURL);
    if (!url) return [];
    const method = asString(request?.method) ?? "GET";
    const resourceType = asString(params.type);
    const wallTimeMs = asNumber(params.wallTime) !== undefined
      ? (asNumber(params.wallTime) as number) * 1000
      : undefined;
    const monotonicStart = asNumber(params.timestamp);
    const timestampMs = wallTimeMs ?? this.now().getTime();
    if (requestId) {
      const pending: PendingRequest = { url, method };
      if (resourceType !== undefined) pending.resourceType = resourceType;
      if (monotonicStart !== undefined) pending.monotonicStart = monotonicStart;
      if (wallTimeMs !== undefined) pending.wallTimeMs = wallTimeMs;
      this.pending.set(pendingKey(context, requestId), pending);
    }
    const metadata: Record<string, unknown> = {};
    if (requestId) metadata.requestId = requestId;
    if (context.pageLabel) metadata.pageLabel = context.pageLabel;
    const initiator = asRecord(params.initiator);
    if (asString(initiator?.type)) metadata.initiatorType = asString(initiator?.type);
    return [
      createTestEvent(this.clock.nextId(), context, "network.request", {
        timestamp: new Date(timestampMs).toISOString(),
        url,
        method,
        ...(resourceType !== undefined ? { resourceType } : {}),
        ...(Object.keys(metadata).length > 0 ? { metadata } : {})
      })
    ];
  }

  private onResponse(params: Record<string, unknown>, context: EventContext): TestEvent[] {
    const requestId = asString(params.requestId);
    const pending = requestId ? this.pending.get(pendingKey(context, requestId)) : undefined;
    const response = asRecord(params.response);
    const url = asString(response?.url) ?? pending?.url;
    if (!url) return [];
    const status = asNumber(response?.status);
    const method = pending?.method ?? "GET";
    const resourceType = asString(params.type) ?? pending?.resourceType;
    const durationMs = this.durationSince(pending, asNumber(params.timestamp));
    const timestampMs = pending?.wallTimeMs !== undefined && durationMs !== undefined
      ? pending.wallTimeMs + durationMs
      : this.now().getTime();
    if (pending && resourceType !== undefined) pending.resourceType = resourceType;
    const metadata: Record<string, unknown> = {};
    if (requestId) metadata.requestId = requestId;
    if (context.pageLabel) metadata.pageLabel = context.pageLabel;
    if (asString(response?.mimeType)) metadata.mimeType = asString(response?.mimeType);
    return [
      createTestEvent(this.clock.nextId(), context, "network.response", {
        timestamp: new Date(timestampMs).toISOString(),
        url,
        method,
        ...(status !== undefined ? { status } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(resourceType !== undefined ? { resourceType } : {}),
        ...(Object.keys(metadata).length > 0 ? { metadata } : {})
      })
    ];
  }

  private onFailed(params: Record<string, unknown>, context: EventContext): TestEvent[] {
    const requestId = asString(params.requestId);
    const pending = requestId ? this.pending.get(pendingKey(context, requestId)) : undefined;
    const url = pending?.url;
    const method = pending?.method ?? "GET";
    const resourceType = asString(params.type) ?? pending?.resourceType;
    const errorText = asString(params.errorText) ?? "Network request failed";
    const endTimestamp = asNumber(params.timestamp);
    const durationMs = this.durationSince(pending, endTimestamp);
    // Prefer the original CDP wall-clock time (request wallTime + duration)
    // over collection time so step-window attribution stays accurate.
    const timestampMs =
      pending?.wallTimeMs !== undefined && durationMs !== undefined
        ? pending.wallTimeMs + durationMs
        : this.now().getTime();
    const metadata: Record<string, unknown> = {};
    if (requestId) metadata.requestId = requestId;
    if (context.pageLabel) metadata.pageLabel = context.pageLabel;
    if (params.canceled === true) metadata.canceled = true;
    if (requestId) this.pending.delete(pendingKey(context, requestId));
    return [
      createTestEvent(this.clock.nextId(), context, "network.failed", {
        timestamp: new Date(timestampMs).toISOString(),
        ...(url !== undefined ? { url } : {}),
        method,
        message: errorText,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(resourceType !== undefined ? { resourceType } : {}),
        ...(Object.keys(metadata).length > 0 ? { metadata } : {})
      })
    ];
  }

  private durationSince(pending: PendingRequest | undefined, endTimestamp: number | undefined): number | undefined {
    if (pending?.monotonicStart === undefined || endTimestamp === undefined) return undefined;
    return Math.max(0, Math.round((endTimestamp - pending.monotonicStart) * 1000));
  }
}
