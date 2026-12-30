import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { abortAllActiveRuns, chatDispatch, ensureChatTables, recoverStaleRuns } from "./chat.js";
import { closeDatabase, openDatabase, type Data } from "./db.js";
import { createGroup } from "./groups.js";
import * as codex from "./nativeCodex.js";
import * as ag from "./nativeAntigravity.js";
import * as deepseek from "./nativeDeepseek.js";

const dirs: string[] = [];
afterEach(() => {
  abortAllActiveRuns();
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    closeDatabase(dir);
    rmSync(dir,{recursive:true,force:true});
  }
});

const job = {memberId:"Writer",task:"撰写通知"};
const plan = {summary:"先撰写通知",delegations:[job]};
const approval = {decision:"approve",summary:"通知内容已包含活动时间和地址",revisions:[],
  checks:[{task:1,version:1,status:"pass",evidence:"活动日程和地点齐全"}]};
function fixture(options: {hold?:string; write?:boolean; parallel?:boolean; limit?:number; antigravity?:boolean; harness?:boolean} = {}) {
  const dir = mkdtempSync(join(tmpdir(),"relay-team-recovery-"));
  dirs.push(dir);
  const workspace = join(dir,"project");
  mkdirSync(workspace);
  const db = openDatabase(dir);
  ensureChatTables(db);
  db.prepare("INSERT INTO agent_connections (id,name,kind,endpoint,model,status,detail,checked_at,created_at) VALUES ('c','API','codex_desktop','fixture','','available','','','')").run();
  if (options.antigravity) db.prepare("INSERT INTO agent_connections (id,name,kind,endpoint,model,status,detail,checked_at,created_at) VALUES ('ag','AG','antigravity_desktop','fixture','','available','','','')").run();
  if (options.harness) db.prepare("INSERT INTO agent_connections (id,name,kind,endpoint,model,status,detail,checked_at,created_at) VALUES ('ds','Harness','deepseek_desktop','fixture','','available','','','')").run();
  const group = createGroup(dir,{name:"Test",workspacePath:options.write ? workspace : "",
    members:["Lead","Writer","Editor"].map(displayName=>({displayName,
      agentId:displayName==="Editor" ? options.antigravity ? "ag" : options.harness ? "ds" : "c" : "c",
      role:displayName==="Writer" ? "developer":"general",
      ...(options.limit && displayName==="Writer" ? {promptMode:"inherit_append",promptText:"个人内部细节。交付限 "+options.limit+" 字。"} : {})}))});
  const call = (method:string,params:Data={}) => chatDispatch(dir,"chat."+method,{groupId:group.id,...params});
  const send = (params:Data={}) => call("send",{mode:"team",content:"/分工 @Lead 整理活动通知",...params}).run as Data;
  const state = () => call("state").activeRun as Data;
  const messages = () => call("state").messages as Data[];
  const point = () => JSON.parse(String(db.prepare("SELECT payload FROM run_checkpoints").get()?.payload));
  let release!: () => void;
  const hold = new Promise<void>(resolve=>{release=resolve;});
  const file = join(workspace,"notice.md");
  vi.spyOn(codex,"resolveCodexSocket").mockReturnValue("fixture");
  const host = vi.spyOn(codex,"runCodexDesktopTurn").mockImplementation(async opts=>{
    const {prompt} = opts;
    if (!opts.readOnly) writeFileSync(file,"活动通知");
    if (options.hold && prompt.includes(options.hold)) await hold;
    const response = prompt.includes("【团队规划】") ?
      (options.parallel ? {...plan,delegations:[job,{...job,memberId:"Editor",task:"核对日期"}]} :
        options.write ? {...plan,delegations:[{...job,files:["notice.md"]}]} : plan) :
      prompt.includes("【任务认领】") ? {claimed:true,reason:"可独立完成通知"} :
      prompt.includes("【执行任务】") ? {result:"周一上午在社区中心举办"} :
      options.parallel ? {...approval,checks:[...approval.checks,{task:2,version:1,status:"pass",evidence:"周一上午与日程一致"}]} : approval;
    return {ok:true,reply:JSON.stringify(response),error:"",threadId:""};
  });
  const interrupt = async () => {
    expect(abortAllActiveRuns()).toBe(1);
    release();
    await new Promise(resolve=>setImmediate(resolve));
    closeDatabase(dir);
  };
  return {db,dir,send,state,call,messages,point,host,release,interrupt,file};
}

it("persists a generated plan constraint across a budget pause without replaying the bad draft",async()=>{
  const f=fixture();
  f.host.mockResolvedValueOnce({ok:true,reply:JSON.stringify({
    ...plan,delegations:[{...job,task:"do not repeat "+"X".repeat(801)}],
  }),error:"",threadId:""});
  const {id:runId}=f.send({teamCallLimit:1});
  await expect.poll(()=>f.state().state).toBe("paused");
  expect(f.point().team.plan).toBeUndefined();
  expect(JSON.stringify(f.point())).not.toContain("do not repeat");
  expect(f.host).toHaveBeenCalledTimes(1);
  closeDatabase(f.dir);
  recoverStaleRuns(f.dir);
  f.call("resume",{runId,teamCallLimit:5});
  await expect.poll(()=>f.state().state).toBe("awaiting_accept");
  expect(f.host).toHaveBeenCalledTimes(5);
  expect(f.host.mock.calls[1][0].prompt).toContain("任务 1 的说明超过 800 字");
  expect(f.host.mock.calls[1][0].prompt).not.toContain("do not repeat");
  expect(f.host.mock.calls[1][0].outputSchema).toEqual(f.host.mock.calls[0][0].outputSchema);
  expect(f.host.mock.calls[1][0].outputSchema).toMatchObject({properties:{summary:{maxLength:400}}});
  expect(f.host.mock.calls[2][0].prompt).toContain("reason 不超过 400 字");
});

