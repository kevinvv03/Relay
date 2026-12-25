import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildFeedbackReminder,
  collectWorkspaceArtifacts,
  formatArtifactsForPrompt,
  safeParseArtifacts,
  serializeArtifacts,
} from "./artifacts.js";

describe("pipeline artifacts & AgentScope GoalPipeline feedback reminder", () => {
  let tmpDir = "";

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "relay-artifacts-"));
    writeFileSync(join(tmpDir, "proposal.pptx"), "fake-pptx-bytes", "utf8");
    writeFileSync(join(tmpDir, "notes.md"), "# Notes\n", "utf8");
  });

  afterAll(() => {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  it("collects safe workspace files and ignores traversal paths", () => {
    const artifacts = collectWorkspaceArtifacts({
      workspacePath: tmpDir,
      diffText: "diff --git a/notes.md b/notes.md",
      replyText: "Generated proposal.pptx and attempted ../../etc/passwd",
    });
    expect(artifacts.some((a) => a.kind === "git_diff")).toBe(true);
    const files = artifacts.filter((a) => a.kind === "file").map((a) => a.path);
    expect(files).toContain("proposal.pptx");
    expect(files).toContain("notes.md");
    expect(files).not.toContain("../../etc/passwd");
    expect(artifacts.some((a) => a.kind === "summary")).toBe(true);

    const formatted = formatArtifactsForPrompt(artifacts);
    expect(formatted).toContain("proposal.pptx");
    expect(formatted).toContain("代码差异快照");
    expect(formatted).toContain("成员交付说明");
  });

  it("wraps verifier blocking items as a concise AgentScope-style reminder", () => {
    const first = buildFeedbackReminder({
      requirement: "Fix bug #12",
      round: 1,
      blocking: [],
    });
    expect(first).toBe("用户需求：\nFix bug #12");

    const retry = buildFeedbackReminder({
      requirement: "Fix bug #12",
      round: 2,
      blocking: ["Missing null check", "Add unit test"],
    });
    expect(retry).toContain("原始需求：\nFix bug #12");
    expect(retry).toContain("[system-reminder] 第 1 轮独立审查未通过");
    expect(retry).toContain("1. Missing null check");
    expect(retry).toContain("2. Add unit test");
  });

  it("round-trips artifacts JSON safely", () => {
    const serialized = serializeArtifacts([
      { kind: "file", label: "deck.pptx", path: "deck.pptx", sizeBytes: 128 },
    ]);
    expect(safeParseArtifacts(serialized)).toEqual([
      { kind: "file", label: "deck.pptx", path: "deck.pptx", sizeBytes: 128 },
    ]);
    expect(safeParseArtifacts("not-json")).toEqual([]);
  });
});
