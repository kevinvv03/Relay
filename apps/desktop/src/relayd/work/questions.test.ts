import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { saveAgent, testAgent } from "../agents.js";
import { ensureChatTables, pauseRun, resumeRun, sendChat } from "../chat.js";
import { openDatabase, closeDatabase, type Data } from "../db.js";
import { createGroup, removeGroup } from "../groups.js";
import { REMOTE_RPC_ALLOWLIST } from "../remoteRpcPolicy.js";
import { bindReviewChannel, dispatch, startQuestions } from "../server.js";
import { availableRoot, reserveWriter } from "../workspaceWriters.js";
import { limitTeamBatch, resources } from "./questionResources.js";
import { accept, installQuestions, listQuestions, receipt } from "./questionStore.js";
import { QuestionQueue, recoverQuestions } from "./questions.js";
import type { Question, QuestionRequest } from "./questionTypes.js";

const cleanup:(()=>void)[]=[];
afterEach(()=>{
  vi.unstubAllEnvs();
  bindReviewChannel("");
  for (const fn of cleanup.splice(0).reverse()) fn();
});

function reply(res:ServerResponse,text="answer") {
  res.writeHead(200,{"content-type":"application/json"});
  res.end(JSON.stringify({choices:[{message:{content:text},finish_reason:"stop"}]}));
}

