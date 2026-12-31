import { useEffect, useRef, useState } from "react";
import type { HistoryHit } from "./model";

// History navigation has its own cursor. Opening a match must not replace
// live message paging, the current run, its draft, or pending approval.
export function HistorySearch({groupId,query,origin,onClose}:{
  groupId:string;query:string;origin?:string;onClose?:()=>void;
}) {
  const [rows,setRows]=useState<HistoryHit[]>([]);
  const [more,setMore]=useState(false);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState("");
  const [attempt,setAttempt]=useState(0);
  const [before,setBefore]=useState<number>();
  const [context,setContext]=useState<HistoryHit[]>();
  const [anchor,setAnchor]=useState(origin);
  const hit=useRef<HTMLDivElement>(null);
  const list=useRef<HTMLDivElement>(null);
  const offset=useRef(0);
  const loaded=useRef(new Set<number|undefined>());
  useEffect(()=>{
    if (!anchor && loaded.current.has(before)) {
      setContext(undefined);
      setError("");
      setBusy(false);
      return;
    }
    let current=true;
    setBusy(true);
    setError("");
    const handle=setTimeout(()=>{
      window.relay.searchGroup(groupId,{query,before,anchor}).then(page=>{
        if (!current) return;
        if (anchor) setContext(page.messages);
        else {
          loaded.current.add(before);
          setRows(old=>before ? [...old,...page.messages] : page.messages);
          setMore(page.hasMore);
        }
      }).catch(err=>{ if (current) setError(String(err).replace(/^.*Error: /,"")); })
        .finally(()=>{ if (current) setBusy(false); });
    },anchor || before ? 0 : 200);
    return ()=>{current=false;clearTimeout(handle);};
  },[groupId,query,before,anchor,attempt]);
  useEffect(()=>{
    if (context) hit.current?.scrollIntoView({block:"center"});
    else if (list.current) list.current.scrollTop=offset.current;
  },[context]);
  const heading=(m:HistoryHit)=><small>{m.memberName || (m.senderKind==="user"?"你":"Relay")} · {new Date(m.createdAt).toLocaleString()}</small>;
  return <div className="history-search scroll" ref={list} aria-label="群内搜索结果">
    {origin && <button type="button" className="run-btn" onClick={onClose}>返回实时会话</button>}
    {!origin && anchor && <button type="button" className="run-btn" onClick={()=>{setContext(undefined);setAnchor(undefined);}}>返回结果</button>}
    {error && <p role="alert">{error} <button onClick={()=>setAttempt(a=>a+1)}>重试</button></p>}
    {!anchor && !busy && !error && <p role="status">{rows.length ? rows.length+(more?"+":"")+" 条" : "没有找到匹配的消息"}</p>}
    {!anchor && rows.map(m=><button className="history-row" key={m.id}
      type="button" onClick={()=>{offset.current=list.current?.scrollTop ?? 0;setAnchor(m.id);}}>
      {heading(m)}<span>{m.content}</span>
    </button>)}
    {context?.map(m=><div className="history-row" key={m.id} ref={m.id===anchor?hit:null}
      aria-current={m.id===anchor?"true":undefined}>{heading(m)}<span>{m.content}</span></div>)}
    {busy && <p role="status">正在搜索…</p>}
    {!anchor && !busy && !error && more && <button type="button" className="run-btn"
      onClick={()=>setBefore(rows.at(-1)?.cursor)}>更多结果</button>}
  </div>;
}
