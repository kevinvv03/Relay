import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { chatDispatch } from "./chat.js";
import { closeDatabase, openDatabase, type Data } from "./db.js";
import { createDirectThread, directDispatch, recoverStaleDirectRuns } from "./direct.js";
import { createGroup, removeGroup } from "./groups.js";
import { directSummaries, readDirectHistory } from "./remoteHistory.js";
import { remoteMethods, sanitizeRemoteChatState } from "./remoteRpcPolicy.js";
import { originalTurn } from "./turnRevision.js";
import * as api from "./transports/httpSse.js";
import * as antigravity from "./nativeAntigravity.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    closeDatabase(dir);
    rmSync(dir,{recursive:true,force:true});
  }
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(),"relay-revise-"));
  dirs.push(dir);
  const db = openDatabase(dir);
  db.exec(`INSERT INTO agent_connections(id,name,kind,endpoint,model,status,detail,checked_at,created_at)
    VALUES('a','Example','openai_compat','http://127.0.0.1:1','local','available','','','')`);
  const calls: api.HttpSseChatOptions[] = [];
  vi.spyOn(api,"callOpenAiCompatibleStream").mockImplementation(async opts=>{
    calls.push(opts);
    return {ok:true,reply:"response-"+calls.length,error:""};
  });
  const groupId = String(createGroup(dir,{name:"Group",members:["One","Two"].map(displayName=>({
    displayName,role:"general",agentId:"a",
  }))}).id);
  const threadId = String(createDirectThread(dir,{agentId:"a"}).id);
  const group = (method:string, p:Data={})=>chatDispatch(dir,"chat."+method,{groupId,_desktop:true,...p});
  const direct = (method:string,p:Data={})=>directDispatch(dir,"direct."+method,{threadId,_desktop:true,...p});
  const ready = async (kind:"group"|"direct")=>{
    const state = ()=> (kind==="group"?group:direct)("state");
    await expect.poll(()=>state().lastTurn,{interval:5}).toBeTruthy();
    return state().lastTurn as Data;
  };
  return {dir,db,calls,threadId,groupId,group,direct,ready};
}

it("edits the latest accepted chat only once, preserves prior context and exposes an audit copy locally",async()=>{
  const {group,groupId,ready,calls,db,dir} = fixture();
  group("send",{content:"@One keep"});
  const stale = await ready("group");
  group("send",{content:"@One remove"});
  const turn = await ready("group");
  expect(()=>group("revise",{...stale,action:"withdraw"})).toThrow("已更新");
  const edit = {...turn,action:"edit",content:"@One replacement"};
  expect(()=>group("revise",{...edit,content:"no mention"})).toThrow("重新 @");
  expect(()=>group("revise",{...edit,content:"@Missing invalid"})).toThrow("没有匹配");
  expect(group("state").lastTurn).toEqual(turn);
  expect(db.prepare("SELECT 1 FROM turn_revisions").get()).toBeUndefined();
  group("revise",edit);
  await ready("group");
  expect(()=>group("revise",edit)).toThrow("已更新");
  expect(calls).toHaveLength(3);
  expect(calls[2].messages?.slice(1).map(m=>m.content)).toEqual(["@One keep","response-1","@One replacement"]);
  expect(db.prepare("SELECT COUNT(*) AS n FROM group_history").get()?.n).toBe(2);
  const original = {kind:"group",ownerId:groupId,messageId:turn.messageId};
  expect(originalTurn(dir,original).messages.map(m=>m.content)).toEqual(["@One remove","response-2"]);
  expect(()=>originalTurn(dir,{...original,ownerId:"other"})).toThrow("不存在");
  closeDatabase(dir);
  const state = group("state");
  expect((state.messages as Data[]).map(m=>m.content)).toEqual(
    ["@One keep","response-1","已编辑并重新发送","@One replacement","response-3"]);
  const mobile = sanitizeRemoteChatState(group("state",{_remoteWrite:true,historyRevision:0,after:4}),60);
  expect(mobile).toMatchObject({historyRevision:1,messages:[
    {content:"@One keep"},{content:"response-1"},{content:"已编辑并重新发送"},
    {content:"@One replacement"},{content:"response-3"},
  ]});
  expect(JSON.stringify(mobile)).not.toMatch(/remove|response-2/);
  expect(group("state",{_remoteWrite:true,historyRevision:1,after:4}).messages).toHaveLength(2);
  removeGroup(dir,{id:groupId});
  expect(openDatabase(dir).prepare("SELECT 1 FROM turn_revisions").get()).toBeUndefined();
});

