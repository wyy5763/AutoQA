import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export interface LockOwner {
  pid: number;
  token: string;
  createdAt: string;
  hostname?: string;
}

export interface FileLockOptions {
  /** Maximum time to wait for the lock before failing (default 15000ms). */
  timeoutMs?: number;
  /** Age threshold used to recover malformed/ownerless stale locks (default 30000ms). */
  staleMs?: number;
  /** Base retry delay while waiting (default 10ms). */
  retryDelayMs?: number;
}

export class FileLockTimeoutError extends Error {
  readonly lockPath: string;
  readonly waitedMs: number;
  readonly holder: LockOwner | null;

  constructor(lockPath: string, waitedMs: number, holder: LockOwner | null) {
    const holderText =
      holder !== null
        ? `held by pid=${holder.pid}, token=${holder.token}, createdAt=${holder.createdAt}`
        : "owner unknown";
    super(
      `Timed out after ${waitedMs}ms waiting for lock ${lockPath} (${holderText}). If the holder process crashed, the stale lock will be recovered automatically on the next attempt, or remove the stale lock file.`
    );
    this.name = "FileLockTimeoutError";
    this.lockPath = lockPath;
    this.waitedMs = waitedMs;
    this.holder = holder;
  }
}

function errorCode(cause: unknown): string | undefined {
  return (cause as NodeJS.ErrnoException | null)?.code;
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    const code = errorCode(cause);
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    return false;
  }
}

/**
 * Writes a file via temp-file + fsync + rename so readers never observe a
 * partially written document and a crash cannot corrupt the existing file.
 */
export async function writeFileAtomic(
  filePath: string,
  content: string | Buffer
): Promise<void> {
  const resolved = path.resolve(filePath);
  const directory = path.dirname(resolved);
  await mkdir(directory, { recursive: true });
  const tempPath = path.join(
    directory,
    `.${path.basename(resolved)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
  );
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(tempPath, "wx");
    await handle.writeFile(content);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tempPath, resolved);
  } catch (cause) {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    await unlink(tempPath).catch(() => undefined);
    throw cause;
  }
}

function parseOwner(rawContent: string): LockOwner | null {
  try {
    const parsed: unknown = JSON.parse(rawContent);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.pid !== "number" ||
      !Number.isInteger(record.pid) ||
      record.pid <= 0 ||
      typeof record.token !== "string" ||
      record.token.length === 0
    ) {
      return null;
    }
    const owner: LockOwner = {
      pid: record.pid,
      token: record.token,
      createdAt: typeof record.createdAt === "string" ? record.createdAt : ""
    };
    if (typeof record.hostname === "string" && record.hostname.length > 0) {
      owner.hostname = record.hostname;
    }
    return owner;
  } catch {
    return null;
  }
}

interface LockInspection {
  stale: boolean;
  owner: LockOwner | null;
  rawContent: string | null;
}

async function inspectLock(lockPath: string, staleMs: number): Promise<LockInspection> {
  let info;
  try {
    info = await stat(lockPath);
  } catch (cause) {
    if (errorCode(cause) === "ENOENT") return { stale: false, owner: null, rawContent: null };
    throw cause;
  }
  let rawContent: string | null = null;
  try {
    rawContent = await readFile(lockPath, "utf8");
  } catch (cause) {
    if (errorCode(cause) === "ENOENT") return { stale: false, owner: null, rawContent: null };
    throw cause;
  }
  const owner = rawContent !== null ? parseOwner(rawContent) : null;
  const ageMs = Date.now() - info.mtimeMs;
  if (owner === null) {
    // A lock file without a valid owner is only recovered after a grace period
    // so that a concurrent creator writing its metadata is not disturbed.
    return { stale: ageMs >= staleMs, owner: null, rawContent };
  }
  if (owner.pid === process.pid) return { stale: false, owner, rawContent };
  if (!isProcessAlive(owner.pid)) return { stale: true, owner, rawContent };
  return { stale: false, owner, rawContent };
}

async function removeStaleLock(lockPath: string, expectedContent: string | null): Promise<void> {
  const tombstone = `${lockPath}.stale.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    await rename(lockPath, tombstone);
  } catch (cause) {
    if (errorCode(cause) === "ENOENT") return;
    throw cause;
  }
  let movedContent: string | null = null;
  try {
    movedContent = await readFile(tombstone, "utf8");
  } catch {
    movedContent = null;
  }
  if (expectedContent !== null && movedContent !== null && movedContent !== expectedContent) {
    // Another process replaced the stale lock between inspection and rename.
    // Try to restore the fresh lock so its holder is not disturbed.
    try {
      await writeFile(lockPath, movedContent, { encoding: "utf8", flag: "wx" });
    } catch {
      // Lock path was taken again; nothing else can be restored safely.
    }
  }
  await unlink(tombstone).catch(() => undefined);
}

async function releaseLock(lockPath: string, token: string): Promise<void> {
  try {
    const rawContent = await readFile(lockPath, "utf8");
    const owner = parseOwner(rawContent);
    if (owner !== null && owner.token === token) {
      await unlink(lockPath);
    }
  } catch (cause) {
    if (errorCode(cause) !== "ENOENT") {
      // Never mask the task result with a release failure; stale recovery will
      // clean up a lock that could not be removed here.
    }
  }
}

/**
 * Runs `task` while holding an exclusive cross-process file lock. The lock is
 * created with `open('wx')`, records pid/token/createdAt, recovers stale locks
 * left behind by dead processes (or malformed locks older than `staleMs`) and
 * is removed only by the token owner.
 */
export async function withFileLock<T>(
  lockPath: string,
  task: () => Promise<T>,
  options: FileLockOptions = {}
): Promise<T> {
  const resolvedLockPath = path.resolve(lockPath);
  const timeoutMs = options.timeoutMs ?? 15_000;
  const staleMs = options.staleMs ?? 30_000;
  const retryDelayMs = options.retryDelayMs ?? 10;
  await mkdir(path.dirname(resolvedLockPath), { recursive: true });
  const token = randomBytes(8).toString("hex");
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let acquired = false;
  let holder: LockOwner | null = null;

  while (!acquired) {
    try {
      const handle = await open(resolvedLockPath, "wx");
      try {
        const owner: LockOwner = {
          pid: process.pid,
          token,
          createdAt: new Date().toISOString(),
          hostname: hostname()
        };
        await handle.writeFile(`${JSON.stringify(owner)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      acquired = true;
    } catch (cause) {
      if (errorCode(cause) !== "EEXIST") throw cause;
      const inspection = await inspectLock(resolvedLockPath, staleMs);
      holder = inspection.owner;
      if (inspection.stale) {
        await removeStaleLock(resolvedLockPath, inspection.rawContent);
        continue;
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new FileLockTimeoutError(resolvedLockPath, Date.now() - startedAt, holder);
      }
      const jitter = Math.floor(Math.random() * Math.max(1, retryDelayMs));
      const delay = Math.min(retryDelayMs + jitter, remainingMs);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  try {
    return await task();
  } finally {
    await releaseLock(resolvedLockPath, token);
  }
}
