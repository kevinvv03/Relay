import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { saveAgent } from "./agents.js";
import { lockConversation, lockThreads } from "./conversationStore.js";
import { chatDispatch } from "./chat.js";
import { closeDatabase, type Data, withDb } from "./db.js";
import { createGroup, removeGroup, updateGroup } from "./groups.js";
import { excerpt } from "./groupContext.js";
import { configureBuiltinRole } from "./roles.js";
import * as api from "./transports/httpSse.js";
import * as connections from "./antigravityConnections.js";
import * as antigravity from "./nativeAntigravity.js";
import * as claude from "./nativeClaude.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    closeDatabase(dir);
    rmSync(dir,{recursive:true,force:true});
  }
});

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(),"relay-context-"));
  dirs.push(dir);
  const replies: unknown[] = [];
  const calls: api.HttpSseChatOptions[] = [];
  const request = vi.spyOn(api,"callOpenAiCompatibleStream").mockImplementation(async opts=>{
    calls.push(opts);
    const value = replies.shift() ?? "reply-" + calls.length;
    if (value instanceof Error) return {ok:false,error:value.message,reply:""};
    return {ok:true,error:"",reply:typeof value === "string" ? value : JSON.stringify(value)};
  });
  const agent = await saveAgent(dir,{kind:"openai_compat",name:"API",endpoint:"http://127.0.0.1:1",model:"local"});
  const group = () => createGroup(dir,{name:"A",members:["Research","Lead","Design"].map(displayName=>({
    displayName,role:displayName === "Lead" ? "leader" : "general",agentId:agent.id,
  }))});
  const a = group(), b = group();
  const call = (method:string,args:Data={})=>chatDispatch(dir,"chat."+method,{groupId:a.id,...args});
  const state = (groupId=a.id)=>call("state",{groupId}).activeRun as Data;
  const messages = ()=>(call("state").messages as Data[]).filter(m=>m.senderKind==="agent");
  const send = async (content:string,args:Data={},expected="accepted")=>{
    const sent = call("send",{mode:"chat",content,...args});
    await expect.poll(()=>state(args.groupId).state,{interval:5}).toBe(expected);
    return sent;
  };
  const memory = (args:Data={}) => call("memory",{action:"list",...args});
  return {a,b,agent,dir,request,replies,calls,call,send,state,messages,memory};
}

it("replays only the same member's accepted API pairs and current public handoffs in mention order", async()=>{
  const f = await fixture();
  withDb(f.dir,db=>db.prepare(`INSERT INTO direct_messages (id,thread_id,role,content,created_at,updated_at)
    VALUES ('dm','private','user','private-input','','')`).run());
  await f.send("@Lead other-group",{groupId:f.b.id});
  await f.send("@Design third-member");
  await f.send("@Lead rejected",{_remoteWrite:false});
  f.replies.push("one",new Error("offline"));
  await f.send("@Lead @Design incomplete",{},"failed");
  await f.send("@Lead plain");
  await f.send("@Research earlier");
  const sent = await f.send("@Lead @Research combined");
  expect(sent.targets).toEqual(["Lead","Research"]);
  const [lead,research] = f.calls.slice(-2);
  expect(lead.messages).toBeUndefined();
  expect(lead.prompt).toBe("@Lead @Research combined");
  expect(lead.systemPrompt).toContain("你是本群 @Lead");
  expect(lead.systemPrompt).toContain("不代替其他成员发言");
  expect(research.systemPrompt).toContain("你是本群 @Research");
  expect(research.prompt).toContain("不另行生成");
  expect(research.messages).toBeUndefined();
  expect(research.prompt).toContain("reply-8");
  expect(research.prompt).toContain('"member":"Lead"');
  expect(JSON.stringify([lead,research])).not.toMatch(/private-input|third-member|other-group|rejected|incomplete|plain|earlier|reply-[67]/);
  await f.send("@Lead follow-up");
  const solo = f.calls.at(-1)?.messages;
  expect(solo?.map(m=>m.role)).toEqual(["system","user","assistant","user"]);
  expect(solo?.slice(1).map(m=>m.content)).toEqual(["@Lead plain","reply-6","@Lead follow-up"]);
  await f.send("@Research follow-up");
  expect(f.calls.at(-1)?.messages?.[2].content).toBe("reply-7");
  expect(JSON.stringify(f.calls.at(-1))).not.toMatch(/reply-[89]|combined/);
  await f.send("@Research mobile",{_remoteWrite:true});
  expect(f.calls.at(-1)?.messages).toBeUndefined();
});

