import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractLastAssistantText } from "../nativeCodex.js";
import { CodexCliStreamState } from "./codexCliParser.js";

const here = dirname(fileURLToPath(import.meta.url));

describe("protocol fixture replay", () => {
  it("replays sanitized codex exec --json events fixture", () => {
    const raw = JSON.parse(
      readFileSync(join(here, "../fixtures/codex-cli-events.fixture.json"), "utf8"),
    ) as { lines: string[] };

    const state = new CodexCliStreamState();
    const events = raw.lines.flatMap((line) => state.pushChunk(line + "\n"));
    events.push(...state.flush());

    expect(state.sessionId).toBe("thr_fixture_001");
    expect(state.lastMessage).toBe("已修复除零问题并通过测试。");
    expect(events.some((e) => e.type === "delta")).toBe(true);
    expect(events.some((e) => e.type === "message")).toBe(true);
  });

  it("replays sanitized codex app-server thread fixture", () => {
    const raw = JSON.parse(
      readFileSync(join(here, "../fixtures/codex-app-server.fixture.json"), "utf8"),
    ) as { thread: Record<string, unknown> };

    expect(extractLastAssistantText(raw.thread)).toBe("RELAY_NATIVE_E2E_OK");
  });
});
