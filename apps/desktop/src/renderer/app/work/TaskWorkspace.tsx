import {useCallback, useEffect, useRef, useState} from "react";
import {
  ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleDot, ClipboardList,
  Columns3, FileText, LayoutDashboard, List, Menu, PanelLeft, RefreshCw, Search, X,
} from "lucide-react";
import type {TaskCursor, TaskDetail, TaskFocus, TaskLane, TaskPage, TaskQuery, TaskSummary} from "../../../relayd/work/taskTypes";
import type {Group, GroupMessage} from "../model";
import {TaskDetails} from "./TaskDetails";
import { TaskCard, Status, time, modeName } from "./TaskCard";
import "./workspace.css";

export type WorkRoute = {view: "desk" | "tasks"; id?: string; groupId?: string};
const sections: TaskLane[] = ["check", "pending", "active", "closed"];
const names = {check:"需要核对", pending:"待我处理", active:"执行中", closed:"已结束"};
const icons = {check:CircleAlert,pending:ClipboardList,active:CircleDot,closed:CircleCheck};
function TaskRow({task,onOpen}:{task:TaskSummary;onOpen:(id:string)=>void}) {
  const Icon=icons[task.lane];
  return <button type="button" className="tw-row" data-task={task.id} onClick={()=>onOpen(task.id)}
    aria-label={`打开任务 T-${task.number} ${task.title}`}>
    <span className={"tw-tile tw-"+task.lane}><Icon size={19}/></span>
    <span className="tw-grow">
      <span className="tw-code">T-{task.number} · {task.groupName} · {modeName[task.mode]}</span>
      <strong>{task.title || "查看任务"}</strong>
      {task.lane==="check" ? <small>先到群内核对写入现场，不要重复执行</small> :
        task.member && <small>{task.member}{task.round>0 && " · 第 "+task.round+" 轮"}</small>}
    </span>
    <time>{time(task.updatedAt)}</time><Status task={task}/><ChevronRight size={16}/>
  </button>;
}

function TaskSection({lane,items,count,onOpen,onAll,board=false}:{
  lane:TaskLane;items:TaskSummary[];count:number;onOpen:(id:string)=>void;onAll:()=>void;board?:boolean;
}) {
  const Icon = icons[lane];
  return <section className={board?"tw-lane":"tw-section"}>
    <div className="tw-spread">
      <h3><Icon size={17}/>{names[lane]} <small>{count}</small></h3>
      {count>items.length && <button type="button" className="tw-link" onClick={onAll}>全部 <ArrowRight size={13}/></button>}
    </div>
    {items.length ? board || lane==="active" ?
      <div className="tw-cards">{items.map(t=><TaskCard key={t.id} task={t} onOpen={onOpen}/>)}</div> :
      <div className="tw-list">{items.map(t=><TaskRow key={t.id} task={t} onOpen={onOpen}/>)}</div> :
      <p className="tw-no-items">暂无任务</p>}
  </section>;
}

// One lightweight check per foreground window, regardless of how many
// cards are visible. Unchanged views do not need another page of results.
const listeners=new Set<()=>void>();
function useChanges() {
  useEffect(()=>{
    let live=true, revision="";
    let timer:ReturnType<typeof setTimeout>;
    async function check() {
      if (!document.hidden) {
        try {
          const next=await window.relay.workRevision();
          if (!live || !next.revision) return;
          if (next.revision!==revision) listeners.forEach(refresh=>refresh());
          revision=next.revision;
        } catch {
          // Re-read after reconnect even if the replacement DB has the same counter.
          revision="";
        }
      }
      if (live) timer=setTimeout(check,400);
    }
    void check();
    return ()=>{live=false;clearTimeout(timer);};
  },[]);
}

// Ignore late results and coalesce changes while a request is in flight.
function useRead<T>(get:()=>Promise<T>, watch:boolean, retain=false) {
  const [value, setValue]=useState<T>();
  const [error, setError]=useState("");
  const [revision,retry]=useState(0);
  useEffect(()=>{
    if (!retain) setValue(undefined);
    setError("");
    let live=true, loading=false, dirty=false;
    const load=async()=>{
      if (loading) {dirty=true;return;}
      loading=true;
      try {
        const result=await get();
        if(live) {setValue(result);setError("");}
      } catch (e) {
        if(live) {setValue(undefined);setError(String(e).replace(/^.*Error: /,""));}
      } finally {
        loading=false;
        if (live && dirty) {dirty=false;void load();}
      }
    };
    if (watch) listeners.add(load);
    void load();
    return ()=>{live=false;listeners.delete(load);};
  },[get,watch,retain,revision]);
  return {value,error,reload:()=>retry(i=>i+1)};
}

