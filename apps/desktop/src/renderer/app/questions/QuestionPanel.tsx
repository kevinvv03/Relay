import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, CircleCheck, MessageCirclePlus, Send, ShieldCheck, X } from "lucide-react";
import type { Question, QuestionPage, QuestionRequest } from "../../../relayd/work/questionTypes";
import { MarkdownView } from "../MarkdownView";
import "./questions.css";

const status={
  queued:"排队中",reserved:"准备发送",sending:"已发起请求",succeeded:"已回复",
  failed:"未完成",unknown:"待核对",cancelled:"已取消",
};
function label(q:Question) {
  if (q.state==="unknown" && q.released) return "结果未知 · 已解除等待";
  if (q.state!=="sending") return status[q.state];
  return q.firstOutputAt ? "回复中" : q.respondedAt ? "服务已响应，等待正文" : status.sending;
}
const time=(iso:string)=>new Date(iso).toLocaleTimeString("zh-CN",{hour12:false});
const errorText=(e:unknown)=>String(e).replace(/^.*Error: /,"");

type Draft={text:string; memberId:string; stamp:string; allowParallel?:boolean; pending?:QuestionRequest; retry?:QuestionRequest};
const empty:Draft={text:"",memberId:"",stamp:""};
const key=(id:string)=>"relay.question.v1."+id;
function load(id:string):Draft {
  try {
    const draft=JSON.parse(sessionStorage.getItem(key(id))??"null");
    if (draft && typeof draft.text==="string" && typeof draft.memberId==="string" &&
        typeof draft.stamp==="string" && (!draft.pending || draft.pending.groupId===id)) return draft;
  } catch { /* An unavailable session store should not disable typing. */ }
  return empty;
}

export function useQuestions(groupId:string) {
  const [open,setOpen]=useState(false);
  const [page,setPage]=useState<QuestionPage>();
  const [error,setError]=useState("");
  const [revision,reload]=useState(0);
  const [cursors,setCursors]=useState<number[]>([]);
  const [draft,setDraft]=useState(()=>load(groupId));
  const current=useRef(draft);
  const [busy,setBusy]=useState(false);
  const entry=useRef<HTMLButtonElement>(null);
  const alive=useRef(true);
  useEffect(()=>{
    alive.current=true;
    return ()=>{alive.current=false;};
  },[]);
  const save=useCallback((next:Draft)=>{
    if (!alive.current) return;
    current.current=next;
    setDraft(next);
    try {
      if (next.text || next.pending || next.memberId) sessionStorage.setItem(key(groupId),JSON.stringify(next));
      else sessionStorage.removeItem(key(groupId));
    } catch { /* Keep the in-memory draft. */ }
  },[groupId]);

  useEffect(()=>{
    let live=true;
    let timer:ReturnType<typeof setTimeout>;
    const read=async()=>{
      try {
        const result=await window.relay.listQuestions(groupId,cursors.at(-1));
        if (!live) return;
        setPage(result);
        setError("");
        if (result.active || open)
          timer=setTimeout(read,result.active ? 400 : 3500);
      } catch (e) {
        if (live) {setError(errorText(e));if (open) timer=setTimeout(read,3500);}
      }
    };
    void read();
    return ()=>{live=false;clearTimeout(timer);};
  },[groupId,cursors,open,revision]);

  const refresh=()=>reload(x=>x+1);
  const close=useCallback(()=>{
    setOpen(false);
    setCursors([]);
    requestAnimationFrame(()=>entry.current?.focus({preventScroll:true}));
  },[]);
  const toggle=<div className="iq-entry">
    <button type="button" className="iq-open" ref={entry} aria-label="独立提问" aria-expanded={open}
      onClick={()=>open ? close() : setOpen(true)}>
      <MessageCirclePlus size={15}/>独立提问
      {page?.active ? <strong>{page.active} 项未结束</strong> :
        draft.pending ? <span>核对回执</span> : draft.text ? <span>草稿</span> :
        page?.items.length ? <span>{page.items[0].name} · {label(page.items[0])}</span> :
        <span>仅发送文字</span>}
      <ChevronRight size={14}/>
    </button>
  </div>;
  const disabled=page && !page.enabled && !page.items.length && !draft.pending;
  return {open,close,entry:disabled?null:toggle,panel:{
    close,groupId,page,error,refresh,draft,current,save,busy,setBusy,cursors,setCursors,
  }};
}

