import type { EgoRuntimeAdapter } from "../../ego/contracts.js";

export type PageType =
  | "LIST"
  | "CRUD"
  | "CRUD_LIST"
  | "FORM"
  | "DETAIL"
  | "AUTH"
  | "UPLOAD"
  | "DOWNLOAD"
  | "DASHBOARD"
  | "WORKFLOW"
  | "UNKNOWN";

export type ExplorationStatus = "completed" | "partial" | "failed" | "unexplored";

export interface PageElement {
  elementId: string;
  type: string;
  label: string;
  selector?: string;
  route?: string;
  disabled?: boolean;
  risk?: "safe" | "caution" | "destructive";
}

export interface PageFeatureRecord {
  featureId: string;
  name: string;
  type: string;
  selector?: string;
  risk?: "safe" | "caution" | "destructive";
  [key: string]: unknown;
}

export interface BusinessFlowRecord {
  flowId: string;
  name: string;
  steps?: string[];
  [key: string]: unknown;
}

export interface ApiObservationRecord {
  method: string;
  path: string;
  url?: string;
  status?: number | null;
  [key: string]: unknown;
}

export interface ExploredPage {
  pageId: string;
  name: string;
  url: string;
  pageType: PageType;
  features: PageFeatureRecord[];
  elements: PageElement[];
  businessFlows: BusinessFlowRecord[];
  apiObservations: ApiObservationRecord[];
  explorationStatus: ExplorationStatus;
  unexploredReason?: string;
}

export interface PageExploration {
  schemaVersion?: 1;
  projectId: string;
  generatedAt?: string;
  source?: Record<string, unknown>;
  pages: ExploredPage[];
  coverage: {
    discoveredPages: number;
    exploredPages: number;
    unexploredPages: number;
  };
  warnings: string[];
}

export interface ExploreStageOptions {
  maxPages?: number;
  maxDepth?: number;
  sameOriginOnly?: boolean;
  collectApi?: boolean;
  expandMenus?: boolean;
  waitMs?: number;
  timeoutMs?: number;
  ignoreHTTPSErrors?: boolean;
}

export interface PageExplorationAgentInput {
  /** System URL to explore with the existing Ego Explorer. */
  projectUrl?: string;
  /** Injected Ego runtime (never created inside the agent). */
  runtime?: EgoRuntimeAdapter;
  /** Reuse an existing Explorer feature-map.json instead of launching Ego. */
  featureMapFile?: string;
  exploreOptions?: ExploreStageOptions;
}

export interface PageExplorationAgentOutput {
  filePath: string;
  featureMapPath?: string;
  exploration: PageExploration;
}
