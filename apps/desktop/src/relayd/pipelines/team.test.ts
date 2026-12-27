import { describe, expect, it } from "vitest";
import {
  buildLeaderPlanPrompt,
  buildLeaderSynthesisPrompt,
  buildMemberSubtaskPrompt,
  parseLeaderPlan,
  type TeamMemberDescriptor,
} from "./team.js";

const MEMBERS: TeamMemberDescriptor[] = [
  { id: "m_lead", displayName: "Alice", role: "architect", roleName: "方案设计者" },
  { id: "m_dev", displayName: "Jack", role: "developer", roleName: "开发者" },
  { id: "m_rev", displayName: "Eric", role: "code_reviewer", roleName: "代码评审者" },
];

describe("AgentScope-inspired TeamPipeline helpers", () => {
  it("parses structured delegations, resolves names, rejects unknown ids and enforces cap", () => {
    const raw = `好的，我按角色拆解。\n\`\`\`json\n${JSON.stringify({
      summary: "先设计大纲，再实现和评审",
      delegations: [
        { memberId: "m_dev", task: "制作 PPT 文件", reason: "擅长生成" },
        { memberId: "Eric", task: "检查逻辑和排版", reason: "独立评审" },
        { memberId: "ghost_id", task: "Should be dropped", reason: "Unknown" },
        { memberId: "m_dev", task: "Overflow task", reason: "Cap test" },
      ],
    })}\n\`\`\``;
    const plan = parseLeaderPlan(raw, MEMBERS, 2);
    expect(plan.summary).toBe("先设计大纲，再实现和评审");
    expect(plan.delegations).toHaveLength(2);
    expect(plan.delegations[0]).toMatchObject({ memberId: "m_dev", memberName: "Jack" });
    expect(plan.delegations[1]).toMatchObject({ memberId: "m_rev", memberName: "Eric" });
  });

  it("builds isolated subtask prompts and results-only synthesis prompts", () => {
    const planPrompt = buildLeaderPlanPrompt({
      requirement: "做一份产品发布 PPT",
      leaderId: "m_lead",
      members: MEMBERS,
      maxDelegations: 4,
    });
    expect(planPrompt).toContain("m_dev");
    expect(planPrompt).not.toContain('id="m_lead"');

    const sub = buildMemberSubtaskPrompt({
      requirement: "做一份产品发布 PPT",
      task: "输出大纲和 deck.pptx",
      leaderName: "Alice",
    });
    expect(sub).toContain("原始需求：");
    expect(sub).toContain("@Alice");

    const synthesis = buildLeaderSynthesisPrompt({
      requirement: "做一份产品发布 PPT",
      results: [
        {
          memberId: "m_dev",
          memberName: "Jack",
          role: "developer",
          task: "生成 PPT",
          status: "succeeded",
          reply: "A".repeat(2000),
          artifacts: [
            { kind: "file", label: "deck.pptx", path: "deck.pptx", sizeBytes: 1024 },
          ],
        },
      ],
    });
    expect(synthesis).toContain("results-only");
    expect(synthesis).toContain("deck.pptx");
    // Ensures huge member replies are truncated cleanly before hitting leader context
    expect(synthesis.length).toBeLessThan(2000);
  });
});

it("distinguishes a deliberately empty plan from invalid dispatch", () => {
  expect(parseLeaderPlan('{"summary":"done","delegations":[]}', MEMBERS).delegations).toEqual([]);
  expect(() => parseLeaderPlan("no plan", MEMBERS)).toThrow();
  expect(() => parseLeaderPlan('{"summary":"go","delegations":[{"memberId":"unknown","task":"test"}]}', MEMBERS)).toThrow();
});