type Panel=ReturnType<typeof useQuestions>["panel"];
function Card({item:q,busy,control}:{
  item:Question;busy:boolean;control:(item:Question,release?:boolean)=>void;
}) {
  return <article className="iq-card" aria-label={"提问 "+q.sequence}>
    <div className="iq-row">
      <strong>给 @{q.name}</strong>
      <span className={"iq-state iq-"+q.state}>{q.state==="succeeded" && <CircleCheck size={13}/>}{label(q)}</span>
    </div>
    <p className="iq-user">{q.content}</p>
    {q.answer && <div className="iq-answer">
      <small>{q.name} · {q.model}{q.state==="unknown" && " · 非完整回复"}</small>
      {q.state==="succeeded" ? <MarkdownView content={q.answer}/> : <p>{q.answer}</p>}
    </div>}
    {q.reason && <p className="iq-hint">{q.reason}</p>}
    <div className="iq-row iq-controls">
      <details>
        <summary>收件与发送记录</summary>
        <div className="iq-timeline">
          <small>{new Date(q.receipt.receivedAt).toLocaleDateString()} · {q.model}</small>
          <div>{time(q.receipt.receivedAt)} · 本机已保存</div>
          <div>{q.allowParallel?"允许同连接双会话":"同连接依次发送"}</div>
          {q.sentAt && <div>{time(q.sentAt)} · 开始请求，仅发送上方原文</div>}
          {q.respondedAt && <div>{time(q.respondedAt)} · 收到服务响应头</div>}
          {q.firstOutputAt && <div>{time(q.firstOutputAt)} · 收到首段正文</div>}
          {q.finishedAt && <div>{time(q.finishedAt)} · {label(q)}</div>}
          <small>收件号 {q.receipt.id.slice(0,8)}{q.attempt && " · 派发号 "+q.attempt.slice(0,8)}</small>
        </div>
      </details>
      {(q.state==="queued" || q.state==="reserved") &&
        <button disabled={busy} onClick={()=>control(q)}>取消排队</button>}
      {q.state==="sending" && <button disabled={busy} onClick={()=>control(q)}>停止接收</button>}
      {q.state==="unknown" && !q.released &&
        <button disabled={busy} onClick={()=>control(q,true)}>已核对，解除等待</button>}
    </div>
  </article>;
}

