import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { assertOpen } from "../conversationStore.js";
import { nowIso, validText, withDb, withTx, type Data } from "../db.js";
import { connectionKey, digest, outstanding, resources, sessionKey, waitingFor } from "./questionResources.js";
import type { Question, QuestionPage, QuestionState, Recipient } from "./questionTypes.js";

const maxPending=60;
export const enabled=()=>process.env.RELAY_PARALLEL_READ!=="0";

export function installQuestions(dir:string) {
  withTx(dir,db=>db.exec(`
    CREATE TABLE IF NOT EXISTS tw_questions (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, command_id TEXT NOT NULL UNIQUE,
      group_id TEXT NOT NULL, member_id TEXT NOT NULL, name TEXT NOT NULL, model TEXT NOT NULL,
      stamp TEXT NOT NULL, fingerprint TEXT NOT NULL, connection TEXT NOT NULL, session TEXT NOT NULL,
      content TEXT NOT NULL, received_at TEXT NOT NULL,
      parallel INTEGER NOT NULL DEFAULT 0 CHECK(parallel IN (0,1)),
      state TEXT NOT NULL CHECK(state IN ('queued','reserved','sending','succeeded','failed','unknown','cancelled')),
      attempt TEXT NOT NULL DEFAULT '', sent_at TEXT NOT NULL DEFAULT '', responded_at TEXT NOT NULL DEFAULT '',
      first_at TEXT NOT NULL DEFAULT '', finished_at TEXT NOT NULL DEFAULT '',
      answer TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', released INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS tw_questions_queue ON tw_questions(state,seq);
    CREATE INDEX IF NOT EXISTS tw_questions_history ON tw_questions(group_id,seq);
    CREATE UNIQUE INDEX IF NOT EXISTS tw_one_active_session ON tw_questions(session)
      WHERE state IN ('reserved','sending') OR (state='unknown' AND released=0);
    CREATE TABLE IF NOT EXISTS tw_question_events(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, question_id TEXT NOT NULL, attempt TEXT NOT NULL,
      kind TEXT NOT NULL, at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tw_question_log ON tw_question_events(question_id,seq);
    CREATE TRIGGER IF NOT EXISTS tw_forget_questions BEFORE DELETE ON groups BEGIN
      DELETE FROM tw_question_events WHERE question_id IN (SELECT id FROM tw_questions WHERE group_id=OLD.id);
      DELETE FROM tw_questions WHERE group_id=OLD.id;
    END;
  `));
}

export type Stored={
  seq:number; id:string; command_id:string; group_id:string; member_id:string; name:string; model:string;
  stamp:string; fingerprint:string; connection:string; session:string; content:string; received_at:string;
  state:QuestionState; attempt:string; sent_at:string; responded_at:string; first_at:string; finished_at:string;
  answer:string; reason:string; released:number; parallel:number;
};
export type Target=Recipient & {agent:string;endpoint:string;protocol:string;secret:boolean;key:string;session:string};

function targets(db:DatabaseSync,groupId:string):Target[] {
  const group=db.prepare("SELECT coalesce(scope_revision,revision) AS scope FROM groups WHERE id=?").get(groupId);
  if (!group) throw Error("群聊已删除");
  return db.prepare(`SELECT m.id,m.display_name,m.agent_id,m.role,m.session_id,
    a.name,a.kind,a.endpoint,a.model,a.protocol,a.checked_at,a.status,a.has_secret
    FROM group_members m LEFT JOIN agent_connections a ON a.id=m.agent_id
    WHERE m.group_id=? ORDER BY m.sort_order,m.id`).all(groupId).map(m=>{
    const unavailable=m.kind!=="openai_compat" ? "仅支持不使用工具的 API 连接" :
      m.status!=="available" || !m.model || !m.checked_at ? "请先在设置中测试此连接" :
      !["openai_chat","anthropic_messages"].includes(String(m.protocol)) ? "协议不支持隔离提问" : "";
    const key=connectionKey(String(m.endpoint));
    return {
      memberId:String(m.id),name:String(m.display_name),connection:String(m.name??""),model:String(m.model??""),
      unavailable,agent:String(m.agent_id),endpoint:String(m.endpoint),protocol:String(m.protocol),secret:Boolean(m.has_secret),
      key,session:sessionKey(groupId,String(m.id),String(m.session_id),key),
      stamp:digest([groupId,group.scope,m.id,m.agent_id,m.role,m.kind,m.endpoint,m.model,m.protocol,m.checked_at,
        m.has_secret,m.session_id]),
    };
  });
}

