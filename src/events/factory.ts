import type { EventContext, TestEvent, TestEventType } from "./types.js";

export interface TestEventFields {
  timestamp: string;
  url?: string;
  method?: string;
  status?: number;
  message?: string;
  durationMs?: number;
  resourceType?: string;
  evidence?: string[];
  metadata?: Record<string, unknown>;
}

/** Builds a normalized TestEvent while omitting unset optional fields. */
export function createTestEvent(
  id: string,
  context: EventContext,
  type: TestEventType,
  fields: TestEventFields
): TestEvent {
  const event: TestEvent = {
    id,
    runId: context.runId,
    caseId: context.caseId,
    type,
    timestamp: fields.timestamp
  };
  if (context.stepId !== undefined) event.stepId = context.stepId;
  if (fields.url !== undefined) event.url = fields.url;
  if (fields.method !== undefined) event.method = fields.method;
  if (fields.status !== undefined) event.status = fields.status;
  if (fields.message !== undefined) event.message = fields.message;
  if (fields.durationMs !== undefined) event.durationMs = fields.durationMs;
  if (fields.resourceType !== undefined) event.resourceType = fields.resourceType;
  if (fields.evidence !== undefined) event.evidence = fields.evidence;
  if (fields.metadata !== undefined) event.metadata = fields.metadata;
  return event;
}
