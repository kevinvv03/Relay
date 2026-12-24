import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  logFilePath,
  readRecentLogs,
  redactString,
  summarizeText,
  writeLog,
} from "./logger.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) {
    const d = dirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe("structured JSONL logger", () => {
  it("redacts sensitive keys, bearer tokens, and api keys", () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-log-"));
    dirs.push(dir);
    writeLog(
      "info",
      "agent.test",
      {
        apiKey: "secret-123",
        _secrets: { a1: "sk-1234567890abcdef" },
        header: "Bearer my-super-token-xyz",
        note: "using sk-abcdefghijklmno",
        prompt: summarizeText("hello world"),
      },
      { dataDir: dir },
    );

    const { entries } = readRecentLogs(dir, 10);
    expect(entries).toHaveLength(1);
    const data = entries[0]?.data as Record<string, unknown>;
    expect(data.apiKey).toBe("[REDACTED]");
    expect(data._secrets).toBe("[REDACTED]");
    expect(data.header).toBe("Bearer [REDACTED]");
    expect(data.note).toBe("using sk-[REDACTED]");
    expect(data.prompt).toEqual({ length: 11, sha256: "b94d27b9" });
    expect(redactString("Authorization: Bearer abc.def.ghi")).toBe(
      "Authorization: Bearer [REDACTED]",
    );
  });

  it("rotates log files when exceeding maxBytes", () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-log-rot-"));
    dirs.push(dir);
    for (let i = 0; i < 6; i++) {
      writeLog(
        "info",
        "burst",
        { i, pad: "x".repeat(200) },
        { dataDir: dir, maxBytes: 300 },
      );
    }
    const base = logFilePath(dir);
    expect(existsSync(base)).toBe(true);
    expect(existsSync(`${base}.1`)).toBe(true);
  });
});