it("keeps a failed replacement visible for correction and never sends the stale edit twice",async()=>{
  const {group,ready,calls,dir,groupId} = fixture();
  group("send",{content:"@One original"});
  const edit = {...await ready("group"),action:"edit",content:"@One correction"};
  vi.mocked(api.callOpenAiCompatibleStream).mockResolvedValueOnce({ok:false,error:"offline",reply:""});
  group("revise",edit);
  const failed = await ready("group");
  expect(group("state")).toMatchObject({messages:[
    {revisionAction:"edit"},{content:"@One correction"},{status:"failed",error:"offline"},
  ]});
  expect(originalTurn(dir,{kind:"group",ownerId:groupId,messageId:edit.messageId}).messages[0].content)
    .toBe("@One original");
  expect(()=>group("revise",edit)).toThrow("已更新");
  expect(api.callOpenAiCompatibleStream).toHaveBeenCalledTimes(2);
  group("revise",{...failed,action:"edit",content:"@One retry"});
  await ready("group");
  expect(JSON.stringify(calls.at(-1))).not.toMatch(/original|correction/);
});

it("requires a complete association before revising a legacy group turn",async()=>{
  const {group,ready,db} = fixture();
  group("send",{content:"@One legacy"});
  const turn = await ready("group");
  db.exec("UPDATE run_checkpoints SET payload=json_remove(payload,'$.turnSource')");
  expect(group("state").lastTurn).toEqual(turn);
  db.exec("DELETE FROM group_history");
  expect(group("state").lastTurn).toBeUndefined();
  expect(()=>group("revise",{...turn,action:"withdraw"})).toThrow("已更新");
});

it("withdraws the entire handoff without disconnecting untouched personal threads",async()=>{
  const {group,db,ready} = fixture();
  db.exec("UPDATE group_members SET session_id='private'");
  group("send",{content:"@One @Two remove"});
  const turn = await ready("group");
  const result = group("revise",{...turn,action:"withdraw"});
  expect(result.removed).toHaveLength(3);
  expect(group("state")).toMatchObject({activeRun:null,messages:[{revisionAction:"withdraw"}]});
  expect(group("state").lastTurn).toBeUndefined();
  expect(db.prepare("SELECT 1 FROM group_members WHERE session_id!='private'").get()).toBeUndefined();
  expect(JSON.stringify(group("state",{_remoteWrite:false}))).not.toContain("remove");
});

it("preserves one-turn isolation and refuses to resubmit remote requests, snippets or images implicitly",async()=>{
  const {group,db,ready,calls} = fixture();
  db.exec("UPDATE group_members SET session_id='private'");
  group("send",{content:"@One keep"});
  await ready("group");
  group("send",{content:"@One regular"});
  const turn = await ready("group");
  expect(()=>group("revise",{...turn,action:"edit",content:"@One edit",images:["new"]})).toThrow("特殊上下文");
  group("revise",{...turn,action:"edit",content:"@One isolated",fresh:true});
  expect((await ready("group")).fresh).toBe(true);
  expect(calls.at(-1)?.messages).toBeUndefined();
  group("revise",{...await ready("group"),action:"edit",content:"@One corrected"});
  await ready("group");
  expect(calls.at(-1)?.messages).toBeUndefined();
  for (const extra of [{_remoteWrite:false},{_remoteWrite:true},{body:"@One"},{images:["data:image/png;base64,AA=="]}]) {
    group("send",{content:"@One test",...extra});
    const turn = await ready("group");
    expect(turn.editable).toBe(false);
    expect(()=>group("revise",{...turn,action:"edit",content:"@One edit"})).toThrow("特殊上下文");
  }
});

