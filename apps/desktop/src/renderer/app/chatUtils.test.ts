import { describe, expect, it } from "vitest";
import {
  extractMessageArtifacts,
  collectArtifacts,
  formatBytes,
  formatQuotePrefix,
  formatMessageSnippet,
  messageVerdict,
  reviewState,
  parseReplyQuote,
  parseVerdictMessage,
  shouldCollapseMessage,
} from "./chatUtils";
import { resolveGroupAvatarTheme, resolveMemberAvatar } from "./avatars";
import type { GroupMessage } from "./model";

const makeMsg = (overrides: Partial<GroupMessage> = {}): GroupMessage => ({
  id: "m1",
  groupId: "g1",
  senderKind: "agent",
  memberId: "mem-1",
  memberName: "Alice",
  role: "architect",
  content: "hello",
  status: "succeeded",
  runId: "",
  mode: "chat",
  verdict: "",
  diffText: "",
  error: "",
  createdAt: "2026-12-24T10:22:00Z",
  updatedAt: "2026-12-24T10:22:00Z",
  ...overrides,
});

describe("chatUtils", () => {
  it("parses standalone internal verdict JSON without hiding normal JSON code blocks", () => {
    const internal = JSON.stringify({
      verdict: "approved",
      summary: "未发现阻塞问题",
      blocking: [],
      suggestions: ["建议补充边界测试"],
    });
    const parsed = parseVerdictMessage(internal, true);
    expect(parsed).not.toBeNull();
    expect(parsed?.verdict).toBe("approved");
    expect(parsed?.suggestions).toEqual(["建议补充边界测试"]);

    const normalJson = '示例配置：\n```json\n{"host":"localhost","port":8080}\n```';
    expect(parseVerdictMessage(normalJson, false)).toBeNull();
  });

  it("parses fenced verdict JSON and keeps surrounding prose", () => {
    const content =
      '评审完成。\n```json\n{"verdict":"changes_required","summary":"缺少回滚兜底","blocking":["DB 回滚未清理缓存"]}\n```';
    const parsed = parseVerdictMessage(content, true);
    expect(parsed?.verdict).toBe("changes_required");
    expect(parsed?.prose).toBe("评审完成。");
    expect(parsed?.blocking).toEqual(["DB 回滚未清理缓存"]);
  });

  it("extracts quote prefixes and parses replies back", () => {
    const prefix = formatQuotePrefix("Alice", "我打算用 Redis 做幂等控制");
    const parsed = parseReplyQuote(`${prefix}如果数据库回滚了呢？`);
    expect(parsed).toEqual({
      sender: "Alice",
      snippet: "我打算用 Redis 做幂等控制",
      body: "如果数据库回滚了呢？",
    });
  });

  it("keeps the approved deck and its preview together without inferring files from chat text", () => {
    const deck = {title: "Deck！", pages: [{title: "Plan", points: ["Final"]}]};
    const message = makeMsg({mode:"team", content:"Deck.pptx", presentation:deck, deliveryRound:2});
    const files = collectArtifacts([message, message]);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({kind:"presentation", presentation:deck, title:"Deck.pptx", version:"第 2 轮 · 2 页"});
    expect(files[0].content).toContain("Final");
    expect(collectArtifacts([{...message, presentation:undefined}])).toEqual([]);
  });

  it("extracts diff and long markdown artifacts with byte sizes", () => {
    const diffMsg = makeMsg({
      diffText: "--- a/calc.py\n+++ b/calc.py\n@@ -1 +1 @@\n-return a/b\n+return 0\n",
    });
    const patch = { ...diffMsg, patchId: "123456789", runId: "task", deliveryRound: 2 };
    const review = { ...patch, id: "review", memberName: "Reviewer" };
    const previous = { ...patch, patchId: "123abc" };
    expect(collectArtifacts([patch, review])).toHaveLength(1);
    expect(collectArtifacts([previous, patch, review])[1]?.version).toBe("第 2 轮 · 12345678");
    expect(collectArtifacts([patch, review])[0]?.authorName).toContain("Reviewer");
    expect(collectArtifacts([patch, { ...review, runId: "another" }])).toHaveLength(2);
    const arts = extractMessageArtifacts(diffMsg);
    expect(arts).toHaveLength(1);
    expect(arts[0]?.kind).toBe("diff");
    expect(arts[0]?.title).toBe("calc.py.diff");
    expect(formatBytes(arts[0]?.sizeBytes ?? 0)).toMatch(/B$/);

    const longDoc = makeMsg({
      content: `# 消息去重方案\n\n## 背景\n${"细节内容 ".repeat(200)}`,
    });
    const docArts = extractMessageArtifacts(longDoc);
    expect(docArts.some((a) => a.kind === "markdown" && a.title === "消息去重方案.md")).toBe(true);
  });

  it.each(["developer", "code_reviewer"])("keeps long %s evidence in the review timeline", role => {
    const evidence = makeMsg({
      mode: "repair_review", role, deliveryRound: 1, runId: "run",
      content: "**B1**\n\n" + "result.txt line 1 explains this decision. ".repeat(25),
    });
    expect(extractMessageArtifacts(evidence)).toEqual([]);
    expect(collectArtifacts([evidence])).toEqual([]);
    expect(formatMessageSnippet(evidence)).toContain("result.txt");
    const delivery = { ...evidence, diffText: "+++ b/result.txt\n+fixed\n" };
    expect(extractMessageArtifacts(delivery).map(art => art.kind)).toEqual(["diff", "markdown"]);
    expect(extractMessageArtifacts({ ...evidence, mode: "chat" })[0]?.kind).toBe("markdown");
  });

  it("collapses consecutive messages from same member within 5 minutes", () => {
    const a = makeMsg({ id: "a", createdAt: "2026-12-24T10:20:00Z" });
    const b = makeMsg({ id: "b", createdAt: "2026-12-24T10:22:00Z" });
    const c = makeMsg({ id: "c", memberId: "mem-2", createdAt: "2026-12-24T10:23:00Z" });
    expect(shouldCollapseMessage(a, b)).toBe(true);
    expect(shouldCollapseMessage(b, c)).toBe(false);
  });

  it("deterministically binds avatars to memberId and group themes to groupId", () => {
    expect(resolveMemberAvatar("mem-alice").src).toBe(resolveMemberAvatar("mem-alice").src);
    expect(resolveGroupAvatarTheme("grp-1")).toEqual(resolveGroupAvatarTheme("grp-1"));
  });

  it("distinguishes an ordinary role reply from an independent review in both previews", () => {
    const content = 'ACK\n```json\n{"verdict":"approved","blocking":[],"summary":"Checked"}\n```';
    const reply = makeMsg({ content, verdict: "approved", role: "code_reviewer" });
    for (const mode of ["chat", "team"] as const) {
      expect(messageVerdict({ ...reply, mode })?.independent).toBe(false);
      expect(formatMessageSnippet({ ...reply, mode })).toBe("ACK");
    }
    for (const mode of ["repair_review", "review_once"] as const) {
      expect(messageVerdict({ ...reply, mode })?.independent).toBe(true);
      expect(formatMessageSnippet({ ...reply, mode })).toBe("审查通过：Checked");
    }
  });

  it("never promotes an example, a partial output or an overruled verdict to approval", () => {
    const content = '{"verdict":"approved","summary":"Checked"}';
    const reply = makeMsg({ mode: "repair_review", content, verdict: "approved" });
    expect(parseVerdictMessage(content, false)).toBeNull();
    for (const change of [
      { senderKind: "user" }, { status: "running" }, { status: "cancelled" },
      { verdict: "" }, { verdict: "needs_info" }, { verdict: "changes_required" },
    ] as const) {
      expect(messageVerdict({ ...reply, ...change })).toBeNull();
      expect(formatMessageSnippet({ ...reply, ...change })).not.toContain("审查通过");
    }
  });
});

