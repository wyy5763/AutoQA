import type { EvidenceRecord } from "../core/types.js";
import type { EgoPageAdapter } from "../ego/contracts.js";

export interface EvidenceManager {
  captureScreenshot(page: EgoPageAdapter, caseId: string, label: string): Promise<EvidenceRecord>;
}

export class FileEvidenceManager implements EvidenceManager {
  constructor(private readonly directory: string) {}

  async captureScreenshot(page: EgoPageAdapter, caseId: string, label: string): Promise<EvidenceRecord> {
    const safe = (value: string) => value.replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 80);
    const fileName = `${safe(caseId)}-${safe(label)}-${Date.now()}.png`;
    const path = `${this.directory}/${fileName}`;
    await page.screenshot(path);
    return {
      id: fileName,
      kind: "screenshot",
      path,
      capturedAt: new Date().toISOString(),
      description: label
    };
  }
}