it.each(["task","summary","repeat","empty","scope"] as const)("limits pre-claim plan correction (%s)",async scenario=>{
  const f=fixture({write:true});
  const badText="invalid-draft-"+"x".repeat(801);
  const badPlan=scenario==="summary"
    ? {summary:badText,delegations:[job]}
    : {summary:"分工",delegations:[{...job,task:badText,files:[scenario==="scope"?"../outside.md":"notice.md"]}]};
  const invalid={ok:true,reply:JSON.stringify(badPlan),error:"",threadId:""};
  f.host.mockResolvedValueOnce(invalid);
  if(scenario==="repeat") f.host.mockResolvedValueOnce(invalid);
  if(scenario==="empty") f.host.mockResolvedValueOnce({...invalid,reply:'{"summary":"无法规划","delegations":[]}'});
  f.send({content:"/分工 @Lead 在 notice.md 写出活动日期，保留报名截止时间"});
  await expect.poll(()=>f.state().state).not.toBe("running");
  if(scenario==="scope"){
    expect(f.state().state).toBe("failed");
    expect(f.messages().at(-1)?.content).toContain("相对路径");
    expect(f.host).toHaveBeenCalledTimes(1);
    return;
  }
  const retry=f.host.mock.calls[1]?.[0];
  expect(retry).toMatchObject({readOnly:true,ephemeral:true});
  expect(retry.prompt).toContain("保留报名截止时间");
  expect(retry.prompt).toContain(scenario==="summary" ? "计划摘要超过 400 字" : "任务 1 的说明超过 800 字");
  expect(retry.prompt).not.toContain("invalid-draft");
  expect(JSON.stringify(f.messages())).not.toContain("invalid-draft");
  if(scenario==="repeat" || scenario==="empty"){
    expect(f.state().state).toBe("failed");
    expect(f.host).toHaveBeenCalledTimes(2);
    return;
  }
  expect(f.state()).toMatchObject({state:"awaiting_accept",teamCalls:{used:5}});
  expect(f.host.mock.calls.filter(([o])=>o.prompt.includes("【任务认领】"))).toHaveLength(1);
  expect(f.host.mock.calls.filter(([o])=>!o.readOnly)).toHaveLength(1);
  expect(f.host.mock.calls[3][0].prompt).toContain("保留报名截止时间");
  expect(f.host.mock.calls[4][0].prompt).toContain("600 字");
  expect(f.point().team.planCorrection).toBeUndefined();
});

it.each(["resume","change","block","counterexample"] as const)("records a review conflict without repeating a writer (%s)",async scenario=>{
  const f=fixture({write:true});
  let reviews=0;
  const evidence=scenario==="block" ? "缺少关键材料，无法验收，必须补充。" :
    scenario==="counterexample" ? "复算反例成立，截断后的表单只剩标题，缺少必填字段。" : "校验器拒绝缺少字段的提交。";
  const confirmed="表单核对了必填项，空输入无法提交。";
  const annotation="Bearer example-placeholder";
  f.host.mockImplementation(async ({prompt,readOnly})=>{
    if(!readOnly) writeFileSync(f.file,"按要求验证表单");
    const response=prompt.includes("【团队规划】") ? {...plan,delegations:[{...job,files:["notice.md"]}]} :
      prompt.includes("【任务认领】") ? {claimed:true,reason:"可写通知"} :
      prompt.includes("【执行任务】") ? {result:"已完成验证"} :
      {...approval,checks:[{...approval.checks[0],evidence:++reviews===1 ? evidence+" "+annotation : confirmed}]};
    return {ok:true,reply:JSON.stringify(response),error:"",threadId:""};
  });
  const {id:runId}=f.send({content:"/分工 @Lead 创建 notice.md",teamCallLimit:4});
  await expect.poll(()=>f.state().state).not.toBe("running");
  const note=f.messages().find(m=>m.memberName==="Lead"&&String(m.content).includes(evidence));
  expect(note?.content).toContain("任务 1 · v1");
  expect(note?.content).toContain("[REDACTED]");
  expect(JSON.stringify(f.messages())).not.toContain(annotation);
  expect(JSON.stringify(f.point())).not.toContain(annotation);
  expect(()=>f.call("accept",{runId})).toThrow();
  if(scenario==="block"){
    expect(f.state().state).toBe("failed");
    expect(f.host).toHaveBeenCalledTimes(4);
    return;
  }
  expect(f.state()).toMatchObject({state:"paused",teamCalls:{used:4,exhausted:true}});
  closeDatabase(f.dir);
  recoverStaleRuns(f.dir);
  if(scenario==="change"){
    writeFileSync(f.file,"外部变动");
    expect(()=>f.call("resume",{runId,teamCallLimit:5})).toThrow("变化");
    expect(f.host).toHaveBeenCalledTimes(4);
    return;
  }
  f.call("resume",{runId,teamCallLimit:5});
  await expect.poll(()=>f.state().state).toBe("awaiting_accept");
  expect(f.host).toHaveBeenCalledTimes(5);
  expect(f.host.mock.calls[4][0]).toMatchObject({readOnly:true,ephemeral:true});
  expect(f.host.mock.calls[4][0].prompt).toContain(evidence);
  expect(f.host.mock.calls[4][0].prompt).not.toContain(annotation);
  expect(f.host.mock.calls.filter(([o])=>!o.readOnly)).toHaveLength(1);
  expect(f.messages().at(-1)?.content).toContain(confirmed);
  f.call("accept",{runId});
  expect(f.state().state).toBe("accepted");
});

