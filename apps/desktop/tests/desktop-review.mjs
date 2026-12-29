import { _electron as electron } from "playwright-core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";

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
  const workspace = mkdtempSync(join(tmpdir(), "relay-review-"));
  const git = (...args) => execFileSync("git", args, {cwd:workspace});
  git("init","-q");
  git("-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","initial","--allow-empty");
  writeFileSync(join(workspace,"one.md"), "one");
  writeFileSync(join(workspace,"two.md"), "two");
  // Use the review client protocol against this fresh profile. No reviewer is invoked.
  await new Promise((resolve, reject) => {
    const socket = createConnection(join(profile, "relayd.sock"));
    socket.on("error", reject);
    socket.setTimeout(5000, () => socket.destroy(new Error("Review client timeout")));
    socket.on("connect", () => socket.write(JSON.stringify({
      id: 1, method: "review.request", params: {
        token: randomBytes(32).toString("hex"), workspace, requirement: "Select a subset",
      },
    }) + "\n"));
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      socket.end();
      const response = JSON.parse(buffer);
      if (response.error) reject(new Error(response.error.message));
      else resolve();
    });
  });
  await button("核对外部审查请求").click();
  await label("分享片段 1").uncheck();
  await label("分享片段 2").uncheck();
  assert.ok(await button("确认并审查").isDisabled());
  await label("分享片段 1").check();
  assert.ok(await button("确认并审查").isEnabled());
  await button("拒绝").click();
  let groupId, deliver = "patch", slow = false, calls = 0;
  const reportText = "No plan.md exists at HEAD. No files changed.";
  const reportPrompts = [];
  let outcome = "investigation";
  const state = () => page.evaluate(id => window.relay.chatState(id), groupId);
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    calls++;
    if (slow) return;
    const request = JSON.parse(raw);
    const reviewer = !request.sandbox && request.messages?.[0]?.content.includes("代码评审者");
    const report = !request.sandbox && request.messages?.find(m =>
      m.role === "user" && m.content.includes("【无差异报告复核】"));
    if (report) reportPrompts.push(report.content);
    if (request.sandbox && deliver !== "report") {
      const {activeRun} = await state();
      assert.equal(request.cwd, activeRun.workspace);
      assert.equal(request.sandbox, "workspace-write");
      if (deliver === "binary") writeFileSync(join(activeRun.workspace, "binary.dat"), "data\0bytes");
      else writeFileSync(join(activeRun.workspace, "plan.md"), "version " + calls);
    }
    const reply = report ? JSON.stringify({
      outcome, summary:"Checked whether a plan exists.", evidence:"git ls-tree HEAD -- plan.md returns no entries.",
    }) : reviewer ? JSON.stringify({verdict:"approved",blocking:[],summary:"Checked"}) :
      deliver === "report" ? reportText : "Finished";
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({choices:[{message:{content:reply}}]}));
  });
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  try {
    const writer = join(profile, "test-codex");
    writeFileSync(writer, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] !== "exec") { console.log("logged in"); process.exit(0); }
const body = JSON.stringify({messages:[{role:"system",content:args.at(-1)}],
  cwd:args[args.indexOf("-C")+1], sandbox:args[args.indexOf("--sandbox")+1]});
fetch("http://127.0.0.1:${server.address().port}", {method:"POST",body}).then(r=>r.json()).then(data=>
  require("node:fs").writeFileSync(args[args.indexOf("-o")+1],data.choices[0].message.content));
