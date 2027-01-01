import {mkdtempSync, rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {backup} from "node:sqlite";
import {afterEach, expect, it, vi} from "vitest";
import {closeDatabase, openDatabase} from "../db.js";
import {createGroup,removeGroup} from "../groups.js";
import {saveAgent} from "../agents.js";
import {searchGroup} from "../historySearch.js";
import {ensureChatTables} from "../chat.js";
import {bindReviewChannel, dispatch} from "../server.js";
import {REMOTE_RPC_ALLOWLIST, sanitizeRemoteResponse} from "../remoteRpcPolicy.js";
import {getTask, groupCards, listTasks, workRevision} from "./tasks.js";

const dirs: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "relay-tasks-"));
  dirs.push(dir);
  return dir;
}
function fixture() {
  const dir = temp();
  const db = openDatabase(dir);
  ensureChatTables(db);
  db.exec(`INSERT INTO groups (id,name,workspace_path,created_at) VALUES ('grp','Test','/private/story','now');
    INSERT INTO group_messages(id,group_id,sender_kind,content,created_at,updated_at) VALUES
       ('one','grp','user','identical','t','t'), ('two','grp','user','identical','t','t');
    INSERT INTO direct_threads(id,title,agent_id,created_at,updated_at) VALUES ('direct','Private','agent','now','now')`);
  const insert = db.prepare(`INSERT INTO group_runs(id,group_id,mode,state,requirement,created_at,updated_at)
        VALUES (?,'grp',?,?,'identical','now','now')`);
  const add = (id: string, mode="team", state="awaiting_accept") => insert.run(id, mode, state);
  return {db, dir, add};
}
afterEach(()=>{
  vi.unstubAllEnvs();
  bindReviewChannel("");
  for (const dir of dirs.splice(0)) {
    closeDatabase(dir);
    rmSync(dir,{recursive:true,force:true});
  }
});

it("indexes only formal runs once, linking historical receipts without text or time heuristics", ()=>{
  const {dir,db,add} = fixture();
  add("chat","chat","accepted");
  add("team");
  add("once","review_once");
  add("goal","repair_review","accepted");
  const receipt = db.prepare("INSERT INTO chat_commands VALUES ('grp',?,'fingerprint',?)");
  receipt.run("cmd",JSON.stringify({run:{id:"team"},message:{id:"two"}}));
  receipt.run("other",JSON.stringify({run:{id:"goal"},message:{id:"two"}}));
  receipt.run("conflict",JSON.stringify({run:{id:"goal"},message:{id:"one"}}));
  receipt.run("damaged","{");
  const history = () => db.prepare("SELECT * FROM group_messages").all();
  const original = history();
  const result = listTasks(dir,{});
  expect(result.tasks.map(t=>t.runId)).toEqual(["goal","once","team"]);
  expect(result.counts).toEqual({pending:2,check:0,active:0,closed:1});
  expect(result.tasks.map(t=>t.sourceId ?? null)).toEqual([null,null,"two"]);
  expect(getTask(dir,{id:result.tasks[2].id}).source?.id).toBe("two");
  expect(history()).toEqual(original);
  expect(db.prepare("SELECT COUNT(*) AS n FROM run_steps").get()?.n).toBe(0);
  expect(db.prepare("SELECT COUNT(*) AS n FROM direct_threads").get()?.n).toBe(1);
  closeDatabase(dir);
  expect(listTasks(dir,{})).toEqual(result);
});

it("rebuilds the view from current facts without dispatch and keeps archived and removed tasks out", ()=>{
  const {dir,db,add}=fixture();
  add("run","repair_review","running");
  const task=listTasks(dir,{}).tasks[0];
  db.exec(`UPDATE group_runs SET state='failed';
    INSERT INTO workspace_writers VALUES('run','/private/story');
    INSERT INTO run_checkpoints VALUES ('run','{"version":{"digest":"abc"},"test":{"status":"passed","detail":"ok"},"binding":"private","images":["hidden"]}');
    INSERT INTO run_steps (id,run_id,group_id,step_index,kind,title,status,created_at,updated_at)
      VALUES ('b','run','grp',2,'check','Second','failed','t','t'),('a','run','grp',1,'code','First','succeeded','t','t')`);
  const detail=getTask(dir,{id:task.id});
  expect(detail).toMatchObject({version:"abc",lane:"check",state:"failed",test:{status:"passed"}});
  expect(detail.steps.map(s=>s.id)).toEqual(["a","b"]);
  expect(JSON.stringify(detail)).not.toContain("hidden");
  db.exec("DELETE FROM workspace_writers; INSERT INTO conversation_archives VALUES ('group','grp','now')");
  expect(listTasks(dir,{}).tasks).toHaveLength(0);
  expect(()=>getTask(dir,{id:task.id})).toThrow(/归档/);
  db.exec("DELETE FROM conversation_archives");
  expect(listTasks(dir,{}).tasks[0]).toMatchObject({id:task.id,lane:"pending"});
  db.exec("DELETE FROM group_runs");
  expect(db.prepare("SELECT * FROM tw_task_owner").all()).toEqual([]);
  add("new");
  expect(listTasks(dir,{}).tasks[0].number).toBeGreaterThan(task.number);
});

