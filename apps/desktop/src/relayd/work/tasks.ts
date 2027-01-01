import type { DatabaseSync } from "node:sqlite";
import { recheckDelivery, type Checkpoint } from "../chat.js";
import { safeParseArtifacts } from "../pipelines/artifacts.js";
import { validText, withDb, type Data } from "../db.js";
import { taskIndex } from "./taskIndex.js";
import type { TaskDetail, TaskLane, TaskPage, TaskSummary } from "./taskTypes.js";

const lanes: TaskLane[] = ["check", "pending", "active", "closed"];
const visible = `FROM tw_task_owner o
  JOIN group_runs r ON r.id=o.run_id AND r.group_id=o.group_id
  JOIN groups g ON g.id=o.group_id
  LEFT JOIN workspace_writers w ON w.run_id=o.run_id
  WHERE o.engine='legacy' AND r.mode IN ('review_once','repair_review','team')
    AND NOT EXISTS (SELECT 1 FROM conversation_archives a WHERE a.kind='group' AND a.owner=g.id)
    AND NOT EXISTS (SELECT 1 FROM turn_revisions t WHERE t.kind='group' AND t.owner_id=g.id AND t.run_id=r.id)`;
const lane = `CASE
  WHEN w.run_id IS NOT NULL AND r.state IN ('stopped','failed') THEN 'check'
  WHEN r.state IN ('accepted','stopped') THEN 'closed'
  WHEN r.state='running' THEN 'active'
  ELSE 'pending' END`;
const columns = `o.number,o.task_id AS id,o.run_id AS runId,o.group_id AS groupId,g.name AS groupName,
  CASE WHEN length(r.requirement)>140 THEN substr(r.requirement,1,139)||'…' ELSE r.requirement END AS title,
  r.mode,r.state,r.round,r.latest_verdict AS verdict,r.updated_at AS updatedAt,
  ${lane} AS lane,
  CASE WHEN r.mode='team' THEN (SELECT CASE WHEN json_valid(payload) THEN CASE
    WHEN json_type(payload,'$.consultation')='true' THEN 'consultation'
    WHEN json_type(payload,'$.discussion')='true' THEN 'discussion'
    WHEN json_type(payload,'$.team.approved')='object' THEN 'delivery'
    END END FROM run_checkpoints WHERE run_id=r.id) END AS teamKind,
  coalesce((SELECT display_name FROM group_members WHERE group_id=r.group_id AND id=r.active_member_id),
    (SELECT member_name FROM run_steps WHERE group_id=r.group_id AND run_id=r.id AND member_name<>''
      ORDER BY step_index DESC,rowid DESC LIMIT 1),
    (SELECT member_name FROM group_messages WHERE group_id=r.group_id AND run_id=r.id AND sender_kind='agent'
      ORDER BY rowid DESC LIMIT 1),'') AS member,
  (SELECT id FROM group_messages m WHERE m.group_id=o.group_id AND m.id=o.source_id AND m.sender_kind='user'
    AND (m.run_id='' OR m.run_id=r.id)
    AND NOT EXISTS (SELECT 1 FROM tw_task_owner other WHERE other.group_id=o.group_id
      AND other.source_id=o.source_id AND other.run_id<>r.id)
    AND NOT EXISTS (SELECT 1 FROM turn_revisions t WHERE t.kind='group' AND t.message_id=m.id)) AS sourceId`;

// total_changes covers the daemon's pooled connection. data_version covers
// commits from another connection (including an older desktop). Neither
// counter is an authorization or execution token.
export function workRevision(dir:string) {
  if (process.env.RELAY_TASK_WORKSPACE==="0") return "";
  return withDb(dir,db=>{
    const local=db.prepare("SELECT total_changes() AS n").get()?.n;
    const external=db.prepare("PRAGMA data_version").get()?.data_version;
    return local+"-"+external;
  });
}

export function groupCards(dir:string,params:Data) {
  if (process.env.RELAY_TASK_WORKSPACE==="0") return [];
  const group=validText(params.groupId,128);
  if (!Array.isArray(params.sources) || params.sources.length>500) throw Error("消息列表无效");
  const sources=params.sources.map(id=>validText(id,128));
  const run=params.runId===undefined ? "" : validText(params.runId,128);
  if (!sources.length && !run) return [];
  return taskIndex(dir).prepare(`SELECT ${columns} ${visible} AND g.id=?
    AND (o.source_id IN (SELECT value FROM json_each(?)) OR o.run_id=?)`)
    .all(group,JSON.stringify(sources),run) as unknown as TaskSummary[];
}

