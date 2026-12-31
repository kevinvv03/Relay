import { useState } from "react";
import { CircleCheck, Info, PlugZap } from "lucide-react";
import { reviewPlan, supportsRepair, supportsReview } from "../../../relayd/mentions";
import type { AgentConnection, GroupMemberDraft, RoleSpec } from "../model";

type Mode = "repair_review" | "review_once" | "chat";
type Setup = {
  agents:AgentConnection[]; members:GroupMemberDraft[]; roles?:RoleSpec[]; workspacePath:string;
};
const modes = {repair_review:"修复复审",review_once:"只读评估",chat:"多人讨论"};
const status = {available:"可用",unverified:"未验证",detected:"已检测",unavailable:"不可用",needs_login:"待登录",error:"检查失败"};

export function readiness({members,agents,roles,workspacePath}:Setup,mode:Mode) {
  const people=members.map(m=>({
    ...m, agent:agents.find(a=>a.id===m.agentId), structuredVerdict:roles?.find(r=>r.id===m.role)?.structuredVerdict,
  }));
  const ready=(p:typeof people[number])=>p.agent?.status==="available";
  if (mode==="chat") return people.some(ready)
    ? "可先 @ 一位可用成员。多人讨论请逐位确认连接，项目目录可稍后添加。"
    : "先检查至少一位成员的连接。可保存群聊，稍后再讨论。";
  const plan=reviewPlan(mode,people,[],"");
  if (plan.error) return plan.error+"。可先保存为讨论群。";
  const review=plan.targets.at(-1)!;
  if (!supportsReview(review.agent?.kind ?? ""))
    return "@"+review.displayName+" 不能独立复审。请绑定支持全新只读会话的 Codex、Claude Code 或 API。";
  const writer=mode==="repair_review" ? plan.targets[0] : undefined;
  if (writer && !supportsRepair(writer.agent?.kind ?? ""))
    return "@"+writer.displayName+" 缺少开发写入与独立核验能力。请换用 Codex、Claude Code 或 Antigravity 应用。";
  const instructions=[writer ? "@"+writer.displayName+" 开发，" : "","@"+review.displayName+" 使用全新只读会话审查，原会话不参与复审。"];
  if (!plan.targets.every(ready)) instructions.push("请先检查所选连接。");
  if (!workspacePath.trim()) instructions.push("执行时还需选择项目目录。");
  return instructions.join("");
}

function probeNote(agent:AgentConnection) {
  if (agent.kind==="openai_compat")
    return "读取模型列表。若服务不提供列表，可能发送一次「Reply with OK only.」，可能计费。";
  if (agent.kind==="claude_cli" || agent.kind==="claude_desktop")
    return "若本地检测通过，最多发送一次随机数字回显请求，可能计费。";
  return "检查本机程序、连接或登录状态。实际回复需在会话中验证。";
}

export function SetupReview({busy,onVerify,...setup}:Setup & {
  busy:boolean;onVerify?:(id:string)=>Promise<void>;
}) {
  const [mode,setMode]=useState<Mode>("repair_review");
  const bound=setup.agents.filter(agent=>setup.members.some(m=>m.agentId===agent.id));
  return <section className="tw-setup" aria-label="建群前检查">
    <div className="tw-spread"><strong>检查分工</strong>
      <div className="tw-modes">{(Object.keys(modes) as Mode[]).map(m=>
        <button key={m} type="button" aria-pressed={mode===m} onClick={()=>setMode(m)}>{modes[m]}</button>)}</div>
    </div>
    <p>{readiness(setup,mode)}</p>
    {bound.map(agent=><details key={agent.id}>
      <summary><span>{agent.name} · {status[agent.status] ?? "待检查"}</span>
        {agent.checkedAt && <time> · {new Date(agent.checkedAt).toLocaleString()}</time>}</summary>
      <p>{probeNote(agent)} 不发送群聊、项目内容或角色提示。</p>
      {onVerify && <button type="button" disabled={busy} onClick={()=>void onVerify(agent.id)}>
        <PlugZap size={14}/>检查此连接</button>}
      {agent.checkedAt && <p role="status">上次连接检查 · {status[agent.status]} · {agent.detail}</p>}
    </details>)}
    <small><Info size={14}/>这里只预览分工。建群只保存配置，不启动任务或授权文件。发起时再确认模式和范围。</small>
  </section>;
}

export function SetupExample() {
  return <details className="tw-sample">
    <summary>查看协作示例</summary>
    <section className="tw-setup">
      <strong>模拟示例 · 不连接模型，不保存记录</strong>
      <p>研发群 · 修复与复审</p>
      <p>你 · @开发者 修复空列表的提示并补充测试。</p>
      <p>开发者 · 已提交改动，附两项测试结果。</p>
      <p>评审者 · 在新的只读会话中复核，确认空列表和正常列表均通过。</p>
      <small><CircleCheck size={14}/>待你验收 · 可在任务中心核对要求和证据</small>
    </section>
  </details>;
}