async function fixture(opts:{
  respond?:(res:ServerResponse,body:Data)=>void; protocol?:string;
  secrets?:(ids:string[])=>Promise<Record<string,string>>; manual?:boolean;
}={}) {
  const dir=mkdtempSync(join(tmpdir(),"relay-ask-"));
  const db=openDatabase(dir);
  ensureChatTables(db);
  const bodies:Data[]=[];
  const server=createServer(async(req,res)=>{
    if (req.method==="GET") {
      res.writeHead(200,{"content-type":"application/json"});
      res.end(JSON.stringify({data:[{id:"local"}]}));
      return;
    }
    let raw="";
    for await (const part of req) raw+=part;
    const body=JSON.parse(raw);
    bodies.push(body);
    if (opts.respond) opts.respond(res,body);
    else reply(res);
  });
  cleanup.push(()=>{
    server.closeAllConnections();
    server.close();
    closeDatabase(dir);
    rmSync(dir,{recursive:true,force:true});
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const port=(server.address() as {port:number}).port;
  const agent=await saveAgent(dir,{name:"Local",kind:"openai_compat",endpoint:"http://127.0.0.1:"+port+"/v1",
    model:"local",protocol:opts.protocol??"openai_chat"});
  await testAgent(dir,{id:agent.id});
  const members=["Alice","Bea","Chris"].map(displayName=>({
    displayName,role:"general",agentId:agent.id,promptMode:"append",promptText:"private instruction",
  }));
  const group=createGroup(dir,{name:"Private group",members,workspacePath:dir});
  const groupId=String(group.id);
  const queue=new QuestionQueue(dir,opts.secrets??(async()=>({})));
  if (!opts.manual) queue.start();
  else installQuestions(dir);
  cleanup.push(()=>queue.close());
  const page=()=>listQuestions(dir,{groupId});
  const request=(name="Bea",content="Explain this word"):QuestionRequest=>{
    const {memberId,stamp}=page().recipients.find(m=>m.name===name)!;
    return {memberId,stamp,groupId,content,commandId:randomUUID(),allowParallel:true};
  };
  const submit=(params:QuestionRequest)=>queue.dispatch("question.submit",params).question as Question;
  const current=(params:QuestionRequest)=>receipt(dir,params)!;
  const control=(q:Question,action="cancel")=>queue.dispatch("question."+action,{
    groupId,id:q.receipt.id,state:q.state,attempt:q.attempt,
  }).question as Question;
  return {dir,db,queue,groupId,bodies,agent,page,request,submit,current,control};
}

it("commits before acknowledging and returns the same receipt without routing the body or any private material",async()=>{
  const f=await fixture();
  const q=f.request("Bea","  @Alice /fix\n> @Chris\n```\n@Alice\n```  ");
  const first=f.submit(q);
  expect(first.state).toBe("queued");
  expect(f.bodies).toHaveLength(0);
  expect(f.current(q)).toEqual(first);
  expect(f.submit(q)).toEqual(first);
  expect(()=>f.submit({...q,allowParallel:false})).toThrow(/内容不同/);
  expect(()=>f.submit({...q,allowParallel:"true" as unknown as boolean})).toThrow(/并发授权/);
  expect(()=>f.submit({...q,content:q.content.trim()})).toThrow(/内容不同/);
  expect(()=>f.submit({...q,memberId:f.request("Alice").memberId})).toThrow(/内容不同/);
  for (const extra of ["images","tools","sessionId","workspace","history","_secrets","role","agentId"])
    expect(()=>f.queue.dispatch("question.submit",{...q,[extra]:"forbidden"})).toThrow(/纯文本/);
  await expect.poll(()=>f.current(q).state).toBe("succeeded");
  const done=f.submit(q);
  expect(done.receipt).toEqual(first.receipt);
  expect(done.answer).toBe("answer");
  expect(f.bodies).toEqual([{model:"local",messages:[{role:"user",content:q.content}],stream:true,max_tokens:2048,temperature:0.2}]);
  expect(f.db.prepare("SELECT kind FROM tw_question_events ORDER BY seq").all().map(e=>e.kind)).toEqual(
    ["received","reserved","sending","http_200","first_output","succeeded"]);
  expect(f.db.prepare("SELECT * FROM group_messages").all()).toHaveLength(0);
  expect(f.db.prepare("SELECT * FROM group_runs").all()).toHaveLength(0);
  expect(f.db.prepare("SELECT * FROM workspace_writers").all()).toHaveLength(0);
  expect(JSON.stringify(f.page())).not.toContain(f.dir);
  expect(JSON.stringify(f.page())).not.toContain("private instruction");
});

it("separates receipt, headers and first visible output and excludes provider reasoning",async()=>{
  let source:ServerResponse;
  const f=await fixture({respond:res=>{
    source=res;
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.write('data: {"choices":[{"delta":{"reasoning_content":"private"}}]}\n\n');
  }});
  const q=f.request();
  f.submit(q);
  await expect.poll(()=>f.current(q).respondedAt).toBeTruthy();
  expect(f.current(q)).toMatchObject({state:"sending",answer:"",firstOutputAt:""});
  source!.write('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n');
  await expect.poll(()=>f.current(q).answer).toBe("Hi");
  expect(f.current(q).firstOutputAt).toBeTruthy();
  expect(f.current(q).finishedAt).toBe("");
  source!.end('data: {"choices":[{"delta":{"content":" there"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  await expect.poll(()=>f.current(q).state).toBe("succeeded");
  expect(f.current(q).answer).toBe("Hi there");
  expect(JSON.stringify(f.page())).not.toContain("private");
});

it("keeps a blocked legacy member in order while a distinct member on the same connection completes",async()=>{
  let release:()=>void;
  const f=await fixture({respond:(res,body)=>{
    if (JSON.stringify(body).includes("hold-A")) release=()=>reply(res,"A finished");
    else reply(res,"B finished");
  }});
  const sent=sendChat(f.dir,{groupId:f.groupId,mode:"chat",content:"@Alice hold-A"});
  await expect.poll(()=>f.bodies.length).toBe(1);
  const c=f.request("Alice","C waits"),b=f.request("Bea","B isolated");
  const queued=f.submit(c);
  f.submit(b);
  await expect.poll(()=>f.current(b).state).toBe("succeeded");
  expect(f.current(c)).toMatchObject({state:"queued",sentAt:""});
  expect(f.page().items.find(item=>item.memberId===c.memberId)?.reason).toContain("会话释放");
  expect(f.bodies[1].messages).toEqual([{role:"user",content:"B isolated"}]);
  const state=()=>f.db.prepare("SELECT state FROM group_runs WHERE id=?").get(String((sent.run as Data).id))?.state;
  expect(state()).toBe("running");
  expect(f.control(queued).state).toBe("cancelled");
  release!();
  await expect.poll(state).toBe("accepted");
  expect(f.bodies).toHaveLength(2);
  expect(f.current(c).state).toBe("cancelled");
});

it("enforces per-connection limits and isolates cancellation in both orders",async()=>{
  const replies:ServerResponse[]=[];
  const f=await fixture({respond:res=>{replies.push(res);}});
  const a=f.request("Alice","first"),b=f.request("Bea","second"),c=f.request("Chris","third");
  f.submit(a);f.submit(b);f.submit(c);
  await expect.poll(()=>replies.length).toBe(2);
  expect(f.current(c).state).toBe("queued");
  expect(()=>sendChat(f.dir,{groupId:f.groupId,mode:"chat",content:"@Alice no"})).toThrow(/独立提问/);
  expect(f.db.prepare("SELECT * FROM group_messages").all()).toHaveLength(0);
  const stopped=f.control(f.current(b));
  expect(stopped.state).toBe("unknown");
  expect(f.current(a).state).toBe("sending");
  expect(()=>f.control({...stopped,attempt:"stale"},"release")).toThrow(/变化/);
  expect(f.control(stopped,"release").reason).toContain("已解除等待");
  await expect.poll(()=>replies.length).toBe(3);
  reply(replies[2],"third finished");
  await expect.poll(()=>f.current(c).state).toBe("succeeded");
  expect(f.current(a).state).toBe("sending");
  reply(replies[0],"first finished");
  await expect.poll(()=>f.current(a).state).toBe("succeeded");
  expect(f.current(a).answer).toBe("first finished");
  expect(f.current(b).answer).toBe("");
});

it("revalidates after secret lookup and honors cancellation before sending",async()=>{
  const resolvers:((keys:Record<string,string>)=>void)[]=[];
  const f=await fixture({secrets:ids=>{
    expect(ids).toEqual([f.agent.id]);
    return new Promise(resolve=>resolvers.push(resolve));
  }});
  f.db.exec("UPDATE agent_connections SET has_secret=1");
  const a=f.request("Alice"), b=f.request("Bea");
  f.submit(a);f.submit(b);
  await expect.poll(()=>resolvers.length).toBe(2);
  expect(f.current(a).state).toBe("reserved");
  f.control(f.current(a));
  f.db.exec("UPDATE groups SET revision=revision+1");
  for (const release of resolvers) release({[String(f.agent.id)]:"test-only"});
  await expect.poll(()=>f.current(b).state).toBe("failed");
  expect(f.current(a).state).toBe("cancelled");
  expect(f.bodies).toHaveLength(0);
  expect(()=>f.submit({...a,commandId:"stale"})).toThrow(/变化/);
  expect(f.db.prepare("SELECT * FROM tw_question_events WHERE kind='sending'").all()).toHaveLength(0);
});

it("rejects unsupported hosts, missing verification, changed bindings, stale controls and remote callers",async()=>{
  const f=await fixture({manual:true});
  const stop=startQuestions(f.dir);
  cleanup.push(stop);
  bindReviewChannel("private-key");
  const q=f.request();
  for (const method of ["question.list","question.submit","question.cancel","question.receipt","question.release"]) {
    expect(REMOTE_RPC_ALLOWLIST.has(method)).toBe(false);
    await expect(dispatch(f.dir,method,q)).rejects.toThrow(/桌面/);
    await expect(dispatch(f.dir,method,{...q,_reviewKey:"private-key",_remoteWrite:true})).rejects.toThrow(/桌面/);
  }
  f.db.exec("UPDATE agent_connections SET status='detected'");
  expect(()=>f.submit(f.request())).toThrow(/测试/);
  f.db.exec("UPDATE agent_connections SET status='available',kind='codex_desktop'");
  expect(()=>f.submit(f.request())).toThrow(/API/);
  f.db.exec("UPDATE agent_connections SET kind='openai_compat',model='other'");
  expect(()=>f.submit(q)).toThrow(/变化/);
  expect(f.bodies).toHaveLength(0);
  const list=await dispatch(f.dir,"question.list",{groupId:f.groupId,_reviewKey:"private-key"});
  expect(list.items).toEqual([]);
});

it("keeps unknown requests quarantined and never retries an HTTP failure without consent",async()=>{
  const f=await fixture({respond:res=>{res.writeHead(503).end("private server message");}});
  const q=f.request();
  f.submit(q);
  await expect.poll(()=>f.current(q).state).toBe("unknown");
  const follow=f.request();
  f.submit(follow);
  expect(f.submit(q).state).toBe("unknown");
  expect(f.current(follow).state).toBe("queued");
  expect(f.current(q).reason).not.toContain("private");
  expect(()=>removeGroup(f.dir,{id:f.groupId})).toThrow(/独立提问/);
  f.control(f.current(q),"release");
  await expect.poll(()=>f.current(follow).state).toBe("unknown");
  expect(f.bodies).toHaveLength(2);
  f.control(f.current(follow),"release");
  removeGroup(f.dir,{id:f.groupId});
  expect(f.db.prepare("SELECT * FROM tw_questions").all()).toHaveLength(0);
  expect(f.db.prepare("SELECT * FROM tw_question_events").all()).toHaveLength(0);
});

it("restores receipts, retries only unsent reservations and preserves unknown writer ownership across restart",async()=>{
  const f=await fixture({manual:true});
  const items=["Alice","Bea","Chris"].map(name=>f.request(name));
  for (const q of items) accept(f.dir,q);
  f.db.exec(`UPDATE tw_questions SET state='reserved',attempt='before' WHERE seq=2;
    UPDATE tw_questions SET state='sending',attempt='after',sent_at='sent',answer='partial' WHERE seq=3;`);
  f.db.prepare("INSERT INTO group_runs(id,group_id,mode,state,requirement,created_at,updated_at) VALUES('old',?,'team','stopped','work','x','x')").run(f.groupId);
  reserveWriter(f.dir,"old",f.dir);
  closeDatabase(f.dir);
  recoverQuestions(f.dir);
  recoverQuestions(f.dir);
  expect(items.map(q=>f.current(q).state)).toEqual(["queued","queued","unknown"]);
  expect(f.current(items[2])).toMatchObject({attempt:"after",answer:"partial",sentAt:"sent"});
  expect(accept(f.dir,items[2]).receipt).toEqual(f.current(items[2]).receipt);
  expect(openDatabase(f.dir).prepare("SELECT COUNT(*) AS n FROM tw_question_events WHERE kind='unknown'").get()?.n).toBe(1);
  const db=openDatabase(f.dir);
  const child=join(f.dir,"child"),alias=join(f.dir,"alias");
  mkdirSync(child);
  symlinkSync(child,alias);
  for (const path of [f.dir,child,alias]) expect(()=>availableRoot(db,path)).toThrow(/关联目录/);
  expect(f.bodies).toHaveLength(0);
  vi.stubEnv("RELAY_PARALLEL_READ","0");
  recoverQuestions(f.dir);
  expect(items.map(q=>f.current(q).state)).toEqual(["cancelled","cancelled","unknown"]);
  expect(f.page().enabled).toBe(false);
  expect(()=>accept(f.dir,f.request())).toThrow(/关闭/);
  expect(db.prepare("SELECT * FROM workspace_writers").all()).toHaveLength(1);
});

it("records neither a receipt nor a dispatch when storage fails, and preserves history on rollback",async()=>{
  const f=await fixture();
  const ok=f.request();
  f.submit(ok);
  await expect.poll(()=>f.current(ok).state).toBe("succeeded");
  const full=f.request("Bea","a".repeat(16000));
  f.db.exec(`PRAGMA max_page_count=${Number(f.db.prepare("PRAGMA page_count").get()?.page_count)}`);
  expect(()=>f.submit(full)).toThrow(expect.objectContaining({errcode:13}));
  expect(f.current(full)).toBeUndefined();
  expect(f.db.isTransaction).toBe(false);
  expect(f.bodies).toHaveLength(1);
  f.db.exec("PRAGMA max_page_count=1000000");
  vi.stubEnv("RELAY_PARALLEL_READ","0");
  expect(f.page().items[0].answer).toBe("answer");
  expect(()=>f.submit(full)).toThrow(/已关闭/);
  expect(f.submit(ok).receipt).toEqual(f.current(ok).receipt);
});

it("uses the messages protocol without adding a system role, tools or group memory",async()=>{
  const f=await fixture({protocol:"anthropic_messages",respond:res=>{
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({type:"message",content:[{type:"text",text:"bonjour"}],stop_reason:"end_turn"}));
  }});
  const q=f.request();
  f.submit(q);
  await expect.poll(()=>f.current(q).state).toBe("succeeded");
  expect(f.bodies[0]).toMatchObject({messages:[{role:"user",content:q.content}]});
  expect(f.bodies[0]).not.toHaveProperty("system");
  expect(f.bodies[0]).not.toHaveProperty("tools");
  expect(f.current(q).answer).toBe("bonjour");
});

it("defaults to serial use of one API origin until both requests allow a second session",async()=>{
  const pending:ServerResponse[]=[];
  const f=await fixture({respond:res=>pending.push(res)});
  const a={...f.request("Alice"),allowParallel:undefined};
  const b=f.request("Bea");
  f.submit(a);
  await expect.poll(()=>pending.length).toBe(1);
  f.submit(b);
  expect(f.page().items[0].reason).toContain("按顺序");
  expect(f.current(a).allowParallel).toBe(false);
  expect(resources(f.db).slots).toBe(1);
  reply(pending[0]);
  await expect.poll(()=>pending.length).toBe(2);
  expect(f.current(a).state).toBe("succeeded");
  expect(f.current(b).state).toBe("sending");
  const c={...f.request("Chris"),allowParallel:false};
  f.submit(c);
  expect(f.page().items[0].reason).toContain("按顺序");
  reply(pending[1]);
  await expect.poll(()=>pending.length).toBe(3);
  reply(pending[2]);
  await expect.poll(()=>f.current(c).state).toBe("succeeded");
});

it("retains an in-flight turn on pause, excludes its own reservation on resume and accounts for team batches",async()=>{
  const calls:ServerResponse[]=[];
  const f=await fixture({respond:res=>calls.push(res)});
  const sent=sendChat(f.dir,{groupId:f.groupId,mode:"chat",content:"@Alice hold-A"});
  const runId=String((sent.run as Data).id);
  await expect.poll(()=>calls.length).toBe(1);
  pauseRun(f.dir,{runId});
  const b=f.request("Bea");
  f.submit(b);
  await expect.poll(()=>calls.length).toBe(2);
  expect(resources(f.db).slots).toBe(2);
  const batch=[1,2,3].map(i=>({agentKind:"openai_compat",agentEndpoint:"https://local-"+i+".invalid"}));
  expect(limitTeamBatch(f.db,runId,batch)).toBe(2);
  expect(limitTeamBatch(f.db,runId,batch.map(()=>({agentKind:"openai_compat",agentEndpoint:f.agent.endpoint})))).toBe(1);
  const c=f.request("Alice","after the current turn");
  f.submit(c);
  expect(()=>resumeRun(f.dir,{runId})).not.toThrow();
  expect(f.current(c).state).toBe("queued");
  f.control(f.current(c));
  reply(calls[1],"B reply");
  reply(calls[0],"A reply");
  await expect.poll(()=>f.current(b).state).toBe("succeeded");
  await expect.poll(()=>resources(f.db).slots).toBe(0);
  expect(calls).toHaveLength(2);
});

it("does not publish partial output received after the binding changes",async()=>{
  let source:ServerResponse|undefined;
  const f=await fixture({respond:res=>{source=res;res.writeHead(200,{"content-type":"text/event-stream"});res.flushHeaders();}});
  const q=f.request();
  f.submit(q);
  await expect.poll(()=>f.current(q).respondedAt).toBeTruthy();
  f.db.exec("UPDATE agent_connections SET model='different'");
  source!.write('data: {"choices":[{"delta":{"content":"should be hidden"}}]}\n\n');
  await expect.poll(()=>f.current(q).state).toBe("unknown");
  expect(f.current(q).answer).toBe("");
  expect(f.current(q).firstOutputAt).toBe("");
  expect(f.bodies).toHaveLength(1);
});

it("preserves receipt order when a new group turn arrives before the queue pump",async()=>{
  const f=await fixture({manual:true});
  const earlier=f.request("Alice","First in line");
  const queued=accept(f.dir,earlier);
  let rejected="";
  try {
    sendChat(f.dir,{groupId:f.groupId,mode:"chat",content:"@Alice later"});
    await expect.poll(()=>f.db.prepare("SELECT state FROM group_runs").get()?.state).toBe("accepted");
  } catch (e) {
    rejected=String(e);
  }
  expect(rejected).toMatch(/排队/);
  expect(f.bodies).toHaveLength(0);
  expect(f.db.prepare("SELECT * FROM group_messages").all()).toHaveLength(0);
  f.control(queued);
  sendChat(f.dir,{groupId:f.groupId,mode:"chat",content:"@Alice now"});
  await expect.poll(()=>f.db.prepare("SELECT state FROM group_runs").get()?.state).toBe("accepted");
  expect(f.bodies).toHaveLength(1);
});
