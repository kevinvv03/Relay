import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversationDispatch } from "./conversations.js";
import { recordCreatedThread } from "./conversationStore.js";
import { closeDatabase, openDatabase, type Data } from "./db.js";
import { createDirectThread, directContext, directDispatch, listDirectThreads } from "./direct.js";
import { createGroup, getGroup, listGroups, removeGroup, updateMemberSession } from "./groups.js";
import { CodexWsClient } from "./nativeCodex.js";
import { dispatch } from "./server.js";

let dir:string, direct:string, group:string;
const db = () => openDatabase(dir);
const preview = (id:string,action:string) => conversationDispatch(dir,"conversation.preview",
  {id,kind:id===group?"group":"direct",action});
async function change(id:string, action:string, extra:Data={}) {
  const {version} = await preview(id,action);
  return conversationDispatch(dir,"conversation.change",{id,kind:id===group?"group":"direct",action,version,...extra});
}
function owner(member:string) {
  updateMemberSession(dir,member,"native-"+member,1,{workspace:dir,endpoint:dir,agent:"cx"});
}
function attach() {
  db().prepare("INSERT INTO direct_bindings VALUES (?,?,?)").run(direct,"native-private",dir);
  recordCreatedThread(db(),{kind:"direct",id:direct},"","cx",dir,dir,"native-private");
}
function host(read=(threadId:string)=>({id:threadId,ephemeral:false,cwd:dir,status:{type:"idle"}})) {
  const rpc = vi.fn(async (method:string,{threadId}:{threadId:string})=>
    method==="thread/read" ? {thread:read(threadId)} : {});
  const close = vi.fn();
  vi.spyOn(CodexWsClient,"connect").mockResolvedValue({rpc,close} as unknown as CodexWsClient);
  return {rpc,close};
}
function message(role:string, content:string, status=role==="user" ? "sent" : "succeeded",images:string[] = []) {
  db().prepare(`INSERT INTO direct_messages
    (id,thread_id,role,content,images_json,status,created_at,updated_at)
    VALUES (hex(randomblob(8)),?,?,?,?,?,'same millisecond','same millisecond')`)
    .run(direct,role,content,JSON.stringify(images),status);
}
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),"relay-conversations-"));
  db().prepare(`INSERT INTO agent_connections
    (id,name,kind,endpoint,model,status,detail,checked_at,created_at)
    VALUES ('cx','Sandbox','codex_desktop',?,'','detected','','','')`).run(dir);
  direct=String(createDirectThread(dir,{agentId:"cx",title:"Same"}).id);
  group=String(createGroup(dir,{name:"Same",workspacePath:dir,
    members:["dev","review"].map(id=>({id,displayName:id,role:"general",agentId:"cx"}))}).id);
});
afterEach(()=>{
  vi.restoreAllMocks();
  closeDatabase(dir);
  rmSync(dir,{force:true,recursive:true});
});

