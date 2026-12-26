import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";

export type LogLevel = "info" | "warn" | "error";

export interface LogEntry {
  ts: string;
  level: LogLevel;
  event: string;
  data?: Record<string, unknown>;
}

const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_ROTATED_FILES = 3;
const SECRET_KEYS =
  /api[-_]?key|x-api-key|secret|credential|access[-_]?key|client[-_]?secret|authorization|token|password|cookie/i;

let defaultDataDir = "";

export function initLogger(dataDir: string): string {
  defaultDataDir = dataDir;
  const dir = logDirPath(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return logFilePath(dataDir);
}

export function logDirPath(dataDir = defaultDataDir): string {
  return join(dataDir, "logs");
}

export function logFilePath(dataDir = defaultDataDir): string {
  return join(logDirPath(dataDir), "relayd.jsonl");
}

export function redactString(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, "AIza[REDACTED]")
    .replace(/(x-api-key\s*[:=]\s*)\S+/gi, "$1[REDACTED]")
    .replace(/([?&](?:api_key|key|token)=)[^&\s]+/gi, "$1[REDACTED]");
}

export function redactValue(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (depth > 6) return "[MAX_DEPTH]";
  if (typeof value === "string") {
    const clean = redactString(value);
    return clean.length > 600 ? clean.slice(0, 600) + "...[truncated]" : clean;
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "object") {
    if (seen.has(value)) return "[CIRCULAR]";
    seen.add(value);
    if (Array.isArray(value)) {
      return value.slice(0, 40).map((item) => redactValue(item, depth + 1, seen));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEYS.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactValue(v, depth + 1, seen);
      }
    }
    return out;
  }
  return String(value);
}

export function summarizeText(text: string): { length: number; sha256: string } {
  const digest = createHash("sha256").update(text, "utf8").digest("hex").slice(0, 8);
  return { length: text.length, sha256: digest };
}

function rotateIfNeeded(file: string, maxBytes: number): void {
  try {
    if (!existsSync(file)) return;
    if (statSync(file).size < maxBytes) return;
    const oldest = `${file}.${MAX_ROTATED_FILES}`;
    if (existsSync(oldest)) unlinkSync(oldest);
    for (let i = MAX_ROTATED_FILES - 1; i >= 1; i--) {
      const src = `${file}.${i}`;
      const dst = `${file}.${i + 1}`;
      if (existsSync(src)) renameSync(src, dst);
    }
    renameSync(file, `${file}.1`);
  } catch {
    /* never break runtime on log rotation errors */
  }
}

export function writeLog(
  level: LogLevel,
  event: string,
  data?: Record<string, unknown>,
  options?: { dataDir?: string; maxBytes?: number },
): void {
  const targetDir = options?.dataDir ?? defaultDataDir;
  if (!targetDir) return;
  try {
    const dir = logDirPath(targetDir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = logFilePath(targetDir);
    rotateIfNeeded(file, options?.maxBytes ?? MAX_LOG_BYTES);
    const entry: LogEntry = {
      ts: new Date().toISOString(),
      level,
      event,
      ...(data ? { data: redactValue(data) as Record<string, unknown> } : {}),
    };
    appendFileSync(file, JSON.stringify(entry) + "\n", { mode: 0o600 });
  } catch {
    /* logging must never crash relayd */
  }
}

export function logInfo(event: string, data?: Record<string, unknown>, dataDir?: string): void {
  writeLog("info", event, data, dataDir ? { dataDir } : undefined);
}

export function logWarn(event: string, data?: Record<string, unknown>, dataDir?: string): void {
  writeLog("warn", event, data, dataDir ? { dataDir } : undefined);
}

export function logError(event: string, data?: Record<string, unknown>, dataDir?: string): void {
  writeLog("error", event, data, dataDir ? { dataDir } : undefined);
}

export function readRecentLogs(
  dataDir = defaultDataDir,
  limit = 200,
): { path: string; entries: LogEntry[] } {
  const file = logFilePath(dataDir);
  if (!dataDir || !existsSync(file)) {
    return { path: file, entries: [] };
  }
  try {
    const raw = readFileSync(file, "utf8");
    const lines = raw.trim().split("\n").filter(Boolean);
    const slice = lines.slice(-Math.max(1, Math.min(limit, 1000)));
    const entries: LogEntry[] = [];
    for (const line of slice) {
      try {
        entries.push(JSON.parse(line) as LogEntry);
      } catch {
        /* skip malformed line */
      }
    }
    return { path: file, entries };
  } catch {
    return { path: file, entries: [] };
  }
}
