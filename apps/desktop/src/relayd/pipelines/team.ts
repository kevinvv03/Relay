import { formatArtifactsForPrompt, type PipelineArtifact } from "./artifacts.js";

export const MAX_TEAM_DELEGATIONS = 6;
const MAX_MEMBER_RESULT_CHARS = 1_500;

export interface TeamMemberDescriptor {
  id: string;
  displayName: string;
  role: string;
  roleName?: string;
}

export interface TeamDelegation {
  memberId: string;
  memberName: string;
  task: string;
  reason: string;
}

export interface TeamPlan {
  summary: string;
  delegations: TeamDelegation[];
}

export interface TeamMemberResult {
  memberId: string;
  memberName: string;
  role: string;
  task: string;
  status: "succeeded" | "failed" | "cancelled";
  reply: string;
  error?: string;
  artifacts: PipelineArtifact[];
}

/**
 * AgentScope TeamPipeline-style leader planning prompt.
 * Instructs the leader to delegate concrete subtasks via a structured JSON block
 * instead of executing every specialist responsibility alone.
 */
export function buildLeaderPlanPrompt(opts: {
  requirement: string;
  leaderId: string;
  members: TeamMemberDescriptor[];
  maxDelegations?: number;
}): string {
  const max = opts.maxDelegations ?? MAX_TEAM_DELEGATIONS;
  const roster = opts.members
    .filter((m) => m.id !== opts.leaderId)
    .map(
      (m) =>
        `- id="${m.id}" · 昵称="${m.displayName}" · 角色="${m.roleName || m.role}"`,
    )
    .join("\n");

  return (
    `你是 Relay 团队协作（TeamPipeline）的【Leader / 主持人】。请先拆解用户需求，将子任务派发给合适的群成员执行。你本身只做规划与最终汇总，不要代替专员直接完成全部工作。\n\n` +
    `用户原始需求：\n${opts.requirement}\n\n` +
    `可派单成员清单（最多派发 ${max} 个子任务）：\n${roster || "（当前无其他成员，请直接给出方案）"}\n\n` +
    `请在回复末尾输出一个 JSON 代码块：\n` +
    "```json\n" +
    `{"summary": "一句话拆解思路", "delegations": [{"memberId": "成员id", "task": "明确、可独立交付的子任务要求", "reason": "为什么交给该成员"}]}\n` +
    "```"
  );
}

/**
 * Parse and strictly validate the leader's structured delegation plan:
 * - Allowlists memberId (or exact displayName fallback) against actual group members
 * - Caps total delegations at maxDelegations to prevent runaway token loops
 */
export function parseLeaderPlan(
  output: string,
  members: TeamMemberDescriptor[],
  maxDelegations = MAX_TEAM_DELEGATIONS,
): TeamPlan {
  const byId = new Map(members.map((m) => [m.id, m]));
  const byName = new Map(members.map((m) => [m.displayName.trim(), m]));

  const blocks: string[] = [];
  const re = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/g;
  for (const m of output.matchAll(re)) {
    if (m[1]) blocks.push(m[1]);
  }
  const candidates = blocks.reverse();
  const stripped = output.trim();
  if (stripped.startsWith("{") && stripped.endsWith("}")) {
    candidates.push(stripped);
  }

  for (const raw of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const obj = parsed as Record<string, unknown>;
    if (!Array.isArray(obj.delegations)) continue;

    if (typeof obj.summary !== "string" || !obj.summary.trim()) continue;
    const delegations: TeamDelegation[] = [];
    for (const item of obj.delegations) {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("任务分配无效，请检查成员和任务描述");
      const rec = item as Record<string, unknown>;
      if (typeof rec.memberId !== "string" || typeof rec.task !== "string") throw new Error("任务格式不正确");
      const rawId = String(rec.memberId ?? "").trim();
      const task = String(rec.task ?? "").trim();
      const reason = String(rec.reason ?? "").trim();
      if (!rawId || !task) throw new Error("任务分配无效，请检查成员和任务描述");
      const member = byId.get(rawId) ?? byName.get(rawId);
      if (!member) throw new Error("任务分配无效，请检查成员和任务描述");
      delegations.push({
        memberId: member.id,
        memberName: member.displayName,
        task,
        reason,
      });
      if (delegations.length >= maxDelegations) break;
    }

    return {
      summary: String(obj.summary ?? "").trim(),
      delegations,
    };
  }

  throw new Error("缺少有效的团队计划");
}

/**
 * Isolated subtask prompt for a delegated team member.
 * Carries the immutable original requirement alongside the leader's assignment.
 */
export function buildMemberSubtaskPrompt(opts: {
  requirement: string;
  task: string;
  leaderName: string;
}): string {
  return (
    `原始需求：\n${opts.requirement}\n\n` +
    `来自主持人 @${opts.leaderName} 派发的子任务：\n${opts.task}\n\n` +
    `请直接完成该子任务并返回精简、可验证的最终交付结果（如有产出文件，请写出相对路径）。`
  );
}

/**
 * AgentScope TeamPipeline results-only synthesis prompt.
 * Only final member replies & bounded artifacts are surfaced to the leader—
 * intermediate tool calls, retries and reasoning logs never pollute leader context.
 */
export function buildLeaderSynthesisPrompt(opts: {
  requirement: string;
  results: TeamMemberResult[];
}): string {
  const sections = opts.results.map((r, idx) => {
    const compactReply =
      r.status === "succeeded"
        ? r.reply.trim().slice(0, MAX_MEMBER_RESULT_CHARS)
        : `执行状态：${r.status}${r.error ? `（${r.error}）` : ""}`;
    const artifactsBlock =
      r.artifacts.length > 0
        ? `\n${formatArtifactsForPrompt(r.artifacts.filter((a) => a.kind !== "summary"))}`
        : "";
    return (
      `### 子任务 ${idx + 1} · @${r.memberName}（${r.role}）\n` +
      `任务：${r.task}\n` +
      `状态：${r.status}\n` +
      `结果摘要：\n${compactReply || "（无文本输出）"}${artifactsBlock}`
    );
  });

  return (
    `你是 Relay 团队协作的【Leader / 主持人】。所有子任务已执行完毕，请仅基于下方各成员返回的最终结果与产物（results-only）进行整合、检查遗漏，并向用户交付最终答复。\n\n` +
    `用户原始需求：\n${opts.requirement}\n\n` +
    `子任务结果汇总：\n${sections.join("\n\n")}`
  );
}