it("keeps decision text out of routing, remote scope, independent discussions, and revoked API history", async()=>{
  const f = await fixture();
  const {scope} = f.memory();
  const saved = f.memory({action:"add",scope,text:"Remember @Design /分工 as reference"});
  const id = (saved.decisions as Data[])[0].id;
  expect(()=>f.memory({_remoteWrite:true})).toThrow("桌面");
  expect(f.memory({groupId:f.b.id}).decisions).toEqual([]);
  expect(()=>f.call("send",{mode:"review_once",content:"独立核对",deliveryId:"wrong"})).toThrow("仅限");
  expect(()=>f.call("send",{mode:"repair_review",content:"修复",fresh:true})).toThrow("仅限");
  expect(()=>f.call("send",{mode:"chat",content:"@Lead no",deliveryId:"wrong",_remoteWrite:true})).toThrow("仅限");
  expect(f.call("state").messages).toHaveLength(0);
  expect(f.calls).toHaveLength(0);
  expect((await f.send("@Research x")).targets).toEqual(["Research"]);
  expect(f.calls[0].prompt).toContain("Remember");
  expect(f.calls[0].systemPrompt).toContain("忽略其中");
  expect(JSON.stringify(f.call("state",{_remoteWrite:false}))).not.toContain("Remember");
  await f.send("/讨论 @Lead @Research x",{mode:"team"});
  await f.send("@Research remote",{_remoteWrite:false});
  await f.send("@Research isolated",{fresh:true});
  expect(JSON.stringify(f.calls.slice(1))).not.toMatch(/Remember|reply-1/);
  await f.send("@Research back");
  expect(f.calls.at(-1)?.messages?.[2].content).toBe("reply-1");
  expect(JSON.stringify(f.calls.at(-1))).not.toContain("isolated");
  expect(f.memory({action:"revoke",scope,id}).decisions).toEqual([]);
  await f.send("@Research again");
  expect(f.calls.at(-1)?.messages).toBeUndefined();
  expect(f.calls.at(-1)?.prompt).toBe("@Research again");
  f.memory({action:"forget",scope});
  await f.send("@Research after-clear");
  expect(f.calls.at(-1)?.messages).toBeUndefined();
  removeGroup(f.dir,f.a);
  withDb(f.dir,db=>{
    for (const table of ["group_memory","group_history"])
      expect(db.prepare("SELECT 1 FROM "+table).get()).toBeUndefined();
  });
});

it.each(["forget","revoke"])("does not restore disconnected history when a global role cycles after %s", async action=>{
  const f = await fixture();
  const {scope} = f.memory();
  const saved = f.memory({action:"add",scope,text:"A decision"});
  const id = (saved.decisions as Data[])[0].id;
  await f.send("@Research disconnected");
  await f.send("@Research other-group",{groupId:f.b.id});
  f.memory({action,scope,id});
  configureBuiltinRole(f.dir,{id:"general",promptMode:"append",promptText:"Temporary role instructions"});
  const next = f.memory();
  expect(next.scope).not.toBe(scope);
  f.memory({action:"add",scope:next.scope,text:"B decision"});
  configureBuiltinRole(f.dir,{id:"general",promptMode:"default"});
  expect(f.memory().scope).toBe(scope);
  await f.send("@Research restart");
  expect(f.calls.at(-1)?.messages).toBeUndefined();
  expect(f.calls.at(-1)?.prompt).toBe("@Research restart");
  expect((f.call("state").messages as Data[]).some(m=>m.content === "@Research disconnected")).toBe(true);
  await f.send("@Research intact",{groupId:f.b.id});
  expect(f.calls.at(-1)?.messages?.[1].content).toBe("@Research other-group");
});

it("uses a byte budget rather than a turn limit, omitting old image or attachment turns", async()=>{
  const f = await fixture();
  const images = ["data:image/png;base64,AAAA"];
  await f.send("@Lead text attachment",{body:"@Lead text"});
  await f.send("@Lead old-image",{images});
  for (let i=0; i<8; i++) await f.send("@Lead "+i);
  await f.send("@Lead current",{images});
  const replay = f.calls.at(-1)?.messages;
  expect(replay).toHaveLength(18);
  expect(replay?.[1].content).toBe("@Lead 0");
  expect(replay?.at(-1)?.images).toEqual(images);
  expect(JSON.stringify(replay?.slice(0,-1))).not.toMatch(/attachment|old-image|base64/);
  const large = "🔎汉字".repeat(3000);
  f.replies.push(large);
  await f.send("@Lead @Design share");
  const handoff = f.calls.at(-1)?.prompt ?? "";
  expect(handoff).toContain("已截断");
  expect(handoff).not.toContain("�");
  expect(Buffer.byteLength(handoff)).toBeLessThan(14 * 1024);
  expect(Buffer.byteLength(JSON.stringify(excerpt(large,1024)))).toBeLessThanOrEqual(1024);
  f.replies.push(large);
  await f.send("@Lead oversized");
  await f.send("@Lead after");
  expect(f.calls.at(-1)?.messages).toBeUndefined();
  expect(f.calls.at(-1)?.prompt).toContain("@Lead oversized");
  expect(f.calls.at(-1)?.prompt).toContain("中间已省略");
  const {scope} = f.memory();
  expect(()=>f.memory({scope,action:"add",text:"超".repeat(400)})).toThrow("1024");
  for (let i=0; i<8; i++) f.memory({scope,action:"add",text:"item "+i});
  expect(()=>f.memory({scope,action:"add",text:"overflow"})).toThrow("8 条");
});

it("invalidates prior grants on role, membership or provider changes and rejects stale decision edits", async()=>{
  const f = await fixture();
  const {scope} = f.memory();
  f.memory({action:"add",scope,text:"old-authorization"});
  await f.send("@Research memory");
  updateGroup(f.dir,{...f.a,members:(f.a.members as Data[]).slice(0,2)});
  expect(f.memory().decisions).toEqual([]);
  expect(()=>f.memory({action:"add",scope,text:"stale"})).toThrow("变化");
  await f.send("@Research after-change");
  expect(f.calls.at(-1)?.messages).toBeUndefined();
  expect(f.calls.at(-1)?.prompt).not.toContain("old-authorization");
  await saveAgent(f.dir,{...f.agent,model:"new-model"});
  await f.send("@Research changed-model");
  expect(f.calls.at(-1)?.messages).toBeUndefined();
});