describe("reviewState", () => {
  const run = {mode:"repair_review", state:"awaiting_accept", version:"version", latestVerdict:"approved"} as const;

  it.each(["investigation", "no_change_needed"] as const)("accepts only a reviewed, current %s report", reportOutcome => {
    const report = {...run, reportOutcome};
    expect(reviewState(report)).toMatchObject({report:true, canAccept:true});
    expect(reviewState({...report, version:undefined}).canAccept).toBe(false);
    expect(reviewState({...report, latestVerdict:"needs_info"}).canAccept).toBe(false);
    expect(reviewState({...report, takeover:true}).canAccept).toBe(false);
    expect(reviewState({...report, state:"paused"}).canAccept).toBe(false);
  });

  it.each(["repair_incomplete", "needs_info"] as const)("does not approve %s even with stale patch evidence", reportOutcome => {
    expect(reviewState({...run, reportOutcome, test:{status:"passed", detail:"previous"}}))
      .toMatchObject({report:true, canAccept:false});
  });

  it("retains the patch test gate, read-only review and team acceptance", () => {
    expect(reviewState(run)).toEqual({report:false, canAccept:false, label:"待验证"});
    for (const status of ["passed", "waived"] as const) {
      expect(reviewState({...run, test:{status, detail:"checked"}}).canAccept).toBe(true);
    }
    expect(reviewState({...run, mode:"review_once"}).canAccept).toBe(true);
    expect(reviewState({...run, mode:"team", latestVerdict:""}).canAccept).toBe(true);
  });
});
