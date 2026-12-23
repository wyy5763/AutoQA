import type { EvidenceRecord } from "../core/types.js";
import type { EgoPageAdapter } from "../ego/contracts.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Redactor } from "../secrets/redact.js";

export interface EvidenceManager {
  captureScreenshot(page: EgoPageAdapter, caseId: string, label: string): Promise<EvidenceRecord>;
  captureSnapshot(page: EgoPageAdapter, caseId: string, label: string): Promise<EvidenceRecord>;
}

/** Default regions masked before screenshots are taken. */
export const DEFAULT_MASK_SELECTORS: readonly string[] = [
  'input[type="password"]',
  'input[autocomplete="current-password"]',
  'input[autocomplete="new-password"]',
  'input[name*="password" i]',
  'input[id*="password" i]',
  'input[name*="token" i]',
  'input[id*="token" i]',
  "[data-autoqa-sensitive]",
  "[data-sensitive]"
];

function safeName(value: string): string {
  return value.replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 80);
}

export class FileEvidenceManager implements EvidenceManager {
  private readonly maskSelectors: string[];

  constructor(
    private readonly directory: string,
    private readonly redact: Redactor = (text) => text,
    additionalMaskSelectors: string[] = []
  ) {
    const merged = new Set<string>([...DEFAULT_MASK_SELECTORS, ...additionalMaskSelectors]);
    merged.delete("");
    this.maskSelectors = Array.from(merged);
  }

  async captureScreenshot(page: EgoPageAdapter, caseId: string, label: string): Promise<EvidenceRecord> {
    const fileName = `${safeName(caseId)}-${safeName(label)}-${Date.now()}.png`;
    const filePath = path.join(this.directory, fileName);
    let maskedElements: number | undefined;
    if (this.maskSelectors.length > 0) {
      if (!page.maskSensitive) {
        throw new Error(
          "Screenshot masking is required but the adapter does not support maskSensitive(); refusing to capture unmasked evidence"
        );
      }
      maskedElements = await page.maskSensitive(this.maskSelectors);
    }
    try {
      await page.screenshot(filePath);
    } finally {
      if (maskedElements !== undefined) {
        try {
          await page.unmaskSensitive?.();
        } catch {
          // Overlay cleanup must not mask the original screenshot outcome.
        }
      }
    }
    const record: EvidenceRecord = {
      id: fileName,
      kind: "screenshot",
      path: filePath,
      capturedAt: new Date().toISOString(),
      description: label
    };
    if (maskedElements !== undefined) {
      record.metadata = { maskedElements, maskSelectors: this.maskSelectors };
    }
    return record;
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
