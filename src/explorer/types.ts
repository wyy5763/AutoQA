import type { EgoRuntimeAdapter } from "../ego/contracts.js";

export type FeatureType =
  | "menu"
  | "tab"
  | "button"
  | "link"
  | "input"
  | "upload"
  | "download"
  | "api";

export type FeatureContext = "menu" | "tab" | "dialog" | "table-row" | "toolbar" | "main";

export interface RawDomFeature {
  label: string;
  type: FeatureType;
  context: FeatureContext;
  href: string;
  selector: string;
  disabled: boolean;
}

export interface RawApiEntry {
  method?: string;
  url: string;
  path: string;
  status?: number | null;
}

export interface PageFeature {
  label: string;
  type: FeatureType;
  context?: FeatureContext;
  href?: string;
  selector: string;
  disabled?: boolean;
  route?: string;
  method?: string;
  path?: string;
  status?: number | null;
  count?: number;
}

export interface FlattenedFeature extends PageFeature {
  id: string;
  route: string;
  source: "page-baseline";
  featureKey: string;
}

export interface ApiEndpoint {
  method: string;
  url: string;
  path: string;
  status: number | null;
  count?: number;
}

export interface PageBaseline {
  url: string;
  route: string;
  title: string;
  depth?: number;
  features: PageFeature[];
  apiEndpoints: ApiEndpoint[];
  links: string[];
  snapshotPath?: string;
  errors: string[];
}

export interface FeatureMapSource {
  requestedUrls: string[];
  method: "ego-browser";
  collectApi: boolean;
  expandMenus: boolean;
  depth: number;
  maxPages: number;
  sameOriginOnly: boolean;
  waitMs?: number;
  apiCapture: "performance-resource-timing" | "disabled";
}

/**
 * Feature map persisted by the Intelligent Explorer. The schema stays close
 * to the legacy `page-baseline.json` model (pages + flattened PF-xxx features)
 * so coverage-gap and supplemental-case tooling can be ported later.
 */
export interface FeatureMap {
  schemaVersion: 1;
  generatedAt: string;
  project: string;
  env: string;
  runtimeVersion?: string;
  source: FeatureMapSource;
  pages: PageBaseline[];
  features: FlattenedFeature[];
}

export interface ExploreEvent {
  type: string;
  detail?: Record<string, unknown>;
}

export interface ExploreOptions {
  runtime: EgoRuntimeAdapter;
  startUrl: string;
  baseUrl?: string;
  project?: string;
  maxPages?: number;
  maxDepth?: number;
  sameOriginOnly?: boolean;
  collectApi?: boolean;
  expandMenus?: boolean;
  waitMs?: number;
  timeoutMs?: number;
  outPath?: string;
  snapshotDir?: string;
  now?: () => Date;
  onEvent?: (event: ExploreEvent) => void;
}

export interface ExploreResult {
  featureMap: FeatureMap;
  outPath: string;
  snapshotDir: string;
  snapshotPaths: string[];
}