export function validateTarget(dir:string,db:DatabaseSync,groupId:string,memberId:string,stamp:string) {
  if (!enabled()) throw Error("独立提问已关闭");
  assertOpen(dir,"group",groupId);
  const recipient=targets(db,groupId).find(m=>m.memberId===memberId);
  if (!recipient || recipient.stamp!==stamp) throw Error("成员、权限或连接已变化，请重新选择");
  if (recipient.unavailable) throw Error(recipient.unavailable);
  return recipient;
}

export function event(db:DatabaseSync,id:string,attempt:string,kind:string,at=nowIso()) {
  db.prepare("INSERT INTO tw_question_events (question_id,attempt,kind,at) VALUES (?,?,?,?)").run(id,attempt,kind,at);
}

export function rowById(db:DatabaseSync,id:string) {
  const row=db.prepare("SELECT * FROM tw_questions WHERE id=?").get(id);
  if (!row) throw Error("找不到这次提问");
  return row as unknown as Stored;
}

export function present(row:Stored,reason=row.reason):Question {
  return {
    receipt:{id:row.id,commandId:row.command_id,receivedAt:row.received_at},
    sequence:row.seq,memberId:row.member_id,name:row.name,model:row.model,content:row.content,
    state:row.state,attempt:row.attempt,sentAt:row.sent_at,respondedAt:row.responded_at,
    firstOutputAt:row.first_at,finishedAt:row.finished_at,answer:row.answer,released:!!row.released,allowParallel:!!row.parallel,
    reason:row.state==="unknown" && row.released ? "已解除等待，未自动重发。" : reason,
  };
}

export function accept(dir:string,params:Data) {
  const command=validText(params.commandId,128);
  const group=validText(params.groupId,128);
  const member=validText(params.memberId,128);
  const stamp=validText(params.stamp,128);
  const content=validText(params.content,16000);
  if (params.allowParallel!==undefined && typeof params.allowParallel!=="boolean") throw Error("并发授权无效");
  const parallel=params.allowParallel===true ? 1 : 0;
  const fingerprint=digest(["text-only-v1",group,member,stamp,content,parallel]);
  return withTx(dir,db=>{
    assertOpen(dir,"group",group);
    const previous=db.prepare("SELECT id,fingerprint FROM tw_questions WHERE command_id=?").get(command);
    if (previous) {
      if (previous.fingerprint!==fingerprint) throw Error("上次发送内容不同，请先核对回执");
      return present(rowById(db,String(previous.id)));
    }
    const target=validateTarget(dir,db,group,member,stamp);
    if (Number(db.prepare(`SELECT count(*) AS n FROM tw_questions WHERE ${outstanding}`).get()?.n)>=maxPending)
      throw Error("排队中的问题过多，请稍后再试");
    const id=randomUUID(), now=nowIso();
    db.prepare(`INSERT INTO tw_questions (id,command_id,group_id,member_id,name,model,stamp,fingerprint,
        connection,session,content,received_at,parallel,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'queued')`)
      .run(id,command,group,member,target.name,target.model,stamp,fingerprint,target.key,target.session,content,now,parallel);
    event(db,id,"","received",now);
    return present(rowById(db,id));
  });
}

export function receipt(dir:string,params:Data) {
  const group=validText(params.groupId,128),command=validText(params.commandId,128);
  assertOpen(dir,"group",group);
  return withDb(dir,db=>{
    const row=db.prepare("SELECT * FROM tw_questions WHERE command_id=? AND group_id=?").get(command,group);
    return row ? present(row as unknown as Stored) : undefined;
  });
}

export function listQuestions(dir:string,params:Data):QuestionPage {
  const group=validText(params.groupId,128);
  assertOpen(dir,"group",group);
  const before=params.before??Number.MAX_SAFE_INTEGER;
  if (typeof before!=="number" || !Number.isSafeInteger(before) || before<1) throw Error("提问分页位置无效");
  return withDb(dir,db=>{
    const recipients=targets(db,group).map(({memberId,name,connection,model,stamp,unavailable})=>
      ({memberId,name,connection,model,stamp,unavailable}));
    const rows=db.prepare("SELECT * FROM tw_questions WHERE group_id=? AND seq<? ORDER BY seq DESC LIMIT 21")
      .all(group,before) as unknown as Stored[];
    const next=rows.length>20 ? rows[19].seq : undefined;
    const pending=db.prepare(`SELECT seq,session FROM tw_questions WHERE group_id=? AND ${outstanding} ORDER BY seq`).all(group);
    const use=pending.length ? resources(db) : undefined;
    const items=rows.slice(0,20).map(r=>{
      if (r.state!=="queued" || !use) return present(r);
      const count=pending.filter(p=>p.session===r.session && Number(p.seq)<r.seq).length;
      return present(r,count ? "同会话前面还有 "+count+" 项" : waitingFor(use,r) || "等待调度");
    });
    return {enabled:enabled(),items,next,recipients,active:pending.length};
  });
}