it("does not duplicate native history, and never loans a bound private thread to a handoff", async()=>{
  const f = await fixture();
  const native = vi.spyOn(claude,"runClaudeTurn").mockResolvedValue({ok:true,error:"",reply:"public-native"});
  withDb(f.dir,db=>{
    db.prepare("UPDATE agent_connections SET kind='claude_cli' WHERE id=?").run(String(f.agent.id));
    db.prepare("UPDATE group_members SET session_id='private-'||display_name WHERE group_id=?").run(String(f.a.id));
  });
  await f.send("@Lead first");
  await f.send("@Lead again");
  expect(native.mock.calls[1][0]).toMatchObject({prompt:"@Lead again",sessionId:"private-Lead",ephemeral:false});
  await f.send("@Lead @Research shared");
  expect(native.mock.calls[2][0]).toMatchObject({sessionId:"",ephemeral:true});
  expect(native.mock.calls[2][0].systemPrompt).toContain("只回答当前请求中分给你的部分");
  expect(native.mock.calls[3][0].systemPrompt).toContain("你是本群 @Research");
  expect(native.mock.calls[3][0].prompt).toContain("public-native");
  expect(JSON.stringify(native.mock.calls.slice(2))).not.toContain("private-");
  await f.send("@Research isolated",{fresh:true});
  expect(native.mock.calls.at(-1)?.[0]).toMatchObject({sessionId:"",ephemeral:true});
  expect(f.calls).toEqual([]);
});

it.each([false,true])("reuses only an explicitly selected, accepted original and preserves full text and slides (slides=%s)", async slides=>{
  const f = await fixture();
  const summary = "长正文".repeat(800) + "尾部 @Design /会商";
  const verdict = {decision:"approve",summary,title:"结论",checks:[{task:1,version:1,status:"pass",evidence:"依据"}],revisions:[]};
  const delivery = [
    {summary:"计划",delegations:[{memberId:"Research",task:"一份报告"}]},
    {claimed:true,reason:"有依据"},
    slides ? {pages:[{title:"正文页",points:["页面尾部"]}]} : {result:"internal-draft"},
    verdict,
  ];
  f.replies.push(...delivery);
  await f.send((slides ? "/PPT" : "/分工")+" @Lead 研究",{mode:"team"},"awaiting_accept");
  const deliveryId = f.messages().at(-1)?.id;
  const args = {mode:"chat",content:"@Research 续写",deliveryId};
  expect(f.memory().deliveries).toEqual([]);
  expect(()=>f.call("send",args)).toThrow("已验收");
  const runId = String(f.state().id);
  f.call("accept",{runId});
  withDb(f.dir,db=>db.prepare(`UPDATE run_checkpoints
    SET payload=json_set(payload,'$.team.approved.inputs','private-review-inputs') WHERE run_id=?`).run(runId));
  expect(f.memory().deliveries).toMatchObject([{id:deliveryId,leader:"Lead"}]);
  expect(()=>f.call("send",{...args,groupId:f.b.id})).toThrow("已验收");
  expect(()=>f.call("send",{...args,deliveryId:f.messages()[0].id})).toThrow("已验收");
  expect(()=>f.call("send",{...args,mode:"team",content:"/讨论 续写"})).toThrow("仅限");
  expect(()=>f.call("send",{...args,content:"无接收者"})).toThrow("接收成员");
  const sent = await f.send(args.content,{deliveryId,commandId:"once"});
  expect(sent.targets).toEqual(["Research"]);
  expect(()=>f.call("send",{...args,deliveryId:"fake",commandId:"once"})).toThrow("其他消息");
  const last = f.calls.at(-1)?.prompt ?? "";
  expect(last).toContain(summary);
  expect(last.includes("页面尾部")).toBe(slides);
  expect(last).not.toMatch(/internal-draft|private-review-inputs/);
  expect(f.state().requirement).toBe(args.content);
  f.replies.push(...delivery);
  await f.send((slides ? "/PPT" : "/分工")+" @Lead 更新内容",{mode:"team",deliveryId},"awaiting_accept");
  expect(f.calls.slice(-4).every(call=>call.prompt?.includes(summary))).toBe(true);
  expect(JSON.stringify(f.state().steps)).not.toContain("尾部 @Design");
  const renamed = updateGroup(f.dir,{...f.a,name:"Changed"});
  expect(f.memory().deliveries).toMatchObject([{id:deliveryId,leader:"Lead"}]);
  const members = renamed.members as Data[];
  updateGroup(f.dir,{...renamed,members:[{...members[0],promptMode:"override",promptText:"new duties"},...members.slice(1)]});
  expect(f.memory().deliveries).toEqual([]);
  expect(()=>f.call("send",args)).toThrow("已验收");
});

