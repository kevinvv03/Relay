import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright-core";

const profile=mkdtempSync(join(tmpdir(),"relay-work-"));
const workspace=mkdtempSync(join(tmpdir(),"relay-work-files-"));
const git=(...args)=>execFileSync("git",args,{cwd:workspace});
git("init","-q");
git("-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","initial","--allow-empty");
writeFileSync(join(workspace,"notes.txt"),"Welcome\n");
let checks=0, turns=0;
const server=createServer(async (req,res)=>{
  res.setHeader("Content-Type","application/json");
  if (req.method==="GET") {
    checks++;
    return res.end(JSON.stringify({data:[{id:"review"}]}));
  }
  for await (const chunk of req) void chunk;
  turns++;
  const meeting=["优先接待。","检查音响。","入口安排两人。","安排试音。",JSON.stringify({
    decision:"先做入场准备。",pending:["谁值守入口？"],evidence:[{name:"Alice",ref:3},{name:"Bea",ref:2}],
  })];
  const content=turns>3 ? meeting[turns-4] : JSON.stringify(turns===3 ? {verdict:"needs_info",blocking:[],summary:"Need the requested evidence."} :
    {verdict:"approved",blocking:[],summary:"Reviewed the selected change."});
  res.end(JSON.stringify({choices:[{message:{content}}]}));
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
  page.on("pageerror",error=>errors.push(error.message));
  const button=name=>page.getByRole("button",{name,exact:true}).first();
  const label=name=>page.getByLabel(name,{exact:true}).first();
  const shot=async name=>{
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name);
    if (process.env.RELAY_UI_SHOTS) await page.screenshot({animations:"disabled",path:join(process.env.RELAY_UI_SHOTS,name+".png")});
  };
  await page.getByText("本机已连接",{exact:true}).first().waitFor();
  await page.setViewportSize({width:1340,height:820});
  await page.getByText("查看协作示例").click();
  await page.getByText(/模拟示例 · 不连接模型/).waitFor();
  const {agent}=await page.evaluate(port=>window.relay.saveAgent({name:"本地测试模型",kind:"openai_compat",
    endpoint:"http://127.0.0.1:"+port+"/v1",model:"review"}),server.address().port);
  await page.reload();
  await button("新建群聊").click();
  await label("群聊名称").fill("交付评审组");
  await label("项目目录").fill(workspace);
  await button("只读评估").click();
  await page.locator(".tw-setup summary").first().click();
  await button("检查此连接").click();
  await page.getByText(/上次连接检查 · 可用/).waitFor();
  await shot("tasks-setup");
  await page.locator(".group-editor .primary").click();
  const composer=label("群聊消息");
  await composer.waitFor();
  assert.equal(turns,0);
  assert.equal(checks,1);
  const read=()=>page.evaluate(()=>window.relay.listTasks({}));
  assert.deepEqual((await read()).tasks,[]);
  await page.locator(".mode-trigger").click();
  await page.getByRole("option").filter({hasText:"仅审查"}).first().click();
  for (const text of ["核对欢迎语的拼写","确认末尾保留换行"]) {
    await composer.fill(text);
    await button("发送消息").click();
    await button("确认并审查").click();
    await page.locator(".tw-inline").filter({hasText:text}).filter({hasText:"待验收"}).waitFor();
  }
  await button("确认验收").waitFor();
  const [recent,prior]=(await read()).tasks;
  assert.equal(turns,2);
  assert.equal(prior.title,"核对欢迎语的拼写");
  const draft="继续核对，先保留这份草稿";
  await composer.fill(draft);
  const source=page.locator(".tw-inline").filter({hasText:prior.title});
  await source.waitFor();
  await page.locator(".chat-canvas").evaluate(node=>node.scrollTop=10);
  const offset=await page.locator(".chat-canvas").evaluate(node=>node.scrollTop);
  await button("工作台").click();
  await page.getByText("有 2 件事等你处理").waitFor();
  await shot("tasks-desk");
  await page.locator(".tw-action").click();
  await button("看板").focus();
  await page.keyboard.press("Enter");
  await page.locator(".tw-board").waitFor();
  await shot("tasks-board");
  await page.setViewportSize({width:1024,height:768});
  await shot("tasks-tablet");
  await label("搜索任务").fill("换行");
  await page.waitForFunction(()=>document.querySelectorAll(".tw-board .tw-card").length===1);
  await label("搜索任务").fill("");
  await page.waitForFunction(()=>document.querySelectorAll(".tw-board .tw-card").length===2);
  await page.locator(".tw-board .tw-card").filter({hasText:prior.title}).click();
  await button("交付与证据").click();
  await button("核对本地交付").click();
  await page.getByText(/核对通过，当前交付/).waitFor();
  await shot("tasks-evidence");
  await button("执行记录").click();
  await page.locator(".tw-step").first().waitFor();
  await button("概览").click();
  await button("定位原消息").click();
  await page.locator(".history-row[aria-current=true]").filter({hasText:prior.title}).waitFor();
  await button("返回实时会话").click();
  assert.equal(await composer.inputValue(),draft);
  await page.waitForFunction(run=>document.querySelector("select[aria-label=切换待验收任务]")?.value===run,prior.runId);
  assert.equal(await page.locator(".chat-canvas").evaluate(node=>node.scrollTop),offset);
  await source.click();
  await button("回群验收").click();
  await button("确认验收").click();
  await page.locator(".tw-inline").filter({hasText:prior.title}).filter({hasText:"已验收"}).waitFor();
  assert.equal((await page.evaluate(id=>window.relay.getTask(id),recent.id)).task.state,"awaiting_accept");
  assert.equal(await composer.inputValue(),draft);
  assert.equal(turns,2);
  await button("任务中心").click();
  await page.locator(".tw-list").waitFor();
  await page.setViewportSize({width:390,height:780});
  await page.emulateMedia({colorScheme:"dark"});
  await page.locator(':root[data-theme="dark"]').waitFor();
  await shot("tasks-narrow");
  await page.locator(".tw-row").first().click();
  await button("返回任务列表").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".tw-list").waitFor();
  await page.waitForFunction(()=>document.activeElement?.matches(".tw-row"));
  await page.keyboard.press("Escape");
  await page.locator(".tw-workspace").waitFor({state:"hidden"});
  assert.equal(await composer.inputValue(),draft);
  await page.setViewportSize({width:1340,height:820});
  await composer.fill("检查补充说明");
  await button("发送消息").click();
  await button("确认并审查").click();
  const missing=page.locator(".tw-inline").filter({hasText:"检查补充说明"}).filter({hasText:"待补充"});
  await missing.click();
  await button("回群处理").waitFor();
  assert.equal(await page.getByRole("button",{name:"回群验收",exact:true}).count(),0);
  await button("交付与证据").click();
  await page.getByText("审查结论 · 待补充",{exact:true}).waitFor();
  await button("核对本地交付").click();
  await page.getByText(/核对通过，当前交付/).waitFor();
  await button("回群处理").waitFor();
  assert.equal(turns,3);
  await shot("tasks-incomplete");

  // A read-only consultation is complete without a human acceptance.
  await page.evaluate(async agentId=>{
    const {group}=await window.relay.createGroup({name:"活动安排",workspacePath:"",members:[
      {displayName:"Alice",agentId,role:"leader"},{displayName:"Bea",agentId,role:"general"},
    ]});
    await window.relay.chatSend({groupId:group.id,mode:"team",commandId:crypto.randomUUID(),
      content:"/会商 @Alice @Bea 开场前如何安排？"});
  },agent.id);
  await page.reload();
  await page.getByText("本机已连接",{exact:true}).first().waitFor();
  await button("任务中心").click();
  const row=page.locator(".tw-row").filter({hasText:"开场前如何安排"});
  await row.filter({hasText:"已完成"}).waitFor();
  assert.doesNotMatch(await row.textContent(),/已验收/);
  await row.click();
  await button("交付与证据").click();
  await page.getByText("会商依据",{exact:true}).waitFor();
  const detail=page.getByRole("region",{name:"任务工作区"});
  await detail.getByText("@Alice「入口安排两人。」",{exact:true}).waitFor();
  await detail.getByText("@Bea「检查音响。」",{exact:true}).waitFor();
  await detail.getByText(/谁值守入口/).waitFor();
  assert.equal(await page.getByRole("button",{name:"回群验收",exact:true}).count(),0);
  assert.equal(turns,8);
  await page.setViewportSize({width:390,height:780});
  await shot("tasks-consultation");
  assert.deepEqual(errors,[]);
  console.log("Task workspace: setup, separate checks, card links, two pending reviews, evidence, exact acceptance and narrow view passed");
} finally {
  await app.close();
  server.closeAllConnections();
  server.close();
  for (const dir of [profile,workspace]) rmSync(dir,{recursive:true,force:true});
}
