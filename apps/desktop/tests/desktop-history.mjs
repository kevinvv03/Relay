import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron } from "playwright-core";

const profile=mkdtempSync(join(tmpdir(),"relay-history-"));
const app=await electron.launch({
  executablePath:resolve(process.argv[2] || "build/Relay.app/Contents/MacOS/Relay"),
  args:["--user-data-dir="+profile],timeout:20000,
});
try {
  const page=await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const button=name=>page.getByRole("button",{name,exact:true}).first();
  const item=text=>page.getByText(text,{exact:true}).first();
  await item("本机已连接").waitFor();
  const [group,thread]=await page.evaluate(async ()=>{
    const {agent}=await window.relay.saveAgent({
      name:"Archive",kind:"openai_compat",endpoint:"http://127.0.0.1:9/v1",model:"offline",
    });
    const {thread}=await window.relay.createDirectThread({agentId:agent.id,title:"Long thread"});
    const {group}=await window.relay.createGroup({name:"Long group",workspacePath:"",
      members:["developer","code_reviewer"].map(role=>({role,displayName:role,agentId:agent.id}))});
    return [group.id,thread.id];
  });
  const db=new DatabaseSync(join(profile,"workspace.sqlite3"));
  try {
    db.exec("BEGIN IMMEDIATE");
    const message=db.prepare(`INSERT INTO group_messages(id,group_id,sender_kind,content,created_at,updated_at)
      VALUES(?,?,'user',?,?,?)`);
    const direct=db.prepare(`INSERT INTO direct_messages(id,thread_id,role,content,created_at,updated_at)
      VALUES(?,?,'user',?,?,?)`);
    for(let i=1;i<=160;i++){
      const t=new Date(1700000000000+i*1000).toISOString();
      message.run("g"+i,group,(i<=35 ? "Early hit ":"Other ")+i,t,t);
      direct.run("d"+i,thread,"Direct text "+i,t,t);
    }
    db.exec("COMMIT");
  } finally {db.close();}
  await page.reload();
  await item("Long group").click();
  const composer=page.getByLabel("群聊消息",{exact:true});
  await composer.fill("Keep me");
  await button("搜索消息").click();
  await page.locator(".gc-search-bar input").fill("Early hit");
  await button("更多结果").click();
  await item("Early hit 1").click();
  await page.locator('.history-row[aria-current="true"]').filter({hasText:"Early hit 1"}).waitFor();
  assert.equal(await page.locator("div.history-row").count(),7);
  await button("返回结果").click();
  await item("Early hit 1").waitFor();
  await button("关闭消息搜索").click();
  assert.equal(await composer.inputValue(),"Keep me");
  await item("Long thread").click();
  await item("Direct text 160").waitFor();
  assert.equal(await item("Direct text 1").count(),0);
  await button("加载更早消息").click();
  await item("Direct text 41").waitFor();
  await button("加载更早消息").click();
  await item("Direct text 1").waitFor();
  assert.equal(await button("加载更早消息").count(),0);
  assert.equal(await page.getByText("Direct text 101",{exact:true}).count(),1);
  assert.deepEqual(errors,[]);
  console.log("Desktop history: older search hits, context, draft and direct paging passed");
} finally {
  await app.close();
}