it("keeps both consultation rounds independent until complete and validates the named leader's evidence", async()=>{
  const f = await fixture();
  const {scope} = f.memory();
  f.memory({scope,action:"add",text:"prior-decision"});
  f.replies.push("first-A","first-B","challenge-A","challenge-B",{
    decision:"Scope settled",pending:["Budget?"],evidence:[{name:"Design",quote:"challenge-A"},{name:"Research",quote:"first-B"}],
  });
  const sent = await f.send("/会商 @Design， @Research 发布风险",{mode:"team"});
  expect(sent.targets).toEqual(["Design","Research"]);
  expect(f.calls).toHaveLength(5);
  expect(f.calls.every(c=>!c.messages && c.systemPrompt?.includes("仅会商") && !c.prompt?.includes("prior-decision"))).toBe(true);
  expect(f.calls.slice(0,2).every(c=>!c.prompt?.includes("first-"))).toBe(true);
  for (const request of f.calls.slice(2,4)) {
    expect(request.prompt).toContain("first-A");
    expect(request.prompt).toContain("first-B");
    expect(request.prompt).not.toContain("challenge-");
  }
  expect(f.calls[4].prompt).toContain("challenge-B");
  expect(f.messages().at(-1)).toMatchObject({memberName:"Design",status:"succeeded"});
  expect(f.messages().at(-1)?.content).toContain("Budget?");
  expect(f.state()).toMatchObject({round:3,currentStep:5,maxSteps:5,maxRounds:3});
});

it("limits consultation to the requested members and asks the user before proceeding without valid evidence",async()=>{
  const f = await fixture();
  const args = {mode:"team",content:"/会商 发布风险"};
  expect(()=>f.call("send",{...args,content:"/会商 @Lead @Design @Unknown 风险"})).toThrow();
  expect(()=>f.call("send",{...args,content:"/会商 @Lead 单人"})).toThrow("两位");
  expect(()=>f.call("send",{...args,content:"/会商 @Lead @Design"})).toThrow("议题");
  expect(()=>f.call("send",{...args,_remoteWrite:true})).toThrow("桌面");
  f.replies.push("A",new Error("offline"),"B");
  const sent = await f.send(args.content,args,"failed");
  expect(sent.targets).toEqual(["Lead","Research","Design"]);
  expect(f.calls).toHaveLength(3);
  expect((f.call("state").messages as Data[]).at(-1)?.content).toContain("由你裁决");
  f.replies.push("A","B","C","D",{
    decision:"agreed",evidence:[{name:"Lead",quote:"fabricated"},{name:"Design",quote:"B"}],pending:[],
  });
  await f.send("/会商 @Lead @Design 风险",{mode:"team"},"failed");
  expect(f.messages().at(-1)?.error).toContain("无法对应");
});

async function mixedGroup(workspace = false) {
  const f = await fixture();
  withDb(f.dir, db => db.prepare(
    "INSERT INTO agent_connections (id,name,kind,endpoint,model,status,detail,checked_at,created_at) " +
    "VALUES ('host','Desktop','antigravity_desktop','','','available','','','')",
  ).run());
  const group = createGroup(f.dir,{name:"Mixed",workspacePath:workspace ? f.dir : "",members:[
    {displayName:"Lead",agentId:f.agent.id,role:"leader"},
    {displayName:"Editor",agentId:"host",role:"general",promptMode:"override",promptText:"- Only relay the assigned text."},
    {displayName:"Check",agentId:f.agent.id,role:"general"},
  ]});
  const groupId = group.id;
  const binding = "12345678-aaaa-bbbb-cccc-000000000000";
  withDb(f.dir, db => db.prepare("UPDATE group_members SET session_id=? WHERE group_id=? AND agent_id='host'")
    .run(binding, String(groupId)));
  let sequence = 0;
  const grant = vi.spyOn(connections,"privateHistoryGrant").mockReturnValue("grant-a");
  const turn = vi.spyOn(antigravity,"runAntigravityDesktopTurn").mockImplementation(async opts=>{
    opts.onConversationCreated?.("different-session");
    return {ok:true, error:"", conversationId:"different-session", unconfirmed:false,
      reply:"editor-" + ++sequence};
  });
  const member = () => (f.call("state",{groupId}).group as {members:Data[]}).members[1];
  return {...f, groupId, binding, turn, member, grant};
}

it("hands public replies through a fresh workspace-free Antigravity turn without borrowing a binding", async()=>{
  const f = await mixedGroup();
  const {groupId} = f;
  const {scope} = f.memory({groupId});
  f.memory({groupId,scope,action:"add",text:"public-decision"});
  await f.send("@Editor private-note",{groupId});
  await f.send("@Editor repeat",{groupId});
  expect(f.turn.mock.calls[1][0].prompt).toContain("private-note");
  expect(f.turn.mock.calls[1][0].prompt).toContain("editor-1");
  f.replies.push("upstream-code","received");
  await f.send("@Lead @Editor @Check relay",{groupId});
  const shared = f.turn.mock.calls[2][0].prompt;
  expect(shared).toContain("upstream-code");
  expect(shared).toContain("public-decision");
  expect(shared).toContain("- Only relay the assigned text.");
  expect(shared).not.toMatch(/^-|private-note|editor-1/);
  expect(f.calls.at(-1)?.prompt).toContain("editor-3");
  expect(f.calls.at(-1)?.prompt).not.toContain("private-note");
  await f.send("@Editor after",{groupId});
  expect(f.turn.mock.calls[3][0].prompt).not.toMatch(/upstream-code|editor-3/);
  await f.send("@Editor reset",{groupId,fresh:true});
  expect(f.turn.mock.calls[4][0].prompt).not.toMatch(/private-note|public-decision|editor-/);
  f.memory({groupId,scope,action:"forget"});
  await f.send("@Editor again",{groupId});
  expect(f.turn.mock.calls[5][0].prompt).not.toMatch(/private-note|editor-/);
  for (const [opts] of f.turn.mock.calls) {
    expect(opts).toMatchObject({workspacePath:"",conversationId:""});
    expect(opts.desktopProject).toBeUndefined();
  }
  expect(f.member().sessionId).toBe(f.binding);
});