it("uses a stable cursor across ties, filters by group, lane and literal text, and hides withdrawn runs", ()=>{
  const {dir,db,add}=fixture();
  for (let i=0;i<5;i++) add("r"+i);
  db.exec(`INSERT INTO turn_revisions VALUES ('group','grp','one','one','r4','withdraw','now')`);
  const first=listTasks(dir,{limit:2,query:"tesT",lane:"pending"});
  expect(first.tasks.map(t=>t.runId)).toEqual(["r3","r2"]);
  const second=listTasks(dir,{before:first.next,limit:2});
  expect(second.tasks.map(t=>t.runId)).toEqual(["r1","r0"]);
  expect(second.next).toBeUndefined();
  expect(listTasks(dir,{groupId:"other"}).tasks).toEqual([]);
  expect(listTasks(dir,{query:"%"}).tasks).toEqual([]);
  expect(()=>listTasks(dir,{lane:"invalid"})).toThrow();
  expect(()=>listTasks(dir,{before:{number:1}})).toThrow();
  expect(()=>listTasks(dir,{limit:300})).toThrow();
});

it("does not trust another group's source or a withdrawn message in a late checkpoint", ()=>{
  const {dir,db,add}=fixture();
  listTasks(dir,{});
  add("run");
  db.exec(`INSERT INTO run_checkpoints VALUES ('run','{"sourceMessageId":"two"}');
    UPDATE group_messages SET group_id='other' WHERE id='two'`);
  const row = listTasks(dir,{}).tasks[0];
  expect(getTask(dir,row).source).toBeUndefined();
  db.exec("UPDATE group_messages SET group_id='grp' WHERE id='two'");
  expect(getTask(dir,row).source?.id).toBe("two");
  db.exec("INSERT INTO turn_revisions VALUES ('group','grp','two','two','','withdraw','now')");
  expect(getTask(dir,row).source).toBeUndefined();
});

it("rolls back an interrupted installation, reopens a consistent backup and allows disabling the new reader", async()=>{
  const {dir,db,add}=fixture();
  add("run");
  const restored=temp();
  await backup(db, join(restored,"workspace.sqlite3"));
  const oldPages = Number(db.prepare("PRAGMA page_count").get()?.page_count);
  db.exec(`PRAGMA max_page_count=${oldPages}`);
  expect(()=>listTasks(dir,{})).toThrow(expect.objectContaining({errcode:13}));
  expect(db.isTransaction).toBe(false);
  expect(db.prepare("SELECT * FROM sqlite_master WHERE name='tw_task_owner'").get()).toBeUndefined();
  db.exec("PRAGMA max_page_count=1000000");
  const page = listTasks(dir,{});
  expect(page.tasks).toHaveLength(1);
  vi.stubEnv("RELAY_TASK_WORKSPACE","0");
  expect(listTasks(dir,{}).enabled).toBe(false);
  expect(()=>getTask(dir,page.tasks[0])).toThrow(/关闭/);
  expect(db.prepare("SELECT state FROM group_runs WHERE id='run'").get()?.state).toBe("awaiting_accept");
  vi.unstubAllEnvs();
  expect(listTasks(restored,{})).toEqual(page);
  expect(getTask(restored,{id:page.tasks[0].id}).runId).toBe("run");
  expect(listTasks(dir,{})).toEqual(page);
});

