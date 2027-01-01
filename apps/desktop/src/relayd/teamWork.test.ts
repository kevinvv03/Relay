import { execFileSync } from "node:child_process";
import { backup } from "node:sqlite";
import { getTask, listTasks } from "./work/tasks.js";
import { createServer } from "node:http";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MAX_TEAM_CALLS, revisionPreview } from "./pipelines/teamCalls.js";
import { saveAgent } from "./agents.js";
import { chatDispatch } from "./chat.js";
import { type Data, closeDatabase, openDatabase } from "./db.js";
import { createGroup } from "./groups.js";
import { configureBuiltinRole } from "./roles.js";

const plan = {summary: "Two sections", delegations: [
  {memberId: "Research", task: "Evidence"}, {memberId: "Design", task: "Launch"},
]};
const checks = [{task:1,version:1,status:"pass",evidence:"主题已核对"},{task:2,version:1,status:"pass",evidence:"已核对报名要求"}];
const pages = (title: string) => ({claimed: true, pages: [{title, points:["A & B"]}]});
const revise = {checks:[checks[0],{...checks[1],status:"revise",evidence:"报名缺少截止日"}], decision: "revise", summary: "Needs work", revisions: [{task: 2, feedback: "Add dates"}]};
const approve = {checks:[checks[0],{...checks[1],version:2}], decision: "approve", summary: "Complete", title:"Approved deck", revisions: []};