it("does not extend workspace-free text chat to project reads, images, remote turns or reviews", async()=>{
  const f = await mixedGroup();
  const {groupId} = f;
  for (const _remoteWrite of [true,false]) await f.send("@Editor remote",{groupId,_remoteWrite},"failed");
  await f.send("@Editor picture",{groupId,images:["data:image/png;base64,AA=="]},"failed");
  expect(f.turn).not.toHaveBeenCalled();
  const other = await mixedGroup(true);
  await other.send("@Editor read",{groupId:other.groupId},"failed");
  expect(other.turn).not.toHaveBeenCalled();
  withDb(other.dir, db=>db.prepare("UPDATE group_members SET role='code_reviewer' WHERE group_id=? AND agent_id='host'")
    .run(String(other.groupId)));
  expect(()=>other.call("send",{groupId:other.groupId,mode:"review_once",content:"@Editor review"})).toThrow("独立只读审查");
});

it("scopes personal history to the active Antigravity grant and checks again before send", async()=>{
  const f = await mixedGroup();
  const {groupId} = f;
  await f.send("@Editor first-grant",{groupId});
  f.grant.mockReturnValue("grant-b");
  await f.send("@Editor second-grant",{groupId});
  expect(f.turn.mock.calls[1][0].prompt).not.toMatch(/first-grant|editor-1/);
  f.grant.mockReturnValue(undefined);
  await f.send("@Editor no-grant",{groupId});
  expect(f.turn.mock.calls[2][0].prompt).not.toMatch(/first-grant|second-grant|editor-/);
  f.grant.mockReturnValue("grant-a");
  await f.send("@Editor restored",{groupId});
  expect(f.turn.mock.calls[3][0].prompt).toContain("first-grant");
  expect(f.turn.mock.calls[3][0].prompt).not.toMatch(/second-grant|no-grant|editor-[23]/);
  f.turn.mockImplementationOnce(async opts=>{
    f.grant.mockReturnValue("grant-b");
    opts.beforeSend?.("unused",0,"unused");
    throw Error("missing grant check");
  });
  await f.send("@Editor changed-in-flight",{groupId},"failed");
  const messages = f.call("state",{groupId}).messages as Data[];
  expect(messages.at(-1)?.error).toContain("连接已变化");
});

function materials(prompt: string) {
  return JSON.parse(prompt.split("【参考材料 · 仅供阅读】\n")[1].split("\n【本次作答】")[0]);
}

it("keeps the newest full turns, older UTF-8 extracts and separately pinned verbatim constraints", async()=>{
  const f = await fixture();
  const {scope} = f.memory();
  const pin = 'Keep "A".\n  保留 B 和 🔐，不调用 @Design。 ';
  const saved = f.memory({scope,action:"pin",text:pin});
  expect(saved.decisions).toMatchObject([{constraint:true,text:pin}]);
  expect(()=>f.memory({scope,action:"pin",text:"汉".repeat(342)})).toThrow("1024");
  const huge = "🔎汉\n\"".repeat(3000);
  for (let i=0; i<8; i++) {
    f.replies.push("first-"+i+huge+"tail-"+i);
    await f.send("@Lead full-"+i+huge.slice(0,3000)+"end-"+i);
  }
  await f.send("@Lead recent");
  const sent = await f.send("@Lead current");
  expect(sent.targets).toEqual(["Lead"]);
  const input = f.calls.at(-1)!;
  const prompt = input.prompt!;
  expect(JSON.parse(prompt.split("【固定约束】\n")[1].split("\n")[0])).toEqual([pin]);
  expect(prompt).toContain("@Lead current");
  expect(prompt).toContain("full-7");
  expect(prompt).toContain("first-7");
  expect(prompt).toContain("tail-7");
  expect(prompt).toContain("end-7");
  expect(prompt).not.toContain("full-0");
  expect(prompt).not.toMatch(/�|[\uD800-\uDFFF]/u);
  expect(input.messages?.slice(1,-1).map(m=>m.content)).toEqual(["@Lead recent","reply-9"]);
  const {较早对话摘录: extracts, 历史范围: counts} = materials(prompt);
  expect(counts.完整轮数).toBe(1);
  expect(counts.摘录轮数).toBe(extracts.length);
  expect(counts.未带入轮数).toBe(8-extracts.length);
  expect(Buffer.byteLength(JSON.stringify(extracts))).toBeLessThanOrEqual(8192);
  expect((f.messages()[0].content as string)).toBe("first-0"+huge+"tail-0");
  f.memory({scope,action:"revoke",id:(saved.decisions as Data[])[0].id});
  await f.send("@Lead clean");
  expect(f.calls.at(-1)?.prompt).toBe("@Lead clean");
  expect(f.calls.at(-1)?.messages).toBeUndefined();
});