it("reports the last committed group history when the task index runs out of space", async()=>{
  const {dir,db,add}=fixture();
  add("run");
  bindReviewChannel("desktop");
  const params={groupId:"grp",_remoteWrite:false};
  const before=await dispatch(dir,"chat.state",params);
  const pages=Number(db.prepare("PRAGMA page_count").get()?.page_count);
  db.exec(`PRAGMA max_page_count=${pages}`);
  await expect(dispatch(dir,"work.list",{_reviewKey:"desktop"})).rejects.toThrow(
    /存储空间不足.*已回滚.*原群.*上次保存.*重试/);
  expect(db.isTransaction).toBe(false);
  const after=await dispatch(dir,"chat.state",{...params,taskSummary:1});
  expect(after.taskSummary).toBeUndefined();
  expect(before.messages).toHaveLength(2);
  expect(before.activeRun).toMatchObject({id:"run",state:"awaiting_accept"});
  expect(after.messages).toEqual(before.messages);
  expect(after.activeRun).toEqual(before.activeRun);
  expect(after.pendingRuns).toEqual(before.pendingRuns);
  expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
  expect(db.prepare("SELECT count(*) AS n FROM run_steps").get()?.n).toBe(0);
  expect(db.prepare("SELECT * FROM sqlite_master WHERE name='tw_task_owner'").get()).toBeUndefined();
  db.exec("PRAGMA max_page_count=1000000");
  expect(listTasks(dir,{}).tasks.map(task=>task.runId)).toEqual(["run"]);
});

it("keeps task details local and returns only requested numeric and enum fields to companions", async()=>{
  const {dir,add}=fixture();
  add("run","team","accepted");
  bindReviewChannel("desktop");
  await expect(dispatch(dir,"work.list",{})).rejects.toThrow(/桌面/);
  await expect(dispatch(dir,"work.get",{_reviewKey:"desktop",_remoteWrite:true})).rejects.toThrow(/桌面/);
  expect(REMOTE_RPC_ALLOWLIST.has("work.list")).toBe(false);
  const security={transport:"http" as const, encrypted:false, allowRemoteWrite:false};
  const params={groupId:"grp",taskSummary:1,_remoteWrite:false};
  const state=await dispatch(dir,"chat.state",params);
  expect(sanitizeRemoteResponse("chat.state",{},state,security)).not.toHaveProperty("taskSummary");
  const actual=sanitizeRemoteResponse("chat.state",params,state,security).taskSummary;
  expect(actual).toEqual({version:1,counts:{closed:1,active:0,pending:0,check:0},
    rows:[{number:1,mode:"team",state:"accepted",lane:"closed",round:0}]});
  const fake={taskSummary:{version:1,counts:{check:0,pending:1,active:0,closed:0,raw:"secret"},
    rows:[{number:1,mode:"team",state:"secret",lane:"pending",round:0}]}};
  expect(JSON.stringify(sanitizeRemoteResponse("chat.state",params,fake,security))).not.toContain("secret");
});


it("navigates to an exact visible source in its group without allowing an empty search", ()=>{
  const {dir,db}=fixture();
  const origin={groupId:"grp",query:"",anchor:"two"};
  expect(searchGroup(dir,origin).messages.map(m=>m.id)).toEqual(["one","two"]);
  expect(()=>searchGroup(dir,{groupId:"grp",query:""})).toThrow();
  db.exec("UPDATE group_messages SET group_id='other' WHERE id='two'");
  expect(()=>searchGroup(dir,origin)).toThrow(/变更/);
  db.exec("UPDATE group_messages SET group_id='grp'; INSERT INTO turn_revisions VALUES ('group','grp','two','two','','withdraw','now')");
  expect(()=>searchGroup(dir,origin)).toThrow(/变更/);
});

it("persists a single group receipt across a retry and restart without creating a run or authorization", async()=>{
  const dir=temp();
  const agent=await saveAgent(dir,{name:"Test",kind:"openai_compat",endpoint:"http://127.0.0.1:9/v1",model:"test"});
  const params={name:"New",commandId:"request",workspacePath:"",
    members:[{displayName:"Reviewer",role:"code_reviewer",agentId:agent.id}]};
  expect(()=>createGroup(dir,{...params,members:[]})).toThrow();
  const first=createGroup(dir,params);
  closeDatabase(dir);
  expect(createGroup(dir,params)).toEqual(first);
  expect(()=>createGroup(dir,{...params,name:"Changed"})).toThrow(/变化/);
  expect(()=>createGroup(dir,{...params,workspacePath:dir})).toThrow(/变化/);
  const db=openDatabase(dir);
  ensureChatTables(db);
  expect(db.prepare("SELECT COUNT(*) AS n FROM groups").get()?.n).toBe(1);
  expect(db.prepare("SELECT COUNT(*) AS n FROM group_members").get()?.n).toBe(1);
  expect(db.prepare("SELECT * FROM group_runs").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM workspace_writers").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM group_messages").all()).toEqual([]);
  removeGroup(dir,{id:first.id});
  expect(()=>createGroup(dir,params)).toThrow(/找不到/);
  expect(db.prepare("SELECT * FROM groups").all()).toEqual([]);
});