describe("conversation management",()=>{
  it("allows only the private desktop channel",async()=>{
    await expect(dispatch(dir,"conversation.archived",{})).rejects.toThrow(/桌面/);
    await expect(dispatch(dir,"conversation.change",{_reviewKey:"forged"})).rejects.toThrow(/桌面/);
  });
  it("archives by ID, survives a restart, hides archived state, restores messages and pins",async()=>{
    message("user","keep me");
    directDispatch(dir,"direct.pin",{id:direct,pinned:true});
    await change(direct,"archive");
    closeDatabase(dir);
    expect(listDirectThreads(dir)).toHaveLength(0);
    expect(listGroups(dir)).toHaveLength(1);
    expect(()=>directDispatch(dir,"direct.state",{threadId:direct})).toThrow(/归档/);
    expect(()=>directDispatch(dir,"direct.clear",{id:direct})).toThrow(/归档/);
    expect((await conversationDispatch(dir,"conversation.archived",{})).items)
      .toMatchObject([{kind:"direct",id:direct,title:"Same"}]);
    await change(direct,"restore");
    expect(listDirectThreads(dir)[0]).toMatchObject({pinned:true,lastSnippet:"keep me"});
    await change(group,"archive");
    expect(listGroups(dir)).toHaveLength(0);
    expect(()=>getGroup(dir,{id:group})).toThrow(/归档/);
    await expect(dispatch(dir,"chat.state",{groupId:group})).rejects.toThrow(/归档/);
    expect(()=>removeGroup(dir,{id:group})).toThrow(/归档/);
    await change(group,"delete");
    expect((await conversationDispatch(dir,"conversation.archived",{})).items).toEqual([]);
    expect(db().prepare("SELECT * FROM group_members").all()).toEqual([]);
    expect(listDirectThreads(dir)).toHaveLength(1);
  });
  it("keeps a deliberate name including a separator after the first message", async()=>{
    db().exec("UPDATE agent_connections SET kind='unsupported'");
    const item=createDirectThread(dir,{agentId:"cx"});
    await change(String(item.id),"rename",{value:"Core · Test"});
    directDispatch(dir,"direct.send",{threadId:item.id,content:"First"});
    expect(listDirectThreads(dir).find(t=>t.id===item.id)?.title).toBe("Core · Test");
    const automatic=createDirectThread(dir,{agentId:"cx"});
    directDispatch(dir,"direct.send",{threadId:automatic.id,content:"First"});
    expect(listDirectThreads(dir).find(t=>t.id===automatic.id)?.title).toBe("First");
  });
  it("keeps the confirmation bound to the action and intervening history",async()=>{
    const {version} = await preview(direct,"archive");
    await expect(change(direct,"delete",{version})).rejects.toThrow(/重新确认/);
    message("user","new");
    await expect(change(direct,"archive",{version})).rejects.toThrow(/重新确认/);
    await change(group,"rename",{value:"Another"});
    expect(getGroup(dir,{id:group})).toMatchObject({name:"Another",revision:2});
    await change(direct,"instructions",{value:"detail"});
    expect((await preview(direct,"instructions")).instructions).toBe("detail");
  });
  it.each(["paused","running","awaiting_accept"])("respects %s tasks and streaming messages",async state=>{
    db().prepare(`INSERT INTO group_runs (id,group_id,state,mode,requirement,created_at,updated_at)
      VALUES ('run',?,?,'chat','task','','')`).run(group,state);
    await expect(change(group,"archive")).rejects.toThrow(/先结束/);
    expect(()=>removeGroup(dir,{id:group})).toThrow(/先结束/);
    message("assistant","","running");
    await expect(change(direct,"delete")).rejects.toThrow(/等待/);
    expect(()=>directDispatch(dir,"direct.clear",{id:direct})).toThrow(/等待/);
  });
  it("excludes imported, shared, unsupported and changed connections",async()=>{
    updateMemberSession(dir,"dev","manual",1);
    const p=await preview(group,"delete");
    expect(p.eligible).toEqual([]);
    expect(String(p.excluded)).toContain("外部绑定");
    expect(JSON.stringify(p)).not.toContain("manual");
    await expect(change(group,"delete",{sync:true,threadId:"manual"})).rejects.toThrow(/没有可同步/);
    owner("dev");
    updateMemberSession(dir,"review","native-dev",1);
    expect((await preview(group,"archive")).eligible).toEqual([]);
    updateMemberSession(dir,"review","",1);
    expect((await preview(group,"archive")).eligible).toEqual(["dev"]);
    db().exec("UPDATE agent_connections SET endpoint='other'");
    expect((await preview(group,"archive")).eligible).toEqual([]);
    db().exec("UPDATE agent_connections SET kind='antigravity_desktop'");
    expect((await preview(group,"archive")).excluded).toEqual([
      "dev · Antigravity 原生应用 · 已绑定会话，Relay 暂不支持同步归档",
      "review · Antigravity 原生应用 · 未绑定会话，Relay 暂不支持同步归档",
    ]);
  });
  it("distinguishes Antigravity continuity from local management for each action",async()=>{
    db().exec("UPDATE agent_connections SET kind='antigravity_desktop'");
    db().prepare("INSERT INTO direct_bindings VALUES (?,?,?)").run(direct,"private-session",dir);
    for (const [action,verb] of [["archive","归档"],["restore","恢复"],["delete","删除"]]) {
      const p = await preview(direct,action);
      expect(p.eligible).toEqual([]);
      expect(p.excluded).toEqual(["Sandbox · Antigravity 原生应用 · 已绑定会话，Relay 暂不支持同步"+verb]);
      expect(JSON.stringify(p)).not.toContain("private-session");
      await expect(change(direct,action,{sync:true})).rejects.toThrow("没有可同步的会话");
      await change(direct,action);
      if (action !== "delete")
        expect(db().prepare("SELECT session FROM direct_bindings").get()?.session).toBe("private-session");
    }
  });
  it("offers only the exclusive Codex binding in a mixed group", async()=>{
    const {rpc}=host();
    owner("dev");
    db().exec(`INSERT INTO agent_connections (id,name,kind,endpoint,model,status,detail,checked_at,created_at)
      VALUES ('ag','Other','antigravity_desktop','','','detected','','','');
      UPDATE group_members SET agent_id='ag', session_id='private-session' WHERE id='review'`);
    const p=await preview(group,"archive");
    expect(p.eligible).toEqual(["dev"]);
    expect(p.excluded).toEqual(["review · Antigravity 原生应用 · 已绑定会话，Relay 暂不支持同步归档"]);
    await change(group,"archive",{sync:true});
    expect(rpc.mock.calls.map(c=>c[1].threadId)).toEqual(["native-dev","native-dev"]);
  });
  it("keeps native actions opt-in and ignores renderer-provided targets",async()=>{
    const {rpc,close}=host();
    attach();
    await change(direct,"archive",{sync:"true"});
    expect(rpc).not.toHaveBeenCalled();
    await change(direct,"restore");
    await change(direct,"archive",{sync:true,threadId:"external"});
    await change(direct,"restore",{sync:true});
    await change(direct,"delete",{sync:true});
    expect(rpc.mock.calls.map(c=>c[0])).toEqual(["thread/read","thread/archive","thread/read",
      "thread/unarchive","thread/read","thread/delete"]);
    expect(rpc.mock.calls.every(c=>c[1].threadId==="native-private")).toBe(true);
    expect(close).toHaveBeenCalledTimes(3);
    expect(db().prepare("SELECT * FROM codex_session_owners").all()).toEqual([]);
  });
  it("detaches a host left archived when only restoring locally",async()=>{
    const {rpc}=host();
    attach();
    await change(direct,"archive",{sync:true});
    await change(direct,"restore");
    expect(db().prepare("SELECT * FROM direct_bindings").all()).toEqual([]);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(listDirectThreads(dir)).toHaveLength(1);
  });
  it("retains Relay after partial failure and retries only unfinished targets",async()=>{
    owner("dev"); owner("review");
    let fail=true;
    const {rpc}=host(id=>({id,cwd:dir,ephemeral:false,
      status:{type:id==="native-review" && fail ? "active" : "notLoaded"}}));
    await expect(change(group,"delete",{sync:true})).rejects.toThrow(/已同步 dev.*保留/);
    expect(listGroups(dir)).toHaveLength(1);
    expect((await preview(group,"delete")).eligible).toEqual(["review"]);
    fail=false;
    await change(group,"delete",{sync:true});
    expect(rpc.mock.calls.filter(c=>c[0]==="thread/delete").map(c=>c[1].threadId))
      .toEqual(["native-dev","native-review"]);
  });
  it("refuses an unverified workspace and releases the local lock",async()=>{
    const {rpc}=host(id=>({id,cwd:tmpdir(),ephemeral:false,status:{type:"idle"}}));
    attach();
    await expect(change(direct,"delete",{sync:true})).rejects.toThrow(/已保留/);
    expect(rpc).toHaveBeenCalledTimes(1);
    await change(direct,"clear");
    expect((await preview(direct,"delete")).eligible).toEqual([]);
  });
  it("prevents concurrent edits while the native host responds",async()=>{
    owner("dev");
    const {rpc}=host();
    let finish!:()=>void;
    const pending = new Promise<void>(resolve=>{finish=resolve;});
    rpc.mockImplementationOnce(async()=>{await pending;return {thread:{id:"native-dev",cwd:dir,ephemeral:false,status:{type:"idle"}}};});
    const changeRequest=change(group,"archive",{sync:true});
    await vi.waitFor(()=>expect(rpc).toHaveBeenCalledOnce());
    expect(()=>getGroup(dir,{id:group})).toThrow(/正在处理/);
    expect(()=>createGroup(dir,{name:"Other",members:[{displayName:"Reader",role:"general",
      agentId:"cx",sessionId:"native-dev"}]})).toThrow(/正在同步/);
    await expect(change(group,"delete")).rejects.toThrow(/正在处理/);
    finish();
    await changeRequest;
  });
});