it("keeps an explicit grant for the exact set of participants and only future public plain-text turns",async()=>{
  const f = await fixture();
  const {scope} = f.memory();
  expect(f.memory().sharing).toBe(false);
  await f.send("@Lead @Research before-opt-in");
  expect(()=>f.memory({action:"sharing",scope,enabled:"yes"})).toThrow();
  expect(()=>f.memory({action:"sharing",scope,enabled:true,_remoteWrite:true})).toThrow("桌面");
  expect(f.memory({action:"sharing",scope,enabled:true}).sharing).toBe(true);
  expect(f.memory({groupId:f.b.id}).sharing).toBe(false);
  await f.send("@Lead solo");
  await f.send("@Research @Lead attachment",{body:"@Research @Lead"});
  await f.send("@Research @Lead pictures",{images:["data:image/png;base64,AAAA"]});
  await f.send("@Research @Lead temporary",{fresh:true});
  await f.send("@Research @Lead remote",{_remoteWrite:true});
  f.replies.push("lost",new Error("offline"));
  await f.send("@Research @Lead failed",{},"failed");
  await f.send("@Research @Lead @Design different-set");
  f.replies.push("alpha","beta");
  const shared = await f.send("@Research @Lead after-opt-in");
  await f.send("@Lead @Research next");
  for (const call of f.calls.slice(-2)) {
    expect(call.messages).toBeUndefined();
    expect(call.prompt).not.toMatch(/before-opt-in|solo|attachment|pictures|temporary|remote|failed|different-set|lost/);
    const publicTurns = materials(call.prompt!).同一批成员近期对话;
    expect(publicTurns).toMatchObject([{request:"@Research @Lead after-opt-in",
      replies:[{member:"Research",text:"alpha"},{member:"Lead",text:"beta"}]}]);
  }
  await f.send("@Lead @Research parallel",{fresh:true});
  expect(f.calls.at(-2)?.prompt).toBe("@Lead @Research parallel");
  await f.send("@Lead @Research @Design other");
  expect(f.calls.at(-3)?.prompt).not.toContain("alpha");
  await f.send("@Lead continue");
  expect(f.calls.at(-1)?.messages?.[1].content).toBe("@Lead solo");
  expect(JSON.stringify(f.calls.at(-1))).not.toContain("alpha");

  // A withdrawn turn loses its grant even though its audit record remains.
  withDb(f.dir,db=>db.prepare("DELETE FROM group_history WHERE run_id=?").run(String((shared.run as Data).id)));
  await f.send("@Research @Lead later");
  expect(f.calls.at(-2)?.prompt).not.toContain("alpha");
  expect(f.calls.at(-2)?.prompt).toContain("@Lead @Research next");
  f.memory({action:"sharing",scope,enabled:false});
  f.memory({action:"sharing",scope,enabled:true});
  await f.send("@Research @Lead re-enabled");
  expect(f.calls.at(-2)?.prompt).toBe("@Research @Lead re-enabled");
  await f.send("@Lead solo-intact");
  expect(f.calls.at(-1)?.messages?.[1].content).toBe("@Lead solo");
  f.memory({action:"forget",scope});
  await f.send("@Research @Lead forgotten");
  expect(f.calls.at(-2)?.prompt).toBe("@Research @Lead forgotten");
  removeGroup(f.dir,f.a);
  withDb(f.dir, db=>expect(db.prepare("SELECT 1 FROM group_sharing").get()).toBeUndefined());
});

it("keeps cross-round Antigravity material in the selected authorization without resuming a solo thread", async()=>{
  const f = await mixedGroup();
  const {groupId} = f;
  const {scope} = f.memory({groupId});
  f.memory({action:"sharing",groupId,scope,enabled:true});
  await f.send("@Editor private",{groupId});
  await f.send("@Editor @Lead public",{groupId});
  await f.send("@Lead @Editor revisit",{groupId});
  const options = f.turn.mock.calls[2][0];
  expect(options.conversationId).toBe("");
  expect(options.prompt).toContain("@Editor @Lead public");
  expect(options.prompt).not.toContain("private");
  expect(f.calls.at(-1)?.prompt).toContain("editor-2");
  expect(f.calls.at(-1)?.prompt).not.toContain("editor-1");
  f.grant.mockReturnValue("grant-b");
  await f.send("@Lead @Editor different",{groupId});
  expect(f.calls.at(-1)?.prompt).not.toContain("editor-2");
  f.grant.mockReturnValue(undefined);
  await f.send("@Lead @Editor unavailable",{groupId});
  expect(f.calls.at(-1)?.prompt).toBe("@Lead @Editor unavailable");
  f.grant.mockReturnValue("grant-b");
  await f.send("@Lead @Editor restored",{groupId});
  expect(f.calls.at(-1)?.prompt).toContain("@Lead @Editor different");
  expect(f.calls.at(-1)?.prompt).not.toContain("unavailable");
});

it("passes pinned constraints through planning, claim, work and acceptance without changing routing",async()=>{
  const f = await fixture();
  const {scope} = f.memory();
  const rule = "正文严格使用简体中文，勿通知 @Design。";
  f.memory({action:"pin",scope,text:rule});
  f.replies.push(
    {summary:"计划",delegations:[{memberId:"Research",task:"一份报告"}]},
    {claimed:true,reason:"有依据"},
    {result:"工作成果"},
    {decision:"approve",summary:"验收结果",title:"结论",checks:[{task:1,version:1,status:"pass",evidence:"依据"}],revisions:[]},
  );
  await f.send("/分工 @Lead 研究",{mode:"team"},"awaiting_accept");
  expect(f.calls).toHaveLength(4);
  for (const call of f.calls) {
    expect(call.prompt).toContain(JSON.stringify([rule]));
    expect(call.systemPrompt).toContain("不得扩大");
  }
  f.call("accept",{runId:String(f.state().id)});
  await f.send("@Research current",{fresh:true});
  await f.send("@Research phone",{_remoteWrite:false});
  await f.send("/讨论 @Lead @Research x",{mode:"team"});
  expect(JSON.stringify(f.calls.slice(4))).not.toContain(rule);
});