const empty = () => ({check: 0, pending: 0, active: 0, closed: 0});
export function listTasks(dir: string, params: Data): TaskPage {
  const counts = empty();
  if (process.env.RELAY_TASK_WORKSPACE === "0") return { enabled: false, tasks: [], counts };
  const group = params.groupId === undefined ? "" : validText(params.groupId, 128);
  const q = params.query === undefined || params.query === "" ? "" : validText(params.query, 512).trim();
  const size = params.limit ?? 50;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > 100 ||
      (params.lane !== undefined && !lanes.includes(params.lane as TaskLane))) throw Error("任务筛选条件无效");
  let where = visible;
  const args: (string | number)[] = [];
  if (group) { where += " AND g.id=?"; args.push(group); }
  if (q) {
    where += ` AND (instr(lower(r.requirement),lower(?)) OR instr(lower(g.name),lower(?))
      OR instr(lower('T-' || o.number),lower(?))
      OR EXISTS (SELECT 1 FROM run_steps s WHERE s.run_id=r.id AND s.group_id=g.id
        AND instr(lower(s.member_name),lower(?)))
      OR EXISTS (SELECT 1 FROM group_messages m WHERE m.run_id=r.id AND m.group_id=g.id AND m.sender_kind='agent'
        AND instr(lower(m.member_name),lower(?))))`;
    args.push(q, q, q, q, q);
  }
  const db = taskIndex(dir);
  const totals = db.prepare(`SELECT ${lane} AS bucket,count(*) AS n ${where} GROUP BY bucket`).all(...args);
  for (const row of totals) counts[row.bucket as TaskLane] = Number(row.n);
  if (params.before !== undefined) {
    const cursor = params.before as Data;
    if (!cursor || typeof cursor.number !== "number" || !Number.isSafeInteger(cursor.number) ||
        typeof cursor.updatedAt !== "string" || params.grouped) throw Error("任务分页位置失效，请刷新");
    where += " AND (r.updated_at,o.number)<(?,?)";
    args.push(cursor.updatedAt, cursor.number);
  }
  const page = (bucket?: TaskLane) => db.prepare(`SELECT ${columns} ${where}
      ${bucket ? " AND (" + lane + ")=?" : ""}
      ORDER BY r.updated_at DESC,o.number DESC LIMIT ?`)
    .all(...args, ...(bucket ? [bucket] : []), size + 1) as unknown as TaskSummary[];
  if (params.grouped === true) {
    const tasks = lanes.flatMap(key => counts[key] ? page(key).slice(0, size) : []);
    return { enabled: true, tasks, counts };
  }
  const tasks = page(params.lane as TaskLane | undefined);
  const more = tasks.length > size;
  if (more) tasks.pop();
  const last = tasks.at(-1);
  return { enabled: true, tasks, counts,
    next: more && last ? {updatedAt: last.updatedAt, number: last.number} : undefined };
}

function checkpoint(db: DatabaseSync, runId: string): Checkpoint | undefined {
  const row = db.prepare("SELECT payload FROM run_checkpoints WHERE run_id=? AND json_valid(payload)").get(runId);
  if (!row) return;
  const point = JSON.parse(String(row.payload));
  if (point && typeof point === "object" && !Array.isArray(point)) return point;
}

// Only the last turn of two complete, ordered rounds is a decision. Never
// promote the last surviving opinion after a deletion, edit or failed turn.
function meetingRecord(db:DatabaseSync,task:TaskSummary,point?:Checkpoint) {
  if (task.teamKind!=="consultation" || task.state!=="accepted" || !point?.discussion ||
      !point.consultation || point.missingReplies || !Array.isArray(point.targets)) return;
  const members=point.targets;
  if (members.length<2 || members.some(id=>!id || typeof id!=="string") ||
      new Set(members).size!==members.length || point.completed!==members.length*2+1) return;
  const turns=db.prepare(`SELECT member_id,member_name,status,content FROM group_messages m
    WHERE group_id=? AND run_id=? AND mode='team' AND sender_kind='agent'
    AND NOT EXISTS (SELECT 1 FROM turn_revisions t WHERE t.kind='group' AND t.message_id=m.id)
    ORDER BY rowid LIMIT ?`).all(task.groupId,task.runId,point.completed+1);
  if (turns.length!==point.completed || turns.some((m,i)=>
    m.status!=="succeeded" || m.member_id!==members[i%members.length])) return;
  const final=turns[turns.length-1];
  return {member:String(final.member_name),content:String(final.content)};
}

