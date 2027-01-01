// Run each interruption in a separate Node process. Process exit deliberately
// bypasses QuestionQueue.close() and all cooperative shutdown handlers.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { saveAgent, testAgent } from "../dist/relayd/agents.js";
import { ensureChatTables } from "../dist/relayd/chat.js";
import { openDatabase, closeDatabase } from "../dist/relayd/db.js";
import { createGroup } from "../dist/relayd/groups.js";
import { reserveWriter } from "../dist/relayd/workspaceWriters.js";
import { acquireScheduler } from "../dist/relayd/work/questionResources.js";
import { installQuestions, listQuestions, receipt } from "../dist/relayd/work/questionStore.js";
import { QuestionQueue } from "../dist/relayd/work/questions.js";

const interrupted=73;
const startQueue=dir=>{
  const queue=new QuestionQueue(dir,async()=>({}));
  queue.start();
  return queue;
};

if (process.argv[2]==="--interrupt") {
  const [, , ,dir,step,raw]=process.argv;
  const request=JSON.parse(raw);
  const unlock=acquireScheduler(dir);
  const db=openDatabase(dir);
  const queue=startQueue(dir);
  const exec=db.exec.bind(db);
  // Observe the actual SQLite boundary. Do not alter any durable state
  // or add test switches to the production scheduler.
  db.exec=sql=>{
    if (sql!=="COMMIT") return exec(sql);
    const state=db.prepare("SELECT state,responded_at FROM tw_questions").get();
    if (step==="host-finished" && state?.state==="succeeded") process.exit(interrupted);
    exec(sql);
    if ((step==="reserved" && state?.state==="reserved") ||
        (step==="sending" && state?.state==="sending") ||
        (step==="headers" && state?.responded_at) ||
        (step==="committed" && state?.state==="succeeded")) process.exit(interrupted);
  };
  queue.dispatch("question.submit",request);
  if (step==="received") process.exit(interrupted);
  for (let i=0;i<300;i++) {
    if (step==="projected" && listQuestions(dir,request).items[0]?.state==="succeeded") process.exit(interrupted);
    await delay(20);
  }
  unlock();
  throw Error("Missed interruption point "+step);
} else {
  let hits=0;
  const server=createServer((req,res)=>{
    res.setHeader("Content-Type","application/json");
    if (req.method==="GET") return res.end(JSON.stringify({data:[{id:"local"}]}));
    req.resume();
    hits++;
    res.end(JSON.stringify({choices:[{message:{content:"complete"},finish_reason:"stop"}]}));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try {
    for (const [step,before,after,first,total] of [
      ["received",      "queued",   "succeeded",0,1],
      ["reserved",      "reserved", "succeeded",0,1],
      ["sending",       "sending",  "unknown",  0,0],
      ["headers",       "sending",  "unknown",  1,1],
      ["host-finished", "sending",  "unknown",  1,1],
      ["committed",     "succeeded","succeeded",1,1],
      ["projected",     "succeeded","succeeded",1,1],
    ]) {
      const dir=mkdtempSync(join(tmpdir(),"relay-boundary-"));
      let unlock,queue;
      try {
        hits=0;
        const db=openDatabase(dir);
        ensureChatTables(db);
        installQuestions(dir);
        const agent=await saveAgent(dir,{name:"Local",kind:"openai_compat",model:"local",
          endpoint:"http://127.0.0.1:"+server.address().port+"/v1"});
        await testAgent(dir,{id:agent.id});
        const members=[{displayName:"Reader",agentId:agent.id,role:"general"}];
        const groupId=createGroup(dir,{name:"Temporary",workspacePath:"",members}).id;
        const writer=await saveAgent(dir,{name:"Inactive",kind:"openai_compat",model:"offline",
          endpoint:"http://127.0.0.1:9/v1"});
        const owner=createGroup(dir,{name:"Unconfirmed",workspacePath:dir,
          members:[{displayName:"Writer",agentId:writer.id,role:"general"}]}).id;
        db.prepare("INSERT INTO group_runs(id,group_id,mode,state,requirement,created_at,updated_at) VALUES('old',?,'team','stopped','work','x','x')").run(owner);
        const root=reserveWriter(dir,"old",dir);
        const {memberId,stamp}=listQuestions(dir,{groupId}).recipients[0];
        const request={groupId,memberId,stamp,content:"A text question",commandId:randomUUID()};
        closeDatabase(dir);
        const child=spawn(process.execPath,[fileURLToPath(import.meta.url),"--interrupt",dir,step,JSON.stringify(request)],
          {timeout:15000,stdio:["ignore","ignore","inherit"]});
        const code=await new Promise((resolve,reject)=>{
          child.on("error",reject);
          child.on("exit",resolve);
        });
        assert.equal(code,interrupted,step);
        unlock=acquireScheduler(dir);
        const original=receipt(dir,request);
        assert.equal(original.state,before,step);
        assert.equal(hits,first,step);
        queue=startQueue(dir);
        for (let i=0;i<200 && receipt(dir,request).state!==after;i++) await delay(20);
        const current=receipt(dir,request);
        assert.equal(current.state,after,step);
        assert.deepEqual(current.receipt,original.receipt);
        assert.deepEqual(queue.dispatch("question.submit",request).question,current);
        if (after==="succeeded") assert.equal(current.answer,"complete");
        else assert.equal(current.released,false);
        await delay(35);
        assert.equal(hits,total,step);
        const next=openDatabase(dir);
        assert.equal(next.prepare("SELECT count(*) AS n FROM tw_questions").get().n,1);
        assert.equal(next.prepare("SELECT root FROM workspace_writers WHERE run_id='old'").get().root,root);
        console.log(step+": "+before+" → "+after+", requests "+first+" → "+hits);
      } finally {
        queue?.close();
        closeDatabase(dir);
        unlock?.();
        rmSync(dir,{recursive:true,force:true});
      }
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
