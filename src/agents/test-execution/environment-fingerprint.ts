import { createHash } from "node:crypto";
import type { EnvironmentMetadata } from "./types.js";

export interface EnvironmentFingerprintInput {
  projectId: string;
  environment: string;
  baseUrl?: string | null;
}

export interface EnvironmentMetadataInput {
  environment: string;
  baseUrl?: string | null;
  runtimeName?: string;
  runtimeVersion?: string;
}

/**
 * Normalizes a base URL to its origin so path/query differences never create
 * a new environment. Unparseable values are kept (trimmed/lowercased) so two
 * different raw strings still never collide; empty values become null.
 */
export function normalizeBaseUrl(value?: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.toLowerCase();
  }
}

/**
 * Stable fingerprint of the execution environment (project + environment +
 * normalized baseUrl). Runtime version is intentionally excluded: upgrading
 * ego-browser must not invalidate all historical results; it is recorded as
 * metadata only.
 */
export function buildEnvironmentFingerprint(input: EnvironmentFingerprintInput): string {
  const environment = input.environment.trim();
  const payload = {
    baseUrl: normalizeBaseUrl(input.baseUrl),
    environment: environment.length > 0 ? environment : "test",
    projectId: input.projectId
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

export function buildEnvironmentMetadata(input: EnvironmentMetadataInput): EnvironmentMetadata {
  const metadata: EnvironmentMetadata = {
    environment: input.environment,
    baseUrl: normalizeBaseUrl(input.baseUrl)
  };
  if (input.runtimeName !== undefined) metadata.runtimeName = input.runtimeName;
  if (input.runtimeVersion !== undefined) metadata.runtimeVersion = input.runtimeVersion;
  return metadata;
}
