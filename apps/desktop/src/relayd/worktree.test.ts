import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunWorktree, diffRunWorktree, removeRunWorktree } from "./worktree.js";

describe("git worktree isolation", () => {
  it("isolates edits in a dedicated worktree and leaves the primary repo untouched", () => {
    const base = mkdtempSync(join(tmpdir(), "relay-wt-"));
    const repo = join(base, "repo");
    const dataDir = join(base, "data");
    try {
      execFileSync("git", ["init", repo], { stdio: "ignore" });
      execFileSync("git", ["-C", repo, "config", "user.email", "test@example.com"]);
      execFileSync("git", ["-C", repo, "config", "user.name", "Test"]);
      writeFileSync(join(repo, "app.txt"), "original\n");
      execFileSync("git", ["-C", repo, "add", "."]);
      execFileSync("git", ["-C", repo, "commit", "-m", "init"], { stdio: "ignore" });

      const wt = createRunWorktree({ dataDir, repoPath: repo, runId: "run_test_01" });
      expect(existsSync(wt.worktreePath)).toBe(true);
      expect(wt.branchName).toBe("relay/run_test_01");

      writeFileSync(join(wt.worktreePath, "app.txt"), "modified-by-agent\n");
      expect(readFileSync(join(repo, "app.txt"), "utf8")).toBe("original\n");
      expect(diffRunWorktree(wt)).toContain("+modified-by-agent");

      removeRunWorktree(wt);
      expect(existsSync(wt.worktreePath)).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("rejects invalid runId characters", () => {
    expect(() =>
      createRunWorktree({ dataDir: "/tmp/x", repoPath: "/tmp/y", runId: "../escape" }),
    ).toThrow();
  });
});
