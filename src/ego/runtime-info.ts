import { execFile } from "node:child_process";
import type { EgoRuntimeInfo } from "./contracts.js";

/** Verified against this workspace's local Ego Lite installation (2026-12-22). */
export const VERIFIED_EGO_BROWSER_VERSION = "0.6.5.39";
export const VERIFIED_EGO_SKILL_GUIDE_VERSION = "2.3.1";

function runCommand(
  file: string,
  args: string[],
  timeoutMs = 15_000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve({ stdout: stdout ?? "", stderr: stderr ?? "" });
      }
    );
  });
}

export async function findEgoExecutable(): Promise<string | undefined> {
  const locator = process.platform === "win32" ? "where" : "which";
  try {
    const { stdout } = await runCommand(locator, ["ego-browser"], 5_000);
    const first = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    return first || undefined;
  } catch {
    return undefined;
  }
}

export interface InspectEgoOptions {
  includeSkillGuide?: boolean;
}

export async function inspectEgoRuntime(options: InspectEgoOptions = {}): Promise<EgoRuntimeInfo> {
  const checkedAt = new Date().toISOString();
  const executable = await findEgoExecutable();
  const command = executable ?? "ego-browser";
  const notes: string[] = [];

  let versionText = "";
  try {
    const { stdout, stderr } = await runCommand(command, ["--version"], 10_000);
    versionText = `${stdout}\n${stderr}`.trim();
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    notes.push(`Failed to run "ego-browser --version": ${reason}`);
    if (!executable) notes.push("ego-browser was not found in PATH");
    return { installed: false, checkedAt, notes };
  }

  const version = /ego-browser\s+([\w.-]+)/i.exec(versionText)?.[1];
  const chromiumVersion = /chromium\s+([\w.-]+)/i.exec(versionText)?.[1];
  const nodeVersion = /\bnode\s+(v[\w.-]+)/i.exec(versionText)?.[1];

  let skillGuideVersion: string | undefined;
  if (options.includeSkillGuide) {
    try {
      const { stdout, stderr } = await runCommand(command, ["skill"], 15_000);
      const guideText = `${stdout}\n${stderr}`;
      skillGuideVersion = /ego-browser usage guide v([\w.-]+)/i.exec(guideText)?.[1];
    } catch (cause) {
      notes.push(`Failed to read ego-browser skill guide: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  if (version === VERIFIED_EGO_BROWSER_VERSION) {
    notes.push(`Matches verified ego-browser baseline ${VERIFIED_EGO_BROWSER_VERSION}`);
  } else if (version) {
    notes.push(
      `Detected ego-browser ${version}; adapter was verified against ${VERIFIED_EGO_BROWSER_VERSION}. Re-run live smoke before relying on it.`
    );
  }
  if (skillGuideVersion) {
    if (skillGuideVersion === VERIFIED_EGO_SKILL_GUIDE_VERSION) {
      notes.push(`Matches verified ego-browser usage guide v${VERIFIED_EGO_SKILL_GUIDE_VERSION}`);
    } else {
      notes.push(
        `Detected usage guide v${skillGuideVersion}; verified baseline is v${VERIFIED_EGO_SKILL_GUIDE_VERSION}`
      );
    }
  }

  return {
    installed: true,
    ...(version !== undefined ? { version } : {}),
    ...(executable !== undefined ? { executable } : {}),
    ...(chromiumVersion !== undefined ? { chromiumVersion } : {}),
    ...(nodeVersion !== undefined ? { nodeVersion } : {}),
    ...(skillGuideVersion !== undefined ? { skillGuideVersion } : {}),
    checkedAt,
    notes
  };
}
