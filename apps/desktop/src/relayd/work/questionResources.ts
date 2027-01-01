import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensureDataDir, type Data } from "../db.js";

export const outstanding="(state IN ('queued','reserved','sending') OR (state='unknown' AND released=0))";
export const occupied="(state IN ('reserved','sending') OR (state='unknown' AND released=0))";
const limit=3;
const perConnection=2; // Only stateless, independently abortable HTTP calls qualify.

// This dedicated rollback-journal lock is held for the daemon lifetime.
// It is never taken on the user's workspace DB and dies with the process.
export function acquireScheduler(dir:string) {
  const db=new DatabaseSync(join(ensureDataDir(dir),"scheduler.lock.sqlite3"));
  try {
    db.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
    return ()=>db.close();
  } catch (error) {
    db.close();
    if ((error as {errcode?:number}).errcode===5) throw Error("此数据目录已有运行中的 Relay 后台",{cause:error});
    throw error;
  }
}

export function digest(parts:unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function connectionKey(endpoint:string) {
  // Different aliases, models or keys at the same API origin share a limit.
  try {return digest([new URL(endpoint).origin]);}
  catch {return digest([endpoint]);}
}

export function sessionKey(groupId:string,memberId:string,session:string,connection:string) {
  return session ? digest(["bound",connection,session]) : digest(["member",groupId,memberId]);
}

export function hasQuestions(db:DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tw_questions'").get();
}

export function assertQuestionsIdle(db:DatabaseSync,id:string) {
  if (hasQuestions(db) && db.prepare(`SELECT 1 FROM tw_questions WHERE group_id=? AND ${outstanding} LIMIT 1`).get(id))
    throw Error("请先处理群内独立提问的排队、回复或未确认状态");
}

interface Use {session:string; connection:string; parallel:number}
type Snapshot={slots:number;sessions:Set<string>;connections:Map<string,number>;exclusive:Set<string>};

// Observe the live legacy rows in the same transaction as the reservation.
// Old group runs remain the exclusive authority for projects and worktrees.
export function resources(db:DatabaseSync,skip="",resuming=""):Snapshot {
  const use:Snapshot={slots:0,sessions:new Set(),connections:new Map(),exclusive:new Set()};
  const add=(key:string,count=1)=>use.connections.set(key,(use.connections.get(key)??0)+count);
  for (const row of db.prepare(`SELECT session,connection,parallel,state FROM tw_questions WHERE ${occupied} AND id<>?`).all(skip)) {
    use.slots++;
    use.sessions.add(String(row.session));
    add(String(row.connection));
    if (!row.parallel || row.state==="unknown") use.exclusive.add(String(row.connection));
  }
  const runs=db.prepare(`SELECT r.id,r.group_id,r.active_member_id,r.mode,r.state,c.payload,w.run_id AS writer
    FROM group_runs r LEFT JOIN run_checkpoints c ON c.run_id=r.id
    LEFT JOIN workspace_writers w ON w.run_id=r.id
    WHERE r.state IN ('running','paused') OR (w.run_id IS NOT NULL AND r.state IN ('failed','stopped'))`).all();
  const people=db.prepare(`SELECT m.id,m.session_id,a.endpoint,a.kind FROM group_members m
    JOIN agent_connections a ON a.id=m.agent_id WHERE m.group_id=?`);
  const active=db.prepare(`SELECT DISTINCT member_id FROM group_messages
    WHERE group_id=? AND run_id=? AND sender_kind='agent' AND status='running'`);
  for (const run of runs) {
    if (run.id===resuming) continue;
    let point:{targets?:string[];teamCandidates?:string[];teamCalls?:{inFlight?:unknown[]}}={};
    try {point=JSON.parse(String(run.payload)) ?? {};} catch { /* incomplete history: pin the group below */ }
    const group=String(run.group_id);
    const members=people.all(group);
    const live=active.all(group,run.id);
    const onHost=new Set(live.map(m=>String(m.member_id)));
    if (run.active_member_id) onHost.add(String(run.active_member_id));
    const targets=new Set(Array.isArray(point.targets) ? point.targets : []);
    if (run.mode==="team" && Array.isArray(point.teamCandidates))
      for (const id of point.teamCandidates) targets.add(id);
    const wholeTeam=run.mode==="team" && point.teamCalls && !point.teamCandidates;
    const inFlight=point.teamCalls?.inFlight?.length ?? 0;
    // Pause stops handoff, not a call already running. A confirmed idle pause
    // can release the compute slot without releasing the writer or session.
    const unresolved=run.writer && (run.state==="failed" || run.state==="stopped");
    const slots=Math.max(run.state==="running" || unresolved ? 1 : 0,inFlight,live.length);
    use.slots+=slots;
    const counts=new Map<string,number>();
    for (const m of members) {
      const id=String(m.id);
      if (targets.size && !wholeTeam && !targets.has(id) && !onHost.has(id)) continue;
      const key=connectionKey(String(m.endpoint));
      use.sessions.add(sessionKey(group,id,String(m.session_id),key));
      if (slots && m.kind==="openai_compat") {
        // Reserve one place for a subsequent handoff even if the current
        // participant uses another API origin.
        if (unresolved) use.exclusive.add(key);
        counts.set(key,(counts.get(key)??0)+Number(onHost.has(id)));
      }
    }
    for (const [key,count] of counts) add(key,Math.max(1,count));
  }
  for (const row of db.prepare(`SELECT a.endpoint,a.kind FROM direct_messages m JOIN direct_threads t ON t.id=m.thread_id
    LEFT JOIN agent_connections a ON a.id=t.agent_id WHERE m.status='running' AND m.role='assistant'`).all()) {
    use.slots++;
    if (row.kind==="openai_compat") add(connectionKey(String(row.endpoint)));
  }
  return use;
}

export function waitingFor(use:Snapshot,target:Use) {
  if (use.sessions.has(target.session)) return "等待当前成员的会话释放";
  const busy=use.connections.get(target.connection)??0;
  if (busy && (!target.parallel || use.exclusive.has(target.connection))) return "该连接按顺序运行，等待上一次请求结束";
  if (busy>=perConnection) return "等待连接的并发名额";
  if (use.slots>=limit) return "等待本机执行名额";
  return "";
}

// Apply backpressure in the reverse direction too, without changing the
// original execution rules when no independent question holds a slot.
function sharing(db:DatabaseSync) {
  return hasQuestions(db) && !!db.prepare(`SELECT 1 FROM tw_questions WHERE ${occupied} LIMIT 1`).get();
}

export function assertLegacyCapacity(db:DatabaseSync,groupId:string,members:Data[],resuming="") {
  if (!hasQuestions(db)) return;
  // A durable receipt establishes order before the asynchronous pump runs.
  // Resuming the original holder must still be possible when it has waiters.
  const earlier=groupId && !resuming
    ? db.prepare("SELECT 1 FROM tw_questions WHERE session=? AND state='queued' LIMIT 1")
    : undefined;
  const use=db.prepare(`SELECT 1 FROM tw_questions WHERE ${occupied} LIMIT 1`).get()
    ? resources(db,"",resuming) : undefined;
  if (use && use.slots>=limit) throw Error("本机正在处理独立提问，请等待执行名额");
  for (const member of members) {
    if (member.agentKind!=="openai_compat") continue;
    const connection=connectionKey(String(member.agentEndpoint));
    const session=groupId ? sessionKey(groupId,String(member.id),String(member.sessionId??""),connection) : "";
    if (earlier?.get(session)) throw Error("该成员已有独立提问在排队，请等待回复或取消排队");
    const blocked=use && waitingFor(use,{session,connection,parallel:1});
    if (blocked) throw Error("独立提问尚未结束，"+blocked);
  }
}

// The initial turn already owns its place. While a question is active,
// limit additional legacy fan-out before the team records an in-flight batch.
export function limitTeamBatch(db:DatabaseSync,runId:string,members:Data[]) {
  if (members.length<2 || !sharing(db)) return members.length;
  const use=resources(db,"",runId);
  let n=0;
  for (const member of members) {
    if (use.slots>=limit) break;
    if (member.agentKind==="openai_compat") {
      const key=connectionKey(String(member.agentEndpoint));
      const count=use.connections.get(key)??0;
      if (count>=perConnection || use.exclusive.has(key)) break;
      use.connections.set(key,count+1);
    }
    use.slots++;
    n++;
  }
  return Math.max(1,n);
}