it("guards active, unresolved, archived, cross-transport and stale revisions",async()=>{
  const {group,db,groupId,ready} = fixture();
  group("send",{content:"@One work"});
  expect(()=>group("revise",{action:"withdraw"})).toThrow("请先结束");
  const turn = {...await ready("group"),action:"withdraw"};
  for (const method of ["chat.revise","direct.revise","conversation.originalTurn"])
    expect(remoteMethods(true).has(method)).toBe(false);
  expect(()=>group("revise",{...turn,_desktop:false})).toThrow("桌面");
  expect(()=>group("revise",{...turn,_remoteWrite:true})).toThrow("桌面");
  db.exec("INSERT INTO workspace_writers SELECT id,'root' FROM group_runs");
  expect(()=>group("revise",turn)).toThrow("写入");
  db.exec("DELETE FROM workspace_writers");
  db.prepare("INSERT INTO conversation_archives VALUES ('group',?,'now')").run(groupId);
  expect(()=>group("revise",turn)).toThrow("已归档");
  db.exec("DELETE FROM conversation_archives; UPDATE groups SET revision=revision+1");
  expect(()=>group("revise",turn)).toThrow("已更新");
  expect(()=>group("revise",{...group("state").lastTurn as Data,action:"edit",content:"@One after"}))
    .toThrow("连接已变化");
});

it("does not revise the latest independent review or team task",async()=>{
  const {group,ready,db} = fixture();
  group("send",{content:"@One first"});
  const turn = await ready("group");
  for (const mode of ["team","repair_review","review_once"]) {
    db.prepare("UPDATE group_messages SET mode=?").run(mode);
    expect(group("state").lastTurn).toBeUndefined();
    expect(()=>group("revise",{...turn,action:"withdraw"})).toThrow("已更新");
  }
});

it("rebuilds direct history without superseded text, filters mobile history and clears the audit with the thread",async()=>{
  const {dir,direct,calls,threadId,db,ready} = fixture();
  direct("send",{content:"keep"});
  await ready("direct");
  direct("send",{content:"remove"});
  const turn = await ready("direct");
  expect(()=>direct("revise",{...turn,action:"edit",content:"   "})).toThrow("请输入");
  direct("revise",{...turn,action:"edit",content:"corrected"});
  const next = await ready("direct");
  expect(calls.at(-1)?.messages?.map(m=>m.content)).toEqual(["keep","response-1","corrected"]);
  expect(originalTurn(dir,{kind:"direct",ownerId:threadId,messageId:turn.messageId}).messages)
    .toMatchObject([{content:"remove"},{content:"response-2"}]);
  direct("revise",{...next,action:"withdraw"});
  expect(()=>direct("regenerate")).toThrow("没有可重新生成");
  expect(readDirectHistory(dir,{threadId}).messages.map(m=>m.content)).toEqual(["keep","response-1"]);
  expect(directSummaries(dir)).toMatchObject([{id:threadId,historyRevision:2}]);
  expect(direct("state").messages).toMatchObject(
    [{content:"keep"},{content:"response-1"},{revisionAction:"edit"},{revisionAction:"withdraw"}]);
  direct("send",{content:"later"});
  await ready("direct");
  expect(calls.at(-1)?.messages?.map(m=>m.content)).toEqual(["keep","response-1","later"]);
  direct("clear",{id:threadId});
  expect(db.prepare("SELECT 1 FROM turn_revisions").get()).toBeUndefined();
});

it("detaches only affected native sessions and never sends the original turn to their replacements",async()=>{
  const {direct,ready,db,group} = fixture();
  db.exec("UPDATE agent_connections SET kind='antigravity_desktop'; UPDATE group_members SET session_id=display_name||'-session'");
  const host = vi.spyOn(antigravity,"runAntigravityDesktopTurn").mockImplementation(async opts=>({
    ok:true,error:"",reply:"ok",unconfirmed:false,conversationId:opts.conversationId || "created",
  }));
  direct("send",{content:"mistake"});
  const initial = await ready("direct");
  direct("revise",{...initial,action:"edit",content:"new"});
  await ready("direct");
  expect(host.mock.calls[1][0].conversationId).toBe("");
  expect(host.mock.calls[1][0].prompt).not.toContain("mistake");
  expect(direct("state").thread).toMatchObject({title:"new"});
  group("send",{content:"@One isolated"});
  group("revise",{...await ready("group"),action:"withdraw"});
  expect(host.mock.calls.at(-1)?.[0].conversationId).toBe("");
  expect(db.prepare("SELECT session_id FROM group_members WHERE display_name='One'").get()?.session_id).toBe("One-session");
  const workspace = mkdtempSync(join(tmpdir(),"relay-revision-work-"));
  dirs.push(workspace);
  db.prepare("UPDATE groups SET workspace_path=?").run(workspace);
  db.exec("UPDATE group_members SET role='developer' WHERE display_name='One'");
  group("send",{content:"@One original"});
  const turn = await ready("group");
  group("revise",{...turn,action:"withdraw"});
  expect(db.prepare("SELECT session_id FROM group_members WHERE display_name='One'").get()?.session_id).toBe("");
  expect(host.mock.calls.at(-1)?.[0].conversationId).toBe("One-session");
  expect(db.prepare("SELECT session_id FROM group_members WHERE display_name='Two'").get()?.session_id).toBe("Two-session");
});

