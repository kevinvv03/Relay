import { reconcileFindings, selectSections, assertVersion, resolvedAll, snapshot } from "./reviewEvidence.js";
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
      expect(() => selectSections(version,[])).toThrow("片段");
      expect(() => selectSections(version,[0,0])).toThrow("片段");
      expect(() => selectSections(version,[99])).toThrow("片段");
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
  const item = {id:"B1", evidence:"line 1"};
  expect(resolvedAll(before,[item,item])).toBe(false);
  expect(resolvedAll(before,[item,{id:"B2",evidence:""}])).toBe(false);
  expect(resolvedAll(before,[item,{id:"B2",evidence:"line 2"}])).toBe(true);
});

it("keeps prior blockers open until a reviewer supplies evidence and never reuses ids",()=>{
  const one = reconcileFindings([],"v1","r",["first"],[]);
  const two = reconcileFindings(one,"v2","r",["second"],[]);
  expect(two.map(f=>f.id)).toEqual(["B1","B2"]);
  const three = reconcileFindings(two,"v3","r",["third"],[{id:"B1",evidence:"a.ts:3"}]);
  expect(three[0].closed).toMatchObject({version:"v3",reviewer:"r",evidence:"a.ts:3"});
  expect(three.filter(f=>!f.closed).map(f=>f.id)).toEqual(["B2","B3"]);
  expect(one[0].closed).toBeUndefined();
});

it.each(["无","已解决","待补充"," N/A. ","OK","???","TODO","verified","本版文件位置、核对结果或撤回原因","\u200b\u200b\u200b\u200b",
  "PASS","DONE","failed","waived","通过！！","免测！！","已完成。","断言失败","a...","𠮷！！！"," Ｐ．Ａ \u200bＳＳ！","d.o.n.e.",
  "\u3164".repeat(4),"PASS\u3164","x\u1160!!","™!!!","PASS™","PⒶSS"])(
  "keeps a blocker open on placeholder evidence %j", evidence => {
    const resolution = [{id:"B1", evidence}];
    expect(resolvedAll(["open"], resolution)).toBe(false);
    const open = reconcileFindings([], "v1", "r", ["open"], []);
    expect(reconcileFindings(open,"v2","r",[],resolution)).toEqual(open);
  },
);

it.each(["a.c:1","x:12","3/3 PASS","Ａ．Ｃ：１","𠮷.ts:3","入口已值守"])("closes the original blocker with terse evidence %j after a failed attempt", evidence => {
  const open = reconcileFindings([], "v1", "r", ["open"], []);
  const pending = reconcileFindings(open, "v2", "r", [], [{id:"B1", evidence:"PASS"}]);
  expect(pending).toEqual(open);
  const resolution = [{id:"B1", evidence}];
  expect(resolvedAll(["open"], resolution)).toBe(true);
  expect(reconcileFindings(pending, "v3", "r", [], resolution)).toEqual([
    {...open[0], closed:{version:"v3", reviewer:"r", evidence}},
  ]);
});
