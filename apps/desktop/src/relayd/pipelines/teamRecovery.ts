import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { readAgentInput } from "../agentInput.js";
import { MAX_TEAM_CALLS, type TeamCalls } from "./teamCalls.js";
import { readyTeamTasks } from "./teamDependencies.js";
import type { TeamWork } from "./teamWork.js";

export function teamWorkspaceDigest(snapshot: Map<string,string> | null) {
  if (!snapshot) return undefined;
  return createHash("sha256").update(JSON.stringify([...snapshot.entries()].sort())).digest("hex");
}

type Handoff = NonNullable<TeamCalls["timedOut"]>;

// Only the original, still-pending dependency consumer may be requested again.
// Check the dispatch receipt independently of the stored assignment.
export function timedOutHandoff(
  db: DatabaseSync, dataDir: string, groupId: string, runId: string, state: TeamWork,
  attempt: Omit<Handoff, "inputDigest">, status: "running" | "cancelled",
): Handoff {
  const {task, memberId, messageId} = attempt;
  const next = readyTeamTasks(state)[0];
  const job = state.plan?.delegations[task - 1];
  const {input} = readAgentInput(dataDir, {kind:"group", ownerId:groupId, messageId});
  if (next?.task !== task || next.phase !== "work" || next.shorten || !job?.dependsOn?.length ||
      job.memberId !== memberId || job.files.length || job.tools.length ||
      input?.agentKind !== "deepseek_desktop" || input.resumed || !input.messages.length ||
      !db.prepare("SELECT 1 FROM group_messages WHERE id=? AND run_id=? AND member_id=? AND status=?")
        .get(messageId, runId, memberId, status)) {
    throw Error("团队交接记录不完整，请先核对");
  }
  return {task, memberId, messageId, inputDigest:createHash("sha256").update(JSON.stringify(input)).digest("hex")};
}

// A checkpoint alone cannot prove the host never started a write. Match the
// durable reservations to both sides of the audit log before allowing a retry.
export function recoverableTeam(
  db: DatabaseSync, runId: string, step: number, state: TeamWork, calls?: TeamCalls,
) {
  if (!state.profiles || !Number.isSafeInteger(step) || step < 1 || step !== state.step || step > MAX_TEAM_CALLS ||
      db.prepare("SELECT 1 FROM workspace_writers WHERE run_id=?").get(runId)) return false;
  const steps = db.prepare("SELECT id,step_index,status FROM run_steps WHERE run_id=? ORDER BY step_index").all(runId);
  if (steps.length !== step || steps.some((s,i) => s.step_index !== i + 1 ||
      !["succeeded","cancelled","running"].includes(String(s.status)))) return false;
  const messages = db.prepare("SELECT id,status FROM group_messages WHERE run_id=? AND sender_kind='agent'").all(runId);
  if (messages.length !== step || messages.some(m => !["succeeded","cancelled","running"].includes(String(m.status))))
    return false;
  const active = steps.filter(s => s.status === "running");
  const replies = messages.filter(m => m.status === "running");
  if (!calls) return !active.length && !replies.length; // Legacy checkpoints only at complete boundaries.
  const {limit,inFlight} = calls;
  return Number.isSafeInteger(limit) && step <= limit && limit <= MAX_TEAM_CALLS &&
    Array.isArray(inFlight) && active.length === inFlight.length && replies.length === inFlight.length &&
    inFlight.every(entry => entry?.readOnly === true) &&
    active.every(s => inFlight.some(entry => entry.stepId === s.id)) &&
    replies.every(m => inFlight.some(entry => entry.messageId === m.id));
}