export function useWorkBadge() {
  useChanges();
  const read = useCallback(()=>window.relay.listTasks({limit:1}),[]);
  const {value}=useRead(read,true);
  return {enabled:value?.enabled!==false, count:value ? value.counts.pending+value.counts.check : 0};
}

export function useGroupTasks(groupId:string,messages:GroupMessage[],runId?:string) {
  const ids=JSON.stringify(messages.filter(m=>m.senderKind==="user" && !m.revisionAction).map(m=>m.id));
  const read=useCallback(async()=>{
    const sources:string[]=JSON.parse(ids);
    const tasks:TaskSummary[]=[];
    for (let i=0;i<sources.length || (i===0 && runId);i+=500) {
      const result=await window.relay.groupCards(groupId,sources.slice(i,i+500),i===0 ? runId : undefined);
      tasks.push(...result.tasks);
    }
    return tasks;
  },[groupId,ids,runId]);
  const {value}=useRead(read,true,true);
  return value?.filter(t=>t.groupId===groupId) ?? [];
}

export function TaskWorkspace({route,groups,change,close,onGroup,showNav,expand}:{
  route:WorkRoute; groups:Group[];change:(route:WorkRoute)=>void;close:()=>void;
  onGroup:(task:TaskFocus)=>void;showNav:()=>void;expand?:(()=>void);
}) {
  const [groupId,setGroupId]=useState(route.groupId ?? "");
  const [term,setTerm]=useState("");
  const [query,setQuery]=useState("");
  const [filter,setFilter]=useState<TaskLane>();
  const [board,setBoard]=useState(false);
  const [cursors,setCursors]=useState<TaskCursor[]>([]);
  const [tab,setTab]=useState<"overview"|"evidence"|"log">("overview");
  const scroll=useRef<HTMLDivElement>(null);
  const offset=useRef(0);
  const selected=useRef("");
  const heading=useRef<HTMLHeadingElement>(null);
  const desk=route.view==="desk";
  const grouped=desk || (board && !filter);
  useEffect(()=>{
    if (term.trim()===query) return;
    const token=setTimeout(()=>{setQuery(term.trim());setCursors([]);},180);
    return ()=>clearTimeout(token);
  },[term,query]);
  const fetchPage=useCallback(()=>{
    const params:TaskQuery=desk ? {grouped:true,limit:5} : {groupId:groupId||undefined,query:query||undefined,
      lane:filter,grouped,before:cursors.at(-1),limit:grouped?12:50};
    return window.relay.listTasks(params);
  },[desk,groupId,query,filter,grouped,cursors]);
  const page=useRead<TaskPage>(fetchPage,!route.id && !cursors.length,true);
  const fetchTask=useCallback(async()=>route.id ? (await window.relay.getTask(route.id)).task : undefined,[route.id]);
  const detail=useRead<TaskDetail | undefined>(fetchTask,Boolean(route.id));
  const task=detail.value?.id===route.id ? detail.value : undefined;
  const result=page.value;
  const error=route.id ? detail.error : page.error;
  function open(id:string) {
    selected.current=id;
    offset.current=scroll.current?.scrollTop ?? 0;
    setTab("overview");
    change({...route,id});
  }
  function back() {
    if(!route.id) {close();return;}
    change({...route,id:undefined});
    requestAnimationFrame(()=>{
      if (!scroll.current) return;
      scroll.current.scrollTop=offset.current;
      scroll.current.querySelector<HTMLElement>(`[data-task="${CSS.escape(selected.current)}"]`)?.focus({preventScroll:true});
    });
  }
  function select(lane?:TaskLane) {
    setCursors([]);setFilter(lane);
    scroll.current?.scrollTo(0,0);
  }
  function all(lane?:TaskLane) {
    change({view:"tasks"});setBoard(false);select(lane);
    if(desk){setTerm("");setQuery("");setGroupId("");}
  }
  useEffect(()=>{
    setTab("overview");
    heading.current?.focus({preventScroll:true});
    if(route.id)scroll.current?.scrollTo(0,0);
  },[route.id,desk]);
  const total=result ? Object.values(result.counts).reduce((a,b)=>a+b,0) : 0;
  const pending=result ? result.counts.check+result.counts.pending : 0;
  return <section className="tw-workspace" aria-label="任务工作区" onKeyDown={event=>{
    if (event.key==="Escape" && !event.nativeEvent.isComposing && !event.defaultPrevented) {
      event.stopPropagation();
      if (event.target instanceof HTMLInputElement && term) setTerm("");
      else back();
    }
  }}>
    <header className="tw-header drag">
      <button type="button" aria-label="打开菜单" className="icon-btn-subtle compact no-drag" onClick={showNav}><Menu size={17}/></button>
      {expand && <button type="button" className="icon-btn-subtle desktop-only no-drag" aria-label="显示侧边栏" onClick={expand}><PanelLeft size={17}/></button>}
      <button type="button" className="tw-header-return no-drag" onClick={back} aria-label={route.id?"返回任务列表":"返回会话"}>
        {route.id ? <ArrowLeft size={17}/> : desk ? <LayoutDashboard size={17}/> : <ClipboardList size={17}/>}
      </button>
      <h2 ref={heading} tabIndex={-1}>{route.id ? (task ? task.groupName+" / T-"+task.number : "任务详情") : desk?"工作台":"任务中心"}</h2>
      <div className="tw-grow"/>
      <button type="button" className="icon-btn-subtle no-drag" aria-label="刷新任务" onClick={route.id?detail.reload:page.reload}><RefreshCw size={16}/></button>
      <button type="button" className="icon-btn-subtle no-drag" aria-label="关闭工作台" onClick={close}><X size={18}/></button>
    </header>
    <div ref={scroll} className="tw-scroll scroll">
      <div className={"tw-page"+(desk && !route.id?" tw-home":"")}>
        {error ? <p className="tw-message" role="alert">{error} <button onClick={route.id?detail.reload:page.reload}>重试</button></p> :
        route.id ? task ? <TaskDetails task={task} tab={tab} setTab={setTab} onGroup={onGroup}/> : <p role="status">读取任务…</p> :
        <>
          <div className="tw-spread tw-page-title">
            <div><h1>{desk ? !result ? "我的工作台" : pending ? "有 "+pending+" 件事等你处理" : "没有待处理事项" : "全部任务"}</h1>
              <p>{desk?"先核对写入结果，再处理暂停、失败与待验收的任务。":"团队协作、修复与复审、仅审查的记录。普通对话保留在会话中。"}</p></div>
            {desk ? <button className="tw-action" onClick={()=>all()}>任务中心 <ArrowRight size={15}/></button> :
              <div className="tw-toggle">{[false,true].map(value=><button key={String(value)} aria-pressed={board===value}
                onClick={()=>{setBoard(value);select();}}>{value?<Columns3 size={15}/>:<List size={15}/>}{value?"看板":"列表"}</button>)}</div>}
          </div>
          {!desk && <>
            <div className="tw-filters">
              <label><Search size={16}/><input aria-label="搜索任务" type="search" value={term} maxLength={120}
                placeholder="搜索任务号、标题、群或成员" onChange={e=>setTerm(e.target.value)}/></label>
              <select aria-label="按群筛选" value={groupId} onChange={e=>{setGroupId(e.target.value);setCursors([]);}}>
                <option value="">全部群聊</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </div>
            <div className="tw-lanes">{([undefined,...sections] as const).map(lane=>
              <button key={lane??"all"} aria-pressed={filter===lane}
                onClick={()=>select(lane)}>{lane?names[lane]:"全部"} <small>{lane ? result?.counts[lane] : result?total:""}</small></button>)}</div>
          </>}
          {!result?<p role="status">读取任务…</p>:!result.enabled?<p className="tw-message">任务工作台已关闭。仍可在原群处理任务。</p>:
            !result.tasks.length ? <div className="tw-empty"><FileText size={26}/><h3>{term||groupId||filter?"没有匹配的任务":"还没有任务"}</h3>
              {term||groupId||filter ? <button onClick={()=>{setTerm("");setQuery("");setGroupId("");select();}}>清除筛选</button> :
                <p>在群聊中发起团队协作、修复与复审或仅审查，进度会显示在这里。</p>}</div> :
            grouped ? <div className={desk?"":"tw-board"}>{sections.map(lane=>desk && !result.counts[lane]?null:
              <TaskSection key={lane} lane={lane} items={result.tasks.filter(t=>t.lane===lane)}
                count={result.counts[lane]} onOpen={open} onAll={()=>all(lane)} board={!desk}/>)}</div> :
              <div className={board?"tw-cards":"tw-list"}>{result.tasks.map(t=>board ?
                <TaskCard key={t.id} task={t} onOpen={open}/> : <TaskRow key={t.id} task={t} onOpen={open}/>)}</div>}
          {!grouped && (cursors.length>0 || result?.next) && <div className="tw-pager">
            <button disabled={!cursors.length} onClick={()=>{setCursors(c=>c.slice(0,-1));scroll.current?.scrollTo(0,0);}}><ChevronLeft size={15}/>上一页</button>
            <span>第 {cursors.length+1} 页</span>
            <button disabled={!result?.next} onClick={()=>{if(result?.next)setCursors([...cursors,result.next]);scroll.current?.scrollTo(0,0);}}>下一页<ChevronRight size={15}/></button>
          </div>}
        </>}
      </div>
    </div>
  </section>;
}
