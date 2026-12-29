import { createHash } from "node:crypto";
import { revisionImpact } from "./teamCalls.js";
import { checkDependencies } from "./team.js";
import type { TeamWork } from "./teamWork.js";

export interface TeamVersion {
  task: number;
  version: number;
  digest: string;
}

type Pending = TeamWork["pending"][number];
export type TeamContent = {path:string; content:string};

// Old drafts are retained during revision for file guards and the author's
// feedback. They cannot satisfy any dependency until the task finishes again.
export function readyTeamTasks(state: TeamWork) {
  if (!state.plan) return [];
  const jobs = state.plan.delegations;
  checkDependencies(jobs);
  const pending = new Set(state.pending.map(item => item.task));
  return state.pending.filter(item =>
    !jobs[item.task - 1].dependsOn?.some(id => pending.has(id) || !state.drafts[id]));
}

// The leader can verify routing without receiving private refusal text.
// Keep the original digest format when no confirmed transfers were stored.
function confirmedTransfers(draft: TeamWork["drafts"][number]) {
  const records = (draft.declines ?? []).flatMap(({transfer}) => {
    if (!transfer?.to) return [];
    const {version, from, outcome, to} = transfer;
    return [{version, from, outcome, to}];
  });
  return records.length ? records : undefined;
}

export function versionOf(state: TeamWork, task: number): TeamVersion {
  const job = state.plan!.delegations[task - 1];
  const draft = state.drafts[task];
  if (!draft || (state.slides ? !draft.pages?.length : !draft.result)) throw Error("仍有任务未完成");
  const version = draft.version ?? 1; // Existing checkpoints contain only independent tasks.
  if (!Number.isSafeInteger(version) || version < 1 || version > state.round) throw Error("任务成果版本无效");
  if (job.files.length !== draft.files.length || job.files.some((path,i) => path !== draft.files[i].path))
    throw Error("交付文件与分工不符");
  const transfers = confirmedTransfers(draft);
  const revisions = state.userRevisions?.filter(note => note.tasks.includes(task));
  const digest = createHash("sha256").update(JSON.stringify([
    task, version, job.memberId, job.task, job.files, job.tools, job.dependsOn ?? [],
    draft.feedback, draft.pages, draft.result, draft.files, draft.inputs ?? [],
    ...(draft.unchangedReason ? [draft.unchangedReason] : []),
    ...(transfers ? [transfers] : []),
    ...(revisions?.length ? [revisions] : []),
  ])).digest("hex");
  return {task, version, digest};
}

export function checkInputs(expected: TeamVersion[], received: TeamVersion[] = []) {
  if (expected.length !== received.length || expected.some(({task,version,digest}, i) =>
    task !== received[i]?.task || version !== received[i].version || digest !== received[i].digest))
    throw Error("任务所依据的成果版本已变化，请核对后重新发起");
}

// Rebuild from the persisted submissions instead of trusting an earlier
// dispatch. Verify the full chain, but hand a worker only its direct inputs.
export function teamInputs(state: TeamWork, task?: number) {
  const jobs = state.plan!.delegations;
  checkDependencies(jobs);
  const pending = new Set(state.pending.map(item => item.task));
  const versions = new Map<number, TeamVersion>();
  jobs.forEach((_, i) => {
    if (!pending.has(i + 1)) versions.set(i + 1, versionOf(state, i + 1));
  });
  function inputsFor(id: number) {
    return (jobs[id - 1].dependsOn ?? []).map(source => {
      const input = versions.get(source);
      if (!input) throw Error("任务 " + id + " 的前置任务尚未完成");
      return input;
    });
  }
  for (const id of versions.keys()) checkInputs(inputsFor(id), state.drafts[id].inputs);
  if (task !== undefined) return inputsFor(task);
  if (pending.size) throw Error("仍有任务未完成");
  return [...versions.values()];
}

export function submissionPayload(state: TeamWork, inputs: TeamVersion[], files: TeamContent[], review: boolean) {
  return inputs.map(({task, version}) => {
    const job = state.plan!.delegations[task - 1];
    const draft = state.drafts[task];
    return {
      task, version, owner:job.memberName, assignment:job.task, feedback:review && draft.feedback || undefined,
      transfers:review ? confirmedTransfers(draft) : undefined,
      dependsOn:review ? draft.inputs?.map(({task,version}) => ({task,version})) : undefined,
      unchanged:review && draft.unchangedReason ? {reason:draft.unchangedReason,
        original: draft.files.map(({path,digest}) => ({path,digest}))} : undefined,
      pages:draft.pages, result:draft.result, files:draft.files.map(file => {
        const actual = files.find(f => f.path === file.path);
        if (!actual || createHash("sha256").update(actual.content).digest("hex") !== file.digest)
          throw Error("交付文件缺失或版本已变化：" + file.path);
        return actual;
      }),
    };
  });
}

export function revisionQueue(state: TeamWork, revisions: {task:number; detail:string; evidenceOnly?:boolean}[]): Pending[] {
  const jobs = state.plan!.delegations;
  const reasons = new Map(revisions.map(r => [r.task,r]));
  const stale = revisionImpact(jobs,reasons.keys());
  return jobs.flatMap((job,i) => {
    const task = i + 1;
    if (!stale.has(task)) return [];
    const upstream = job.dependsOn?.filter(id => stale.has(id)) ?? [];
    const refresh = upstream.length ? "任务 " + upstream.join("、") + " 返修，请依据最新成果重新交付本项。" : "";
    const request = reasons.get(task);
    const feedback = [request?.detail, refresh].filter(Boolean).join(" ");
    return [{task, feedback, phase:"claim", refreshInputs:Boolean(refresh), declines:state.drafts[task].declines,
      allowUnchanged:request?.evidenceOnly ? "evidence" : upstream.length > 0 && !request && job.files.length > 0}];
  });
}