export function QuestionPanel({panel:p,onManage}: {panel:Panel;onManage:()=>void}) {
  const {groupId,page,draft,save,current,setBusy,busy}=p;
  const [feedback,setFeedback]=useState("");
  const input=useRef<HTMLTextAreaElement>(null);
  const select=useRef<HTMLSelectElement>(null);
  const feed=useRef<HTMLDivElement>(null);
  const chosen=page?.recipients.find(m=>m.memberId===draft.memberId && m.stamp===draft.stamp);
  const bytes=new TextEncoder().encode(draft.text).length;
  const blocked=busy || !page?.enabled || !chosen || Boolean(chosen.unavailable) || !draft.text.trim() || bytes>16000;
  useEffect(()=>{
    if (draft.memberId) input.current?.focus();
    else select.current?.focus();
  },[]);
  const dismiss=p.close;
  function acknowledge(q:Question,pending:QuestionRequest) {
    if (current.current.pending?.commandId!==pending.commandId) return;
    const latest=current.current;
    const same=latest.text===pending.content && latest.memberId===pending.memberId && latest.stamp===pending.stamp && latest.allowParallel===pending.allowParallel;
    save({...latest,pending:undefined,retry:undefined,text:same?"":latest.text});
    setFeedback("已保存 · 收件号 "+q.receipt.id.slice(0,8));
    p.setCursors([]);
    p.refresh();
    feed.current?.scrollTo(0,0);
    requestAnimationFrame(()=>input.current?.focus());
  }
  async function check(pending:QuestionRequest,message="") {
    try {
      const {question}=await window.relay.questionReceipt(groupId,pending.commandId);
      if (question) acknowledge(question,pending);
      else {
        if (current.current.pending?.commandId===pending.commandId) save({...current.current,pending:undefined,retry:pending});
        setFeedback([message,"未查到收件记录，已保留草稿。"].filter(Boolean).join(" "));
      }
    } catch {
      setFeedback("暂时无法确认是否收到，已保留草稿。请先核对回执。");
    }
  }
  async function send() {
    if (busy) return;
    if (draft.pending) {
      setBusy(true);
      try {await check(draft.pending);} finally {setBusy(false);}
      return;
    }
    if (blocked) return;
    const retry=draft.retry;
    const reuse=retry?.groupId===groupId && retry.memberId===draft.memberId &&
      retry.content===draft.text && retry.stamp===draft.stamp && retry.allowParallel===draft.allowParallel;
    const pending={groupId,commandId:reuse ? retry.commandId : crypto.randomUUID(),
      memberId:draft.memberId,stamp:draft.stamp,content:draft.text,allowParallel:draft.allowParallel};
    save({...draft,pending});
    setBusy(true);
    setFeedback("");
    try {
      const {question}=await window.relay.submitQuestion(pending);
      acknowledge(question,pending);
    } catch (e) {
      await check(pending,errorText(e));
    } finally {setBusy(false);}
  }
  async function control(q:Question,release=false) {
    if (busy) return;
    if (release && !window.confirm("解除等待后，排队的问题可以继续。上一次请求可能已计费，不会重发。确认已核对？")) return;
    setBusy(true);
    try {
      const params={groupId,id:q.receipt.id,state:q.state,attempt:q.attempt};
      if (release) await window.relay.releaseQuestion(params);
      else await window.relay.cancelQuestion(params);
      setFeedback("");
    } catch (e) {setFeedback(errorText(e));}
    finally {setBusy(false);p.refresh();}
  }

  return <aside className="iq-panel" aria-label="独立提问面板" onKeyDown={event=>{
    if (event.key==="Escape" && !event.nativeEvent.isComposing && !event.defaultPrevented) {
      event.preventDefault();event.stopPropagation();dismiss();
    }
  }}>
    <header className="iq-row drag">
      <MessageCirclePlus size={18}/><h2>独立提问</h2>
      <button type="button" className="icon-btn-subtle no-drag" aria-label="关闭独立提问" onClick={dismiss}><X size={18}/></button>
    </header>
    <div className="iq-note"><ShieldCheck size={17}/>
      <span>只向所选成员发送本次文字，不附加项目、工具、群聊或原会话。正文中的 @ 不会增加收件人。</span>
    </div>
    <div className="iq-feed scroll" ref={feed}>
      {p.error && <p role="alert">{p.error} <button onClick={p.refresh}>重试</button></p>}
      {!page && !p.error && <p role="status">正在读取提问…</p>}
      {p.cursors.length>0 && <button className="iq-pages" onClick={()=>p.setCursors(p.cursors.slice(0,-1))}>
        <ArrowUp size={14}/>较新提问</button>}
      {page && !page.items.length && <div className="iq-empty">
        <MessageCirclePlus size={25}/><strong>另问一个问题</strong>
        <p>群任务执行时还可以在这里提问。相同会话依次处理，互不冲突的成员可以同时回复。</p>
      </div>}
      {page?.items.map(item=><Card key={item.receipt.id} item={item} busy={busy} control={control}/>)}
      {page?.next && <button className="iq-pages" onClick={()=>{
        if (page.next) {p.setCursors([...p.cursors,page.next]);feed.current?.scrollTo(0,0);}
      }}><ArrowDown size={14}/>较早提问</button>}
    </div>
    <div className="iq-composer">
      {page && !page.enabled ? <>
        <p>独立提问已关闭，历史回复仍可查阅。</p>
        {draft.pending && <button disabled={busy} onClick={()=>void send()}>查回执</button>}
      </> :
      <>
        <div className="iq-row">
          <select ref={select} aria-label="独立提问收件人" value={chosen?.memberId??""}
            onChange={e=>{
              const person=page?.recipients.find(m=>m.memberId===e.target.value);
              save({...draft,memberId:person?.memberId??"",stamp:person?.stamp??"",allowParallel:false});
              setFeedback("");
            }}>
            <option value="">选择一位成员</option>
            {page?.recipients.map(m=><option value={m.memberId} key={m.memberId}>
              @{m.name} · {m.connection}{m.unavailable ? " · 暂不可用" : " · "+m.model}
            </option>)}
          </select>
          <button className="iq-settings" onClick={onManage}>管理连接</button>
        </div>
        {chosen?.unavailable ? <p role="status">{chosen.unavailable}。可以更换成员。</p> :
          draft.memberId && page && !chosen ? <p role="status">成员或连接已变化，请重新选择。</p> :
          page && !page.recipients.some(m=>!m.unavailable) &&
            <p>请添加并测试一个 API 连接，再为群成员绑定该连接。</p>}
        {chosen && !chosen.unavailable && <label className="iq-concurrency">
          <input type="checkbox" checked={draft.allowParallel===true} disabled={busy || !!draft.pending}
            onChange={e=>save({...draft,allowParallel:e.target.checked})}/>
          已确认服务支持，允许此连接同时处理两个会话
        </label>}
        <textarea ref={input} value={draft.text} aria-label="独立提问内容" placeholder="输入要单独发送的文字…"
          onChange={e=>{save({...draft,text:e.target.value});setFeedback("");}}
          onKeyDown={event=>{
            if (event.key==="Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
              event.preventDefault();void send();
            }
          }}/>
        <div className="iq-row">
          <small>{bytes>16000?"内容超过 16,000 字节":"⌘ / Ctrl + Enter 发送"}</small>
          <button className="primary" disabled={draft.pending ? busy : blocked} onClick={()=>void send()}>
            <Send size={14}/>{busy?"处理中…":draft.pending?"查回执":"发送提问"}
          </button>
        </div>
      </>}
      {feedback && <p role="status">{feedback}</p>}
    </div>
  </aside>;
}