it.each(["resolve","repeat","block","change"] as const)("isolates summary disagreements (%s)",async scenario=>{
  const f=fixture({write:true});
  const issue=scenario==="block" ? "验收未通过。" : "未发现需要返修的问题。";
  const annotation="Bearer example-placeholder";
  const narrative=(scenario==="block" ? "未发现需返修的问题。" : "")+"标题".repeat(500)+" "+annotation+" "+issue+"结尾".repeat(500);
  let reviews=0;
  f.host.mockImplementation(async ({prompt,readOnly})=>{
    if(!readOnly) writeFileSync(f.file,"确认表单数据");
    const response=prompt.includes("【团队规划】") ? {...plan,delegations:[{...job,files:["notice.md"]}]} :
      prompt.includes("【任务认领】") ? {claimed:true,reason:"负责表单"} :
      prompt.includes("【执行任务】") ? {result:"已核对表单"} :
      {...approval,summary:++reviews===1 || scenario==="repeat" ? narrative : "表单内容已核对"};
    return {ok:true,reply:JSON.stringify(response),error:"",threadId:""};
  });
  const {id:runId}=f.send({content:"/分工 @Lead 创建 notice.md",teamCallLimit:4});
  await expect.poll(()=>f.state().state).not.toBe("running");
  const note=f.messages().find(m=>m.memberName==="Lead"&&String(m.content).includes(issue));
  expect(note?.content).toContain("交付摘要");
  expect(note?.content).toContain("[REDACTED]");
  expect(String(note?.content).length).toBeLessThan(500);
  for(const raw of [f.messages(),f.point()]){
    expect(JSON.stringify(raw)).not.toContain(annotation);
    expect(JSON.stringify(raw)).not.toContain("标题".repeat(200));
  }
  expect(()=>f.call("accept",{runId})).toThrow();
  if(scenario==="block"){
    expect(f.state().state).toBe("failed");
    expect(f.host).toHaveBeenCalledTimes(4);
    return;
  }
  expect(f.state()).toMatchObject({state:"paused",teamCalls:{used:4,exhausted:true}});
  closeDatabase(f.dir);
  recoverStaleRuns(f.dir);
  if(scenario==="change"){
    writeFileSync(f.file,"外部修改");
    expect(()=>f.call("resume",{runId,teamCallLimit:5})).toThrow("变化");
    expect(f.host).toHaveBeenCalledTimes(4);
    return;
  }
  f.call("resume",{runId,teamCallLimit:5});
  await expect.poll(()=>f.state().state).toBe(scenario==="repeat" ? "failed" : "awaiting_accept");
  expect(f.host).toHaveBeenCalledTimes(5);
  const retry=f.host.mock.calls[4][0];
  expect(retry).toMatchObject({readOnly:true,ephemeral:true});
  expect(retry.prompt).toContain(issue);
  expect(retry.prompt).not.toContain(annotation);
  expect(f.host.mock.calls.filter(([o])=>!o.readOnly)).toHaveLength(1);
  if(scenario==="repeat") expect(()=>f.call("accept",{runId})).toThrow();
  else {
    f.call("accept",{runId});
    expect(f.state().state).toBe("accepted");
  }
});

function withDelivery(harness=false) {
  const f=fixture({write:true,antigravity:!harness,harness});
  f.host.mockImplementation(async ({prompt,readOnly})=>{
    if (!readOnly) writeFileSync(f.file,"活动通知");
    const response = prompt.includes("【团队规划】") ?
      {...plan,delegations:[{...job,files:["notice.md"]},{memberId:"Editor",task:"复核日期",dependsOn:[1]}]} :
      prompt.includes("【任务认领】") ? {claimed:true,reason:"可独立完成通知"} :
      prompt.includes("【执行任务】") ? {result:"周一上午在社区中心举办"} :
      {...approval,checks:[...approval.checks,{task:2,version:1,status:"pass",evidence:"周一上午与日程一致"}]};
    return {ok:true,reply:JSON.stringify(response),error:"",threadId:""};
  });
  return f;
}

function interruptedClaim(fault:"preflight"|"unknown"|"sent"|"recorded"="preflight") {
  const f=withDelivery();
  const scope=vi.spyOn(ag,"checkAntigravityScope").mockResolvedValue({ready:true,detail:"ready"});
  let attempt=0;
  const host=vi.spyOn(ag,"runAntigravityDesktopTurn").mockImplementation(async opts=>{
    if (++attempt===1) {
      if (fault==="recorded") opts.onInput?.({messages:[{role:"user",content:opts.prompt}]});
      return {ok:false,reply:"",error:"Antigravity 初始化超时，任务尚未发送",conversationId:"",
        unconfirmed:fault==="sent",notSent:fault!=="unknown"};
    }
    const reply=JSON.stringify(opts.prompt.includes("【任务认领】") ?
      {claimed:true,reason:"可核对通知日期"} : {result:"已核实日期为周一上午"});
    return {ok:true,reply,error:"",conversationId:"confirmed",unconfirmed:false};
  });
  const start=async (limit=8)=>{
    const {id:runId}=f.send({content:"/分工 @Lead 创建 notice.md 并复核日期",teamCallLimit:limit,_desktop:true});
    await expect.poll(()=>f.state().state).not.toBe("running");
    return runId;
  };
  return {...f,start,reviewer:host,scope};
}

