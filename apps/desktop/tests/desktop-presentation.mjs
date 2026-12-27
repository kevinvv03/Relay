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
const checks = [{task:1,evidence:"主题已核对"},{task:2,evidence:"已核对报名要求"}];
const pages = (headline, detail) => ({claimed:true, pages:[{title:headline, points:[detail]}]});
const replies = [
  {summary:"按读者问题安排内容和报名流程。", delegations:[
    {memberId:"研究员", task:"介绍活动内容"}, {memberId:"设计师", task:"说明报名流程"},
  ]},
  pages("共读一本书", "阅读 & 讨论"),
  pages("报名方法", "稍后通知"),
  {checks, decision:"revise", summary:"报名说明不完整。", revisions:[{task:2, feedback:"请写明报名截止日。"}]},
  pages("报名方法", "请在 3 月 10 日前报名"),
  {checks, decision:"approve", title, summary:"活动和报名信息已核对。", revisions:[]},
];
let calls = 0;
const server = createServer(async (request, response) => {
  for await (const _chunk of request) { /* Drain the request. */ }
  response.writeHead(200, {"content-type":"application/json"});
  response.end(JSON.stringify({choices:[{message:{content:JSON.stringify(replies[calls++])}}]}));
});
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
  await page.evaluate(async port => {
    const {agent} = await window.relay.saveAgent({
      name:"Sample", kind:"openai_compat", model:"test", endpoint:"http://127.0.0.1:" + port + "/v1",
    });
    await window.relay.createGroup({
      name:"读书会筹备组", workspacePath:"", members:["研究员","主编","设计师"].map(displayName =>
        ({displayName,role:"general",agentId:agent.id})),
    });
  }, server.address().port);
  await page.reload();
  await page.getByText("读书会筹备组",{exact:true}).first().click();
  await page.locator(".mode-trigger").click();
  await page.getByRole("option", {name:/团队协作/}).click();
  const input = page.getByLabel("群聊消息");
  await input.fill("请为读书会制作三页演示，含封面。");
  await button("制作 PPT").click();
  assert.ok(await button("发送消息").isDisabled());
  await page.locator(".mention-option").filter({hasText:"主编"}).click();
  assert.equal(await input.inputValue(), "/PPT @主编 请为读书会制作三页演示，含封面。");
  await button("发送消息").click();
  await button("保存 PPTX").waitFor();
  assert.equal(calls,6);
  if (process.env.RELAY_UI_SHOTS)
    await page.screenshot({path:join(process.env.RELAY_UI_SHOTS, "presentation.png")});
  await page.locator(".rp-files-list .attachment-name").filter({hasText:title + ".pptx"}).click();
  await page.locator(".artifact-drawer").filter({hasText:"3 月 10 日前报名"}).waitFor();
  await button("关闭预览").click();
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
  replies.push(replies[0], {claimed:true,result:"阅读与讨论"}, {claimed:true,result:"报名截止日待定"},
    replies[3], {claimed:true,result:"请在 3 月 10 日前报名"},
    {checks, decision:"approve", summary:"欢迎参加共读，请在 3 月 10 日前报名。", revisions:[]});
  await page.locator(".mode-trigger").click();
  await page.getByRole("option", {name:/团队协作/}).click();
  await input.fill("/分工 @主编 请研究员和设计师分别规划活动与报名流程，汇总一份通知。");
  await page.getByText("@主编 分工并逐项复核，最多返修两次").waitFor();
  await button("发送消息").click();
  await page.getByText(/复核通过 · 团队交付/).first().waitFor();
  await page.getByText(/欢迎参加共读，请在 3 月 10 日前报名/).first().waitFor();
  assert.equal(calls,12);
  if (process.env.RELAY_UI_SHOTS)
    await page.screenshot({path:join(process.env.RELAY_UI_SHOTS, "team.png")});
  await button("确认验收").click();
  await button("确认验收").waitFor({state:"hidden"});
  assert.deepEqual(errors,[]);
  console.log("Verified team review, targeted revision, text delivery, deck export and overwrite protection");
} finally {
  await app.close();
  server.closeAllConnections();
  server.close();
}
