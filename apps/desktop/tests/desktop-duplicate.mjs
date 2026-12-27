import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright-core";

const profile = mkdtempSync(join(tmpdir(), "relay-duplicate-"));
const workspace = mkdtempSync(join(tmpdir(), "relay-project-"));
const app = await electron.launch({
  executablePath: resolve(process.argv[2] || "build/Relay.app/Contents/MacOS/Relay"),
  args: ["--user-data-dir=" + profile], timeout: 20000,
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const button = name => page.getByRole("button", {name, exact:true});
  const field = name => page.getByLabel(name, {exact:true});
  await page.getByText("本机已连接", {exact:true}).first().waitFor();
  const source = await page.evaluate(async workspacePath => {
    const {agent} = await window.relay.saveAgent({
      name:"示例连接", kind:"openai_compat", endpoint:"http://127.0.0.1:9/v1", model:"sample",
    });
    await window.relay.createDirectThread({agentId:agent.id, title:"个人笔记"});
    const {group} = await window.relay.createGroup({
      name:"周报小组", description:"每周五整理进展", workspacePath,
      members:[
        {displayName:"主编",role:"leader",agentId:agent.id,promptMode:"inherit_append",promptText:"核对数据来源。"},
        {displayName:"撰稿",role:"general",agentId:agent.id,promptMode:"override",promptText:"按日期撰写。",sessionId:"sample-session"},
      ],
    });
    const groupId = group.id;
    const {scope} = await window.relay.chatMemory({groupId, action:"list"});
    await window.relay.chatMemory({groupId, scope, action:"add", text:"本周采用旧模板"});
    // An unaddressed message stays local and does not invoke an Agent.
    await window.relay.chatSend({groupId,mode:"chat",content:"仅原群可见的记录"});
    return (await window.relay.pinGroup(groupId,true)).group;
  }, workspace);
  assert.equal(source.members[1].sessionId,"sample-session");
  await page.reload();
  const row = name => page.locator(".conv-item").filter({has:page.getByText(name,{exact:true})});
  const active = name => page.locator("h2.gc-title").and(page.getByText(name,{exact:true})).waitFor();
  const dialog = page.locator("dialog[open]").filter({has:page.getByRole("heading",{name:"复制群聊"})});
  const save = () => dialog.getByRole("button",{name:"创建群聊",exact:true}).click();
  const copy = page.getByRole("menuitem",{name:"复制群聊",exact:true});
  const groups = () => page.evaluate(async () => (await window.relay.listGroups()).groups);

  await row("个人笔记").click();
  await active("个人笔记");
  await row("个人笔记").click({button:"right"});
  await page.getByRole("menuitem",{name:"重命名"}).waitFor();
  assert.equal(await copy.count(),0);
  await page.keyboard.press("Escape");
  await row(source.name).click({button:"right"});
  await copy.click();
  assert.equal(await field("群聊名称").inputValue(),"周报小组 副本");
  assert.equal(await field("群聊说明").inputValue(),source.description);
  assert.equal(await field("项目目录").inputValue(),source.workspacePath);
  await field("成员 1 名称").fill("取消的改动");
  await dialog.getByRole("button",{name:"取消"}).click();
  await active("个人笔记");
  assert.deepEqual(await groups(),[source]);

  await row(source.name).hover();
  await button("会话操作 "+source.name).click();
  await copy.click();
  await save();
  await active("周报小组 副本");
  const clone = (await groups()).find(group=>group.id!==source.id);
  assert.equal(clone.pinned,false);
  assert.equal(clone.workspacePath,source.workspacePath);
  assert.equal(clone.description,source.description);
  const config = ({displayName,role,agentId,promptMode,promptText})=>({displayName,role,agentId,promptMode,promptText});
  assert.deepEqual(clone.members.map(config),source.members.map(config));
  assert.ok(clone.members.every(m=>!m.sessionId && !source.members.some(original=>original.id===m.id)));
  const history = groupId => page.evaluate(async groupId => [
    (await window.relay.chatState(groupId)).messages.length,
    (await window.relay.chatMemory({groupId,action:"list"})).decisions.length,
  ],groupId);
  assert.deepEqual(await history(clone.id),[0,0]);

  await row(source.name).click();
  await active(source.name);
  await field("搜索会话").fill("周报");
  await button("更多操作").click();
  await button("复制群聊").click();
  assert.equal(await field("群聊名称").inputValue(),"周报小组 副本 2");
  await field("群聊名称").fill("月报小组");
  await field("项目目录").fill("");
  if (process.env.RELAY_UI_SHOTS)
    await dialog.screenshot({path:join(process.env.RELAY_UI_SHOTS,"duplicate-group.png"),scale:"css",animations:"disabled"});
  await save();
  await active("月报小组");
  assert.equal(await field("搜索会话").inputValue(),"");
  await row("月报小组").waitFor();
  const all = await groups();
  assert.equal(all.length,3);
  assert.equal(all.find(g=>g.name==="月报小组").workspacePath,"");
  assert.deepEqual(all.find(g=>g.id===source.id),source);
  assert.deepEqual(await history(source.id),[1,1]);
  assert.deepEqual(errors,[]);
  console.log("Group copy, cancellation, editable defaults, independent membership and history passed");
} finally {
  await app.close();
}
