import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { saveAgent } from "./agents.js";
import { chatDispatch } from "./chat.js";
import { closeDatabase, type Data } from "./db.js";
import { createDirectThread, getDirectState, sendDirectMessage } from "./direct.js";
import { createGroup } from "./groups.js";
import { readRecentLogs } from "./logger.js";
import { remoteMethods } from "./remoteRpcPolicy.js";
import { bindReviewChannel, dispatch } from "./server.js";

let dir: string;
afterEach(() => {
  vi.unstubAllGlobals();
  bindReviewChannel("");
  closeDatabase(dir);
  rmSync(dir, {recursive:true,force:true});
});

async function fixture() {
  dir = mkdtempSync(join(tmpdir(),"relay-input-rpc-"));
  const requests: Data[][] = [];
  vi.stubGlobal("fetch", async (_url:string, options:RequestInit) => {
    requests.push(JSON.parse(String(options.body)).messages);
    return Response.json({choices:[{message:{content:"response-" + requests.length}}]});
  });
  const agent = await saveAgent(dir,{name:"Test",kind:"openai_compat",endpoint:"http://localhost:1",model:"example"});
  bindReviewChannel("desktop");
  return {agent,requests};
}

it("shows each member the actual ordered request only through the local desktop channel", async () => {
  const {agent, requests} = await fixture();
  const {id:groupId} = createGroup(dir,{name:"Review",members:["One","Two"].map(displayName=>({
    displayName,agentId:agent.id,role:"general",
  }))});
  const state = () => chatDispatch(dir,"chat.state",{groupId});
  const content = "@One @Two " + "long handoff ".repeat(100) + "end-marker";
  chatDispatch(dir,"chat.send",{groupId,mode:"chat",content});
  await expect.poll(()=>(state().activeRun as Data).state).toBe("accepted");
  const replies = (state().messages as Data[]).filter(m=>m.senderKind==="agent");
  expect(replies).toHaveLength(2);
  expect(JSON.stringify(state())).not.toContain("本轮先前发言");
  for (const [i,msg] of replies.entries()) {
    const params = {kind:"group", ownerId:groupId, messageId:msg.id};
    for (const extra of [{},{_reviewKey:"wrong"},...([true,false].map(_remoteWrite=>({_reviewKey:"desktop",_remoteWrite})))])
      await expect(dispatch(dir,"agent.input",{...params,...extra})).rejects.toThrow("桌面");
    const result = await dispatch(dir,"agent.input",{...params,_reviewKey:"desktop"});
    expect(result.input).toEqual({
      agentKind:"openai_compat",model:"example",redacted:false,resumed:false,
      messages:requests[i].map(m=>({...m,imageCount:0})),
    });
    expect(JSON.stringify(result)).toContain("end-marker");
    expect(JSON.stringify(result).includes("response-1")).toBe(i===1);
  }
  for (const direct of [false,true]) expect(remoteMethods(direct).has("agent.input")).toBe(false);
  expect(JSON.stringify(readRecentLogs(dir))).not.toContain("end-marker");
});

it("persists the exact private turn with its prior reply across reload without copying transport secrets", async () => {
  const {agent, requests} = await fixture();
  const thread = createDirectThread(dir,{agentId:agent.id,systemPrompt:"Private role"});
  const threadId = String(thread.id);
  for (const content of ["first","second"]) {
    sendDirectMessage(dir,{threadId,content,_secret:"do-not-copy-this"});
    await expect.poll(()=>getDirectState(dir,threadId).streaming).toBe(false);
  }
  closeDatabase(dir);
  const messages = getDirectState(dir,threadId).messages as Data[];
  const result = await dispatch(dir,"agent.input",{
    kind:"direct",ownerId:threadId,messageId:messages.at(-1)?.id,_reviewKey:"desktop",
  });
  expect(requests[1].map(m=>m.content)).toEqual(["Private role","first","response-1","second"]);
  expect(result.input).toMatchObject({messages:requests[1].map(m=>({...m,imageCount:0}))});
  expect(JSON.stringify(result)).not.toContain("do-not-copy-this");
});