`, {mode:0o755});
    groupId = await page.evaluate(async ({port,workspace,writer}) => {
      const { agent: coder } = await window.relay.saveAgent({
        name:"File tools", kind:"codex_cli", model:"demo", endpoint:writer,
      });
      const { agent } = await window.relay.saveAgent({
        name:"Example", kind:"openai_compat", model:"demo", endpoint:"http://127.0.0.1:" + port + "/v1",
      });
      const { group } = await window.relay.createGroup({
        name:"Review group", workspacePath:workspace, members:[
          { displayName:"开发者", role:"developer", agentId:coder.id },
          { displayName:"代码评审者", role:"code_reviewer", agentId:agent.id },
        ],
      });
      return group.id;
    }, {port:server.address().port, workspace, writer});
    await page.reload();
    await see("Review group");
    const member = page.locator(".member-shortcut").first();
    assert.match(await member.getAttribute("title"), /demo/);
    assert.equal((await member.innerText()).split("开发者").length, 2);
    const send = async (name, text) => {
      await page.locator(".mode-trigger").click();
      await page.getByRole("option").filter({hasText:name}).first().click();
      await label("群聊消息").fill(text);
      await button("发送消息").click();
    };
    await send("仅审查","Review selected changes");
    const share = button("确认并审查");
    const first = label("分享片段 1"), second = label("分享片段 2");
    await first.uncheck();
    await second.uncheck();
    assert.ok(await share.isDisabled());
    assert.equal(calls, 0);
    await first.check();
    await share.click();
    await button("接管").click();
    await button("交还并重审").click();
    await share.waitFor();
    await see(/^已选 1 \/ 2 个片段 · \d+ \/ 64000 字符$/);
    assert.ok(await first.isChecked());
    assert.ok(!await second.isChecked());
    await shot("retained-approval");
    await button("取消").click();
    writeFileSync(join(workspace,"one.md"), "new");
    await button("交还并重审").click();
    await share.waitFor();
    await see("已选 0 / 2 个片段 · 0 / 64000 字符");
    assert.ok(!await first.isChecked());
    assert.ok(!await second.isChecked());
    assert.ok(await share.isDisabled());
    await first.check();
    await share.click();
    await button("确认验收").click();
    await page.setViewportSize({width:390,height:620});
    await send("修复与复审","Write a plan");
    await see("待验证");
    assert.equal(await button("确认验收").count(), 0);
    const artifacts = (await state()).messages.filter(m => m.mode === "repair_review" && m.patchId);
    assert.equal(artifacts.length, 2);
    assert.equal(artifacts[0].patchId, artifacts[1].patchId);
    assert.equal(artifacts[0].deliveryRound, 1);
    assert.ok(await page.locator(".chat-canvas").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const delivery = page.locator(".delivery-location").last();
    await delivery.locator("summary").click();
    assert.ok(await delivery.locator("code").isVisible());
    assert.ok(await page.locator(".chat-canvas").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await delivery.locator("summary").click();
    await shot("compact-review");
    await page.locator(".review-record summary").click();
    assert.equal(await label("测试结果").inputValue(), "");
    await label("测试证据").fill("Service offline");
    assert.ok(await button("记录").isDisabled());
    assert.equal(await label("退回要求").inputValue(), "");
    await label("测试结果").selectOption("error");
    await button("记录").click();
    await see("环境故障，待处理");
    assert.equal(await label("测试结果").inputValue(), "");
    assert.equal(await button("确认验收").count(), 0);
    await label("测试结果").selectOption("passed");
    await label("测试证据").fill("Validated generated plan");
    await button("记录").click();
    await button("确认验收").click();
    await page.setViewportSize({width:1200,height:820});
    deliver = "report";
    await send("修复与复审","Investigate whether plan.md is tracked.");
    const acceptReport = button("确认验收报告");
    await see("调查完成，待验收报告");
    await see(reportText);
    await page.locator(".agent-open-body").filter({hasText:"git ls-tree HEAD -- plan.md returns no entries."}).first().waitFor();
    assert.match(reportPrompts[0], /No files changed/);
    const version = (await state()).activeRun.version;
    assert.ok(version);
    await page.reload();
    await acceptReport.waitFor();
    assert.equal((await state()).activeRun.version, version);
    assert.equal(await label("测试结果").count(), 0);
    assert.equal(await label("测试证据").count(), 0);
    assert.equal(await button("确认验收").count(), 0);
    await shot("investigation");
    await acceptReport.click();
    await acceptReport.waitFor({state:"hidden"});
    assert.equal((await state()).activeRun.state, "accepted");

    outcome = "repair_incomplete";
    await send("修复与复审","Add a plan unless it is out of scope.");
    await see("修复未完成");
    assert.equal(await acceptReport.count(), 0);
    assert.equal(await button("确认验收").count(), 0);
    assert.equal(await label("测试结果").count(), 0);
    const incomplete = (await state()).activeRun.version;
    const supplement = "External plans are out of scope. Confirm plan.md is absent.";
    outcome = "no_change_needed";
    await label("退回要求").fill(supplement);
    await button("退回补充").click();
    await see("无需修改，待验收报告");
    assert.notEqual((await state()).activeRun.version, incomplete);
    assert.equal(reportPrompts.length, 3);
    assert.ok(reportPrompts[2].includes(supplement));
    assert.equal(await label("测试结果").count(), 0);
    await acceptReport.click();
    await acceptReport.waitFor({state:"hidden"});

    // A rejected snapshot must still fail, not enter the report review path.
    deliver = "binary";
    await send("修复与复审","Write a binary file");
    await page.locator(".run-failure").waitFor();
    assert.equal(reportPrompts.length, 3);
    assert.equal(await acceptReport.count(), 0);
    assert.equal(await page.getByText(/已派发给/).count(), 0);
    await shot("review-failure");
    slow = true;
    await send("团队协作","Stop planning");
    await button("停止任务").first().click();
    await page.getByText(/已停止任务，保留/).first().waitFor();
    assert.equal(await page.getByText(/正在拆解任务/).count(), 0);
    assert.ok(await page.locator(".review-card.approved").count() > 0);
    slow = false;
    await send("对话", "@代码评审者 Acknowledge the message");
    const reply = page.locator(".chat-row.agent .role-response").last();
    await reply.getByText("Checked", {exact:true}).waitFor();
    assert.equal(await reply.locator(".review-badge").count(), 0);
    await reply.getByText("查看原始输出").click();
    await reply.locator("pre").filter({hasText:"approved"}).waitFor();
  } finally {
    server.closeAllConnections();
    server.close();
  }
  assert.deepEqual(errors, []);
  console.log("Desktop interaction assertions passed");
} finally {
  await app.close();
}