async function fixture(response: (index:number, request:string) => Promise<unknown>, workspacePath = "",
  options: {manualClaims?:boolean; apiOnly?:boolean; custom?:boolean; inherit?:boolean} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "relay-team-"));
  const requests: string[] = [];
  const claims: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const claim = raw.includes("【任务认领】");
    if (claim) claims.push(raw);
    const output = claim && !options.manualClaims ? {claimed:true,reason:"I can do it"}
      : await response(requests.push(raw),raw);
    res.writeHead(200, {"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(output)}}]}));
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("missing port");
  const agent = await saveAgent(dir, {kind:"openai_compat", name:"API", model:"local", endpoint:"http://127.0.0.1:" + addr.port});
  let writer = agent;
  if (workspacePath && !options.apiOnly) {
    // File scenarios exercise the CLI sandbox flags. The text-only API
    // cannot stand in for a writer just because it has a developer role.
    const endpoint = join(dir, "test-codex");
    writeFileSync(endpoint, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] !== "exec") { console.log("logged in"); process.exit(0); }
const body = JSON.stringify({prompt:args.at(-1), cwd:args[args.indexOf("-C")+1], sandbox:args[args.indexOf("--sandbox")+1]});
fetch("http://127.0.0.1:${addr.port}", {method:"POST",body}).then(r=>r.json()).then(data=>
  require("node:fs").writeFileSync(args[args.indexOf("-o")+1],data.choices[0].message.content));
`, {mode:0o755});
    writer = await saveAgent(dir, {kind:"codex_cli", name:"File tools", endpoint});
  }
  const group = createGroup(dir, {name:"Group", workspacePath, members:["Research","Lead","Design"].map(displayName => ({
    displayName, role:displayName === "Design" ? "developer" : "general",
    agentId:displayName === "Design" ? writer.id : agent.id,
    ...(options.custom && displayName === "Design" ? {promptMode:options.inherit ? "inherit_append" : "override", promptText:"specialist-private-rule"} : {}),
  }))});
  const call = (method:string, args:Data = {}) => chatDispatch(dir,"chat." + method, {groupId:group.id, ...args});
  const send = (content="/PPT @Lead 示例 @Research @Design") => call("send", {mode:"team", commandId:"brief", content});
  const state = () => call("state").activeRun as Data;
  const messages = (args:Data = {}) => call("state",args).messages as Data[];
  return {requests, claims, dir, call, send, state, messages, close: () => {
    server.closeAllConnections();
    server.close();
    closeDatabase(dir);
    rmSync(dir,{recursive:true,force:true});
  }};
}

it("resumes a paused review, reassigns only task 2, preserves version 1 of task 1 and exports from history", async () => {
  const replies = [plan, pages("Evidence"), pages("Old draft"), revise, pages("New draft"), approve];
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(async index => {
    if (index === 4) await hold;
    return replies[index - 1];
  });
  try {
    expect(() => f.call("send", {mode:"team", content:"/PPT @Missing 示例 @Lead"})).toThrow("负责人");
    expect(() => f.call("send", {mode:"team", content:"/PPT @Lead 示例", _remoteWrite:false})).toThrow("未开启");
    const sent = f.send();
    const runId = (sent.run as Data).id;
    expect(sent.targets).toEqual(["Lead"]);
    expect(f.send()).toEqual(sent);
    await expect.poll(()=>f.requests.length).toBe(4);
    f.call("pause",{runId});
    release();
    await expect.poll(()=>f.messages().at(-1)?.status).toBe("succeeded");
    expect(f.requests).toHaveLength(4);
    expect(f.messages().some(m=>m.presentation)).toBe(false);
    expect(() => f.call("accept",{runId})).toThrow();
    f.call("resume",{runId});
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    expect(f.state()).toMatchObject({round:2, maxRounds:3, currentStep:9, maxSteps:9});
    expect((f.state().steps as Data[]).map(s=>s.memberName)).toEqual(["Lead","Research","Research","Design","Design","Lead","Design","Design","Lead"]);
    expect(f.requests).toHaveLength(6);
    expect(f.claims).toHaveLength(3);
    expect(f.requests.every(r => r.includes("只读制作") && r.includes("/PPT @Lead 示例"))).toBe(true);
    expect(f.requests[4]).toContain("Add dates");
    expect(f.requests[4]).toContain("Old draft");
    expect(f.requests[4]).not.toContain("Evidence");
    expect(f.requests[5]).toContain("New draft");
    expect(f.requests[5]).toContain("Evidence");
    expect(f.requests[5]).not.toContain("Old draft");
    expect(f.messages({_remoteWrite:true}).some(m=>m.presentation)).toBe(false);
    f.call("accept",{runId});
    f.call("send",{mode:"chat",content:"Saved"});
    expect(f.messages().filter(m=>m.presentation).map(m=>m.presentation)).toEqual([
      {title:approve.title,pages:[...pages("Evidence").pages,...pages("New draft").pages]},
    ]);
  } finally { release(); f.close(); }
});

it("rejects an unexplained refusal without approval or attachment", async () => {
  const f = await fixture(async index => index === 1 ? plan : {claimed:false}, "", {manualClaims:true});
  try {
    const runId = (f.send().run as Data).id;
    await expect.poll(()=>f.state().state).toBe("failed");
    expect(f.requests.length).toBe(2);
    expect(f.messages().some(m=>m.presentation)).toBe(false);
    expect(()=>f.call("accept",{runId})).toThrow();
  } finally { f.close(); }
});

it.each(["incomplete","corrected","conflicting"])("bounds review correction without repeating worker turns (%s)", async scenario => {
  const single = {...plan,delegations:[plan.delegations[0]]};
  const check = checks[0];
  const f = await fixture(async index => {
    if (index === 1) return single;
    if (index === 2) return {result:"甲、乙"};
    if (scenario === "conflicting") return {...approve,checks:[{...check,evidence:"缺少第三组数据，无法验收，必须补充。"}]};
    return {...approve,checks:index === 4 && scenario === "corrected" ? [check] : []};
  });
  try {
    const runId = (f.send("/分工 @Lead 收集两组数据").run as Data).id;
    await expect.poll(()=>f.state().state).toBe(scenario === "corrected" ? "awaiting_accept" : "failed");
    expect(f.requests).toHaveLength(scenario === "conflicting" ? 3 : 4);
    expect(f.claims).toHaveLength(1);
    if (scenario !== "conflicting") {
      expect(f.requests[3]).toContain("上次复核信息不完整");
      expect(f.requests[3]).toContain("甲、乙");
    }
    if (scenario !== "corrected") {
      expect(f.messages().some(m=>String(m.content).includes("复核通过"))).toBe(false);
      expect(()=>f.call("accept",{runId})).toThrow();
    }
  } finally { f.close(); }
});

it("does not publish a late approval after stop", async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(async index => {
    if (index === 4) await hold;
    return [plan, pages("Evidence"), pages("Launch"), {...approve,checks}][index - 1];
  });
  try {
    const runId = (f.send().run as Data).id;
    await expect.poll(()=>f.requests.length).toBe(4);
    f.call("stop",{runId});
    release();
    await new Promise(resolve => setImmediate(resolve));
    expect(f.state().state).toBe("stopped");
    expect(f.messages().some(m=>m.presentation)).toBe(false);
  } finally { release(); f.close(); }
});

it("submits full text to the named leader, revises only the rejected item and rechecks the entire deliverable", async () => {
  const research = "事实".repeat(1300) + "\n\n尾部证据";
  const final = "# Final\n\n  Full text.";
  const f = await fixture(async (index, raw) => {
    if (index === 1) return plan;
    if (index === 4) return revise;
    if (index === 6) return {decision:"approve", checks:approve.checks, revisions:[], summary:final};
    return {claimed:true, result:raw.includes("Evidence") ? research : index === 5 ? "new copy" : "old copy"};
  });
  try {
    expect(() => f.send("/分工 @Unknown 请 @Lead 分工")).toThrow("负责人");
    const sent = f.send("/分工 @Lead 请 @Research 查证并由 @Design 起草");
    expect(sent.targets).toEqual(["Lead"]);
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    expect(f.state()).toMatchObject({round:2, maxRounds:3, currentStep:9, maxSteps:9});
    expect((f.state().steps as Data[]).map(s=>s.memberName)).toEqual(["Lead","Research","Design","Research","Design","Lead","Design","Design","Lead"]);
    expect(f.requests).toHaveLength(6);
    expect(f.claims).toHaveLength(3);
    for (const i of [3,5]) expect(f.requests[i]).toContain("尾部证据");
    expect(f.requests[4]).toContain("Add dates");
    expect(f.requests[4]).toContain("old copy");
    expect(f.requests[4]).not.toContain("尾部证据");
    expect(f.requests[5]).toContain("new copy");
    expect(f.requests[5]).toContain("Add dates");
    expect(f.requests[5]).not.toContain("old copy");
    expect(f.messages().some(m => m.presentation)).toBe(false);
    expect(f.messages().at(-1)?.content).toContain(final);
    expect(f.messages().at(-1)?.content).toContain(checks[1].evidence);
    f.call("accept", {runId:(sent.run as Data).id});
  } finally { f.close(); }
});

it.each(["missing", "extra", "revised", "stale"])("checks real workspace outputs through acceptance (%s)", {timeout:15000}, async scenario => {
  const dir = mkdtempSync(join(tmpdir(),"relay-writable-"));
  const path = join(dir,"报告.md");
  const f = await fixture(async index => {
    if (index === 1) return {summary:"Write", delegations:[{memberId:"Design",task:"Create report",files:["报告.md"]}]};
    if (index === 2 || index === 4) {
      if (scenario !== "missing") writeFileSync(path,index === 2 ? "真实初稿" : "真实终稿");
      return {claimed:true,result:"已提交"};
    }
    if (scenario === "extra") writeFileSync(path,"复核时已被更改");
    if (scenario === "revised" && index === 3)
      return {...revise, checks:[{...checks[0],status:"revise",evidence:"缺少时限"}], revisions:[{task:1, feedback:"补充时限"}]};
    return {...approve,checks:[{...checks[0],version:scenario === "revised" ? 2 : 1}]};
  }, dir);
  try {
    const sent = f.send("@Lead 交给 @Design 写入报告.md");
    const runId = (sent.run as Data).id;
    if (scenario === "missing" || scenario === "extra") {
      await expect.poll(()=>f.state().state, {timeout:10000}).toBe("failed");
      expect(f.messages().some(m=>String(m.content).includes("复核通过"))).toBe(false);
      expect(()=>f.call("accept",{runId})).toThrow();
      return;
    }
    // A revision starts two separate claim and worker processes before the
    // final review. Do not close their database while the last turn is running.
    await expect.poll(()=>f.state().state, {timeout:10000}).toBe("awaiting_accept");
    expect(JSON.parse(f.claims[0]).sandbox).toBe("read-only");
    expect(JSON.parse(f.claims[0]).cwd).toContain("relay-team-turn-");
    expect(JSON.parse(f.requests[1]).sandbox).toBe("workspace-write");
    expect(realpathSync(JSON.parse(f.requests[1]).cwd)).toBe(realpathSync(dir));
    expect(f.requests[2]).toContain("真实初稿");
    expect(f.state().artifacts).toMatchObject([{kind:"file",path:"报告.md"}]);
    if (scenario === "revised") {
      expect(f.requests[4]).toContain("真实终稿");
      expect(f.requests[4]).not.toContain("真实初稿");
      f.call("accept",{runId});
      // Backup the pre-index database. A restored task must still refer to
      // the accepted file version, not a newly dispatched copy.
      const restored=mkdtempSync(join(tmpdir(),"relay-restored-"));
      try {
        await backup(openDatabase(f.dir),join(restored,"workspace.sqlite3"));
        const task=listTasks(restored,{}).tasks[0];
        const check=()=>getTask(restored,{id:task.id,verify:true});
        expect(check()).toMatchObject({state:"accepted",verified:true,files:[{label:"报告.md"}]});
        rmSync(path);
        expect(check).toThrow(/变化/);
        writeFileSync(path,"别的版本");
        expect(check).toThrow(/变化/);
        writeFileSync(path,"真实终稿");
        expect(check().verified).toBe(true);
        expect(f.requests).toHaveLength(5);
      } finally {
        closeDatabase(restored);
        rmSync(restored,{recursive:true,force:true});
      }
    } else {
      writeFileSync(path,"验收前已变化");
      expect(()=>f.call("accept",{runId})).toThrow("变化");
    }
  } finally {
    f.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it("never treats a remembered filename as a write grant for a new file",async()=>{
  const dir = mkdtempSync(join(tmpdir(),"relay-team-context-"));
  const f = await fixture(async()=>({summary:"Plan",delegations:[
    {memberId:"Design",task:"Draft",files:["historical.md"]},
  ]}),dir);
  try {
    const {scope} = f.call("memory",{action:"list"});
    f.call("memory",{action:"add",scope,text:"historical.md"});
    f.send("/分工 @Lead 讨论提纲");
    await expect.poll(()=>f.state().state).toBe("failed");
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]).toContain("historical.md");
    expect(f.claims).toEqual([]);
    expect(f.messages().at(-1)?.error).toContain("当前正文");
  } finally {
    f.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it("refuses a file assignment to a read-only role before any worker runs", async () => {
  const dir = mkdtempSync(join(tmpdir(),"relay-team-readonly-"));
  const f = await fixture(async () => ({summary:"Work",delegations:[
    {memberId:"Lead",task:"Write",files:["article.md"]},
  ]}), dir);
  try {
    const sent = f.send("撰写一篇文章");
    expect(sent.targets).toEqual(["Research"]);
    await expect.poll(()=>f.state().state).toBe("failed");
    expect(f.requests).toHaveLength(1);
    expect(f.messages().at(-1)?.error).toContain("权限");
  } finally {
    f.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it.each(["pause", "stop", "refuse"])("never approves partial or changed file work after %s", async action => {
  const dir = mkdtempSync(join(tmpdir(),"relay-team-interrupted-"));
  const file = join(dir,"report.md");
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(async index => {
    if (index === 1) return {summary:"Plan",delegations:[{memberId:"Design",task:"Write",files:["report.md"]}]};
    if (index === 2) {
      writeFileSync(file,"Draft");
      await wait;
      return {claimed:action !== "refuse",result:"Draft"};
    }
    return {...approve,checks:[checks[0]]};
  },dir);
  try {
    const runId = (f.send("/分工 @Lead 制作 report.md").run as Data).id;
    await expect.poll(()=>f.requests.length).toBe(2);
    if (action !== "refuse") f.call(action,{runId});
    release();
    if (action === "pause") {
      await expect.poll(()=>f.messages().filter(m=>m.senderKind==="agent").at(-1)?.status).toBe("succeeded");
      expect(f.state().state).toBe("paused");
      writeFileSync(file,"Changed outside Relay");
      f.call("resume",{runId});
    }
    await expect.poll(()=>f.state().state).toBe(action === "stop" ? "stopped" : "failed");
    expect(f.requests).toHaveLength(2);
    expect(f.messages().some(m=>String(m.content).includes("复核通过"))).toBe(false);
    expect(()=>f.call("accept",{runId})).toThrow();
  } finally {
    release();
    f.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it.each(["no-base","untracked","staged","staged-delete","ignored","out-of-scope","tracked"])("checks Git workspace scope before file delivery (%s)", {timeout:15000}, async scenario => {
  const dir = mkdtempSync(join(tmpdir(),"relay-team-git-"));
  const git = (...args: string[]) => execFileSync("git",args,{cwd:dir,stdio:"ignore"});
  git("init","-q");
  const report = join(dir,"report.md");
  if (scenario !== "no-base") {
    if (scenario === "tracked" || scenario === "staged-delete") {
      writeFileSync(report,"old");
      git("add","report.md");
    }
    git("-c","user.name=Fixture","-c","user.email=fixture@example.org","commit","--allow-empty","-qm","seed");
  }
  if (scenario === "ignored") writeFileSync(join(dir,".gitignore"),"report.md");
  if (["untracked","ignored","staged"].includes(scenario)) writeFileSync(report,"user work");
  if (scenario === "staged") git("add","report.md");
  if (scenario === "staged-delete") git("rm","report.md");
  const f = await fixture(async index => {
    if (index === 1) return {summary:"Plan",delegations:[{memberId:"Design",task:"Write",files:["report.md"]}]};
    if (index === 2) {
      writeFileSync(report,"new content");
      if (scenario === "out-of-scope") writeFileSync(join(dir,"extra.md"),"unplanned");
      return {claimed:true,result:"Draft"};
    }
    return {...approve,checks:[checks[0]]};
  },dir);
  try {
    const runId = (f.send("/分工 @Lead 更新 report.md").run as Data).id;
    if (scenario === "tracked") {
      await expect.poll(()=>f.state().state, {timeout:10000}).toBe("awaiting_accept");
      expect(f.requests[2]).toContain("new content");
      f.call("accept",{runId});
    } else {
      await expect.poll(()=>f.state().state, {timeout:10000}).toBe("failed");
      expect(f.requests).toHaveLength(scenario === "out-of-scope" ? 2 : 1);
      expect(()=>f.call("accept",{runId})).toThrow();
    }
  } finally {
    f.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

const oneTask = {summary:"One",delegations:[{memberId:"Design",task:"Write a notice"}]};
const oneApproval = {...approve, checks:[checks[0]]};
const acceptClaim = {claimed:true,reason:"This fits my brief"};
const declineClaim = {claimed:false,reason:"Unavailable this week"};

it("reassigns an explicit refusal after inspecting the actual text and accepts only the replacement's result", async () => {
  const f = await fixture(async i => [
    oneTask,acceptClaim,declineClaim,{memberId:"Research",reason:"Can take over the notice"},
    acceptClaim,{result:"周二发送通知"},oneApproval,
  ][i-1],"",{manualClaims:true});
  try {
    const runId = (f.send("/分工 @Lead 写活动通知").run as Data).id;
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    expect(f.requests).toHaveLength(7);
    expect(f.requests[3]).toContain(declineClaim.reason);
    expect(f.requests[4]).toContain("@Research");
    expect(f.requests[6]).toContain("周二发送通知");
    expect(f.messages().some(m=>String(m.content).includes("认领后无法完成"))).toBe(true);
    f.call("accept",{runId,version:f.state().version});
  } finally { f.close(); }
});

it("returns the selected tasks and dependent work, preserving unrelated outputs and rejecting stale controls", async () => {
  let reviews = 0;
  const f = await fixture(async (_,raw) => {
    if (raw.includes("【团队规划】")) return {summary:"准备通知",delegations:[
      {memberId:"Research",task:"确定日期"},
      {memberId:"Design",task:"写日程",dependsOn:[1]},
      {memberId:"Research",task:"整理费用"},
    ]};
    if (raw.includes("【逐项复核】")) {
      const version = ++reviews;
      return {decision:"approve",revisions:[],summary:version === 1 ? "周一开会，费用10元" : "周二开会，费用10元",
        checks:[1,2,3].map(task=>({task,version:task === 3 ? 1 : version,status:"pass",evidence:"已核对第" + task + "项"}))};
    }
    if (raw.includes("整理费用")) return {result:"费用10元"};
    if (raw.includes("写日程")) return {result:raw.includes("日期是周二") ? "日程为周二" : "日程为周一"};
    return {result:raw.includes("用户退回") ? "日期是周二" : "日期是周一"};
  });
  try {
    const runId = (f.send("/分工 @Lead 安排会议").run as Data).id;
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    const {version,controlEpoch:epoch,teamTasks} = f.state();
    expect(teamTasks).toMatchObject([{id:1,task:"确定日期"},{id:2,task:"写日程",dependsOn:[1]},{id:3,task:"整理费用"}]);
    expect((f.call("state",{_remoteWrite:true}).activeRun as Data).teamTasks).toBeUndefined();
    const cmd = {runId,version,epoch,action:"teamReturn",tasks:[1],detail:"会议改在周二"};
    for (const invalid of [{version:"old"},{epoch:0},{detail:" "},{tasks:[0]},{tasks:[1,1]},{tasks:[]},{tasks:[4]},
      {tasks:["1"]},{_remoteWrite:true},{_remoteWrite:false}])
      expect(()=>f.call("reviewControl",{...cmd,...invalid})).toThrow();
    expect(f.state()).toMatchObject({state:"awaiting_accept",version,controlEpoch:epoch});
    f.call("reviewControl",cmd);
    expect(()=>f.call("reviewControl",cmd)).toThrow();
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    expect(f.state().version).not.toBe(version);
    expect(f.state().round).toBe(2);
    expect(f.claims).toHaveLength(5);
    const notices = f.messages().filter(m=>m.senderKind==="system").map(m=>String(m.content));
    expect(notices.filter(s=>s.includes("已退回任务"))).toEqual([expect.stringContaining(cmd.detail)]);
    expect(notices.some(s=>s.includes("从暂停状态恢复"))).toBe(false);
    expect(f.requests.at(-1)).toContain("日程为周二");
    expect(f.requests.at(-1)).not.toContain("日程为周一");
    expect(f.requests.at(-1)).toContain("费用10元");
    expect(f.messages().find(m=>m.id===version)?.content).toContain("周一开会");
    expect(()=>f.call("reviewControl",cmd)).toThrow("刷新");
    expect(()=>f.call("accept",{runId,version})).toThrow("版本");
    expect(()=>f.call("accept",{runId})).toThrow("版本");
    f.call("accept",{runId,version:f.state().version});
    expect(f.state().state).toBe("accepted");
  } finally { f.close(); }
});

it("pauses for more calls when returning at the budget, then supports ending the new delivery", async () => {
  const f = await fixture(async i => [oneTask,{result:"旧版"},oneApproval,{result:"新版"},
    {...oneApproval,checks:[{...checks[0],version:2}]}][i-1]);
  try {
    const runId = (f.call("send",{content:"/分工 @Lead 写通知",mode:"team",teamCallLimit:4}).run as Data).id;
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    const {version,controlEpoch:epoch} = f.state();
    f.call("reviewControl",{runId,version,epoch,action:"teamReturn",tasks:[1],detail:"请增加日期"});
    expect(f.state()).toMatchObject({state:"paused",teamCalls:{used:4,limit:4,exhausted:true}});
    expect(f.claims).toHaveLength(1);
    f.call("resume",{runId,teamCallLimit:7,action:"teamReturn"});
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    const notices = f.messages().filter(m=>String(m.content).includes("从暂停状态恢复"));
    expect(notices.map(m=>m.content)).toEqual([expect.stringContaining("上限调整至 7 次")]);
    expect(f.state().version).not.toBe(version);
    f.call("stop",{runId});
    expect(f.state().state).toBe("stopped");
    expect(f.messages().at(-1)?.content).toContain("已结束团队任务");
    expect(()=>f.call("accept",{runId,version:f.state().version})).toThrow();
  } finally { f.close(); }
});

it("verifies unchanged dependent files on actual disk and refuses to return a changed delivery", {timeout:20000}, async () => {
  const workspace = mkdtempSync(join(tmpdir(),"relay-return-file-"));
  const path = join(workspace,"guide.md");
  const reason = "新版仅日期改变，指南只列北区地址";
  const f = await fixture(async i => {
    if (i === 1) return {summary:"分工",delegations:[
      {memberId:"Research",task:"确定日期和地点"},{memberId:"Design",task:"写地点指南",files:["guide.md"],dependsOn:[1]},
    ]};
    if (i === 2 || i === 5) return {result:i === 2 ? "周一在北区" : "周二在北区"};
    if (i === 3) { writeFileSync(path,"活动在北区"); return {result:"写入地点指南"}; }
    if (i === 6) return {result:"地点仍准确",unchangedReason:reason};
    return {...approve,checks:checks.map(c=>({...c,version:i === 4 ? 1 : 2}))};
  },workspace);
  try {
    const runId = (f.send("/分工 @Lead 写入 guide.md").run as Data).id;
    await expect.poll(()=>f.state().state,{timeout:10000}).toBe("awaiting_accept");
    const back = () => f.call("reviewControl",{runId,version:f.state().version,epoch:f.state().controlEpoch,
      action:"teamReturn",tasks:[1],detail:"改为周二"});
    back();
    await expect.poll(()=>f.state().state,{timeout:10000}).toBe("awaiting_accept");
    expect(f.requests[5]).toContain("周二在北区");
    expect(f.requests[5]).toContain("unchangedReason");
    expect(f.requests[6]).toContain(reason);
    expect(f.requests[6]).toContain("活动在北区");
    writeFileSync(path,"外部更改");
    expect(back).toThrow("变化");
    expect(f.state().state).toBe("awaiting_accept");
    expect(()=>f.call("accept",{runId,version:f.state().version})).toThrow("变化");
  } finally { f.close(); rmSync(workspace,{recursive:true,force:true}); }
});

it("layers current global and group rules only into the specialist's own steps", async () => {
  const f = await fixture(async index => [
    {description:"Event editor"}, oneTask, acceptClaim, {result:"Final copy"}, oneApproval,
  ][index-1], "", {manualClaims:true, custom:true, inherit:true});
  try {
    configureBuiltinRole(f.dir, {id:"developer", promptMode:"override", promptText:"global-editor-rule"});
    f.send("/分工 @Lead prepare event");
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    for (const rule of ["global-editor-rule", "specialist-private-rule"]) {
      expect(f.requests.map(req => req.includes(rule))).toEqual([true,false,true,true,false]);
    }
    expect(f.requests[2]).toContain("只判断能否完成");
    expect(f.requests[3]).toContain("只做已认领的工作");
    expect(f.requests[4]).toContain("交叉检查数值");
  } finally { f.close(); }
});

it.each(["append","override"])("blocks a profile quoting only inherited global %s rules", async promptMode => {
  const f = await fixture(async () => ({description:"Global-editor-rule"}), "", {custom:true, inherit:true});
  try {
    configureBuiltinRole(f.dir, {id:"developer", promptMode, promptText:"global-editor-rule"});
    f.send("/分工 @Lead prepare event");
    await expect.poll(()=>f.state().state).toBe("failed");
    expect(f.requests).toHaveLength(1);
    expect(f.messages().at(-1)?.content).toContain("能力说明重复了成员提示词");
    expect(JSON.stringify(f.messages())).not.toMatch(/global-editor-rule/i);
  } finally { f.close(); }
});

it("routes a private prompt through a short description and resumes a declined claim at reassignment", async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(async index => {
    if (index === 3) await hold;
    return [{description:"Event editor"}, oneTask, declineClaim, {memberId:"Research", reason:"Can cover"},
      acceptClaim, {result:"Final copy"}, oneApproval][index-1];
  }, "", {manualClaims:true, custom:true});
  try {
    configureBuiltinRole(f.dir, {id:"leader", promptMode:"append", promptText:"global-lead-rule"});
    const runId = (f.send("/分工 @Lead test-event-42").run as Data).id;
    await expect.poll(()=>f.requests.length).toBe(3);
    f.call("pause",{runId});
    release();
    await expect.poll(()=>f.messages().at(-1)?.content).toContain("拒绝认领");
    expect(f.requests[0]).toContain("specialist-private-rule");
    expect(f.requests[0]).not.toContain("test-event-42");
    expect(f.requests[1]).toContain("Event editor");
    expect(f.requests[2]).toContain("specialist-private-rule");
    expect(f.requests[2]).toContain("【任务认领】");
    f.call("resume",{runId});
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    expect(f.requests).toHaveLength(7);
    expect(f.requests[3]).toContain("Unavailable this week");
    expect(f.requests[4]).toContain("【任务认领】");
    expect(f.requests[5]).toContain("【执行任务】");
    expect(f.requests.map(r=>r.includes("global-lead-rule"))).toEqual([false,true,false,true,false,false,true]);
    expect(f.requests.map(r=>r.includes("specialist-private-rule"))).toEqual([true,false,true,false,false,false,false]);
    expect((f.state().steps as Data[]).map(s=>s.memberName))
      .toEqual(["Design","Lead","Design","Lead","Research","Research","Lead"]);
    f.call("accept",{runId});
    expect(f.state().state).toBe("accepted");
  } finally { release(); f.close(); }
});

it("requires a fresh plan after the acting leader's global instructions change", async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(async () => { await hold; return oneTask; });
  try {
    const runId = (f.send("/分工 @Lead write").run as Data).id;
    await expect.poll(()=>f.requests.length).toBe(1);
    f.call("pause",{runId});
    release();
    await expect.poll(()=>f.messages().at(-1)?.status).toBe("succeeded");
    configureBuiltinRole(f.dir, {id:"leader",promptMode:"override",promptText:"New approval criteria"});
    expect(()=>f.call("resume",{runId})).toThrow("已变化");
    expect(f.requests).toHaveLength(1);
  } finally { release(); f.close(); }
});

it("keeps a named developer read-only when leading a project team", async () => {
  const dir = mkdtempSync(join(tmpdir(),"relay-acting-lead-"));
  const f = await fixture(async index => [
    {summary:"Plan",delegations:[{memberId:"Research",task:"Write an invitation"}]},
    {result:"Welcome"}, oneApproval,
  ][index-1],dir);
  try {
    f.send("/分工 @Design coordinate the invitation");
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    for (const request of [f.requests[0],f.requests[2]]) {
      const {prompt,cwd,sandbox} = JSON.parse(request);
      expect(sandbox).toBe("read-only");
      expect(cwd).toContain("relay-team-turn-");
      expect(prompt).toContain("本轮兼任团队负责人");
      expect(prompt).toContain("可用于承接任务的项目工具：[]。允许承接指定文件写入：否");
    }
  } finally { f.close(); rmSync(dir,{recursive:true,force:true}); }
});

it("never treats an API with the developer role as a local tool runner", async () => {
  const dir = mkdtempSync(join(tmpdir(),"relay-no-tools-"));
  const f = await fixture(async () => ({summary:"Write",delegations:[
    {memberId:"Design",task:"generate notice",tools:["write"],files:["notice.md"]},
  ]}),dir,{apiOnly:true});
  try {
    f.send("/分工 @Lead create notice.md");
    await expect.poll(()=>f.state().state).toBe("failed");
    expect(f.messages().at(-1)?.error).toContain("权限");
    expect(f.requests).toHaveLength(1);
    expect(f.claims).toHaveLength(0);
  } finally { f.close(); rmSync(dir,{recursive:true,force:true}); }
});

it("retains the refusal and stops before writing if no other member has the required tools", async () => {
  const dir = mkdtempSync(join(tmpdir(),"relay-no-replacement-"));
  const f = await fixture(async i => i === 1 ? {summary:"Write",delegations:[
    {memberId:"Design",task:"write",tools:["write"],files:["notice.md"]},
  ]} : declineClaim,dir,{manualClaims:true});
  try {
    f.send("/分工 @Lead create notice.md");
    await expect.poll(()=>f.state().state).toBe("failed");
    expect(f.requests).toHaveLength(2);
    expect(JSON.parse(f.requests[1]).sandbox).toBe("read-only");
    expect(f.messages().at(-2)?.content).toContain(declineClaim.reason);
    expect(f.messages().at(-1)?.error).toContain("无符合条件的替补");
    expect(f.messages().at(-1)?.content).toMatch(/^任务 1 无符合条件的替补.*重新发起/);
  } finally { f.close(); rmSync(dir,{recursive:true,force:true}); }
});

it("stops before sharing a verbatim member prompt as a public profile", async () => {
  const f = await fixture(async () => ({description:" Specialist-PRIVATE-rule "}), "", {custom:true});
  try {
    f.send("/分工 @Lead test");
    await expect.poll(()=>f.state().state).toBe("failed");
    expect(f.requests).toHaveLength(1);
    expect(JSON.stringify(f.messages())).not.toMatch(/specialist-private-rule/i);
  } finally { f.close(); }
});

it("dispatches independent tasks together, resumes the join and recomputes only the affected work", async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => {release = resolve;});
  const sources: string[] = [];
  const summaries: string[] = [];
  const addresses: string[] = [];
  const reviews: string[] = [];
  const f = await fixture(async (_, raw) => {
    if (raw.includes("【团队规划】")) return {summary:"整理活动信息",delegations:[
      {memberId:"Research",task:"核对到会人数"},
      {memberId:"Design",task:"撰写含人数的摘要",dependsOn:[1]},
      {memberId:"Design",task:"整理活动地点"},
    ]};
    if (raw.includes("【逐项复核】")) {
      const first = reviews.push(raw) === 1;
      const checks = [first ? "到会人数缺少最新报名" : "最新人数已含补录名单","摘要与人数表一致","活动地点已明确"]
        .map((evidence,i)=>({task:i+1,version:first || i === 2 ? 1 : 2,status:first && i === 0 ? "revise" : "pass",evidence}));
      return first ? {decision:"revise",checks,summary:"需更新到会人数",revisions:[{task:1,feedback:"请加入补录名单"}]}
        : {decision:"approve",checks,summary:"北校区活动共43人到会",revisions:[]};
    }
    if (raw.includes("撰写含人数的摘要")) {
      summaries.push(raw);
      return {result:raw.includes("人数为43人") ? "摘要为43人" : "摘要为34人"};
    }
    if (raw.includes("整理活动地点")) {
      addresses.push(raw);
      await hold;
      return {result:"活动地点为北校区"};
    }
    sources.push(raw);
    await hold;
    return {result:sources.length === 1 ? "人数为34人" : "人数为43人"};
  });
  try {
    const runId = (f.send("/分工 @Lead 汇总活动信息").run as Data).id;
    await expect.poll(()=>[sources.length,addresses.length]).toEqual([1,1]);
    expect(f.claims).toHaveLength(2);
    expect(f.claims.every(r=>!r.includes("撰写含人数的摘要"))).toBe(true);
    f.call("pause",{runId});
    release();
    await expect.poll(()=>f.messages().filter(m=>String(m.content).includes("已完成任务")).length).toBe(2);
    expect(summaries).toHaveLength(0);
    f.call("resume",{runId});
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    expect(f.state()).toMatchObject({round:2,currentStep:13,maxSteps:13});
    expect([sources.length,addresses.length,summaries.length,reviews.length]).toEqual([2,1,2,2]);
    expect(summaries[0]).toContain("人数为34人");
    expect(summaries[1]).toContain("人数为43人");
    expect(summaries[1]).not.toContain("34人");
    expect(summaries[1]).not.toContain("北校区");
    expect(reviews[1]).toContain("摘要为43人");
    expect(reviews[1]).not.toContain("34人");
    expect(reviews[1]).toContain("北校区");
    expect(f.messages().at(-1)?.content).toContain("北校区活动共43人到会");
    f.call("accept",{runId});
    expect(f.state().state).toBe("accepted");
  } finally {release();f.close();}
});

it("rejects cyclic plans without starting any member", async () => {
  const f = await fixture(async () => ({summary:"错误计划",delegations:[
    {memberId:"Research",task:"核对数字",dependsOn:[2]},
    {memberId:"Design",task:"汇总数据",dependsOn:[1]},
  ]}));
  try {
    f.send("/分工 @Lead 汇总活动信息");
    await expect.poll(()=>f.state().state).toBe("failed");
    expect(f.messages().at(-1)?.error).toContain("循环依赖");
    expect(f.requests).toHaveLength(1);
    expect(f.claims).toHaveLength(0);
  } finally {f.close();}
});

it("previews transitive returns once and separates the hard cap from a temporary budget", ()=>{
  const jobs = [{dependsOn:[2,3]},{dependsOn:[4]},{dependsOn:[4]}, {}, {}];
  const preview = revisionPreview(jobs,[4,2],MAX_TEAM_CALLS - 9);
  expect(preview.affected).toEqual(new Set([1,2,3,4]));
  expect(preview.minimum).toBe(9);
  expect(preview.exceedsCap).toBe(false);
  expect(revisionPreview(jobs,[4],MAX_TEAM_CALLS - 8).exceedsCap).toBe(true);
  expect(revisionPreview(jobs,[],MAX_TEAM_CALLS).minimum).toBe(0);
});

it("does not retry an oversized plan as though it were missing", async()=>{
  const f = await fixture(async () => ({summary:"Seven assignments",
    delegations:Array.from({length:7},(_,i)=>({memberId:"Research",task:"Count "+i}))}));
  try {
    f.send("/分工 @Lead count");
    await expect.poll(()=>f.state().state).toBe("failed");
    expect(f.requests).toHaveLength(1);
    expect(f.claims).toHaveLength(0);
    expect(f.messages().at(-1)?.content).toContain("超过 6 项上限");
  } finally { f.close(); }
});

it("clarifies an empty plan exactly once before any claim and accounts for both calls", async()=>{
  const jobs = [{summary:"missing roster",delegations:[]},
    {summary:"one task",delegations:[{memberId:"Research",task:"Count"}]},
    {result:"43"}, {decision:"approve",summary:"43",revisions:[],
      checks:[{task:1,status:"pass",version:1,evidence:"17 + 26 equals 43"}]}];
  const f=await fixture(async n=>jobs[n-1]);
  try {
    f.send("/分工 @Lead count 17+26");
    await expect.poll(()=>f.state().state).not.toBe("running");
    expect(f.state()).toMatchObject({state:"awaiting_accept",teamCalls:{used:5}});
    expect(f.claims).toHaveLength(1);
    expect(f.requests[1]).toContain("上次没有可用的任务列表");
    expect(f.requests[1]).toContain("count 17+26");
    expect(f.messages().some(m=>String(m.content).includes("missing roster"))).toBe(true);
  } finally { f.close(); }
});

it("preserves the final reason on repeated unavailability without dispatching a worker",async()=>{
  const f=await fixture(async()=>({summary:"缺少照片",delegations:[]}));
  try {
    f.send("/分工 @Lead 完成图册");
    await expect.poll(()=>f.state().state).toBe("failed");
    expect(f.requests).toHaveLength(2);
    expect(f.claims).toHaveLength(0);
    expect(f.messages().at(-1)?.content).toContain("缺少照片");
  } finally { f.close(); }
});
