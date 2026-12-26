import { assertVersion, resolvedAll, snapshot } from "./reviewEvidence.js";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunWorktree, diffRunWorktree, removeRunWorktree } from "./worktree.js";

describe("git worktree isolation", () => {
  it("isolates edits in a dedicated worktree and leaves the primary repo untouched", {timeout:20000}, () => {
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

      expect(() => snapshot(repo)).toThrow("没有可审查");
      const wt = createRunWorktree({ dataDir, repoPath: repo, runId: "run_test_01" });
      expect(existsSync(wt.worktreePath)).toBe(true);
      expect(wt.branchName).toBe("relay/run_test_01");

      writeFileSync(join(wt.worktreePath, "app.txt"), "modified-by-agent\n");
      expect(readFileSync(join(repo, "app.txt"), "utf8")).toBe("original\n");
      expect(diffRunWorktree(wt)).toContain("+modified-by-agent");

      const version = snapshot(wt.worktreePath);
      writeFileSync(join(wt.worktreePath,"app.txt"),"changed again");
      expect(() => assertVersion(wt.worktreePath,version)).toThrow("版本");
      writeFileSync(join(wt.worktreePath,"app.txt"),"x".repeat(65000));
      expect(() => snapshot(wt.worktreePath)).toThrow("过大");
      writeFileSync(join(wt.worktreePath,"app.txt"),"modified-by-agent\n");
      expect(() => removeRunWorktree(wt)).toThrow();
      expect(readFileSync(join(wt.worktreePath, "app.txt"), "utf8")).toBe("modified-by-agent\n");
      writeFileSync(join(wt.worktreePath, "app.txt"), "original\n");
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

it("requires distinct evidence for every blocking item", () => {
  const before = ["test","code"];
  const item = {id:"B1", evidence:"verified"};
  expect(resolvedAll(before,[item,item])).toBe(false);
  expect(resolvedAll(before,[item,{id:"B2",evidence:""}])).toBe(false);
  expect(resolvedAll(before,[item,{id:"B2",evidence:"line 2"}])).toBe(true);
});
