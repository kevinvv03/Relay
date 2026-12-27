import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { MAX_TEAM_CALLS, type TeamCalls } from "./teamCalls.js";
import type { TeamWork } from "./teamWork.js";

export function teamWorkspaceDigest(snapshot: Map<string,string> | null) {
  if (!snapshot) return undefined;
  return createHash("sha256").update(JSON.stringify([...snapshot.entries()].sort())).digest("hex");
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
