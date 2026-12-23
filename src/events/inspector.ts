import type { EgoPageAdapter } from "../ego/contracts.js";
import type { Redactor } from "../secrets/redact.js";
import { redactUnknown } from "../secrets/redact.js";
import { ConsoleCollector } from "../console/collector.js";
import { NetworkCollector } from "../network/collector.js";
import { EventBus } from "./event-bus.js";
import type { EventContext, TestEvent } from "./types.js";

export interface InspectorSessionOptions {
  runId: string;
  caseId: string;
  redact: Redactor;
  now?: () => Date;
  bus?: EventBus;
  onEvent?: (event: TestEvent) => void;
  /** Set false to skip CDP monitoring entirely. Default: true. */
  monitor?: boolean;
}

export interface EventCollectionWindow {
  startedAt: Date;
  finishedAt: Date;
  /** Trailing tolerance after the step end for late-stamped in-step events. Default: 250ms. */
  toleranceMs?: number;
}

/**
 * Trailing tolerance after a step finishes. There is deliberately no lookback
 * before `startedAt`: events stamped before the step began must stay
 * unassigned even when the next step starts within a second.
 */
export const DEFAULT_STEP_ATTRIBUTION_TOLERANCE_MS = 250;

function isWithinStepWindow(timestamp: string, window: EventCollectionWindow): boolean {
  const at = Date.parse(timestamp);
  if (!Number.isFinite(at)) return false;
  const trailing = Math.max(0, window.toleranceMs ?? DEFAULT_STEP_ATTRIBUTION_TOLERANCE_MS);
  return at >= window.startedAt.getTime() && at <= window.finishedAt.getTime() + trailing;
}

/**
 * Drains Ego Page CDP event buffers and normalizes them into TestEvents.
 * Events are redacted, optionally published to an EventBus, and attributed to
 * a step only when their timestamp falls inside that step's collection window;
 * events that cannot be attributed keep `stepId` unset so diagnosis can use
 * time-window and page-label correlation instead of a guessed step.
 */
export class InspectorSession {
  private readonly monitor: boolean;
  private readonly bus: EventBus;
  private readonly now: () => Date;
  private readonly network: NetworkCollector;
  private readonly console: ConsoleCollector;
  private readonly pages: Array<{ page: EgoPageAdapter; label: string }> = [];
  private readonly attached = new WeakSet<EgoPageAdapter>();
  private readonly collected: TestEvent[] = [];
  private readonly errors: string[] = [];
  private sequence = 0;

  constructor(private readonly options: InspectorSessionOptions) {
    this.monitor = options.monitor ?? true;
    this.now = options.now ?? (() => new Date());
    this.bus = options.bus ?? new EventBus();
    const clock = {
      now: this.now,
      nextId: () => `evt-${++this.sequence}`
    };
    this.network = new NetworkCollector(clock);
    this.console = new ConsoleCollector(clock);
  }

  get events(): TestEvent[] {
    return [...this.collected];
  }

  get monitorErrors(): string[] {
    return [...this.errors];
  }

  async attachPage(page: EgoPageAdapter, label?: string): Promise<void> {
    if (!this.monitor || this.attached.has(page)) return;
    this.attached.add(page);
    const resolvedLabel = label ?? `p${this.pages.length + 1}`;
    this.pages.push({ page, label: resolvedLabel });
    if (!page.startMonitoring || !page.events) {
      // Monitoring is optional on the adapter contract; minimal test doubles
      // simply produce no browser events.
      return;
    }
    try {
      await page.startMonitoring({ network: true, console: true });
    } catch (cause) {
      this.errors.push(
        `page ${resolvedLabel}: failed to enable monitoring: ${cause instanceof Error ? cause.message : String(cause)}`
      );
    }
  }

  /**
   * Collects buffered events from every attached page.
   * When `stepId` and `window` are provided, events whose own timestamp falls
   * outside the window are kept as unassigned (`stepId` omitted) instead of
   * being labelled with the step that happened to be draining the buffer.
   */
  async collect(stepId?: string, window?: EventCollectionWindow): Promise<TestEvent[]> {
    if (!this.monitor) return [];
    const fresh: TestEvent[] = [];
    for (const { page, label } of this.pages) {
      if (!page.events) continue;
      let rawEvents: unknown;
      try {
        rawEvents = await page.events();
      } catch (cause) {
        this.errors.push(
          `page ${label}: failed to read events: ${cause instanceof Error ? cause.message : String(cause)}`
        );
        continue;
      }
      if (!Array.isArray(rawEvents)) continue;
      for (const raw of rawEvents) {
        if (!raw || typeof raw !== "object") continue;
        const candidate = raw as { method?: unknown; params?: unknown; sessionId?: unknown };
        if (typeof candidate.method !== "string") continue;
        const rawEvent = {
          method: candidate.method,
          ...(candidate.params && typeof candidate.params === "object"
            ? { params: candidate.params as Record<string, unknown> }
            : {}),
          ...(typeof candidate.sessionId === "string" ? { sessionId: candidate.sessionId } : {})
        };
        const context: EventContext = {
          runId: this.options.runId,
          caseId: this.options.caseId,
          pageLabel: label
        };
        if (stepId !== undefined) context.stepId = stepId;
        const drafts = [
          ...this.network.handle(rawEvent, context),
          ...this.console.handle(rawEvent, context)
        ];
        for (const draft of drafts) {
          const redacted = redactUnknown(draft, this.options.redact);
          // Attribution gate: a buffered event may have occurred in an earlier
          // step and only become readable after the current step finishes.
          const attributed =
            stepId !== undefined &&
            window !== undefined &&
            redacted.stepId === stepId &&
            !isWithinStepWindow(redacted.timestamp, window);
          let event = redacted;
          if (attributed) {
            const { stepId: _omitted, ...rest } = redacted;
            event = rest;
          }
          this.collected.push(event);
          this.bus.publish(event);
          this.options.onEvent?.(event);
          fresh.push(event);
        }
      }
    }
    return fresh;
  }
}