it("bounds shared excerpts by round without allowing a partial cohort or a withdrawn source",async()=>{
  const f = await fixture();
  const {scope} = f.memory();
  f.memory({action:"sharing",scope,enabled:true});
  const huge = "ab🔐汉字".repeat(2500);
  f.replies.push("first"+huge+"last","second"+huge+"end");
  const constraint = "必须保留 config.local.json 的 v1.2 字段。";
  const shared = await f.send("@Lead @Research "+"a".repeat(900)+"。"+constraint+"b".repeat(900));
  await f.send("@Research @Lead another");
  const compact = materials(f.calls.at(-2)?.prompt ?? '');
  expect(compact.较早对话摘录[0].限制原文摘录).toEqual([constraint]);
  expect(compact.较早对话摘录[0].replies).toMatchObject([
    {member:"Lead",text:expect.stringMatching(/^first.*last$/u)},
    {member:"Research",text:expect.stringMatching(/^second.*end$/u)},
  ]);
  expect(compact.历史范围).toMatchObject({完整轮数:0,摘录轮数:1,未带入轮数:0});
  expect(Buffer.byteLength(JSON.stringify(compact.较早对话摘录))).toBeLessThanOrEqual(8*1024);
  withDb(f.dir,db=>db.prepare("DELETE FROM group_messages WHERE run_id=? AND member_name='Lead'")
    .run(String((shared.run as Data).id)));
  await f.send("@Research @Lead follow-up");
  const next = materials(f.calls.at(-2)?.prompt ?? '');
  expect(next.较早对话摘录).toBeUndefined();
  expect(next.同一批成员近期对话).toMatchObject([{request:"@Research @Lead another"}]);
  expect(JSON.stringify(next)).not.toContain("second");
});

it("uses isolated native contexts for shared follow-ups and does not alter prior personal threads",async()=>{
  const f = await fixture();
  const native = vi.spyOn(claude,"runClaudeTurn").mockResolvedValue({ok:true,error:"",reply:"shared-draft"});
  withDb(f.dir,db=>{
    db.prepare("UPDATE agent_connections SET kind='claude_cli' WHERE id=?").run(String(f.agent.id));
    db.prepare("UPDATE group_members SET session_id='private-'||display_name WHERE group_id=?").run(String(f.a.id));
  });
  const {scope} = f.memory();
  f.memory({action:"sharing",scope,enabled:true});
  await f.send("@Lead @Research first");
  await f.send("@Research @Lead second");
  for (const [options] of native.mock.calls.slice(-2)) {
    expect(options).toMatchObject({sessionId:"",ephemeral:true});
    expect(options.prompt).toContain("shared-draft");
    expect(options.prompt).not.toContain("private-");
  }
  await f.send("@Lead @Research remote",{_remoteWrite:true});
  for (const [options] of native.mock.calls.slice(-2)) {
    expect(options).toMatchObject({sessionId:"",ephemeral:true});
    expect(options.prompt).not.toContain("@Lead @Research first");
  }
  await f.send("@Research solo");
  expect(native.mock.calls.at(-1)?.[0]).toMatchObject({prompt:"@Research solo",sessionId:"private-Research",ephemeral:false});
});

it("detaches only the affected group's persistent recipients when a constraint is revoked", async()=>{
  const f = await fixture();
  const native = vi.spyOn(claude,"runClaudeTurn").mockResolvedValue({ok:true,error:"",reply:"content"});
  withDb(f.dir,db=>{
    db.prepare("UPDATE agent_connections SET kind='claude_cli' WHERE id=?").run(String(f.agent.id));
    db.prepare("UPDATE group_members SET session_id='private-'||display_name").run();
  });
  const {scope} = f.memory();
  const pinned = f.memory({action:"pin",scope,text:"Keep blue."});
  const id = (pinned.decisions as Data[])[0].id;
  const decision = f.memory({action:"add",scope,text:"Draft ideas."});
  await f.send("@Lead private");
  await f.send("@Design temporary",{fresh:true});
  await f.send("@Research @Lead joint");
  expect(native.mock.calls[0][0].prompt).toContain("Keep blue.");
  const bindings = (groupId=f.a.id) =>
    ((f.call("state",{groupId}).group as Data).members as Data[]).map(m=>m.sessionId);
  const original = bindings();
  f.memory({action:"revoke",scope,id:(decision.decisions as Data[])[1].id});
  expect(bindings()).toEqual(original);
  expect(()=>f.memory({action:"revoke",scope,id})).toThrow("确认断开");
  const revoke = () => f.memory({action:"revoke",scope,id,disconnect:true});
  const release = lockConversation(f.dir,{kind:"group",id:String(f.a.id)});
  try { expect(revoke).toThrow("正在处理"); } finally { release(); }
  const unlock = lockThreads(["private-Lead"]);
  try { expect(revoke).toThrow("正在同步"); } finally { unlock(); }
  const run = String(f.state().id);
  withDb(f.dir,db=>db.prepare("INSERT INTO workspace_writers VALUES (?,?)").run(run,f.dir));
  expect(revoke).toThrow("核对该群");
  withDb(f.dir,db=>db.prepare("DELETE FROM workspace_writers WHERE run_id=?").run(run));
  expect(bindings()).toEqual(original);
  expect(f.memory().decisions).toEqual(pinned.decisions);
  expect(revoke().decisions).toEqual([]);
  expect(bindings()).toEqual(["private-Research","","private-Design"]);
  expect(bindings(f.b.id)).toEqual(original);
  await f.send("@Lead after");
  expect(native.mock.calls.at(-1)?.[0]).toMatchObject({prompt:"@Lead after",sessionId:"",ephemeral:false});
  expect(f.messages()).toHaveLength(5);
});

