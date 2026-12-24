import { appendFile } from "node:fs/promises";
import type { AICallLogEntry, AICallStatus, AIUsageTotals } from "./types.js";

export interface AICallLoggerOptions {
  filePath?: string;
  now?: () => Date;
}

/**
 * Records model calls without prompts or secrets: only lengths, token usage,
 * timing, status and error metadata are persisted.
 */
export class AICallLogger {
  readonly entries: AICallLogEntry[] = [];
  private sequence = 0;
  private readonly filePath?: string;
  private readonly now: () => Date;

  constructor(options: AICallLoggerOptions = {}) {
    if (options.filePath !== undefined) this.filePath = options.filePath;
    this.now = options.now ?? (() => new Date());
  }

  record(entry: Omit<AICallLogEntry, "sequence">): AICallLogEntry {
    this.sequence += 1;
    const full: AICallLogEntry = { ...entry, sequence: this.sequence };
    this.entries.push(full);
    if (this.filePath !== undefined) {
      void appendFile(this.filePath, `${JSON.stringify(full)}\n`, "utf8").catch(() => {
        // Logging must never break the test workflow.
      });
    }
    return full;
  }

  usage(): AIUsageTotals {
    const totals: AIUsageTotals = {
      calls: 0,
      failures: 0,
      promptChars: 0,
      responseChars: 0,
      inputTokens: 0,
      outputTokens: 0
    };
    for (const entry of this.entries) {
      totals.calls += 1;
      if (entry.status !== "success") totals.failures += 1;
      totals.promptChars += entry.promptChars;
      totals.responseChars += entry.responseChars ?? 0;
      totals.inputTokens += entry.inputTokens ?? 0;
      totals.outputTokens += entry.outputTokens ?? 0;
    }
    return totals;
  }

  nowIso(): string {
    return this.now().toISOString();
  }
}

export function makeAICallId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

export function summarizeAIStatus(status: AICallStatus): string {
  return status;
}
