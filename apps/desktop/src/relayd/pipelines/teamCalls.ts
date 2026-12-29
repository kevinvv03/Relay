// Count dispatches, including interrupted or failed attempts. An adapter may
// use more than one provider request, so this is not a token or cost meter.
export const DEFAULT_TEAM_CALLS = 48;
export const MAX_TEAM_CALLS = 120;

// Task numbers are 1-based positions. The preview and queue must include the
// same transitive dependents, even when a dependency is listed later.
export function revisionImpact(jobs: {dependsOn?: number[]}[], selected: Iterable<number>) {
  const affected = new Set(selected);
  for (const source of affected) {
    jobs.forEach((job,i) => {
      if (job.dependsOn?.includes(source)) affected.add(i + 1);
    });
  }
  return affected;
}

// A claim and a submission for every task, then one leader review.
export const revisionMinimum = (count:number) => count ? count * 2 + 1 : 0;

export function revisionPreview(jobs: {dependsOn?: number[]}[], selected: number[], used:number) {
  const affected = revisionImpact(jobs,selected);
  const minimum = revisionMinimum(affected.size);
  return {affected,minimum,exceedsCap:used + minimum > MAX_TEAM_CALLS};
}

export interface TeamCalls {
  limit: number;
  inFlight: {stepId:string; messageId:string; readOnly:boolean}[];
  workspaceDigest?: string;
  preflight?: true;
  /** A fresh, text-only handoff timed out after dispatch. Requires an explicit retry. */
  timedOut?: {task:number; memberId:string; messageId:string; inputDigest:string};
}

export function teamCallLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_TEAM_CALLS)
    throw Error("团队调用上限须为 1 至 " + MAX_TEAM_CALLS + " 的整数");
  return value;
}

export function newTeamCalls(value: unknown, remote: boolean, alreadyUsed = 0): TeamCalls {
  if (value !== undefined && remote) throw Error("请在桌面设置团队调用上限");
  // A legacy run may already have spent more than today's default. Honor the
  // recorded usage without silently granting any additional dispatches.
  if (alreadyUsed > MAX_TEAM_CALLS) throw Error("旧团队任务已超过 " + MAX_TEAM_CALLS + " 次调用，不能继续，请核对后重新发起");
  const limit = value === undefined ? Math.max(DEFAULT_TEAM_CALLS, alreadyUsed) : value;
  return {limit:teamCallLimit(limit), inFlight:[]};
}

export function extendTeamCalls(calls: TeamCalls, used: number, limit: unknown, remote: boolean) {
  if (remote) throw Error("请在桌面核对并追加调用次数");
  if (used !== calls.limit || calls.inFlight.length) throw Error("只有已耗尽预算且交接暂停的任务可以追加调用");
  const next = teamCallLimit(limit);
  if (next <= calls.limit) throw Error("新的调用上限须高于原上限");
  calls.limit = next;
}
