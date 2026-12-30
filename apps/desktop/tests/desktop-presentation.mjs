import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { _electron as electron } from "playwright-core";
import JSZip from "jszip";

const profile = mkdtempSync(join(tmpdir(), "relay-ppt-ui-"));
const destination = join(profile, "example.pptx");
const title = "春季读书会";
const checks = [{task:1,version:1,status:"pass",evidence:"主题已核对"},{task:2,version:2,status:"pass",evidence:"已核对报名要求"}];
const plan = ["团队规划", {summary:"按读者问题安排内容和报名流程。", delegations:[
  {memberId:"研究员", task:"介绍活动内容"}, {memberId:"设计师", task:"说明报名流程"},
]}];
const revise = ["逐项复核", {checks:[checks[0],{task:2,version:1,status:"revise",evidence:"未说明截止日期"}],
  decision:"revise", summary:"报名说明不完整。",
  revisions:[{task:2, feedback:"请写明报名截止日。"}]}];
const claim = task => ["任务认领", {claimed:true,reason:"可以完成这项工作"}, "任务 " + task];
const pages = (headline, detail) => ({pages:[{title:headline, points:[detail]}]});
const leaderRule = "交付前逐项核对报名须知。";
// Route by model so that concurrent claims and submissions can arrive in either order.
let replies = {
  editor:[plan, revise, ["逐项复核", {checks, decision:"approve", title, summary:"活动和报名信息已核对。", revisions:[]},
    "请在 3 月 10 日前报名"]],
  research:[claim(1), ["执行任务", pages("共读一本书", "阅读 & 讨论"), "任务 1"]],
  design:[claim(2), ["执行任务", pages("报名方法", "稍后通知"), "任务 2"],
    claim(2), ["执行任务", pages("报名方法", "请在 3 月 10 日前报名"), "请写明报名截止日。"]],
};
let protocolError;
const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const {model, messages} = JSON.parse(Buffer.concat(chunks).toString());
    const prompt = messages.find(m=>m.role==="user").content;
    const system = messages.find(m=>m.role==="system").content;
    const [stage, reply, detail] = replies[model]?.shift() ?? [];
    assert.ok(stage && prompt.includes("【" + stage + "】"), "Unexpected turn for " + model + ", expected " + stage);
    if (detail) assert.ok(prompt.includes(detail), model + " should receive " + detail);
    assert.equal(system.includes(leaderRule), model==="coordinator");
    response.writeHead(200, {"content-type":"application/json"});
    response.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}]}));
  } catch (error) {
    protocolError ??= error;
    response.writeHead(400).end();
  }
});
const verifyTurns = () => {
  if (protocolError) throw protocolError;
  for (const [model, turns] of Object.entries(replies)) assert.deepEqual(turns, [], "Missing turns for " + model);
};
await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
const app = await electron.launch({
  executablePath:resolve(process.argv[2] || "build/Relay.app/Contents/MacOS/Relay"),
  args:["--user-data-dir=" + profile], timeout:20000,
});
try {
  const page = await app.firstWindow();
  const button = name => page.getByRole("button", {name, exact:true}).first();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.getByText("本机已连接",{exact:true}).first().waitFor();
  const groupId = await page.evaluate(async port => {
    const members = [];
    for (const [displayName, model] of [
      ["研究员","research"], ["主编","editor"], ["设计师","design"], ["协调员","coordinator"],
    ]) {
      const {agent} = await window.relay.saveAgent({
        name:model, kind:"openai_compat", model, endpoint:"http://127.0.0.1:" + port + "/v1",
      });
      members.push({displayName,role:model==="coordinator" ? "leader" : "general",agentId:agent.id});
    }
    const {group} = await window.relay.createGroup({name:"读书会筹备组", workspacePath:"", members});
    return group.id;
  }, server.address().port);
  await page.reload();
  await page.getByText("读书会筹备组",{exact:true}).first().click();
  await page.locator(".mode-trigger").click();
  await page.getByRole("option", {name:/团队协作/}).click();
  const input = page.getByLabel("群聊消息");
  const brief = "请为读书会制作三页演示，含封面。";
  await input.fill(brief);
  await button("制作 PPT").click();
  assert.equal(await input.inputValue(), "/PPT @协调员 " + brief);
  await input.fill("/PPT @");
  assert.ok(await button("发送消息").isDisabled());
  await page.locator(".mention-option").filter({hasText:"主编"}).click();
  assert.equal(await input.inputValue(), "/PPT @主编 ");
  await input.fill("/PPT @主编 " + brief);
  await button("发送消息").click();
  await button("保存 PPTX").waitFor();
  verifyTurns();
  // Verify the exact per-message request after the same leader has handled multiple turns.
  const agentRows = page.locator(".chat-row.agent");
  const triggers = agentRows.getByRole("button", {name:"查看输入", exact:true});
  assert.equal(await triggers.count(), await agentRows.count());
  const inspector = page.getByRole("dialog", {name:"查看输入", exact:true});
  const prompt = inspector.locator(".agent-input-part[data-role='user'] pre").last();
  await triggers.first().click();
  assert.match(await prompt.textContent(), /【团队规划】/);
  await button("关闭输入").click();
  await inspector.waitFor({state:"hidden"});
  await triggers.last().click();
  const review = await prompt.textContent();
  assert.match(review, /【逐项复核】/);
  assert.match(review, /请在 3 月 10 日前报名/);
  await button("关闭输入").click();
  await inspector.waitFor({state:"hidden"});
  if (process.env.RELAY_UI_SHOTS)
    await page.screenshot({path:join(process.env.RELAY_UI_SHOTS, "presentation.png")});
  const expand = button("展开群成员面板");
  const wasCollapsed = await expand.isVisible();
  if (wasCollapsed) await expand.click();
  await page.locator(".rp-files-list .attachment-name").filter({hasText:title + ".pptx"}).click();
  await page.locator(".artifact-drawer").filter({hasText:"3 月 10 日前报名"}).waitFor();
  await button("关闭预览").click();
  if (wasCollapsed) await page.locator(".right-panel-shell").getByRole("button", { name: "收起群成员面板" }).click();
  await button("确认验收").click();
  await button("确认验收").waitFor({state:"hidden"});
  await page.reload();
  await page.getByText("读书会筹备组",{exact:true}).first().click();
  await app.evaluate(({dialog},filePath) => {
    dialog.showSaveDialog = async () => ({canceled:false, filePath});
  }, destination);
  await button("保存 PPTX").click();
  await page.getByText("已保存 " + title + ".pptx",{exact:true}).waitFor();
  const data = readFileSync(destination);
  const zip = await JSZip.loadAsync(data, {checkCRC32:true});
  const slides = zip.file(/^ppt\/slides\/slide\d+\.xml$/);
  assert.equal(slides.length,3);
  const xml = n => zip.file("ppt/slides/slide" + n + ".xml").async("string");
  assert.match(await xml(1), /<a:t>春季读书会<\/a:t>/);
  assert.match(await xml(2), /阅读 &amp; 讨论/);
  assert.match(await xml(3), /3 月 10 日前报名/);
  assert.doesNotMatch(await xml(3), /稍后通知/);
  await button("保存 PPTX").click();
  await page.getByText(/请使用尚不存在的文件名/).waitFor();
  assert.deepEqual(readFileSync(destination), data);
  if (process.env.RELAY_UI_SHOTS)
    writeFileSync(join(process.env.RELAY_UI_SHOTS,"example.pptx"), data, {flag:"wx"});
  await button("打开设置").click();
  await page.locator(".settings-nav-item").filter({hasText:"角色与提示词"}).click();
  const leader = page.locator(".role-card").filter({has:page.getByText("Leader",{exact:true})});
  await leader.getByRole("button",{name:"配置提示词"}).click();
  await leader.getByRole("button",{name:"系统提示词基础上增量补充"}).click();
  await page.getByLabel("Leader 提示词内容").fill(leaderRule);
  await leader.getByRole("button",{name:"保存配置"}).click();
  await leader.getByRole("button",{name:"恢复默认"}).waitFor();
  await button("关闭设置").click();

  // A refusal on task two must leave task one intact. Its replacement owner also handles revision.
  replies = {
    coordinator:[["团队规划", {...plan[1],delegations:[
      plan[1].delegations[0],{...plan[1].delegations[1],dependsOn:[1]},
    ]}], ["任务改派", {memberId:"主编",reason:"主编可以核实报名流程"}, "缺少报名资料"],
      revise, ["逐项复核", {checks, decision:"approve", summary:"欢迎参加共读，请在 3 月 10 日前报名。", revisions:[]},
        "请在 3 月 10 日前报名"]],
    research:[claim(1), ["执行任务", {result:"阅读与讨论"}, "任务 1"]],
    design:[["任务认领", {claimed:false,reason:"缺少报名资料"}, "任务 2"]],
    editor:[claim(2), ["执行任务", {result:"报名截止日待定"}, "任务 2"],
      claim(2), ["执行任务", {result:"请在 3 月 10 日前报名"}, "请写明报名截止日。"]],
  };
  await page.locator(".mode-trigger").click();
  await page.getByRole("option", {name:/团队协作/}).click();
  await input.fill("/分工 请规划活动与报名流程，汇总一份通知。");
  await page.locator(".delivery-hint").filter({hasText:"@协调员"}).waitFor();
  await button("发送消息").click();
  await page.getByText(/复核通过 · 团队交付/).first().waitFor();
  await page.getByText(/欢迎参加共读，请在 3 月 10 日前报名/).first().waitFor();
  verifyTurns();
  await page.getByText(/任务 2 改派给 @主编/).first().waitFor();
  const {activeRun, messages} = await page.evaluate(id => window.relay.chatState(id), groupId);
  assert.equal(activeRun.state, "awaiting_accept");
  const current = messages.filter(m => m.runId === activeRun.id && m.senderKind === "agent");
  const authors = text => current.filter(m => m.content.includes(text)).map(m => m.memberName);
  assert.deepEqual(authors("拒绝认领任务 2"), ["设计师"]);
  assert.deepEqual(authors("已认领任务 2"), ["主编", "主编"]);
  assert.deepEqual(authors("已修改任务 2"), ["主编"]);
  assert.deepEqual(authors("已完成任务 1"), ["研究员"]);
  assert.deepEqual(authors("复核通过 · 团队交付"), ["协调员"]);
  if (process.env.RELAY_UI_SHOTS)
    await page.screenshot({path:join(process.env.RELAY_UI_SHOTS, "team.png")});
  replies = {
    coordinator:[["逐项复核", {checks:[checks[0],{...checks[1],version:3,evidence:"报名已延期至 3 月 12 日"}],
      decision:"approve", summary:"欢迎参加共读，请在 3 月 12 日前报名。", revisions:[]}, "请在 3 月 12 日前报名"]],
    editor:[claim(2), ["执行任务", {result:"请在 3 月 12 日前报名"}, "报名延长两天"]],
  };
  await page.getByText("按任务退回",{exact:true}).click();
  const back = button("退回并复核");
  assert.ok(await back.isDisabled());
  const source = page.getByRole("checkbox",{name:/1\. @研究员/});
  const dependent = page.getByRole("checkbox",{name:/2\. @主编/});
  await source.check();
  const impact = page.locator(".team-return-impact");
  assert.match(await impact.innerText(),/联动复核 2\. @主编 · 至少调用 5 次/);
  assert.equal(await dependent.isChecked(),false);
  await dependent.check();
  assert.equal(await impact.innerText(),"至少调用 5 次");
  await source.uncheck();
  assert.equal(await impact.innerText(),"至少调用 3 次");
  await page.getByLabel("团队退回要求").fill("报名延长两天");
  await back.click();
  await page.getByText(/欢迎参加共读，请在 3 月 12 日前报名/).first().waitFor();
  verifyTurns();
  const returned = await page.evaluate(id => window.relay.chatState(id), groupId);
  assert.equal(returned.activeRun.id, activeRun.id);
  assert.notEqual(returned.activeRun.version, activeRun.version);
  assert.equal(returned.activeRun.state, "awaiting_accept");
  assert.equal(returned.activeRun.round,3);
  assert.ok(await button("结束任务").isEnabled());
  await button("确认验收").click();
  await button("确认验收").waitFor({state:"hidden"});

  // The last automatic round pauses. A reload must not approve or replay it.
  const change = version => ["逐项复核", {
    checks:[{...checks[0],version,status:"revise",evidence:"尚未明确集合时间"}],
    decision:"revise",summary:"需要确认时间。",revisions:[{task:1,feedback:"核对集合时间。"}],
  }];
  replies = {
    coordinator:[["团队规划",{summary:"核实日程",delegations:[plan[1].delegations[0]]}],change(1),change(2),change(3)],
    research:[1,2,3].flatMap(i=>[claim(1),["执行任务",{result:"时间待定，第 " + i + " 稿"}]]),
  };
  await page.locator(".mode-trigger").click();
  await page.getByRole("option", {name:/团队协作/}).click();
  await input.fill("/分工 @协调员 请核对集合时间。");
  await button("发送消息").click();
  const again = button("再返修一轮");
  await again.waitFor();
  verifyTurns();
  assert.equal(await button("确认验收").count(),0);
  assert.equal(await button("恢复").count(),0);
  const paused = (await page.evaluate(id=>window.relay.chatState(id),groupId)).activeRun;
  assert.equal(paused.state,"paused");
  assert.equal(paused.teamCalls.used,10);
  await page.reload();
  await page.getByText("读书会筹备组",{exact:true}).first().click();
  await again.waitFor();
  assert.ok(await button("停止任务").isEnabled());
  replies = {
    research:[claim(1),["执行任务",{result:"上午九点集合"},"上午九点"]],
    coordinator:[["逐项复核",{decision:"approve",summary:"上午九点集合",revisions:[],
      checks:[{...checks[0],version:4,evidence:"时间符合最新要求"}]},"上午九点"]],
  };
  await page.getByLabel("补充返修要求").fill("上午九点");
  await again.click();
  await button("确认验收").waitFor();
  verifyTurns();
  const resumed = (await page.evaluate(id=>window.relay.chatState(id),groupId)).activeRun;
  assert.equal(resumed.id,paused.id);
  assert.equal(resumed.round,4);
  assert.equal(resumed.teamCalls.used,13);
  await button("确认验收").click();
  await button("确认验收").waitFor({state:"hidden"});
  assert.deepEqual(errors,[]);
  console.log("Verified leader selection and rules, claims, reassignment, revision, explicit round extension, delivery and deck export");
} catch (error) {
  throw protocolError ?? error;
} finally {
  await app.close();
  server.closeAllConnections();
  server.close();
}
