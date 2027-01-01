import { useState } from "react";
import { MarkdownView } from "../MarkdownView";
import { ArrowUpRight, ClipboardCheck, FileText, History, ListChecks, MessagesSquare } from "lucide-react";
import type { TaskDetail, TaskFocus } from "../../../relayd/work/taskTypes";
import { Status, modeName, taskReview, time } from "./TaskCard";

const tabs = [
  ["overview","概览",ListChecks], ["evidence","交付与证据",ClipboardCheck], ["log","执行记录",History],
] as const;
type Tab = typeof tabs[number][0];
const labels:Record<string,string> = {
  pending:"等待", running:"执行中", failed:"失败", cancelled:"已停止", succeeded:"成功",
  needs_info:"待补充", changes_required:"需返修", not_run:"尚未测试", error:"环境故障",
  investigation:"调查完成", no_change_needed:"无需修改", repair_incomplete:"修复未完成",
  skipped:"已跳过", passed:"通过", waived:"免测", approved:"通过", rejected:"退回", blocked:"阻塞",
};

function Verification({task}:{task:TaskDetail}) {
  const [result,setResult]=useState("");
  const [busy,setBusy]=useState(false);
  async function verify() {
    setBusy(true);
    try {
      const response=await window.relay.getTask(task.id,true);
      if (response.task.version!==task.version || !response.task.verified) {
        setResult("交付版本已变化，请刷新后重新核对。");
      } else setResult(new Date().toLocaleTimeString()+" 核对通过，当前交付与所选版本一致。");
    } catch (e) {
      setResult("无法核对，请检查文件是否缺失、内容或群配置是否已变更。"+String(e).replace(/^.*Error: /,""));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <button className="tw-secondary" disabled={busy} onClick={()=>void verify()}><ClipboardCheck size={15}/>
      {busy?"核对中…":"核对本地交付"}</button>
    <p role="status">{result || "只检查本地版本和交付记录，验收状态保持不变。"}</p>
  </>;
}

function Evidence({task}:{task:TaskDetail}) {
  if (task.teamKind==="discussion") return <section className="tw-panel">
    <h3>成员发言</h3>
    <p>本次只读讨论无需验收。请在执行记录中查看各成员的发言。</p>
  </section>;
  if (task.teamKind==="consultation") return <section className="tw-panel">
    <h3>会商依据</h3>
    {task.meeting ? <>
      <small>由 {task.meeting.member} 汇总 · 仅供判断，未授权执行</small>
      <MarkdownView content={task.meeting.content}/>
    </> : <p>尚无可核对的完整汇总。请在执行记录中查看发言和未完成原因。</p>}
  </section>;
  return <>
    <section className="tw-panel">
      <h3>交付版本</h3>
      {task.version ? <code>{task.version}</code> : <p>尚无版本记录</p>}
      {task.partial && <p>仅审查了选中的片段，其余内容未覆盖。</p>}
      {task.report && <p>报告复核 · {labels[task.report] ?? task.report}</p>}
      {task.files.map((file,i)=><p className="tw-file" key={i}><FileText size={14}/>{file.label}
        {file.sizeBytes!=null && <small>{file.sizeBytes} B</small>}</p>)}
      {task.version && (task.state==="accepted" || task.state==="awaiting_accept") &&
        <Verification key={task.id+task.version+task.state} task={task}/>}
    </section>
    <section className="tw-panel">
      <h3>审查与测试</h3>
      {task.verdict && <p>审查结论 · {labels[task.verdict] ?? task.verdict}</p>}
      {task.test ? <p>测试 · {labels[task.test.status] ?? task.test.status}{"\n"}{task.test.detail}</p> :
        <p>没有测试记录</p>}
      {task.findings.map(f=><div className="tw-finding" key={f.id}>
        <strong>{f.closed?"已核销":"待处理"} · {f.id}</strong><p>{f.text}</p>
        {f.closed && <><small>复审人 {f.closed.reviewer} · 版本 {f.closed.version}</small><p>{f.closed.evidence}</p></>}
      </div>)}
      {task.blocking.filter(s=>!task.findings.some(f=>f.text===s)).map((s,i)=><p key={i}>{s}</p>)}
    </section>
    {task.diff && <details className="tw-panel">
      <summary>查看代码差异{task.truncated?"（仅展示前 128 Ki 个字符）":""}</summary>
      <pre>{task.diff}</pre>
    </details>}
  </>;
}

function Execution({task}:{task:TaskDetail}) {
  return <section className="tw-panel">
    <h3>执行记录 · {task.steps.length}</h3>
    {!task.steps.length && <p>暂无执行步骤</p>}
    {task.steps.map((step,i)=><details key={step.id} className="tw-step">
      <summary>{i+1}. {step.title} · {step.member} · {labels[step.status] ?? step.status}</summary>
      <small>{time(step.updatedAt)} · 输入与输出各展示前 2,000 个字符</small>
      {step.input && <p>输入{"\n"}{step.input}</p>}
      {step.output && <p>输出{"\n"}{step.output}</p>}
      {step.error && <p className="tw-error">{step.error}</p>}
    </details>)}
  </section>;
}

export function TaskDetails({task,tab,setTab,onGroup}:{
  task:TaskDetail;tab:Tab;setTab:(tab:Tab)=>void;onGroup:(task:TaskFocus)=>void;
}) {
  const ready=!task.checkpointMissing && taskReview(task).canAccept;
  return <article className="tw-detail">
    <div className="tw-spread">
      <span className="tw-code">T-{task.number} · {modeName(task)} · {time(task.updatedAt)} 更新</span>
      <Status task={task}/>
    </div>
    <h1>{task.title || "未命名任务"}</h1>
    <div className="tw-spread">
      <p>{task.groupName}{task.member && " · "+task.member}{task.round>0 && " · 第 "+task.round+" 轮"}
        {task.takeover && " · 已接管"}{task.calls && ` · 已调用 ${task.calls.used}/${task.calls.limit} 次`}</p>
      <button className="tw-action" onClick={()=>onGroup({...task,sourceId:undefined})}>
        {ready?"回群验收":task.lane==="closed"?"打开群聊":"回群处理"} <ArrowUpRight size={15}/>
      </button>
    </div>
    {task.lane==="check" && <p role="alert" className="tw-message">上次写入结果不明。请在原群核对本地文件，避免重复执行。</p>}
    {task.state==="awaiting_accept" && task.verdict==="needs_info" &&
      <p className="tw-message">审查还需要补充信息。请回群查看原回复，补充依据后再审。</p>}
    {task.checkpointMissing && <p className="tw-message">缺少执行快照，仅能展示已有记录。</p>}
    <div className="tw-lanes">{tabs.map(([key,label,Icon])=>
      <button key={key} aria-pressed={tab===key} onClick={()=>setTab(key)}><Icon size={15}/>{label}</button>)}</div>
    {tab==="log" ? <Execution task={task}/> : tab==="evidence" ? <Evidence task={task}/> :
      <>
        <section className="tw-panel">
          <h3>原始要求</h3>
          <p>{task.requirement}</p>
          {task.source ? <button className="tw-link" onClick={()=>onGroup(task)}>
            <MessagesSquare size={15}/>定位原消息 <ArrowUpRight size={14}/></button> :
            <small>没有可靠的原消息关联，已保留任务要求。</small>}
        </section>
        {task.revisions.length>0 && <section className="tw-panel">
          <h3>补充与退回</h3>
          {task.revisions.map((r,i)=><p key={i}>第 {r.round} 轮 · {r.text}</p>)}
        </section>}
        {task.dependencies.length>0 && <section className="tw-panel">
          <h3>团队分工</h3>
          {task.dependencies.map((d,i)=><div className="tw-finding" key={i}>
            <strong>{i+1}. {d.member}</strong>
            {d.dependsOn.length>0 && <small> · 依赖任务 {d.dependsOn.join("、")}</small>}
            <p>{d.task}</p>
          </div>)}
        </section>}
        <p>创建于 {new Date(task.createdAt).toLocaleString()} · 操作以群内最新状态为准</p>
      </>}
  </article>;
}