async function interruptedReview(fault:"timeout"|"missing"|"text"|"claim"="timeout", limit=5) {
  const f=withDelivery(true);
  let interrupted=false;
  const reviewer=vi.spyOn(deepseek,"runDeepseekTurn").mockImplementation(async opts=>{
    const claim=opts.prompt.includes("【任务认领】");
    if (fault!=="missing") opts.onInput?.({resumed:false,messages:[{role:"user",content:opts.prompt}]});
    if (!interrupted && (!claim || fault==="claim")) {
      interrupted=true;
      return {ok:false,reply:"",error:"DeepSeek Harness 响应超时，请稍后重试",
        ...(fault==="text" ? {} : {promptTimedOut:true as const})};
    }
    return {ok:true,reply:JSON.stringify(claim ?
      {claimed:true,reason:"可核查日期"} : {result:"已核实日期为周一上午"}),error:""};
  });
  const {id:runId}=f.send({content:"/分工 @Lead 创建 notice.md 并复核日期",teamCallLimit:limit,_desktop:true});
  await expect.poll(()=>f.state().state).not.toBe("running");
  return {...f,runId,reviewer};
}

it("retries only a timed-out text handoff after desktop confirmation, preserving the draft and spent calls",async()=>{
  const f=await interruptedReview();
  const {runId}=f;
  expect(f.state(),String(f.messages().at(-1)?.content)).toMatchObject({state:"paused",desktopResume:true,
    teamCalls:{retryTask:2,used:5,limit:5,exhausted:true}});
  expect(f.point().teamCalls.inFlight).toEqual([]);
  expect(f.point().team.drafts[1].version).toBe(1);
  expect(f.messages().at(-2)).toMatchObject({status:"cancelled",content:expect.stringContaining("超时")});
  expect(f.messages().at(-1)?.content).toContain("@Editor");
  expect(f.messages().at(-1)?.content).not.toContain("未收到");
  expect(f.reviewer).toHaveBeenCalledTimes(2);
  closeDatabase(f.dir);
  recoverStaleRuns(f.dir);
  expect(f.state()).toMatchObject({state:"paused",teamCalls:{retryTask:2,used:5}});
  expect(()=>f.call("resume",{runId,_remoteWrite:true,epoch:f.state().controlEpoch})).toThrow("桌面");
  expect(()=>f.call("resume",{runId})).toThrow("桌面");
  expect(()=>f.call("resume",{runId,_desktop:true})).toThrow("耗尽");
  f.call("resume",{runId,_desktop:true,teamCallLimit:7});
  await expect.poll(()=>f.state().state).not.toBe("running");
  expect(f.state()).toMatchObject({state:"awaiting_accept",teamCalls:{used:7,limit:7}});
  expect((f.state().teamCalls as Data).retryTask).toBeUndefined();
  const [,first,retry]=f.reviewer.mock.calls.map(([opts])=>opts);
  expect(f.reviewer).toHaveBeenCalledTimes(3);
  expect(first.prompt).toContain("活动通知");
  expect(retry.prompt).toBe(first.prompt);
  expect(retry.workspacePath).not.toBe(first.workspacePath);
  expect(retry.sessionId).toBeUndefined();
  expect(retry.readOnly).toBe(true);
  expect(f.host.mock.calls.filter(([o])=>!o.readOnly)).toHaveLength(1);
  f.call("accept",{runId});
  expect(f.state().state).toBe("accepted");
});

it("spends remaining calls on one retry and a leader review even if resume is clicked twice",async()=>{
  const f=await interruptedReview("timeout",12);
  expect(f.state()).toMatchObject({state:"paused",teamCalls:{retryTask:2,used:5,limit:12,exhausted:false}});
  const action={runId:f.runId,_desktop:true};
  f.call("resume",action);
  expect(()=>f.call("resume",action)).toThrow("不可恢复");
  await expect.poll(()=>f.state().state).not.toBe("running");
  expect(f.state()).toMatchObject({state:"awaiting_accept",teamCalls:{used:7,limit:12}});
  expect(f.reviewer).toHaveBeenCalledTimes(3);
  expect(f.host.mock.calls.filter(([o])=>!o.readOnly)).toHaveLength(1);
  expect(f.messages().filter(m=>String(m.content).startsWith("正在新会话重试任务 2"))).toHaveLength(1);
});

it.each(["file","input","payload"])("blocks a timed-out handoff after a change to the %s",async change=>{
  const f=await interruptedReview();
  expect(f.state().state).toBe("paused");
  const messageId=String(f.messages().at(-2)?.id);
  if (change==="file") writeFileSync(f.file,"updated outside the run");
  else if (change==="input") f.db.prepare("DELETE FROM agent_inputs WHERE message_id=?").run(messageId);
  else f.db.prepare("UPDATE agent_inputs SET payload=json_set(payload,'$.messages[0].content','other') WHERE message_id=?")
    .run(messageId);
  expect(()=>f.call("resume",{runId:f.runId,_desktop:true,teamCallLimit:7})).toThrow(/变化|记录/);
  expect(f.state()).toMatchObject({state:"paused",teamCalls:{used:5,limit:5}});
  expect(f.reviewer).toHaveBeenCalledTimes(2);
});

it("keeps the interrupted review stopped when the user declines to retry",async()=>{
  const f=await interruptedReview();
  expect(f.state().state).toBe("paused");
  f.call("stop",{runId:f.runId,_desktop:true});
  expect(f.state().state).toBe("stopped");
  expect(f.reviewer).toHaveBeenCalledTimes(2);
  expect(readFileSync(f.file,"utf8")).toBe("活动通知");
});

it("does not infer a retry from a missing input, error text or an interrupted claim",async()=>{
  for (const fault of ["missing","text","claim"] as const) {
    const f=await interruptedReview(fault);
    expect(f.state().state).toBe("failed");
    expect((f.state().teamCalls as Data).retryTask).toBeUndefined();
  }
});

