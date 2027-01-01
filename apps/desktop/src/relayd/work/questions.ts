import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { assertOpen } from "../conversationStore.js";
import { nowIso, openDatabase, validText, withTx, type Data } from "../db.js";
import { logError } from "../logger.js";
import { resources, waitingFor } from "./questionResources.js";
import { accept, enabled, event, installQuestions, listQuestions, present, receipt, rowById, validateTarget,
  type Stored, type Target } from "./questionStore.js";
import { invokeQuestion } from "./questionTransport.js";

type Secrets=(ids:string[])=>Promise<Record<string,string>>;
const uncertain="未确认完整回复，可能已送达。请核对后解除等待，不会自动重发。";
const disabled="独立提问已关闭，未发送";
const changedDuringSend="连接或授权有变动，无法确认此次回复。请核对后解除等待。";
const changed="连接、成员或权限已变更，未发送。请重新核对。";

function finish(db:DatabaseSync,row:Stored,state:"cancelled"|"unknown"|"succeeded"|"failed",reason:string,answer=row.answer) {
  const at=nowIso();
  const result=db.prepare(`UPDATE tw_questions SET state=?,reason=?,finished_at=?,answer=?,
      first_at=CASE WHEN first_at='' AND ?='succeeded' THEN ? ELSE first_at END
    WHERE id=? AND state=? AND attempt=?`).run(state,reason,at,answer,state,at,row.id,row.state,row.attempt);
  if (result.changes) {
    if (state==="succeeded" && !row.first_at) event(db,row.id,row.attempt,"first_output",at);
    event(db,row.id,row.attempt,state,at);
  }
}

// Only the scheduler owner calls this, before serving any new submissions.
// A reserved attempt has not crossed the durable boundary in beforeSend.
export function recoverQuestions(dir:string) {
  installQuestions(dir);
  withTx(dir,db=>{
    const rows=db.prepare("SELECT * FROM tw_questions WHERE state IN ('queued','reserved','sending')").all() as unknown as Stored[];
    for (const row of rows) {
      if (row.state==="sending") finish(db,row,"unknown",uncertain);
      else if (!enabled()) finish(db,row,"cancelled",disabled);
      else if (row.state==="reserved") {
        db.prepare("UPDATE tw_questions SET state='queued', attempt='' WHERE id=?").run(row.id);
        event(db,row.id,row.attempt,"reservation_released");
      }
    }
  });
}

function verify(dir:string,db:DatabaseSync,row:Stored) {
  return validateTarget(dir,db,row.group_id,row.member_id,row.stamp);
}

function reserve(dir:string,lastGroup:string) {
  return withTx(dir,db=>{
    // One candidate per session. An older group gets first choice after
    // 30 seconds, otherwise rotate the most recently served group to the end.
    const rows=db.prepare(`SELECT q.* FROM tw_questions q WHERE q.state='queued'
      AND NOT EXISTS (SELECT 1 FROM tw_questions p WHERE p.session=q.session AND p.state='queued' AND p.seq<q.seq)
      ORDER BY min(2,CAST((unixepoch()-unixepoch(q.received_at))/30 AS INTEGER)) DESC,q.group_id=?,q.seq`)
      .all(lastGroup) as unknown as Stored[];
    if (!rows.length) return;
    const use=resources(db);
    for (const row of rows) {
      let target:Target;
      try {target=verify(dir,db,row);}
      catch {finish(db,row,"failed",enabled()?changed:disabled);continue;}
      if (waitingFor(use,row)) continue;
      const attempt=randomUUID();
      const result=db.prepare("UPDATE tw_questions SET state='reserved',attempt=? WHERE id=? AND state='queued'")
        .run(attempt,row.id);
      if (!result.changes) continue;
      event(db,row.id,attempt,"reserved");
      return {row:rowById(db,row.id),target};
    }
  });
}

function sameAttempt(db:DatabaseSync,job:Stored,state:"reserved"|"sending") {
  const row=rowById(db,job.id);
  return row.attempt===job.attempt && row.state===state ? row : undefined;
}

export class QuestionQueue {
  private timer?:ReturnType<typeof setTimeout>;
  private closed=false;
  private lastGroup="";
  private controllers=new Map<string,AbortController>();
  constructor(private dir:string,private secrets:Secrets) {}

  start() {
    recoverQuestions(this.dir);
    this.kick();
  }

  close() {
    this.closed=true;
    clearTimeout(this.timer);
    for (const controller of this.controllers.values()) controller.abort();
  }

