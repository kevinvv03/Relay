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
  await group.fill("plain");
  await button("选择成员").click();
  await group.press("Enter");
  assert.match(await group.inputValue(), /@Dev/);
  assert.ok(await button("更多操作").getAttribute("title"));
  await button("发送消息").focus();
  assert.match(await button("发送消息").getAttribute("title"), /Enter/);
  await shot("group-draft");
  await page.locator(".mode-trigger").click();
  await page.getByRole("option", {name:/团队协作/}).click();
  await group.fill("你们谈谈对这个方案的看法");
  await see("逐一发言 · @Dev、@Review");
  await button("改为分工").click();
  await see("负责人分工并汇总");
  await button("逐一发言").click();
  await see("逐一发言 · @Dev、@Review");
  await group.fill("/讨论 @Review 风险是什么");
  await see("逐一发言 · @Review");
  await group.fill("/讨论 @Unknown 只有你回复");
  assert.ok(await button("发送消息").isDisabled());
  await page.locator(".mode-trigger").click();
  await page.getByRole("option", {name:/^对话/}).click();
  await pick("Direct Alpha");
  assert.equal(await dm.inputValue(), "Never send this to Beta");
  await page.getByRole("button", { name: /移除图片/ }).waitFor();
  await button("会话参数").click();
  const title = page.locator(".dm-settings-grid input").first();
  await title.fill("Discard");
  await button("取消").click();
  await button("会话参数").click();
  assert.equal(await title.inputValue(), "Direct Alpha");
  const limit = page.locator(".dm-settings-grid input[type=number]");
  await limit.fill("");
  assert.equal(await limit.inputValue(), "");
  await limit.fill("101");
  assert.ok(await button("保存").isDisabled());
  await limit.fill("1");
  assert.ok(await button("保存").isEnabled());
  await button("清空历史").click();
  await button("确认清空").waitFor();
  await page.keyboard.press("Escape");
  await button("取消").click();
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
  await button("更多操作").click();
  await button("删除私聊").click();
  await button("确认删除").waitFor();
  const size = () => page.evaluate(async () => (await window.relay.listDirectThreads()).threads.length);
  assert.equal(await size(), 2);
  await page.keyboard.press("Escape");
  assert.equal(await size(), 2);
  await button("更多操作").click();
  await button("删除私聊").click();
  await button("确认删除").click();
  await page.locator(".gc-title").filter({hasText:"Direct Beta"}).waitFor();
  assert.equal(await size(), 1);
  assert.equal(await dm.inputValue(), "Beta only");
  await button("发送消息").click();
  await see("Beta only");
  await button("会话参数").click();
  await button("清空历史").click();
  const messages = () => page.evaluate(async () => {
    const [{id}] = (await window.relay.listDirectThreads()).threads;
    return (await window.relay.directState(id)).messages.length;
  });
  assert.ok(await messages() > 0);
  await page.keyboard.press("Escape");
  assert.ok(await messages() > 0);
  await button("清空历史").click();
  await button("确认清空").click();
  await page.locator(".dm-settings-bar").waitFor({state:"hidden"});
  assert.equal(await messages(),0);
  assert.deepEqual(errors, []);
  console.log("Desktop interaction assertions passed");
} finally {
  await app.close();
}
