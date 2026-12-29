import { _electron as electron } from "playwright-core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { createServer } from "node:http";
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
  const resize = (width, height = 620) => page.setViewportSize({width, height});
  const tab = name => page.locator(".settings-nav-item").filter({hasText:name});
  const escape = () => page.keyboard.press("Escape");
  for (const width of [390,760,820]) {
    await resize(width);
    assert.ok((await button("打开菜单").boundingBox()).x >= 76);
    await button("打开菜单").click();
    await button("关闭侧栏").click();
  }
  await resize(390);
  await shot("welcome");
  await button("添加 API").click();
  await label("连接地址").waitFor();
  const panel = page.locator(".settings-content-body");
  const noOverflow = async () => assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await noOverflow();
  await shot("settings-narrow");
  const height = async () => (await page.locator(".settings-nav").boundingBox()).height;
  const original = await height();
  assert.ok(await page.locator(".settings-nav").evaluate(nav => {
    const bounds = nav.getBoundingClientRect();
    const items = Array.from(nav.querySelectorAll("button"));
    return items.length === 7 && items.every(el => {
      const box = el.getBoundingClientRect();
      return box.left >= bounds.left && box.right <= bounds.right && box.bottom <= bounds.bottom && box.top >= bounds.top;
    });
  }));
  await tab("任务与工作树").click();
  await see("暂无独立工作树");
  await noOverflow();
  await tab("个人资料").click();
  assert.equal(await height(), original);
  await page.locator(".settings-dialog input[type=file]").setInputFiles({
    name: "invalid.txt", mimeType: "text/plain", buffer: Buffer.from("invalid"),
  });
  await page.locator("dialog.settings-dialog [role=alert]").waitFor();
  await shot("avatar-invalid");
  await tab("外观与主题").click();
  const contrast = el => {
    const luminance = css => {
      const [r,g,b] = css.match(/[\d.]+/g).slice(-3).map(n => {
        const x = css.startsWith("rgb") ? +n/255 : +n;
        return x <= 0.04045 ? x/12.92 : ((x+0.055)/1.055)**2.4;
      });
      return 0.2126*r + 0.7152*g + 0.0722*b;
    };
    const text = luminance(getComputedStyle(el).color);
    let node = el;
    while (node.parentElement && getComputedStyle(node).backgroundColor === "rgba(0, 0, 0, 0)") node = node.parentElement;
    const bg = luminance(getComputedStyle(node).backgroundColor);
    return (Math.max(text,bg)+0.05)/(Math.min(text,bg)+0.05);
  };
  const ratios = [];
  for (const theme of ["浅色","跟随系统","深色"]) {
    await page.getByRole("radio", {name:theme}).click();
    for (const color of ["Relay 紫","天空蓝","翡翠绿","琥珀橙","玫瑰红","石墨灰"]) {
      await button(color).click();
      await page.mouse.move(2,2);
      const current = page.locator(".settings-nav-item[aria-current=page]");
      assert.equal(await current.count(),1);
      await page.waitForTimeout(180);
      assert.notEqual(await current.evaluate(el=>getComputedStyle(el).backgroundColor),
        await tab("个人资料").evaluate(el=>getComputedStyle(el).backgroundColor));
      const ratio = await current.evaluate(contrast);
      assert.ok(ratio >= 4.5, theme + color + ratio);
      ratios.push(ratio);
      await noOverflow();
    }
  }
  console.log("18 selections, minimum contrast", Math.min(...ratios));
  await shot("dark-selected");
  await tab("关于与快捷键").click();
  await see("搜索会话、成员、项目、Agent 和模型");
  await see("诊断信息");
  assert.equal(await page.locator(".settings-content details[open]").count(),0);
  await button("关闭设置").click();
  await resize(1280,840);
  assert.ok(await page.locator(".dm-empty").evaluate(contrast) >= 4.5);
  await button("新建群聊").click();
  await label("群聊名称").fill("Keep this team");
  await label("群聊说明").fill("Keep these notes");
  await button("添加").click();
  await button("配置成员 3 提示词").click();
  await button("本群替换").click();
  await label("成员 3 群聊提示词").fill("Team override");
  await button("Agent").click();
  await page.locator(".settings-dialog").waitFor();
  const agentId = await page.evaluate(async () => {
    const {agent} = await window.relay.saveAgent({
      kind:"openai_compat", name:"Local sample", endpoint:"http://127.0.0.1:9/v1", model:"example",
    });
    await window.relay.configureRole({id:"developer",promptMode:"override",promptText:"Global override"});
    await window.relay.configureRole({id:"leader",promptMode:"append",promptText:"Check each deliverable"});
    return agent.id;
  });
  await tab("角色与提示词").click();
  await tab("Agent 连接").click();
  await see("Local sample");
  await button("关闭设置").click();
  assert.equal(await label("群聊名称").inputValue(),"Keep this team");
  assert.equal(await label("群聊说明").inputValue(),"Keep these notes");
  assert.equal(await label("成员 3 群聊提示词").inputValue(),"Team override");
  assert.equal(await label("成员 3 Agent").inputValue(),agentId);
  await button("全局角色").click();
  await button("新建角色").click();
  await label("自定义角色名称").fill("Inspector");
  await label("自定义角色提示词").fill("Inspect examples");
  await button("保存自定义角色").click();
  await see("Inspector");
  await escape();
  await button("配置成员 1 提示词").click();
  const promptDetails = page.locator(".member-prompt-box details");
  const roleDetails = promptDetails.filter({has:page.locator("summary").filter({hasText:"预览生效提示词"})});
  const leaderDetails = promptDetails.filter({has:page.locator("summary").filter({hasText:"临时负责时附加"})});
  await leaderDetails.locator("summary").click();
  const leaderRules = await leaderDetails.locator("pre").innerText();
  assert.ok(leaderRules.includes("Check each deliverable"));
  assert.ok(!leaderRules.includes("Global override"));
  const preview = roleDetails.locator("pre");
  await roleDetails.locator("summary").click();
  assert.equal(await preview.innerText(),"Global override");
  await button("使用原始默认").click();
  assert.ok(!(await preview.innerText()).includes("Global override"));
  await button("追加群规则").click();
  await label("成员 1 群聊提示词").fill("Team note");
  assert.ok((await preview.innerText()).includes("Team note"));
  assert.ok(!(await preview.innerText()).includes("Global override"));
  assert.equal(await leaderDetails.locator("pre").innerText(),leaderRules);
  await button("沿用全局并追加").click();
  assert.ok((await preview.innerText()).includes("Global override"));
  assert.ok((await preview.innerText()).includes("Team note"));
  const stages = promptDetails.filter({hasText:"团队协作各阶段的附加规则"});
  await stages.locator("summary").click();
  assert.equal(await stages.locator("dt").count(), 6);
  await button("跟随角色").click();
  await label("成员 3 角色").selectOption({label:"Inspector"});
  const roleId = await label("成员 3 角色").inputValue();
  await page.locator(".group-editor").getByText("创建群聊", {exact:true}).click();
  await page.locator("h2.gc-title").waitFor();
  await button("打开设置").click();
  await tab("角色与提示词").click();
  await button("编辑").click();
  await label("自定义角色提示词").fill("Edited rules");
  await button("保存修改").click();
  await see("Edited rules");
  const saved = await page.evaluate(async () => (await window.relay.listGroups()).groups[0]);
  assert.equal(saved.members[2].role,roleId);
  await button("复制").click();
  assert.match(await label("自定义角色名称").inputValue(),/副本/);
  await button("取消").click();
  await button("删除角色 Inspector").click();
  assert.ok(await button("确认删除").isDisabled());
  await escape();
  await button("关闭设置").click();
  await page.keyboard.press("Meta+k");
  const input = label("搜索会话");
  await page.locator('.search-box input:focus').waitFor();
  assert.ok(await input.evaluate(el => document.activeElement === el));
  await input.fill("unmatched");
  await see("没有匹配的私聊");
  await escape();
  assert.equal(await input.inputValue(),"");
  await input.fill("unmatched");
  await button("清除搜索").click();
  await see("Keep this team");
  for (const [name, selector] of [
    ["更多操作", ".gc-popover"], ["插入表情",".emoji-popover"], ["搜索消息",".gc-search-bar"],
  ]) {
    await button(name).click();
    await page.locator(selector).waitFor();
    await escape();
    await page.locator(selector).waitFor({state:"hidden"});
    assert.ok(await button(name).evaluate(el => el === document.activeElement), name);
  }
  await page.locator(".conv-item").filter({hasText:"Keep this team"}).hover();
  await button("会话操作 Keep this team").click();
  await page.getByRole("menuitem", {name:"删除"}).click();
  await button("确认删除").waitFor();
  assert.ok(await button("确认删除").evaluate(el => document.activeElement !== el && el.classList.contains("confirm-danger")));
  await escape();
  await see("Keep this team");

  const server = createServer((req,res) => {
    req.resume();
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({ choices: [{ message: { content: "# Detail\n" + "A demo paragraph. ".repeat(58) } }] }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const name = await page.evaluate(async port => {
      const {agent} = await window.relay.saveAgent({
        name:"Preview",kind:"openai_compat",model:"docs",endpoint:"http://127.0.0.1:"+port+"/v1",
      });
      const {group} = await window.relay.createGroup({
        name:"Document previews",workspacePath:"",
        members:[{displayName:"Writer",role:"general",agentId:agent.id}],
      });
      await window.relay.chatSend({groupId:group.id,mode:"chat",content:"@Writer document"});
      return group.name;
    }, server.address().port);
    await page.reload();
    await page.getByText(name,{exact:true}).first().click();
    const card = page.locator(".attachment-card").first();
    await card.focus();
    await page.keyboard.press("Enter");
    await page.locator(".artifact-drawer").waitFor();
    await escape();
    await page.locator(".artifact-drawer").waitFor({state:"hidden"});
    assert.ok(await card.evaluate(el => document.activeElement === el));
  } finally {
    server.closeAllConnections();
    server.close();
  }
  const title = await page.evaluate(async agentId => {
    const {thread} = await window.relay.createDirectThread({agentId, title:"Preview images"});
    await window.relay.directSend({threadId:thread.id, content:"preview", images:[
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    ]});
    return thread.title;
  }, agentId);
  await page.reload();
  await page.getByText(title,{exact:true}).first().click();
  await button("预览图片 1").click();
  await button("关闭图片预览").waitFor();
  await escape();
  await button("关闭图片预览").waitFor({state:"hidden"});
  assert.deepEqual(errors, []);
  console.log("Desktop interaction assertions passed");
} finally {
  await app.close();
}
