import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { _electron as electron } from "playwright-core";

const profile = mkdtempSync(join(tmpdir(), "relay-revision-ui-"));
const requests = [];
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const {messages} = JSON.parse(Buffer.concat(chunks).toString());
  requests.push(messages);
  response.writeHead(200, {"content-type":"application/json"});
  response.end(JSON.stringify({choices:[{message:{content:"回应 " + requests.length}}]}));
});
await new Promise(done=>server.listen(0,"127.0.0.1",done));
const app = await electron.launch({
  executablePath:resolve(process.argv[2] || "build/Relay.app/Contents/MacOS/Relay"),
  args:["--user-data-dir="+profile], timeout:20000,
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error=>errors.push(error.message));
  const button = name=>page.getByRole("button",{name,exact:true});
  const text = name=>page.getByText(name,{exact:true}).first();
  await text("本机已连接").waitFor();
  await page.evaluate(async port=>{
    const {agent} = await window.relay.saveAgent({
      name:"示例",kind:"openai_compat",model:"test",endpoint:"http://127.0.0.1:"+port+"/v1",
    });
    await window.relay.createDirectThread({title:"单独问答",agentId:agent.id});
    await window.relay.createGroup({name:"编辑小组",workspacePath:"",
      members:[{displayName:"主编",role:"general",agentId:agent.id}]});
  },server.address().port);
  await page.reload();
  for (const [name,label,prefix] of [["单独问答","私聊消息",""],["编辑小组","群聊消息","@主编 "]]) {
    const start = requests.length;
    const pick = async ()=>{
      await text(name).click();
      await page.locator("h2.gc-title").filter({hasText:name}).waitFor();
    };
    await pick();
    const input = page.getByLabel(label,{exact:true});
    for (const [round,body] of ["保留内容","旧的日期"].entries()) {
      await input.fill(prefix+body);
      await button("发送消息").click();
      await text("回应 "+(start+round+1)).waitFor();
    }
    await input.fill("另一条草稿");
    const action = async title=>{
      await page.locator(".chat-row.user").last().hover();
      await button(title).click();
    };
    await action("编辑后重发");
    const edit = page.getByLabel("编辑上一条消息",{exact:true});
    assert.equal(await edit.inputValue(),prefix+"旧的日期");
    const revision = page.locator(".turn-dialog[open]");
    assert.match(await revision.innerText(), /重发可能再次执行操作/);
    assert.equal(await revision.locator("p").count(),1);
    if (prefix) {
      await edit.fill("@没有此人 请改日期");
      await button("确认重发").click();
      await page.locator(".turn-dialog [role=alert]").waitFor();
      assert.equal(await edit.inputValue(),"@没有此人 请改日期");
      assert.equal(requests.length,start+2);
    }
    await edit.fill(prefix+"新的日期");
    await revision.getByRole("alert").waitFor({state:"hidden"});
    if (process.env.RELAY_UI_SHOTS)
      await page.screenshot({path:join(process.env.RELAY_UI_SHOTS,prefix?"group-edit.png":"direct-edit.png")});
    await button("确认重发").click();
    await text("回应 "+(start+3)).waitFor();
    assert.equal(await input.inputValue(),"另一条草稿");
    assert.ok(JSON.stringify(requests.at(-1)).includes("新的日期"));
    assert.ok(!JSON.stringify(requests.at(-1)).includes("旧的日期"));
    await action("撤回上一轮");
    assert.match(await revision.innerText(), /原记录仍可查看，已执行的操作不会撤销/);
    if (process.env.RELAY_UI_SHOTS)
      await page.screenshot({path:join(process.env.RELAY_UI_SHOTS,prefix?"group-withdraw.png":"direct-withdraw.png")});
    await button("确认撤回").click();
    await page.locator(".turn-marker").filter({hasText:"已撤回一轮对话"}).waitFor();
    assert.equal(await input.inputValue(),"另一条草稿");
    await page.reload();
    await pick();
    const feed = page.locator(".chat-canvas");
    await feed.getByText("保留内容",{exact:false}).first().waitFor();
    assert.doesNotMatch(await feed.innerText(),/新的日期|旧的日期/);
    await button("查看原记录").first().click();
    const dialog = page.getByRole("dialog",{name:"原始对话记录"});
    await dialog.getByText(prefix+"旧的日期",{exact:true}).waitFor();
    assert.match(await dialog.innerText(),new RegExp("回应 "+(start+2)));
    await dialog.getByRole("button",{name:"关闭",exact:true}).click();
    await input.fill(prefix+"下一轮");
    await button("发送消息").click();
    await text("回应 "+(start+4)).waitFor();
    assert.match(JSON.stringify(requests.at(-1)),/保留内容/);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)),/新的日期|旧的日期/);
    assert.equal(requests.length,start+4);
  }
  assert.deepEqual(errors,[]);
  console.log("Direct and group revision, stale context exclusion, drafts and local records passed");
} finally {
  await app.close();
  server.close();
}
