import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { saveAgent } from "./agents.js";
import { chatDispatch } from "./chat.js";
import { type Data, closeDatabase } from "./db.js";
import { createGroup } from "./groups.js";

const plan = {summary: "Two sections", delegations: [
  {memberId: "Research", task: "Evidence"}, {memberId: "Design", task: "Launch"},
]};
const checks = [{task:1,evidence:"主题已核对"},{task:2,evidence:"已核对报名要求"}];
const pages = (title: string) => ({claimed: true, pages: [{title, points:["A & B"]}]});
const revise = {checks, decision: "revise", summary: "Needs work", revisions: [{task: 2, feedback: "Add dates"}]};
const approve = {checks, decision: "approve", summary: "Complete", title:"Approved deck", revisions: []};

async function fixture(response: (index:number, request:string) => Promise<unknown>, workspacePath = "") {
  const dir = mkdtempSync(join(tmpdir(), "relay-team-"));
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const output = await response(requests.push(raw),raw);
    res.writeHead(200, {"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(output)}}]}));
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("missing port");
  const agent = await saveAgent(dir, {kind:"openai_compat", name:"API", model:"local", endpoint:"http://127.0.0.1:" + addr.port});
  const group = createGroup(dir, {name:"Group", workspacePath, members:["Research","Lead","Design"].map(displayName => ({
    displayName, role:displayName === "Design" ? "developer" : "general", agentId:agent.id,
  }))});
  const call = (method:string, args:Data = {}) => chatDispatch(dir,"chat." + method, {groupId:group.id, ...args});
  const send = (content="/PPT @Lead 示例 @Research @Design") => call("send", {mode:"team", commandId:"brief", content});
  const state = () => call("state").activeRun as Data;
  const messages = (args:Data = {}) => call("state",args).messages as Data[];
  return {requests, call, send, state, messages, close: () => {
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
    expect(f.state()).toMatchObject({round:2, maxRounds:3, currentStep:6, maxSteps:6});
    expect((f.state().steps as Data[]).map(s=>s.memberName)).toEqual(["Lead","Research","Design","Lead","Design","Lead"]);
    expect(f.requests).toHaveLength(6);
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

it("fails closed on refusal, with no approval or attachment", async () => {
  const f = await fixture(async index => index === 1 ? plan : {claimed:false});
  try {
    const runId = (f.send().run as Data).id;
    await expect.poll(()=>f.state().state).toBe("failed");
    expect(f.requests.length).toBe(2);
    expect(f.messages().some(m=>m.presentation)).toBe(false);
    expect(()=>f.call("accept",{runId})).toThrow();
  } finally { f.close(); }
});

it("does not publish a late approval after stop", async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(async index => {
    if (index === 4) await hold;
    return [plan, pages("Evidence"), pages("Launch"), approve][index - 1];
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
    if (index === 6) return {decision:"approve", checks, revisions:[], summary:final};
    return {claimed:true, result:raw.includes("Evidence") ? research : index === 5 ? "new copy" : "old copy"};
  });
  try {
    expect(() => f.send("/分工 @Unknown 请 @Lead 分工")).toThrow("负责人");
    const sent = f.send("/分工 @Lead 请 @Research 查证并由 @Design 起草");
    expect(sent.targets).toEqual(["Lead"]);
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    expect(f.state()).toMatchObject({round:2, maxRounds:3, currentStep:6, maxSteps:6});
    expect((f.state().steps as Data[]).map(s=>s.memberName)).toEqual(["Lead","Research","Design","Lead","Design","Lead"]);
    expect(f.requests).toHaveLength(6);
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

it.each(["missing", "extra", "revised", "stale"])("checks real workspace outputs through acceptance (%s)", async scenario => {
  const dir = mkdtempSync(join(tmpdir(),"relay-writable-"));
  const path = join(dir,"报告.md");
  const f = await fixture(async index => {
    if (index === 1) return {summary:"Write", delegations:[{memberId:"Design",task:"Create report",files:["报告.md"]}]};
    if (index === 2 || index === 4) {
      if (scenario !== "missing") writeFileSync(path,index === 2 ? "真实初稿" : "真实终稿");
      return {claimed:true,result:"已提交"};
    }
    const evidence = [checks[0]];
    if (scenario === "extra") writeFileSync(path,"复核时已被更改");
    if (scenario === "revised" && index === 3)
      return {...revise, checks:evidence, revisions:[{task:1, feedback:"补充时限"}]};
    return {...approve,checks:evidence};
  }, dir);
  try {
    const sent = f.send("@Lead 交给 @Design 写入报告.md");
    const runId = (sent.run as Data).id;
    if (scenario === "missing" || scenario === "extra") {
      await expect.poll(()=>f.state().state).toBe("failed");
      expect(f.messages().some(m=>String(m.content).includes("复核通过"))).toBe(false);
      expect(()=>f.call("accept",{runId})).toThrow();
      return;
    }
    await expect.poll(()=>f.state().state).toBe("awaiting_accept");
    expect(f.requests[2]).toContain("真实初稿");
    expect(f.state().artifacts).toMatchObject([{kind:"file",path:"报告.md"}]);
    if (scenario === "revised") {
      expect(f.requests[4]).toContain("真实终稿");
      expect(f.requests[4]).not.toContain("真实初稿");
      f.call("accept",{runId});
    } else {
      writeFileSync(path,"验收前已变化");
      expect(()=>f.call("accept",{runId})).toThrow("变化");
    }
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

it.each(["no-base","untracked","staged","ignored","out-of-scope","tracked"])("checks Git workspace scope before file delivery (%s)", async scenario => {
  const dir = mkdtempSync(join(tmpdir(),"relay-team-git-"));
  const git = (...args: string[]) => execFileSync("git",args,{cwd:dir,stdio:"ignore"});
  git("init","-q");
  const report = join(dir,"report.md");
  if (scenario !== "no-base") {
    if (scenario === "tracked") {
      writeFileSync(report,"old");
      git("add","report.md");
    }
    git("-c","user.name=Fixture","-c","user.email=fixture@example.org","commit","--allow-empty","-qm","seed");
  }
  if (scenario === "ignored") writeFileSync(join(dir,".gitignore"),"report.md");
  if (["untracked","ignored","staged"].includes(scenario)) writeFileSync(report,"user work");
  if (scenario === "staged") git("add","report.md");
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
      await expect.poll(()=>f.state().state).toBe("awaiting_accept");
      expect(f.requests[2]).toContain("new content");
      f.call("accept",{runId});
    } else {
      await expect.poll(()=>f.state().state).toBe("failed");
      expect(f.requests).toHaveLength(scenario === "out-of-scope" ? 2 : 1);
      expect(()=>f.call("accept",{runId})).toThrow();
    }
  } finally {
    f.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
