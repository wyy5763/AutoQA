/**
 * AutoQA depends on this small contract, not on a particular Ego API version.
 * The concrete adapter must be implemented only after verifying the installed
 * Ego Lite package/CLI and its supported methods.
 */
export interface EgoPageAdapter {
  goto(url: string, options?: { timeoutMs?: number }): Promise<void>;
  snapshot(): Promise<string>;
  getText(): Promise<string>;
  click(target: string, options?: { timeoutMs?: number }): Promise<void>;
  fill(target: string, value: string, options?: { timeoutMs?: number }): Promise<void>;
  isVisible(target: string): Promise<boolean>;
  count(target: string): Promise<number>;
  currentUrl(): Promise<string>;
  screenshot(path: string): Promise<void>;
  close?(): Promise<void>;
}

export interface EgoTaskSpaceAdapter {
  readonly id: string;
  page(label?: string): EgoPageAdapter;
  close?(): Promise<void>;
}

export interface EgoRuntimeAdapter {
  readonly runtimeName: "ego";
  readonly runtimeVersion: string;
  createTaskSpace(name: string): Promise<EgoTaskSpaceAdapter>;
  useTaskSpace?(id: string): Promise<EgoTaskSpaceAdapter>;
}

export interface EgoRuntimeInfo {
  installed: boolean;
  version?: string;
  executable?: string;
  checkedAt: string;
  notes: string[];
}