describe("automatic private context",()=>{
  it("retains more than 20 complete exchanges and skips failed replies without trimming local history",()=>{
    for (let i=0;i<27;i++) {message("user","q"+i);message("assistant","a"+i);}
    message("user","failed"); message("assistant","ignored","failed");
    message("user","current");
    const context=directContext(dir,direct,"","System");
    expect(context).toHaveLength(56);
    expect(context[0]).toEqual({role:"system",content:"System"});
    expect(context.slice(1,3).map(m=>m.content)).toEqual(["q0","a0"]);
    expect(context.at(-1)?.content).toBe("current");
    expect(context.some(m=>m.content==="failed")).toBe(false);
    expect(db().prepare("SELECT COUNT(*) n FROM direct_messages").get()?.n).toBe(57);
  });
  it("keeps only whole recent exchanges, the current image and instructions within the budget",()=>{
    message("user","old"); message("assistant","x".repeat(100000));
    message("user","recent"); message("assistant","ok");
    message("user","","sent",["data:image/png;base64,AAAA"]);
    const context=directContext(dir,direct,"","instructions");
    expect(context.map(m=>m.content)).toEqual(["instructions","recent","ok",""]);
    expect(context.at(-1)?.images).toEqual(["data:image/png;base64,AAAA"]);
    expect(db().prepare("SELECT COUNT(*) n FROM direct_messages").get()?.n).toBe(5);
  });
});