it("keeps earlier file work on a pre-delivery pause and resumes just the pending claim",async()=>{
  const f=interruptedClaim();
  const runId=await f.start(4);
  expect(f.state()).toMatchObject({state:"paused",desktopResume:true,
    teamCalls:{preflight:true,used:4,limit:4,exhausted:true}});
  expect(f.point().teamCalls.inFlight).toEqual([]);
  expect(f.messages().at(-2)).toMatchObject({status:"cancelled",content:expect.stringContaining("未发送")});
  expect(f.messages().at(-1)?.content).toContain("@Editor");
  expect(f.reviewer).toHaveBeenCalledTimes(1);
  expect(f.host.mock.calls.filter(([o])=>!o.readOnly)).toHaveLength(1);
  expect(f.point().team.drafts[1].version).toBe(1);
  closeDatabase(f.dir);
  recoverStaleRuns(f.dir);
  expect(f.state()).toMatchObject({state:"paused",teamCalls:{preflight:true,used:4}});
  expect(()=>f.call("resume",{runId,_remoteWrite:true,epoch:f.state().controlEpoch})).toThrow("桌面");
  expect(()=>f.call("resume",{runId,_desktop:true})).toThrow("耗尽");
  f.call("resume",{runId,_desktop:true,teamCallLimit:7});
  await expect.poll(()=>f.state().state).not.toBe("running");
  expect(f.state()).toMatchObject({state:"awaiting_accept",teamCalls:{used:7,limit:7}});
  expect((f.state().teamCalls as Data).preflight).toBeUndefined();
  expect(f.reviewer).toHaveBeenCalledTimes(3);
  expect(f.reviewer.mock.calls.every(([turn])=>!turn.workspacePath && !turn.conversationId)).toBe(true);
  expect(f.reviewer.mock.calls[1][0].prompt).toBe(f.reviewer.mock.calls[0][0].prompt);
  expect(f.reviewer.mock.calls[2][0].prompt).toContain("周一上午在社区中心举办");
  expect(f.host.mock.calls.filter(([o])=>!o.readOnly)).toHaveLength(1);
  expect(readFileSync(f.file,"utf8")).toBe("活动通知");
  f.call("accept",{runId});
  expect(f.state().state).toBe("accepted");
});

it.each(["file","binding","scope"])("does not redispatch a paused check after a change to %s",async field=>{
  const f=interruptedClaim();
  const runId=await f.start();
  expect(f.state().state).toBe("paused");
  if (field==="scope") {
    f.scope.mockResolvedValue({ready:false,detail:"unavailable"});
    f.call("resume",{runId,_desktop:true});
    await expect.poll(()=>f.state().state).toBe("paused");
  } else {
    if (field==="file") writeFileSync(f.file,"用户在暂停时改写通知");
    else f.db.prepare("UPDATE agent_connections SET model='another' WHERE id='ag'").run();
    expect(()=>f.call("resume",{runId,_desktop:true})).toThrow("变化");
  }
  expect(f.state()).toMatchObject({state:"paused",teamCalls:{preflight:true,used:4,limit:8}});
  f.call("stop",{runId});
  expect(f.state().state).toBe("stopped");
  expect(()=>f.call("resume",{runId,_desktop:true})).toThrow();
  expect(f.reviewer).toHaveBeenCalledTimes(1);
  expect(f.host.mock.calls.filter(([o])=>!o.readOnly)).toHaveLength(1);
});

it.each(["unknown","sent","recorded"] as const)("does not offer retry with %s delivery evidence",async fault=>{
  const f=interruptedClaim(fault);
  const runId=await f.start();
  expect(f.reviewer).toHaveBeenCalledTimes(1);
  expect(f.state().state).toBe("failed");
  expect(()=>f.call("resume",{runId,_desktop:true})).toThrow();
});

it.each([true,false])("counts a read-only rewrite after an actual file task (altered %s)",async altered=>{
  const f=fixture({write:true,limit:4});
  const verbose="周五截止，已填在第一行。";
  let writes=0;
  f.host.mockImplementation(async ({prompt,readOnly})=>{
    if(!readOnly){writes++;writeFileSync(f.file,"周五截止");}
    const response=prompt.includes("【能力说明】") ? {description:"可以填写活动公告"} :
      prompt.includes("【团队规划】") ? {...plan,delegations:[{...job,files:["notice.md"]}]} :
      prompt.includes("【任务认领】") ? {claimed:true,reason:"可以写通知"} :
      prompt.includes("【执行任务】") ? {result:verbose} :
      prompt.includes("【精简交付】") ? {result:"周五截止"} : approval;
    return {ok:true,reply:JSON.stringify(response),error:"",threadId:""};
  });
  const {id:runId}=f.send({content:"/分工 @Lead 创建 notice.md",teamCallLimit:4});
  await expect.poll(()=>f.state().state).not.toBe("running");
  expect(f.state()).toMatchObject({state:"paused",teamCalls:{used:4,exhausted:true}});
  expect(f.messages().at(-2)?.content).toContain("超出");
  expect(f.host.mock.calls[1][0].prompt).toContain('"resultMaxChars":4');
  expect(f.host.mock.calls[1][0].prompt).not.toContain("个人内部细节");
  expect(f.host.mock.calls[3][0].prompt).toContain("按 Unicode 码点");
  expect(writes).toBe(1);
  if(altered){
    writeFileSync(f.file,"新内容");
    expect(()=>f.call("resume",{runId,teamCallLimit:6})).toThrow("变化");
    expect(f.host).toHaveBeenCalledTimes(4);
    expect(f.state()).toMatchObject({state:"paused",teamCalls:{used:4,limit:4}});
    expect(readFileSync(f.file,"utf8")).toBe("新内容");
    return;
  }
  f.call("resume",{runId,teamCallLimit:6});
  await expect.poll(()=>f.state().state).toBe("awaiting_accept");
  expect(f.host).toHaveBeenCalledTimes(6);
  const correction=f.host.mock.calls[4][0];
  expect(correction.readOnly).toBe(true);
  expect(correction.workspacePath).not.toBe(join(f.dir,"project"));
  expect(correction.prompt).toContain(verbose);
  expect(correction.prompt).toContain("原稿 12 字，超出 8 字");
  expect(correction.prompt).not.toContain("必须实际完成写入");
  expect(f.host.mock.calls[5][0].prompt).not.toContain(verbose);
  expect(f.host.mock.calls[5][0].prompt).toContain("周五截止");
  expect(f.point().team.drafts[1]).toMatchObject({version:1,result:"周五截止"});
  expect(writes).toBe(1);
  f.call("accept",{runId});
  expect(f.state().state).toBe("accepted");
});

