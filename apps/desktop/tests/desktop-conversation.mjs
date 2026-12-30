import { _electron as electron } from "playwright-core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";


const profile = mkdtempSync(join(tmpdir(), "relay-ui-"));
const app = await electron.launch({
  executablePath: resolve(process.argv[2] || "build/Relay.app/Contents/MacOS/Relay"),
  args: ["--user-data-dir=" + profile],
  timeout: 20000,
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const button = name => page.getByRole("button", { name, exact: true }).first();
  const label = name => page.getByLabel(name, { exact: true }).first();
  const see = text => page.getByText(text, { exact: true }).first().waitFor();
  const shot = async name => {
    if (process.env.RELAY_UI_SHOTS) {
      await page.screenshot({ path: join(process.env.RELAY_UI_SHOTS, name + ".png") });
    }
  };
  await see("本机已连接");
  const image = {
    name: "dot.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
  };
  await page.evaluate(async () => {
    const { agent } = await window.relay.saveAgent({
      name: "Demo", kind: "openai_compat", endpoint: "http://127.0.0.1:9/v1",
      model: "sample-1", models: ["sample-1", "sample-2", "three", "four", "five"],
    });
    for (const name of ["Alpha", "Beta"]) {
      await window.relay.createDirectThread({ agentId: agent.id, title: "Direct " + name });
      await window.relay.createGroup({ name: "Group " + name, workspacePath: "",
        members: ["developer", "code_reviewer"].map((role, i) => ({ role, displayName: ["Dev", "Review"][i], agentId: agent.id })),
      });
    }
  });
  await page.reload();
  const pick = async text => {
    await page.getByText(text, { exact: true }).first().click();
    await page.locator("h2.gc-title").filter({hasText:text}).waitFor();
  };
  const dm = label("私聊消息"), group = label("群聊消息");
  await pick("Direct Alpha");
  await dm.fill("Never send this to Beta");
  await page.locator(".chat-footer input[type=file]").first().setInputFiles(image);
  await page.getByRole("button", { name: /移除图片/ }).waitFor();
  await pick("Direct Beta");
  assert.equal(await dm.inputValue(), "");
  assert.equal(await page.getByRole("button", { name: /移除图片/ }).count(), 0);
  assert.ok(await button("发送消息").isDisabled());
  await page.locator(".send-control").focus();
  assert.match(await page.locator(".send-control").getAttribute("title"), /输入消息/);
  await dm.fill("Beta only");
  await pick("Group Alpha");
  await button("群记忆").click();
  const memory = page.getByRole("dialog",{name:"群记忆",exact:true});
  await label("新群决策").waitFor();
  assert.doesNotMatch(await memory.innerText(), /KiB|API|宿主|已验收交付|原生会话/);
  assert.match(await memory.innerText(), /单独点名的内容不共享/);
  await shot("group-memory-empty");
  await label("新群决策").fill("营收只统计已支付的订单。");
  await button("记录决策").click();
  await see("营收只统计已支付的订单。");
  const share = page.getByRole("checkbox", {name:"接续多人对话"});
  assert.equal(await share.isChecked(), false);
  await share.click();
  await see("仅同一批成员可接续。关闭后，之前的多人消息不再共享。");
  assert.equal(await share.isChecked(), true);
  await label("新群决策").fill("金额保留两位小数。");
  await page.getByRole("checkbox", {name:"固定为约束"}).check();
  await see("普通对话和团队分工会附上约束原文。");
  await button("固定约束").click();
  await page.locator(".row span").filter({hasText:/固定约束.*金额保留两位小数/}).first().waitFor();
  await button("关闭群记忆").click();
  await pick("Group Beta");
  await button("群记忆").click();
  await label("新群决策").waitFor();
  assert.equal(await page.getByText("营收只统计已支付的订单。").count(), 0);
  assert.equal(await share.isChecked(), false);
  await button("关闭群记忆").click();
  await pick("Group Alpha");
  await button("群记忆").click();
  await page.locator(".row span").filter({hasText:/固定约束.*金额保留两位小数/}).first().waitFor();
  assert.equal(await share.isChecked(), true);
  assert.ok(await memory.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await shot("group-memory");
  await share.click();
  await see("仅同一批成员共享开启后的多人对话，单独点名的内容不共享。");
  assert.equal(await share.isChecked(), false);
  page.once("dialog",dialog=>dialog.dismiss());
  await button("撤销").click();
  await see("营收只统计已支付的订单。");
  page.once("dialog",dialog=>dialog.accept());
  await button("撤销").click();
  await see("已撤销决策。");
  assert.equal(await memory.getByText("营收只统计已支付的订单。").count(),0);
  await page.getByRole("checkbox", {name:"本轮跳过群记忆"}).check();
  await button("关闭群记忆").click();
  await button("恢复本轮群记忆").click();
  await group.fill("A private note");
  await see("选择成员");
  await page.locator(".chat-footer input[type=file]").last().setInputFiles([
    image, { name: "a.md", mimeType: "text/markdown", buffer: Buffer.from("A") },
  ]);
  await button("移除 a.md").waitFor();
  await pick("Group Beta");
  assert.equal(await group.inputValue(), "");
  assert.ok(await button("发送消息").isDisabled());
  assert.equal(await button("移除 a.md").count(), 0);
  await pick("Group Alpha");
  assert.equal(await group.inputValue(), "A private note");
  await button("移除 a.md").waitFor();
  await group.focus();
  await button("提及成员").click();
  await button("提及成员").click();
  await page.waitForTimeout(350);
  assert.equal(await page.locator(".mention-option").count(), 2);
  await group.press("ArrowDown");
  await group.press("Enter");
  assert.match(await group.inputValue(), /@Review/);
  await see("将通知 @Review");
  await group.fill("@");
  await group.press("Escape");
  assert.ok(await button("发送消息").isDisabled());
  await group.fill("A private note @");
  await page.locator(".mention-option").first().waitFor();
  await group.press("ArrowDown");
  // A new selection made after committing a mention must survive the next paint.
  const selection = await group.evaluate(async el => {
    el.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true, cancelable:true}));
    await Promise.resolve();
    const value = el.value;
    el.select();
    await new Promise(resolve => requestAnimationFrame(resolve));
    return {value, start:el.selectionStart, end:el.selectionEnd};
  });
  assert.match(selection.value, /@Review/);
  assert.equal(selection.start, 0);
  assert.equal(selection.end, selection.value.length);
  await page.keyboard.insertText("@");
  await group.press("Escape");
  assert.equal(await group.inputValue(), "@");
  assert.ok(await button("发送消息").isDisabled());
  await group.fill("plain");
  await button("选择成员").click();
  await group.press("Enter");
  assert.match(await group.inputValue(), /@Dev/);
  assert.ok(await button("更多操作").getAttribute("title"));
  await button("发送消息").focus();
  assert.match(await button("发送消息").getAttribute("title"), /Enter/);
  await shot("group-draft");
  const edit = "@Dev 请修复快照，不要修改其他文件。";
  const inspect = "@Dev 不要修改其他文件，先分析失败原因。";
  const preserve = "@Dev、@Review 请修复快照。不能改变存储或恢复格式。";
  await group.fill(edit);
  await see("将通知 @Dev");
  await group.fill(preserve);
  await see("将通知 @Dev、@Review · 依次接收本轮先前发言");
  await group.fill(inspect);
  await see("只读调查 · @Dev");
  await page.locator(".mode-trigger").click();
  await page.getByRole("option", {name:/修复与复审/}).click();
  await group.fill(edit);
  await see("@Dev 修改 → @Review 只读复审");
  await group.fill(preserve);
  await see("@Dev 修改 → @Review 只读复审");
  await group.fill(preserve + "先不要修改。");
  await see("只读调查 · @Dev、@Review");
  await group.fill(inspect);
  await see("只读调查 · @Dev");
  await page.locator(".mode-trigger").click();
  await page.getByRole("option", {name:/团队协作/}).click();
  await group.fill("你们谈谈对这个方案的看法");
  await see("逐一发言 · @Dev、@Review");
  await button("改为分工").click();
  await see("@Dev 分工并逐项复核，自动返修最多两次");
  await group.fill("/分工 @Removed 请 @Review 起草");
  await see("未找到负责人，请检查首个 @ 名称");
  assert.ok(await button("发送消息").isDisabled());
  await group.fill("/分工 @Review 你们谈谈对这个方案的看法");
  await see("@Review 分工并逐项复核，自动返修最多两次");
  await group.fill("/分工 你们谈谈对这个方案的看法");
  await button("逐一发言").click();
  await see("逐一发言 · @Dev、@Review");
  await button("会商").click();
  await see("会商 · @Dev、@Review 独立发言后互相回应，由 @Dev 汇总");
  await group.fill("/会商 @Review 发布风险");
  assert.ok(await button("发送消息").isDisabled());
  await group.fill("/讨论 @Review 风险是什么");
  await see("逐一发言 · @Review");
  await group.fill("/讨论 @Unknown 只有你回复");
  assert.ok(await button("发送消息").isDisabled());
  await page.locator(".mode-trigger").click();
  await page.getByRole("option", {name:/^对话/}).click();
  await pick("Direct Alpha");
  assert.equal(await dm.inputValue(), "Never send this to Beta");
  await page.getByRole("button", { name: /移除图片/ }).waitFor();
  assert.equal(await page.locator(".dm-settings-bar,.dm-hint-pill").count(),0);
  assert.equal(await page.getByText("上下文轮数").count(),0);
  const row = name => page.locator(".conv-item").filter({has:page.getByText(name,{exact:true})}).first();
  const menuItem = name => page.getByRole("menuitem",{name,exact:true});
  const act = async (name,action) => {
    await row(name).click({button:"right"});
    await menuItem(action).click();
  };
  const closed = () => page.locator(".conversation-dialog").waitFor({state:"hidden"});
  await act("Direct Alpha","重命名");
  const title = label("新名称");
  await title.fill("Discard");
  await button("取消").click();
  await act("Direct Alpha","重命名");
  assert.equal(await title.inputValue(), "Direct Alpha");
  await title.fill("  ");
  assert.ok(await button("保存").isDisabled());
  await page.keyboard.press("Escape");
  await act("Direct Alpha","会话指令");
  await page.getByRole("textbox",{name:"会话指令"}).fill("Respond with concise steps.");
  await button("保存").click();
  await closed();
  await act("Direct Alpha","会话指令");
  assert.equal(await page.getByRole("textbox",{name:"会话指令"}).inputValue(),"Respond with concise steps.");
  await shot("direct-instructions");
  await page.keyboard.press("Escape");
  await closed();
  await act("Direct Alpha","清空历史");
  await button("确认清空").waitFor();
  await page.keyboard.press("Escape");
  await closed();
  await button("切换模型").click();
  await label("筛选模型").fill("sample");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.locator(".model-trigger-label").filter({hasText:"sample-2"}).waitFor();
  await button("切换模型").click();
  await label("筛选模型").press("Escape");
  assert.ok(await button("切换模型").evaluate(el => el === document.activeElement));
  await page.setViewportSize({width:390,height:620});
  assert.ok((await page.locator(".dm-title").boundingBox()).width >= 100);
  await shot("direct-compact");
  await button("打开菜单").click();
  await button("会话操作 Direct Alpha").click();
  await menuItem("删除").click();
  await button("确认删除").waitFor();
  const size = () => page.evaluate(async () => (await window.relay.listDirectThreads()).threads.length);
  assert.equal(await size(), 2);
  await page.keyboard.press("Escape");
  assert.equal(await size(), 2);
  await closed();
  await button("会话操作 Direct Alpha").click();
  await menuItem("删除").click();
  await button("确认删除").click();
  await closed();
  await see("今天想和谁协作？");
  await pick("Direct Beta");
  assert.equal(await size(), 1);
  assert.equal(await dm.inputValue(), "Beta only");
  await button("发送消息").click();
  await see("Beta only");
  // The test endpoint refuses requests. Do not clear a still active turn.
  await page.locator(".msg-status-tag.error").waitFor();
  const trigger = page.locator(".chat-row.agent").getByRole("button", {name:"查看输入", exact:true});
  assert.equal(await page.locator(".chat-row.user .agent-input-trigger").count(), 0);
  await trigger.focus();
  await page.keyboard.press("Enter");
  const inspector = page.getByRole("dialog", {name:"查看输入", exact:true});
  const lastPrompt = inspector.locator(".agent-input-part[data-role='user'] pre").last();
  assert.equal(await lastPrompt.textContent(), "Beta only");
  assert.doesNotMatch(await inspector.innerText(), /Never send this to Beta/);
  assert.ok(await inspector.evaluate(e => e.scrollWidth <= e.clientWidth));
  await shot("direct-failed-input");
  // Keep even synthetic prompt text out of the system clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable:true, value:{writeText:async text => { window.copiedInput = text; }},
    });
  });
  try {
    await inspector.getByRole("button", {name:"复制全部", exact:true}).click();
    await inspector.getByText("已复制", {exact:true}).waitFor();
    const copied = await page.evaluate(() => window.copiedInput);
    assert.match(copied, /【用户输入】\nBeta only$/);
    assert.doesNotMatch(copied, /Never send this to Beta/);
  } finally {
    await page.evaluate(() => { delete navigator.clipboard; delete window.copiedInput; });
  }
  await page.keyboard.press("Escape");
  await inspector.waitFor({state:"hidden"});
  assert.ok(await trigger.evaluate(e => e === document.activeElement));
  await page.setViewportSize({width:1240,height:820});
  await act("Direct Beta","清空历史");
  await button("确认清空").waitFor();
  const messages = () => page.evaluate(async () => {
    const [{id}] = (await window.relay.listDirectThreads()).threads;
    return (await window.relay.directState(id)).messages.length;
  });
  assert.ok(await messages() > 0);
  await page.keyboard.press("Escape");
  assert.ok(await messages() > 0);
  await closed();
  await act("Direct Beta","清空历史");
  await button("确认清空").click();
  await closed();
  assert.equal(await messages(),0);
  await trigger.waitFor({state:"detached"});
  await row("Group Alpha").press("Shift+F10");
  const menu = page.getByRole("menu",{name:"Group Alpha"});
  await menu.waitFor();
  await page.keyboard.press("End");
  assert.ok(await menuItem("删除").evaluate(e=>e===document.activeElement));
  await page.keyboard.press("Escape");
  assert.ok(await button("会话操作 Group Alpha").evaluate(e=>e===document.activeElement));
  await row("Group Alpha").click({button:"right"});
  await menu.waitFor();
  await shot("sidebar-actions");
  await menuItem("重命名").click();
  await title.fill("Renamed team");
  await title.press("Enter");
  await row("Renamed team").waitFor();
  await act("Renamed team","置顶");
  await row("Renamed team").locator(".conv-pin-badge").waitFor();
  await act("Renamed team","归档");
  await see("仅在 Relay 归档（2 位成员）");
  const archive = page.getByRole("dialog", {name:"归档群聊"});
  assert.equal(await archive.getByRole("checkbox").count(), 0);
  const reason = archive.getByText(/Dev · API 对话由 Relay 管理/);
  await reason.waitFor({state:"hidden"});
  await shot("archive-local");
  await archive.getByText("仅在 Relay 归档（2 位成员）").click();
  await reason.waitFor();
  await button("确认归档").click();
  await closed();
  await page.locator(".archived-conversations summary").click();
  await act("Renamed team","恢复");
  await button("确认恢复").click();
  await page.locator(".archived-conversations").waitFor({state:"hidden"});
  await act("Renamed team","删除");
  await button("确认删除").click();
  await row("Renamed team").waitFor({state:"hidden"});
  assert.equal(await page.locator(".gc-title").textContent(),"Direct Beta");
  await dm.fill("Still here");
  await act("Direct Beta","归档");
  await button("确认归档").click();
  await see("今天想和谁协作？");
  await page.locator(".archived-conversations summary").click();
  await act("Direct Beta","恢复");
  await button("确认恢复").click();
  await page.locator(".archived-conversations").waitFor({state:"hidden"});
  await pick("Direct Beta");
  assert.equal(await dm.inputValue(),"Still here");
  assert.deepEqual(errors, []);
  console.log("Desktop interaction assertions passed");
} finally {
  await app.close();
}