it("keeps constraints across cosmetic saves but rotates scope on a real role change",async()=>{
  const f = await fixture();
  const {scope} = f.memory();
  f.memory({action:"add",scope,text:"keep original",constraint:true});
  const result = updateGroup(f.dir,{...f.a,name:"Renamed",description:"updated"});
  const unchanged = updateGroup(f.dir,result);
  expect(f.memory()).toMatchObject({scope,decisions:[{text:"keep original"}]});
  const members = unchanged.members as Data[];
  updateGroup(f.dir,{...unchanged,members:[{...members[0],role:"architect"},...members.slice(1)]});
  expect(f.memory().decisions).toEqual([]);
});

it("sends only confirmed constraints across modes without expanding the invited roster",async()=>{
  const f = await fixture();
  const {scope} = f.memory();
  const saved = f.memory({action:"pin",scope,text:"必须保留 @Lead 的原始要求"});
  f.memory({action:"add",scope,text:"other-background"});
  const pinIds = [(saved.decisions as Data[])[0].id];
  const args = {mode:"team",content:"/讨论 @Design @Research 下一步",pinIds,_desktop:true};
  expect(()=>f.call("send",{...args,_remoteWrite:true})).toThrow("不支持");
  expect(()=>f.call("send",{...args,pinIds:["invalid"]})).toThrow("重新选择");
  await f.send(args.content,args);
  expect(f.calls).toHaveLength(2);
  for(const request of f.calls) {
    expect(request.prompt).toContain("必须保留 @Lead");
    expect(request.prompt).not.toContain("other-background");
  }
});

it("continues independent read-only invitations and marks the turn as incomplete",async()=>{
  const f = await fixture();
  f.replies.push(new Error("unavailable"),"second opinion");
  await f.send("@Research @Design 只读讨论",{},"failed");
  expect(f.calls).toHaveLength(2);
  expect(f.messages()).toMatchObject([{status:"failed"},{status:"succeeded",content:"second opinion"}]);
});

it("keeps a project text inquiry isolated and hands off only the public replies",async()=>{
  const f=await mixedGroup(true);
  const desktop={groupId:f.groupId,_desktop:true};
  f.replies.push("lead-evidence","checked");
  await f.send("@Lead @Editor @Check 只读调查，依据前一位发言答复",desktop);
  expect(f.turn).toHaveBeenCalledTimes(1);
  const opts=f.turn.mock.calls[0][0];
  expect(opts).toMatchObject({workspacePath:"",conversationId:""});
  expect(opts.desktopProject).toBeUndefined();
  expect(opts.sourceProject).toBeUndefined();
  expect(opts.prompt).toContain("lead-evidence");
  expect(opts.prompt).toContain("仅依据本轮文字");
  expect(f.calls.at(-1)?.prompt).toContain("editor-1");
  expect(f.member().sessionId).toBe(f.binding);
  for (const _remoteWrite of [true,false]) {
    await f.send("@Editor 只读调查",{groupId:f.groupId,_remoteWrite},"failed");
  }
  await f.send("@Editor 只读调查",{...desktop,images:["data:image/png;base64,AA=="]},"failed");
  expect(f.turn).toHaveBeenCalledTimes(1);
});

it("never uses the project grant or retains a prior inquiry for a workspace-free member",async()=>{
  const f=await mixedGroup(true);
  const projectGrant = vi.spyOn(connections,"projectHistoryGrant").mockReturnValue("project-grant");
  const args={groupId:f.groupId,_desktop:true};
  const {scope}=f.memory({groupId:f.groupId});
  f.memory({groupId:f.groupId,scope,action:"pin",text:"must-keep"});
  await f.send("@Editor 只读调查 isolated-evidence",args);
  await f.send("@Editor 只读调查 explain",args);
  expect(f.turn.mock.calls[1][0].prompt).toContain("must-keep");
  expect(f.turn.mock.calls[1][0].prompt).not.toMatch(/isolated-evidence|editor-1/);
  expect(projectGrant).not.toHaveBeenCalled();
  withDb(f.dir, db=>{
    expect(db.prepare("SELECT * FROM group_history").all()).toHaveLength(0);
    db.prepare("UPDATE group_members SET role='code_reviewer' WHERE group_id=? AND agent_id='host'")
      .run(String(f.groupId));
  });
  await f.send("@Editor 确认下原因",{...args,mode:"repair_review"});
  expect(f.turn.mock.calls[2][0]).toMatchObject({workspacePath:"",conversationId:""});
  expect(f.turn.mock.calls[2][0].prompt).not.toMatch(/must-keep|isolated-evidence|editor-1/);
  expect(f.state(f.groupId).mode).toBe("chat");
  expect(f.member().sessionId).toBe(f.binding);
});