it.each([10,48])("pauses a blocked review at its round limit without granting extra calls (limit %i)", async teamCallLimit => {
  const f = fixture();
  let version = 0;
  f.host.mockImplementation(async ({prompt})=>{
    const response = prompt.includes("【团队规划】") ? plan :
      prompt.includes("【任务认领】") ? {claimed:true,reason:"能够核对活动日期"} :
      prompt.includes("【执行任务】") ? {result:"活动日期草稿 " + ++version} :
      version < 4 ? {decision:"revise",summary:"日期需要确认",
        checks:[{task:1,version,status:"revise",evidence:"未确定截止日"}],
        revisions:[{task:1,feedback:"请核对截止日期 " + version}]} :
        {...approval,checks:[{...approval.checks[0],version}]};
    return {ok:true,reply:JSON.stringify(response),error:"",threadId:""};
  });
  const {id:runId} = f.send({teamCallLimit});
  await expect.poll(()=>f.state().state).not.toBe("running");
  expect(f.state()).toMatchObject({state:"paused", round:3,maxRounds:3,desktopResume:true,
    teamCalls:{used:10,limit:teamCallLimit,revisionTasks:[1]}});
  expect(f.host).toHaveBeenCalledTimes(10);
  expect(f.point().teamCalls.inFlight).toEqual([]);
  expect(f.messages().at(-1)).toMatchObject({status:"succeeded",content:expect.stringContaining("请核对截止日期 3")});
  const epoch = f.state().controlEpoch;
  const more = {runId,action:"teamContinue",epoch,_desktop:true,detail:"补充期限为周五"};
  expect(()=>f.call("accept",{runId})).toThrow();
  expect(()=>f.call("resume",{runId})).toThrow("返修");
  expect(()=>f.call("resume",{runId,teamCallLimit:60})).toThrow("返修");
  expect(()=>f.call("reviewControl",{...more,epoch:-1})).toThrow("更新");
  expect(()=>f.call("reviewControl",{...more,_remoteWrite:true})).toThrow("桌面");
  expect(()=>f.call("reviewControl",{...more,detail:"X".repeat(601)})).toThrow("600");
  expect(f.host).toHaveBeenCalledTimes(10);
  f.call("reviewControl",more);
  expect(()=>f.call("reviewControl",more)).toThrow();
  if (teamCallLimit === 10) {
    expect(f.state()).toMatchObject({state:"paused",teamCalls:{used:10,limit:10,exhausted:true}});
    expect(f.host).toHaveBeenCalledTimes(10);
    f.call("resume",{runId,teamCallLimit:13});
  }
  await expect.poll(()=>f.state().state).toBe("awaiting_accept");
  expect(f.state()).toMatchObject({round:4,maxRounds:4,teamCalls:{used:13}});
  const resumes = f.messages().filter(m=>String(m.content).includes("从暂停状态恢复"));
  expect(resumes).toHaveLength(teamCallLimit === 10 ? 1 : 0);
  expect(f.host).toHaveBeenCalledTimes(13);
  expect(f.host.mock.calls[11][0].prompt).toContain("请核对截止日期 3");
  expect(f.host.mock.calls[11][0].prompt).toContain("补充期限为周五");
  expect(f.host.mock.calls[12][0].prompt).toContain("补充期限为周五");
  f.call("accept",{runId});
  expect(f.state().state).toBe("accepted");
});

it("keeps the verified file on a leader-requested evidence revision and rejects an altered copy", async () => {
  const f = fixture({write:true});
  let submissions = 0;
  f.host.mockImplementation(async ({prompt, readOnly})=>{
    if (!readOnly && !submissions) writeFileSync(f.file,"周五报名截止");
    const response = prompt.includes("【团队规划】") ? {...plan,delegations:[{...job,files:["notice.md"]}]} :
      prompt.includes("【任务认领】") ? {claimed:true,reason:"核对已授权的文件"} :
      prompt.includes("【执行任务】") ? (++submissions === 1 ? {result:"已写入公告"} :
        {result:"核实第 1 行包含周五，证据版本 " + submissions, unchangedReason:"原文件已包含正确的日期，仅补交引文"}) :
      submissions < 4 ? {decision:"revise",summary:"补充日期依据",
        checks:[{task:1,version:submissions,status:"revise",evidence:"需提供引文"}],
        revisions:[{task:1,feedback:"补充引文",evidenceOnly:true}]} :
        {...approval,checks:[{...approval.checks[0],version:submissions}]};
    return {ok:true,reply:JSON.stringify(response),error:"",threadId:""};
  });
  const {id:runId} = f.send({content:"/分工 @Lead 创建 notice.md"});
  await expect.poll(()=>f.state().state).not.toBe("running");
  expect(f.state().state).toBe("paused");
  expect(f.point().team.drafts[1].version).toBe(3);
  expect(f.host.mock.calls[9][0].prompt).toContain("原文件已包含正确的日期");
  const more = {runId,action:"teamContinue",epoch:f.state().controlEpoch,_desktop:true};
  expect(()=>f.call("reviewControl",{...more,_desktop:false})).toThrow("桌面");
  writeFileSync(f.file,"用户刚修改的草稿");
  expect(()=>f.call("reviewControl",more)).toThrow("文件已变化");
  expect(f.host).toHaveBeenCalledTimes(10);
  expect(f.state().state).toBe("paused");
  expect(readFileSync(f.file,"utf8")).toBe("用户刚修改的草稿");
  writeFileSync(f.file,"周五报名截止");
  f.call("reviewControl",more);
  await expect.poll(()=>f.state().state).toBe("awaiting_accept");
  expect(f.point().team.drafts[1].version).toBe(4);
  expect(readFileSync(f.file,"utf8")).toBe("周五报名截止");
  f.call("accept",{runId});
});

