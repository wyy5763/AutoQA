import type { EvidenceRecord } from "../core/types.js";
import type { EgoPageAdapter } from "../ego/contracts.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Redactor } from "../secrets/redact.js";

export interface EvidenceManager {
  captureScreenshot(page: EgoPageAdapter, caseId: string, label: string): Promise<EvidenceRecord>;
  captureSnapshot(page: EgoPageAdapter, caseId: string, label: string): Promise<EvidenceRecord>;
}

function safeName(value: string): string {
  return value.replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 80);
}

export class FileEvidenceManager implements EvidenceManager {
  constructor(
    private readonly directory: string,
    private readonly redact: Redactor = (text) => text
  ) {}

  async captureScreenshot(page: EgoPageAdapter, caseId: string, label: string): Promise<EvidenceRecord> {
    const fileName = `${safeName(caseId)}-${safeName(label)}-${Date.now()}.png`;
    const filePath = path.join(this.directory, fileName);
    await page.screenshot(filePath);
    return {
      id: fileName,
      kind: "screenshot",
      path: filePath,
      capturedAt: new Date().toISOString(),
      description: label
    };
  }

  async captureSnapshot(page: EgoPageAdapter, caseId: string, label: string): Promise<EvidenceRecord> {
    const fileName = `${safeName(caseId)}-${safeName(label)}-${Date.now()}.txt`;
    const filePath = path.join(this.directory, fileName);
    const snapshot = this.redact(await page.snapshot({ scope: "full_page" }));
    await mkdir(this.directory, { recursive: true });
    await writeFile(filePath, snapshot, "utf8");
    return {
      id: fileName,
      kind: "snapshot",
      path: filePath,
      capturedAt: new Date().toISOString(),
      description: label
    };
  }
}
