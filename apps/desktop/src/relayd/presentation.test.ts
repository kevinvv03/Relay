import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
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
const pages = (title: string) => ({claimed: true, pages: [{title, points:["A & B"]}]});
const revise = {decision: "revise", summary: "Needs work", revisions: [{task: 2, feedback: "Add dates"}]};
const approve = {decision: "approve", summary: "Complete", title:"Approved deck", revisions: []};

async function fixture(response: (index:number) => Promise<unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "relay-ppt-"));
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const output = await response(requests.push(raw));
    res.writeHead(200, {"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(output)}}]}));
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("missing port");
  const agent = await saveAgent(dir, {kind:"openai_compat", name:"API", model:"local", endpoint:"http://127.0.0.1:" + addr.port});
  const group = createGroup(dir, {name:"Slides", workspacePath:"", members:["Research","Lead","Design"].map(displayName => ({
    displayName, role:displayName === "Design" ? "developer" : "general", agentId:agent.id,
  }))});
  const call = (method:string, args:Data = {}) => chatDispatch(dir,"chat." + method, {groupId:group.id, ...args});
  const send = () => call("send", {mode:"team", commandId:"brief", content:"/PPT @Lead 示例 @Research @Design"});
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
