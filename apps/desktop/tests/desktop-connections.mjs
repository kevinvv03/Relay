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
  await button("打开设置").click();
  await button("添加连接").click();
  await see("自定义 API");
  const key = label("API Key");
  const model = label("添加模型");
  const address = label("连接地址");
  const save = page.locator(".agent-form").getByText("保存", { exact: true });
  const fill = async () => {
    await key.fill("placeholder");
    await model.fill("private-model");
  };
  const cleared = async () => {
    assert.equal(await key.inputValue(), "");
    assert.equal(await model.inputValue(), "");
  };
  await fill();
  await page.locator(".preset-chip").filter({hasText:/Anthropic|Claude/}).first().click();
  await cleared();
  await fill();
  await label("接口协议").selectOption("openai_chat");
  await cleared();
  await fill();
  await button("取消").click();
  await button("添加连接").click();
  await cleared();
  await fill();
  await label("连接类型").selectOption("codex_cli");
  await label("连接类型").selectOption("openai_compat");
  await cleared();
  await fill();
  await address.fill("https://");
  await cleared();
  await model.fill("local-test");
  assert.ok(await save.isDisabled());
  await page.locator("#provider-address-hint").waitFor();
  assert.ok(await page.evaluate(async () => {
    try {
      await window.relay.saveAgent({ kind: "openai_compat", name: "Invalid", endpoint: "https://", model: "test" });
      return false;
    } catch { return true; }
  }));
  await address.fill("http://127.0.0.1:9/v1");
  await button("拉取模型").click();
  await see("技术详情");
  await model.fill("local-test");
  await shot("connection-failure");
  await save.click();
  await see("未测试");
  await page.getByRole("button", { name: /已添加.*1.*测试通过.*0/ }).waitFor();
  await page.getByRole("button", { name: /^本机检测/ }).click();
  const results = page.locator(".detected-list");
  const missing = results.locator(".detect-group-collapse");
  // A clean machine may have only the collapsed list of missing hosts.
  await results.locator(".detect-row, .detect-group-collapse > summary").first().waitFor({ timeout: 30000 });
  if (await missing.count()) {
    const summary = missing.locator("summary");
    assert.match(await summary.innerText(), /^未检测到\s*·\s*[1-9]\d*$/);
    await summary.click();
    await missing.locator(".detect-row.is-missing").first().waitFor();
  }
  await results.locator(".detect-row").first().waitFor();
  assert.equal(await page.getByText("待验证登录").count(), 0);
  for (const row of await page.locator(".detect-row").filter({hasText:/已找到程序/}).all()) {
    assert.equal(await row.locator(".detect-col-status").innerText(), "已检测到");
    assert.ok(await row.locator(".detect-col-action button").count());
  }
  const host = page.locator(".detect-row").filter({ hasText: "Antigravity" }).filter({ has: page.locator(".ag-setup") });
  if (await host.count()) {
    // The normal suite must not grant permissions or start a host application.
    const connect = host.getByRole("button", { name: "连接 Antigravity", exact: true });
    await connect.waitFor();
    assert.equal(await host.getByRole("button", {name:"接入",exact:true}).count(), 0);
    assert.equal(await host.locator(".ag-scope").count(), 0);
    const copy = await host.innerText();
    assert.match(copy,/私聊.*所选项目.*修复工作树/);
    assert.doesNotMatch(copy,/Sidecar|Automations|relay-[0-9a-f]{16}/i);
    await shot("host-setup");
    console.log("Antigravity setup actions verified");
  } else if (await page.locator(".detect-row").filter({ hasText: /Antigravity.*宿主直连/ }).count()) {
    console.log("Antigravity managed by host");
  } else {
    assert.equal(await page.locator(".detect-row:not(.is-missing) .detect-info b").filter({ hasText: /^Antigravity$/ }).count(), 0);
    console.log("Antigravity not detected in test environment");
  }
  await button("手机远程控制").click();
  await see("允许连接");
  await page.locator(".remote-panel summary").filter({ hasText: "自定义中继地址" }).click();
  await label("自定义中继地址").fill("ws://127.0.0.1:9");
  const remote = () => page.evaluate(() => window.relay.remoteStatus());
  const retry = page.getByRole("button", { name: "重试连接", exact: true, disabled: false });
  await button("开启连接并配对").click();
  await retry.waitFor();
  assert.ok(await button("复制配对链接").isDisabled());
  assert.equal(await page.locator(".remote-qr-frame svg").count(), 0);
  assert.equal((await remote()).allowRemoteWrite, false);
  await shot("pair-offline");
  await retry.click();
  await retry.waitFor();
  assert.ok(await button("复制配对链接").isDisabled());
  await page.keyboard.press("Escape");
  await button("开启连接并配对").waitFor();
  assert.equal((await remote()).enabled, false);
  await button("关闭设置").waitFor();
  await button("开启连接并配对").click();
  await button("取消并关闭连接").click();
  await button("开启连接并配对").waitFor();
  assert.equal((await remote()).enabled, false);
  await page.evaluate(() => window.relay.remoteStart({
    allowLan: false, useCloudTunnel: true, relayUrl: "ws://127.0.0.1:9", allowRemoteWrite: false,
  }));
  await button("刷新设备状态").click();
  await button("添加设备").click();
  await button("关闭扫码弹窗").click();
  assert.equal((await remote()).enabled, true);
  await page.evaluate(() => window.relay.remoteStop());
  assert.deepEqual(errors, []);
  console.log("Desktop interaction assertions passed");
} finally {
  await app.close();
}