  private kick(delay=0) {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.pump(),delay);
    this.timer.unref();
  }

  private pump() {
    if (this.closed) return;
    try {
      while (this.controllers.size<3) {
        const job=reserve(this.dir,this.lastGroup);
        if (!job) break;
        this.lastGroup=job.row.group_id;
        const controller=new AbortController();
        this.controllers.set(job.row.attempt,controller);
        void this.send(job.row,job.target,controller).catch(()=>{
          // A failed local commit cannot authorize a new HTTP request.
          logError("question.commit.unavailable",{},this.dir);
          this.reconcile(job.row);
        }).finally(()=>{
          this.controllers.delete(job.row.attempt);
          this.kick();
        });
      }
      if (openDatabase(this.dir).prepare("SELECT 1 FROM tw_questions WHERE state='queued' LIMIT 1").get())
        this.kick(300);
    } catch {
      logError("question.queue.unavailable",{},this.dir);
      this.kick(2000);
    }
  }

  private reconcile(job:Stored) {
    if (this.closed) return;
    try {
      withTx(this.dir,db=>{
        const current=sameAttempt(db,job,"sending");
        if (current) finish(db,current,"unknown",uncertain);
        const held=sameAttempt(db,job,"reserved");
        if (held) finish(db,held,"failed","本地记录未保存，未发送");
      });
    } catch {
      setTimeout(()=>this.reconcile(job),2000).unref();
    }
  }

  private async send(job:Stored,target:Target,controller:AbortController) {
    let key="";
    if (target.secret) {
      try {key=(await this.secrets([target.agent]))[target.agent]??"";} catch { /* handled below */ }
      if (this.closed || controller.signal.aborted) return;
      if (!key) {
        withTx(this.dir,db=>{
          const current=sameAttempt(db,job,"reserved");
          if (current) finish(db,current,"failed","无法取得连接授权，未发送。请在设置中检查连接。");
        });
        return;
      }
    }
    let status=0, last=0;
    const timeout=setTimeout(()=>controller.abort(),180000);
    try {
      const response=await invokeQuestion(job,target,key,controller.signal,{
        beforeSend:()=>{
          // This hook runs synchronously just before fetch, after any secret
          // lookup. Nothing including a renderer retry can bypass this check.
          const ready=withTx(this.dir,db=>{
            const row=sameAttempt(db,job,"reserved");
            if (!row || this.closed) return false;
            try {verify(this.dir,db,row);}
            catch {finish(db,row,"failed",enabled()?changed:disabled);return false;}
            if (waitingFor(resources(db,row.id),row)) {
              db.prepare("UPDATE tw_questions SET state='queued',attempt='' WHERE id=?").run(row.id);
              event(db,row.id,row.attempt,"reservation_released");
              return false;
            }
            const now=nowIso();
            db.prepare("UPDATE tw_questions SET state='sending',sent_at=? WHERE id=?").run(now,row.id);
            event(db,row.id,row.attempt,"sending",now);
            return true;
          });
          if (!ready) throw Error("提问未获派发许可");
        },
        headers:code=>{
          if (this.closed) return;
          status=code;
          withTx(this.dir,db=>{
            if (!sameAttempt(db,job,"sending")) return;
            const now=nowIso();
            db.prepare("UPDATE tw_questions SET responded_at=? WHERE id=?").run(now,job.id);
            event(db,job.id,job.attempt,"http_"+code,now);
          });
        },
        output:text=>{
          if (this.closed || controller.signal.aborted || Date.now()-last<150) return;
          if (text.length>64000) {controller.abort();return;}
          last=Date.now();
          withTx(this.dir,db=>{
            const row=sameAttempt(db,job,"sending");
            if (!row) return;
            try {verify(this.dir,db,row);}
            catch {
              finish(db,row,"unknown",changedDuringSend,"");
              controller.abort();
              return;
            }
            const now=nowIso();
            db.prepare("UPDATE tw_questions SET answer=?,first_at=? WHERE id=?").run(text,row.first_at||now,row.id);
            if (!row.first_at) event(db,row.id,row.attempt,"first_output",now);
          });
        },
      });
      if (this.closed) return;
      withTx(this.dir,db=>{
        const pending=sameAttempt(db,job,"reserved");
        if (pending) return finish(db,pending,"failed","未发送，请检查连接和输入");
        const row=sameAttempt(db,job,"sending");
        if (!row) return;
        try {verify(this.dir,db,row);}
        catch {return finish(db,row,"unknown",changedDuringSend,"");}
        if (response.ok && response.reply && response.reply.length<=64000 && !controller.signal.aborted)
          finish(db,row,"succeeded","",response.reply);
        else if (status>=400 && status<500 && status!==408)
          finish(db,row,"failed","服务未接受请求（HTTP "+status+"），请检查连接和额度");
        else finish(db,row,"unknown",uncertain);
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private control(params:Data,release:boolean) {
    const group=validText(params.groupId,128);
    const id=validText(params.id,128);
    assertOpen(this.dir,"group",group);
    const updated=withTx(this.dir,db=>{
      const row=rowById(db,id);
      if (row.group_id!==group) throw Error("请求不属于当前群聊");
      if (row.attempt!==params.attempt || row.state!==params.state) throw Error("提问状态已变化，请刷新后确认");
      if (release && row.state==="unknown" && !row.released) {
        db.prepare("UPDATE tw_questions SET released=1 WHERE id=?").run(id);
        event(db,row.id,row.attempt,"released");
      } else if (!release && (row.state==="queued" || row.state==="reserved"))
        finish(db,row,"cancelled","已取消，未发送");
      else if (!release && row.state==="sending")
        finish(db,row,"unknown","已停止接收，服务端可能仍在运行。核对后可解除等待。");
      else throw Error("当前状态不能执行此操作");
      return present(rowById(db,id));
    });
    if (!release) this.controllers.get(updated.attempt)?.abort();
    this.kick();
    return updated;
  }

  dispatch(method:string,params:Data):Data {
    if (this.closed) throw Error("提问服务已关闭");
    const fields:Record<string,string[]>={
      "question.submit":["commandId","memberId","stamp","content","allowParallel"],
      "question.list":["before"],"question.receipt":["commandId"],
      "question.cancel":["id","attempt","state"],"question.release":["id","attempt","state"],
    };
    const allowed=fields[method];
    if (!allowed || Object.keys(params).some(k=>k!=="groupId" && !allowed.includes(k)))
      throw Error("独立提问仅支持一个明确成员和纯文本");
    if (method==="question.list") return {...listQuestions(this.dir,params)};
    if (method==="question.receipt") return {question:receipt(this.dir,params)};
    if (method==="question.submit") {
      const question=accept(this.dir,params);
      this.kick();
      return {question};
    }
    return {question:this.control(params,method==="question.release")};
  }
}
