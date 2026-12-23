export type TestEventType =
  | "network.request"
  | "network.response"
  | "network.failed"
  | "console.error"
  | "console.warning"
  | "console.info"
  | "console.log"
  | "page.error";

export interface TestEvent {
  id: string;
  runId: string;
  caseId: string;
  stepId?: string;
  type: TestEventType;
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

export interface RawCdpEvent {
  method: string;
  params?: Record<string, unknown>;
  sessionId?: string;
}

export interface EventContext {
  runId: string;
  caseId: string;
  stepId?: string;
  pageLabel?: string;
}
