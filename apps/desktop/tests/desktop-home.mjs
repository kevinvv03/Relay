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
  const resize = (width, height = 620) => page.setViewportSize({width, height});

  const home = button("返回首页");
  const heading = page.getByRole("heading", {name:"今天想和谁协作？"});
  await page.evaluate(async ()=>{
    const {agent}=await window.relay.saveAgent({kind:"openai_compat",name:"Local",model:"test",endpoint:"http://127.0.0.1:9/v1"});
    await window.relay.createGroup({name:"Home group",workspacePath:"",
      members:[{displayName:"Dev",agentId:agent.id,role:"developer"}]});
    await window.relay.createDirectThread({title:"Home direct",agentId:agent.id});
  });
  await page.reload();
  await resize(1280,800);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator(':root[data-theme="dark"]').waitFor();
  await label("群聊消息").fill("group draft");
  const brand = await home.boundingBox(), sidebar = await page.locator("aside.nav").boundingBox();
  assert.ok(Math.abs(brand.x + brand.width / 2 - sidebar.x - sidebar.width / 2) <= 1);
  assert.ok(brand.y >= 32 && brand.height >= 36);
  await home.hover();
  assert.equal(await home.locator("svg").evaluate(el=>getComputedStyle(el).opacity),"1");
  await shot("home-hover");
  await home.click();
  await heading.waitFor();
  assert.equal(await home.getAttribute("aria-current"), "page");
  await page.waitForFunction(()=>document.activeElement?.matches(".welcome-card h2"));
  await page.mouse.move(900, 150);
  const fill = locator => locator.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished));
    return getComputedStyle(el).backgroundColor;
  });
  const clear = "rgba(0, 0, 0, 0)";
  const card = page.locator(".welcome-card");
  const search = label("搜索会话");
  assert.equal(await fill(card), clear);
  assert.equal(await fill(home), clear);
  assert.equal(await fill(search), clear);
  assert.equal(await page.locator(".welcome-wrap").evaluate(el =>
    getComputedStyle(el).backgroundImage.startsWith("radial-gradient")), true);
  await shot("home-brand");
  await page.emulateMedia({ colorScheme: "light" });
  await page.locator(':root[data-theme="light"]').waitFor();
  assert.equal(await fill(card), clear);
  assert.equal(await fill(home), clear);
  await see("Home group");
  await page.getByText("Home group",{exact:true}).first().click();
  assert.equal(await label("群聊消息").inputValue(),"group draft");
  await page.getByText("Home direct",{exact:true}).first().click();
  await label("私聊消息").fill("direct draft");
  await button("隐藏侧边栏").click();
  await page.keyboard.press("Control+Shift+h");
  await heading.waitFor();
  await button("显示侧边栏").click();
  await page.getByText("Home direct",{exact:true}).first().click();
  assert.equal(await label("私聊消息").inputValue(),"direct draft");
  await resize(390);
  await button("打开菜单").click();
  await label("搜索会话").fill("Home direct");
  await home.focus();
  await home.press("Enter");
  await heading.waitFor();
  assert.equal(await label("搜索会话").inputValue(), "");
  assert.ok(!await page.locator(".shell").evaluate(el=>el.classList.contains("left")));
  await shot("home-compact");
  assert.deepEqual(errors,[]);
  console.log("Home navigation, focus, centered brand and drafts verified");
} finally {
  await app.close();
}