export function getTask(dir: string, params: Data): TaskDetail {
  if (process.env.RELAY_TASK_WORKSPACE === "0") throw Error("任务工作台已关闭");
  const id = validText(params.id, 128);
  const db = taskIndex(dir);
  const row = db.prepare(`SELECT ${columns},r.created_at AS createdAt,r.requirement,r.artifacts_json AS artifacts,
      substr(r.latest_diff,1,131072) AS diff,length(r.latest_diff)>131072 AS clipped
      ${visible} AND o.task_id=?`).get(id) as unknown as (TaskSummary & {
        createdAt: string; requirement: string; diff: string; clipped: number; artifacts: string;
      }) | undefined;
  if (!row) throw Error("任务不存在或所属群聊已归档");
  const {clipped, artifacts, ...task} = row;
  if (params.verify === true) recheckDelivery(dir, task.runId);
  const source = task.sourceId ? db.prepare(`SELECT id,content AS text,rowid AS cursor FROM group_messages
    WHERE id=? AND group_id=?`).get(task.sourceId, task.groupId) as TaskDetail["source"] : undefined;
  const steps = db.prepare(`SELECT id,title,status,member_name AS member,
      substr(input_summary,1,2000) AS input,substr(output_summary,1,2000) AS output,
      substr(error,1,2000) AS error,updated_at AS updatedAt
      FROM run_steps WHERE group_id=? AND run_id=? ORDER BY step_index,rowid`)
    .all(task.groupId, task.runId) as unknown as TaskDetail["steps"];
  // Single-pass reviews historically stored only messages. Show the
  // explicitly associated replies without inventing a plan or new steps.
  if (!steps.length) {
    const replies = db.prepare(`SELECT id,'成员回复' AS title,status,member_name AS member,
        '' AS input,substr(content,1,2000) AS output,substr(error,1,2000) AS error,updated_at AS updatedAt
        FROM group_messages m WHERE group_id=? AND run_id=? AND sender_kind='agent'
        AND NOT EXISTS (SELECT 1 FROM turn_revisions t WHERE t.kind='group' AND t.message_id=m.id)
        ORDER BY rowid`).all(task.groupId,task.runId) as unknown as TaskDetail["steps"];
    steps.push(...replies);
  }
  const point = checkpoint(db, task.runId);
  const test = point?.test;
  const team = point?.team;
  return {
    ...task, source, steps, meeting: meetingRecord(db,task,point),
    files: safeParseArtifacts(artifacts).filter(a=>a.kind==="file").map(a=>({label:a.label,sizeBytes:a.sizeBytes})),
    verified: params.verify === true || undefined,
    truncated: Boolean(clipped), checkpointMissing: !point,
    version: point?.version?.digest ?? point?.deliveryMessageId,
    partial: Boolean(point?.version?.scope), takeover: Boolean(point?.takeover),
    report: point?.reportReview?.decision?.outcome,
    test: test && {status: test.status, detail: test.detail},
    findings: point?.findings ?? [], blocking: point?.feedback ?? [],
    calls: team && point.teamCalls ? {used: team.step, limit: point.teamCalls.limit} : undefined,
    dependencies: team?.plan?.delegations?.map(d => ({member: d.memberName, task: d.task, dependsOn: d.dependsOn ?? []})) ?? [],
    revisions: team?.userRevisions?.map(({round, text}) => ({round, text})) ??
      (point?.supplement ? [{round: task.round, text: point.supplement}] : []),
  };
}

// No group name, user prompt, paths, member IDs or action targets travel in
// the companion list. Only the already-open group's summaries are included.
export function companionTasks(dir: string, groupId: string) {
  const {enabled, tasks, counts} = listTasks(dir, {groupId, grouped: true, limit: 5});
  if (!enabled) return;
  return { version: 1, counts, rows: tasks.map(({number, state, mode, lane, round}) =>
    ({number, state, mode, lane, round})) };
}
