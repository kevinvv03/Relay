import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron } from "playwright-core";

const profile=mkdtempSync(join(tmpdir(),"relay-questions-"));
const calls=[];
let release;
const server=createServer(async (req,res)=>{
  res.setHeader("Content-Type","application/json");
  if (req.method==="GET") return res.end(JSON.stringify({data:[{id:"demo"}]}));
  let raw="";
  for await (const chunk of req) raw+=chunk;
  const body=JSON.parse(raw);
  calls.push(body);
  const respond=text=>res.end(JSON.stringify({choices:[{message:{content:text},finish_reason:"stop"}]}));
  if (raw.includes("hold-the-group")) release=()=>respond("第一条任务已完成");
  else respond("**蓝色**是冷色。");
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const app=await electron.launch({
  executablePath:resolve(process.argv[2] || "build/Relay.app/Contents/MacOS/Relay"),
  args:["--user-data-dir="+profile],timeout:20000,
});
try {
  const page=await app.firstWindow();
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const button=name=>page.getByRole("button",{name,exact:true}).first();
  const label=name=>page.getByLabel(name,{exact:true}).first();
  const shot=async name=>{
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name);
    assert(await page.evaluate(()=>[...document.querySelectorAll(".iq-composer,.iq-panel,.iq-feed,.iq-concurrency")]
      .every(el=>el.scrollWidth<=el.clientWidth+1)),name+" panel overflow");
    assert(await page.locator(".iq-concurrency").evaluate(el=>el.clientHeight<=50),name+" text wrap");
    if (process.env.RELAY_UI_SHOTS) await page.screenshot({animations:"disabled",path:join(process.env.RELAY_UI_SHOTS,name+".png")});
  };
  await page.getByText("本机已连接",{exact:true}).first().waitFor();
  const group=await page.evaluate(async port=>{
    const {agent}=await window.relay.saveAgent({name:"本地测试服务",kind:"openai_compat",
      endpoint:"http://127.0.0.1:"+port+"/v1",model:"demo"});
    await window.relay.testAgent(agent.id);
    const members=["Alice","Bea"].map(displayName=>({displayName,agentId:agent.id,role:"general",
      promptMode:"append",promptText:"Private member rule"}));
    return (await window.relay.createGroup({name:"产品讨论组",workspacePath:"",members})).group;
  },server.address().port);
  await page.reload();
  await page.setViewportSize({width:1340,height:830});
  const composer=label("群聊消息");
  // Plain notes, quoted mentions and code samples stay in the conversation.
  const note=await page.evaluate(groupId=>window.relay.chatSend({groupId,mode:"chat",
    content:"这是一条留言\n> @Alice 引用\n~~~\n@Bea 代码\n~~~"}),group.id);
  assert.equal(note.run,null);
  assert.equal(calls.length,0);
  await composer.fill("@Alice hold-the-group");
  await button("发送消息").click();
  await page.locator(".run-banner.running").first().waitFor();
  const panel=page.locator(".iq-panel");
  await button("独立提问").click();
  const input=label("独立提问内容"),select=label("独立提问收件人");
  await select.selectOption(group.members[0].id);
  await input.fill("等前一个问题结束再回答");
  await button("发送提问").click();
  await page.getByText(/等待当前成员的会话释放/).waitFor();
  assert.equal(calls.length,1);
  const duplicate=spawnSync(process.execPath,["apps/desktop/dist/relayd/main.js",profile,join(profile,"other.sock")],
    {encoding:"utf8",timeout:4500});
  assert.equal(duplicate.status,1);
  assert.match(duplicate.stderr,/已有运行中的 Relay 后台/);
  assert.equal(calls.length,1);
  await select.selectOption(group.members[1].id);
  await page.getByRole("checkbox",{name:/已确认服务支持/}).check();
  const text="蓝色是冷色还是暖色？";
  await input.fill(text);
  await input.evaluate(el=>el.dispatchEvent(new KeyboardEvent("keydown",{
    key:"Enter",ctrlKey:true,isComposing:true,bubbles:true,cancelable:true,
  })));
  assert.equal(calls.length,1);
  await input.press("Control+Enter");
  await panel.locator(".iq-answer strong").filter({hasText:"蓝色"}).waitFor();
  assert.equal(await panel.locator(".iq-answer p").first().innerText(),"蓝色是冷色。");
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1].messages,[{role:"user",content:text}]);
  assert.equal(calls[1].tools,undefined);
  await panel.locator("summary").first().click();
  await panel.getByText(/收到首段正文/).waitFor();
  await shot("ask-independent");
  await button("取消排队").click();
  await panel.getByText("已取消",{exact:true}).waitFor();
  const draft="这段草稿要留给 Bea";
  await input.fill(draft);
  release();
  await page.getByText("第一条任务已完成",{exact:true}).first().waitFor();
  assert.equal(await input.inputValue(),draft);
  assert(await input.evaluate(node=>node===document.activeElement));
  assert.equal(calls.length,2);
  await input.press("Tab");
  assert(await button("发送提问").evaluate(node=>node===document.activeElement));
  await page.keyboard.press("Escape");
  await page.waitForFunction(()=>document.activeElement?.matches(".iq-open"));
  await composer.fill("群里的另一条草稿");
  await page.setViewportSize({width:390,height:790});
  await button("独立提问").click();
  assert.equal(await input.inputValue(),draft);
  const db=new DatabaseSync(join(profile,"workspace.sqlite3"));
  try {
    db.exec(`CREATE TRIGGER test_no_storage BEFORE INSERT ON tw_questions
      BEGIN SELECT RAISE(ABORT, 'test storage unavailable'); END`);
    await button("发送提问").click();
    await panel.getByText(/已保留草稿/).waitFor();
    assert.equal(await input.inputValue(),draft);
    assert.equal(calls.length,2);
    await shot("ask-draft");
    db.exec("DROP TRIGGER test_no_storage");
    await button("发送提问").click();
    await page.waitForFunction(()=>document.querySelectorAll(".iq-succeeded").length===2);
    assert.equal(calls.length,3);
    assert.equal(db.prepare("SELECT count(*) AS n FROM group_runs").get().n,1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM tw_questions").get().n,3);
  } finally {db.close();}
  await button("关闭独立提问").click();
  assert.equal(await composer.inputValue(),"群里的另一条草稿");
  assert.deepEqual(errors,[]);
  console.log("Independent questions: blocked group, second-process exclusion, explicit recipients, queued cancellation, IME and drafts passed");
} finally {
  await app.close();
  server.closeAllConnections();
  server.close();
  rmSync(profile,{recursive:true,force:true});
}