it("rejects an expired or altered last review and lets the user stop without new work",async()=>{
  const f=fixture();
  let version=0;
  f.host.mockImplementation(async ({prompt})=>{
    const response = prompt.includes("【团队规划】") ? plan :
      prompt.includes("【任务认领】") ? {claimed:true,reason:"可以完成"} :
      prompt.includes("【执行任务】") ? {result:"交付 " + ++version} :
        {decision:"revise",summary:"仍有遗留问题",
          checks:[{task:1,version,status:"revise",evidence:"日期有误"}],
          revisions:[{task:1,feedback:"核实日期"}]};
    return {ok:true,reply:JSON.stringify(response),error:"",threadId:""};
  });
  const {id:runId}=f.send();
  await expect.poll(()=>f.state().state).toBe("paused");
  const more={runId,action:"teamContinue",epoch:f.state().controlEpoch,_desktop:true};
  const point=f.point();
  point.team.step=118;
  f.db.prepare("UPDATE run_checkpoints SET payload=?").run(JSON.stringify(point));
  f.db.prepare("UPDATE group_runs SET current_step=118 WHERE id=?").run(String(runId));
  expect(()=>f.call("reviewControl",more)).toThrow("剩余调用");
  expect(f.state().state).toBe("paused");
  f.db.prepare("UPDATE group_messages SET content='changed' WHERE id=?").run(point.team.reviewPause.messageId);
  expect(()=>f.call("reviewControl",more)).toThrow("最新返修");
  f.call("stop",{runId});
  expect(f.state().state).toBe("stopped");
  expect(()=>f.call("reviewControl",more)).toThrow();
  expect(f.host).toHaveBeenCalledTimes(10);
});

it("charges each dispatch, clamps parallel batches at budget and requires a desktop extension", async () => {
  const f = fixture({parallel:true});
  for (const teamCallLimit of [0,-1,3.5,121,"8",null]) expect(()=>f.send({teamCallLimit})).toThrow("上限");
  expect(()=>f.send({teamCallLimit:8,_remoteWrite:true})).toThrow("桌面");
  expect(()=>f.send({teamCallLimit:8,content:"/讨论 @Lead 议题"})).toThrow("分工");
  const {id:runId} = f.send({teamCallLimit:2,commandId:"limits"});
  await expect.poll(()=>f.state().state).toBe("paused");
  expect(f.state().teamCalls).toMatchObject({used:2,limit:2,estimatedTotal:6,exhausted:true});
  expect(f.host).toHaveBeenCalledTimes(2);
  expect(()=>f.send({teamCallLimit:5,commandId:"limits"})).toThrow("标识");
  expect(()=>f.call("resume",{runId})).toThrow("耗尽");
  expect(()=>f.call("resume",{runId,teamCallLimit:2})).toThrow("高于");
  expect(()=>f.call("resume",{runId,teamCallLimit:121})).toThrow("上限");
  expect(()=>f.call("resume",{runId,teamCallLimit:6,_remoteWrite:true,epoch:f.state().controlEpoch})).toThrow("桌面");
  expect(()=>f.call("accept",{runId})).toThrow();
  f.call("resume",{runId,teamCallLimit:6});
  await expect.poll(()=>f.state().state).toBe("awaiting_accept");
  expect(f.state().teamCalls).toMatchObject({used:6,limit:6,exhausted:false});
  expect(f.host).toHaveBeenCalledTimes(6);
  expect(f.point().teamCalls.inFlight).toEqual([]);
  f.call("accept",{runId});
});

it("preserves spent budget and all completed work while retrying only an interrupted read after desktop consent", async () => {
  const f = fixture({hold:"【执行任务】"});
  const {id:runId} = f.send();
  await expect.poll(()=>f.host.mock.calls.length).toBe(3);
  expect(f.point().teamCalls.inFlight).toMatchObject([{readOnly:true}]);
  await f.interrupt();
  expect(recoverStaleRuns(f.dir)).toEqual({runsRecovered:1,messagesRecovered:1});
  expect(recoverStaleRuns(f.dir).runsRecovered).toBe(0);
  expect(f.state()).toMatchObject({state:"paused",teamCalls:{used:3,limit:48}});
  expect(f.host).toHaveBeenCalledTimes(3);
  expect(()=>f.call("resume",{runId,_remoteWrite:true,epoch:f.state().controlEpoch})).toThrow("桌面");
  expect(()=>f.call("resume",{runId,teamCallLimit:120})).toThrow("耗尽");
  f.call("resume",{runId});
  await expect.poll(()=>f.state().state).toBe("awaiting_accept");
  expect(f.host).toHaveBeenCalledTimes(5);
  expect(f.state().teamCalls).toMatchObject({used:5,limit:48});
  expect((f.state().steps as Data[]).map(s=>[s.kind,s.status])).toEqual([
    ["team_plan","succeeded"],["team_claim","succeeded"],["team_delegate","cancelled"],
    ["team_delegate","succeeded"],["team_synthesize","succeeded"],
  ]);
});

