import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as agentInput from "./agentInput.js";
import {
  assertVersion, baseline, selectSections, previewSnapshot, snapshot, snapshotDelivery, type ReviewSnapshot,
} from "./reviewEvidence.js";

let dir: string;
let base: string;
const report = "  检查入口 app.ts:1，确认已有空值保护。\n";
const git = (...args: string[]) => execFileSync("git", [
  "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args,
], { cwd:dir, encoding:"utf8", stdio:["ignore","pipe","pipe"] });
const write = (text: string) => writeFileSync(join(dir, "app.ts"), text);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "relay-delivery-"));
  git("init", "-q");
  git("config", "core.excludesFile", join(dir, "no-global-excludes"));
  write("original\n");
  git("add", "app.ts");
  git("commit", "-qm", "initial");
  base = baseline(dir);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, {recursive:true, force:true});
});

it("keeps empty diffs out of review-only and binds the full delivery to its original message", {timeout:15000}, () => {
  expect(() => snapshot(dir)).toThrow("没有可审查的差异");
  const full = report.padEnd(63999, "字") + "\n";
  const version = snapshotDelivery(dir, base, full, "message:requirement");
  expect(version).toEqual({
    base, diff:"", report:full, reportContext:"message:requirement", digest:expect.any(String),
  });
  assertVersion(dir, JSON.parse(JSON.stringify(version)));
  expect(() => selectSections(version, [0])).toThrow("片段");
  const plain = snapshotDelivery(dir, base, report);
  expect(plain).not.toHaveProperty("reportContext");
  assertVersion(dir, plain);
  for (const change of [
    {report:full.trim()}, {reportContext:"different"}, {reportContext:undefined}, {digest:"invalid"},
    {report:null}, {reportContext:123}, {report:undefined}, {diff:"patch"}, {scope:[]}, {sections:[]}, {base:"HEAD"},
  ]) {
    expect(() => assertVersion(dir, {...version, ...change} as ReviewSnapshot)).toThrow("版本");
  }
});

it("rejects missing, oversized, non-text and sensitive reports without trimming or masking them", {timeout:15000}, () => {
  for (const [input, reason] of [
    [" \t\n\u3164\u200b", "报告为空"], ["文".repeat(64001), "过长"],
    ["text\0data", "非文本"], ["broken\uFFFD", "非文本"],
    ["Bearer sample-token", "敏感"], ["export OPENAI_API_KEY='sample'", "敏感"],
    ['{"accessToken":"sample"}', "敏感"], ["ghp_sampletoken", "敏感"], ["sk-sample-key", "敏感"],
    ["-----BEGIN " + "RSA PRIVATE KEY-----\nsample", "敏感"],
  ]) expect(() => snapshotDelivery(dir, base, input)).toThrow(reason);
});

it.each(["tracked", "staged", "untracked", "deleted"])("retains the normal %s patch and invalidates a prior report", kind => {
  const previous = snapshotDelivery(dir, base, report);
  if (kind === "untracked") writeFileSync(join(dir, "new.txt"), "new");
  else if (kind === "deleted") rmSync(join(dir, "app.ts"));
  else {
    write("edited\n");
    if (kind === "staged") git("add", "app.ts");
  }
  const patch = snapshot(dir, base);
  expect(snapshotDelivery(dir, base, "", "ignored")).toEqual(patch);
  expect(patch).not.toHaveProperty("report");
  assertVersion(dir, patch);
  expect(() => assertVersion(dir, {...patch, diff:""})).toThrow("版本");
  expect(() => assertVersion(dir, previous)).toThrow("版本");
  expect(() => assertVersion(dir, {...previous, digest:patch.digest})).toThrow("版本");
});

it.each(["different HEAD", "staged then undone", "assume-unchanged", "skip-worktree"])(
  "rejects a net-empty diff with %s", kind => {
    const previous = snapshotDelivery(dir, base, report);
    if (kind === "different HEAD") git("commit", "--allow-empty", "-qm", "new commit");
    else if (kind === "staged then undone") {
      write("staged\n");
      git("add", "app.ts");
      write("original\n");
    } else {
      git("update-index", "--" + kind, "app.ts");
      write("hidden\n");
    }
    expect(git("diff", base, "--")).toBe("");
    expect(() => snapshotDelivery(dir, base, report)).toThrow("原始版本");
    expect(() => assertVersion(dir, previous)).toThrow("原始版本");
  },
);

it("does not turn an unreadable patch or a mid-snapshot change into a report", () => {
  const mask = agentInput.maskAgentInput;
  vi.spyOn(agentInput, "maskAgentInput").mockImplementationOnce(text => {
    write("changed during capture\n");
    return mask(text);
  });
  expect(() => snapshotDelivery(dir, base, report)).toThrow("读取时工作区已变化");
  write("binary\0content");
  expect(() => snapshotDelivery(dir, base, report)).toThrow("非文本");
  write("x".repeat(65000));
  expect(() => snapshotDelivery(dir, base, report)).toThrow("过大");
  writeFileSync(join(dir, ".env"), "sample");
  expect(() => snapshotDelivery(dir, base, report)).toThrow("敏感文件");
});

it("previews a small change next to an oversized file and never authorizes a placeholder",()=>{
  write("changed\n");
  const big = join(dir,"oversized.txt");
  writeFileSync(big,"B".repeat(72000));
  const list = previewSnapshot(dir);
  expect(list.oversized).toEqual([1]);
  expect(JSON.stringify(list)).not.toContain("B".repeat(2000));
  expect(()=>selectSections(list,undefined)).toThrow("分批");
  expect(()=>selectSections(list,[1])).toThrow("拆分");
  const selected = selectSections(list,[0]);
  expect(selected.diff).toContain("+changed");
  expect(selected.diff).not.toContain("oversized.txt");
  assertVersion(dir,selected);
  writeFileSync(big,"C".repeat(72000));
  expect(()=>assertVersion(dir,selected)).toThrow("版本已变化");
});