it("rolls back all revision markers when preparing the replacement fails",async()=>{
  const {direct,ready,db} = fixture();
  direct("send",{content:"original"});
  const turn = await ready("direct");
  db.exec(`CREATE TRIGGER fail_reply BEFORE INSERT ON direct_messages WHEN NEW.role='assistant'
           BEGIN SELECT RAISE(ABORT,'cannot append'); END`);
  expect(()=>direct("revise",{...turn,action:"edit",content:"edited"})).toThrow("cannot append");
  expect(direct("state").lastTurn).toEqual(turn);
  expect(db.prepare("SELECT 1 FROM turn_revisions").get()).toBeUndefined();
});

it("can add a recipient to a local note without detaching the previous conversation",async()=>{
  const {group,calls,ready,db} = fixture();
  group("send",{content:"@One earlier"});
  await ready("group");
  group("send",{content:"draft note"});
  const note = await ready("group");
  group("revise",{...note,action:"edit",content:"请@One help"});
  await ready("group");
  expect(calls).toHaveLength(2);
  expect(db.prepare("SELECT COUNT(*) AS n FROM group_history").get()?.n).toBe(2);
  expect(db.prepare("SELECT run_id FROM turn_revisions").get()?.run_id).toBe("");
});

it("retains the selected answer through failed, cancelled and interrupted regenerations",async()=>{
  const {direct,ready,db,threadId,dir} = fixture();
  direct("send",{content:"question"});
  await ready("direct");
  const current = () => (direct("state").messages as Data[]).at(-1)!;
  const old = current();
  const mock = vi.mocked(api.callOpenAiCompatibleStream);
  mock.mockResolvedValueOnce({ok:false,reply:"partial",error:"rejected"});
  direct("regenerate");
  await ready("direct");
  expect(current()).toMatchObject({id:old.id,alternates:[{status:"failed",error:"rejected"}]});
  mock.mockImplementationOnce(async o=>new Promise(resolve=>o.signal?.addEventListener("abort",()=>resolve({ok:true,reply:"late",error:""}))));
  direct("regenerate");
  direct("stop");
  await ready("direct");
  expect(current().id).toBe(old.id);
  db.prepare(`INSERT INTO direct_messages(id,thread_id,role,content,status,created_at,updated_at)
    VALUES('interrupted',?,'assistant','partial','running','','')`).run(threadId);
  db.prepare("INSERT INTO direct_alternates VALUES('interrupted',?)").run(old.id as string);
  expect(recoverStaleDirectRuns(dir)).toBe(1);
  expect(current().id).toBe(old.id);
  mock.mockResolvedValueOnce({ok:true,reply:"replacement",error:""});
  direct("regenerate");
  await ready("direct");
  expect(current().content).toBe("replacement");
  expect(current().alternates).toContainEqual(expect.objectContaining({id:old.id,content:old.content}));
  expect(mock.mock.calls.at(-1)?.[0].messages.map(m=>m.content)).toEqual(["question"]);
  const replacement = current().id;
  direct("selectReply",{messageId:old.id,selectedId:replacement});
  expect(current().id).toBe(old.id);
  direct("selectReply",{messageId:replacement,selectedId:old.id});
  direct("send",{content:"continue"});
  await ready("direct");
  expect(()=>direct("selectReply",{messageId:old.id,selectedId:replacement})).toThrow("最新");
  expect(mock.mock.calls.at(-1)?.[0].messages.map(m=>m.content)).toEqual(["question","replacement","continue"]);
});