it("reads only linked visible cards even beyond a hundred runs and falls back to actual replies", ()=>{
  const {dir,db,add}=fixture();
  add("once","review_once","accepted");
  db.exec(`INSERT INTO run_checkpoints VALUES ('once','{"sourceMessageId":"one"}');
    INSERT INTO group_messages(id,group_id,sender_kind,member_name,content,run_id,created_at,updated_at)
      VALUES ('reply','grp','agent','Reviewer','Checked','once','t','t')`);
  for (let i=0;i<110;i++) add("bulk"+i);
  expect(listTasks(dir,{limit:100}).tasks.some(t=>t.runId==="once")).toBe(false);
  const rev=workRevision(dir);
  const request={groupId:"grp",sources:["one"]};
  const linked=groupCards(dir,request);
  expect(linked).toMatchObject([{member:"Reviewer",runId:"once",sourceId:"one"}]);
  expect(groupCards(dir,{...request,groupId:"other"})).toEqual([]);
  expect(getTask(dir,linked[0]).steps).toMatchObject([{id:"reply",member:"Reviewer",output:"Checked"}]);
  expect(workRevision(dir)).toBe(rev);
  add("late");
  db.exec(`INSERT INTO run_checkpoints VALUES ('late','{"sourceMessageId":"one"}')`);
  expect(workRevision(dir)).not.toBe(rev);
  expect(groupCards(dir,request).some(t=>t.sourceId)).toBe(false);
  expect(()=>groupCards(dir,{...request,sources:Array(501).fill("one")})).toThrow();
  vi.stubEnv("RELAY_TASK_WORKSPACE","0");
  expect(groupCards(dir,request)).toEqual([]);
  expect(workRevision(dir)).toBe("");
});
it("separates read-only discussions from accepted deliveries and never promotes an earlier reply",()=>{
  const {dir,db,add}=fixture();
  const point=db.prepare("INSERT INTO run_checkpoints VALUES (?,?)");
  add("meeting","team","accepted");
  const requirement="A".repeat(140)+"最后一句";
  db.prepare("UPDATE group_runs SET requirement=? WHERE id='meeting'").run(requirement);
  add("talk","team","accepted");
  add("ship","team","accepted");
  add("legacy","team","accepted");
  point.run("meeting",JSON.stringify({discussion:true,consultation:true,targets:["a","b"],completed:5}));
  point.run("talk",JSON.stringify({discussion:true,targets:["a","b"],completed:2}));
  point.run("ship",JSON.stringify({team:{approved:{content:"artifact"}}}));
  point.run("legacy","{");
  const tasks=listTasks(dir,{}).tasks;
  expect(tasks.map(t=>t.teamKind)).toEqual([null,"delivery","discussion","consultation"]);
  const meeting=tasks[3];
  expect(meeting.title).toBe("A".repeat(139)+"…");
  expect(getTask(dir,meeting).requirement).toBe(requirement);
  const reply=db.prepare(`INSERT INTO group_messages (id,group_id,run_id,mode,sender_kind,member_id,member_name,
    status,content,created_at,updated_at) VALUES (?,'grp','meeting','team','agent',?,?,'succeeded',?,'now','now')`);
  for (const [i,id] of ["a","b","a","b"].entries()) reply.run("m"+i,id,id.toUpperCase(),"opinion");
  expect(getTask(dir,meeting).meeting).toBeUndefined();
  const summary="会商 · 负责人汇总\n\n**决议**\n"+"甲".repeat(2150)+"\n\n**待裁决**\n时间";
  reply.run("last","a","A",summary);
  expect(getTask(dir,meeting).meeting).toEqual({member:"A",content:summary});
  db.exec("UPDATE group_messages SET member_id='b' WHERE id='last'");
  expect(getTask(dir,meeting).meeting).toBeUndefined();
  db.exec("UPDATE group_messages SET member_id='a' WHERE id='last'; UPDATE group_runs SET state='failed' WHERE id='meeting'");
  expect(getTask(dir,meeting).meeting).toBeUndefined();
  db.exec("UPDATE group_runs SET state='accepted' WHERE id='meeting'; UPDATE group_messages SET status='failed' WHERE id='m1'");
  expect(getTask(dir,meeting).meeting).toBeUndefined();
  db.exec("UPDATE group_messages SET status='succeeded' WHERE id='m1'; DELETE FROM group_messages WHERE id='last'");
  expect(getTask(dir,meeting).meeting).toBeUndefined();
  expect(getTask(dir,tasks[2]).meeting).toBeUndefined();
});