it.each([49,120,121])("upgrades a legacy checkpoint with %i previous calls without a hidden grant", async used => {
  const f = fixture();
  const {id:runId} = f.send({teamCallLimit:1});
  await expect.poll(()=>f.state().state).toBe("paused");
  // Restore a pre-budget checkpoint at the same completed plan boundary.
  const point = f.point();
  delete point.teamCalls;
  point.team.step = used;
  f.db.prepare("UPDATE run_checkpoints SET payload=?").run(JSON.stringify(point));
  f.db.prepare("UPDATE group_runs SET current_step=?").run(used);
  f.call("resume",{runId});
  await expect.poll(()=>f.state().state).toBe(used > 120 ? "failed" : "paused");
  expect(f.host).toHaveBeenCalledTimes(1);
  if (used > 120) {
    expect(f.messages().at(-1)?.error).toContain("已超过 120 次调用");
    return;
  }
  expect(f.state().teamCalls).toMatchObject({limit:used,used,exhausted:true});
  if (used === 120) {
    expect(()=>f.call("resume",{runId,teamCallLimit:121})).toThrow("上限");
    return;
  }
  f.call("resume",{runId,teamCallLimit:52});
  await expect.poll(()=>f.state().state).toBe("awaiting_accept");
  expect(f.state().teamCalls).toMatchObject({used:52,limit:52});
  expect(f.host).toHaveBeenCalledTimes(4);
});

it.each(["boundary","approval"])("offers a persisted %s after restart without duplicating calls", async stage => {
  const boundary = stage === "boundary";
  const f = fixture({hold:boundary ? "【任务认领】" : "【逐项复核】"});
  const {id:runId} = f.send({teamCallLimit:4});
  await expect.poll(()=>f.host.mock.calls.length).toBe(boundary ? 2 : 4);
  f.call("pause",{runId});
  f.release();
  await expect.poll(()=>f.point().teamCalls.inFlight).toEqual([]);
  expect(f.state().state).toBe("paused");
  expect(f.messages().some(m=>String(m.content).includes("复核通过"))).toBe(false);
  // Simulate a process stop between two committed stages.
  f.db.prepare("UPDATE group_runs SET state='running' WHERE id=?").run(String(runId));
  closeDatabase(f.dir);
  expect(recoverStaleRuns(f.dir).runsRecovered).toBe(1);
  expect(f.state().state).toBe("paused");
  f.call("resume",{runId});
  await expect.poll(()=>f.state().state).toBe("awaiting_accept");
  expect(f.host).toHaveBeenCalledTimes(4);
  expect(f.messages().filter(m=>String(m.content).includes("复核通过"))).toHaveLength(1);
  f.call("accept",{runId});
});

it("does not replay a completed sibling when another concurrent claim was interrupted", async () => {
  const f = fixture({hold:"核对日期",parallel:true});
  const {id:runId} = f.send();
  await expect.poll(()=>f.point().team.pending.map((p:Data)=>p.phase)).toEqual(["work","claim"]);
  await f.interrupt();
  expect(recoverStaleRuns(f.dir).messagesRecovered).toBe(1);
  f.call("resume",{runId});
  await expect.poll(()=>f.state().state).toBe("awaiting_accept");
  expect(f.state().teamCalls).toMatchObject({used:7,limit:48});
  const claims = f.host.mock.calls.map(([o])=>o.prompt).filter(p=>p.includes("【任务认领】"));
  expect(claims.filter(p=>p.includes("撰写通知"))).toHaveLength(1);
  expect(claims.filter(p=>p.includes("核对日期"))).toHaveLength(2);
});

it("never trusts a read reservation that no longer matches its step", async () => {
  const f = fixture({hold:"【执行任务】"});
  const {id:runId} = f.send();
  await expect.poll(()=>f.host.mock.calls.length).toBe(3);
  const point = f.point();
  point.teamCalls.inFlight[0].stepId = "other";
  f.db.prepare("UPDATE run_checkpoints SET payload=?").run(JSON.stringify(point));
  await f.interrupt();
  recoverStaleRuns(f.dir);
  expect(f.state().state).toBe("stopped");
  expect(()=>f.call("resume",{runId})).toThrow();
  expect(f.host).toHaveBeenCalledTimes(3);
});

it("stops on a potentially partial file write even after its workspace lease clears", async () => {
  const f = fixture({hold:"【执行任务】",write:true});
  const {id:runId} = f.send();
  await expect.poll(()=>f.host.mock.calls.length).toBe(3);
  expect(f.point().teamCalls.inFlight).toMatchObject([{readOnly:false}]);
  f.call("pause",{runId});
  await f.interrupt();
  expect(openDatabase(f.dir).prepare("SELECT 1 FROM workspace_writers").get()).toBeUndefined();
  expect(recoverStaleRuns(f.dir).runsRecovered).toBe(1);
  expect(f.state().state).toBe("stopped");
  expect(f.messages().at(-1)?.content).toContain("外部写入");
  expect(()=>f.call("resume",{runId})).toThrow();
  expect(()=>f.call("accept",{runId})).toThrow();
  expect(readFileSync(f.file,"utf8")).toBe("活动通知");
  expect(f.host).toHaveBeenCalledTimes(3);
});

it("rolls back approval, final message and step together if publication fails", async () => {
  const f = fixture();
  f.db.exec("CREATE TRIGGER fail_delivery BEFORE UPDATE OF state ON group_runs WHEN NEW.state='awaiting_accept' BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
  const {id:runId} = f.send();
  await expect.poll(()=>f.state().state).toBe("failed");
  expect(f.messages().at(-1)?.error).toContain("test rollback");
  expect(f.point().team.approved).toBeUndefined();
  expect(f.point().deliveryMessageId).toBeUndefined();
  expect((f.state().steps as Data[]).at(-1)?.status).toBe("failed");
  expect(f.messages().some(m=>String(m.content).includes("复核通过"))).toBe(false);
  expect(()=>f.call("accept",{runId})).toThrow();
});
