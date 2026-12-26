// Run against a fresh Expo web export, with an installed Chrome browser.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright-core";

assert(process.argv[2], "Pass the Expo web export directory");
const root = resolve(process.argv[2]);
const origin = "https://mobile.test";
const browser = await chromium.launch({channel:"chrome", headless:true});
const types = {".ttf":"font/ttf",".js":"text/javascript",".html":"text/html; charset=utf-8",".css":"text/css"};
try {
  for (const width of [360,390]) {
    const page = await browser.newPage({ viewport:{width,height:780}, isMobile:true, hasTouch:true,
      colorScheme:width===360 ? "dark" : "light" });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      const path = resolve(root,"."+(url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
      if (url.origin !== origin || !path.startsWith(root+sep)) return route.abort();
      const body = await readFile(path).catch(()=>null);
      if (!body) return route.fulfill({status:404});
      await route.fulfill({body,contentType:types[extname(path)]});
    });
    await page.goto(origin);
    const visible = async label => {
      await page.getByText(label,{exact:true}).first().waitFor();
      assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), label);
    };
    await visible("连接桌面端");
    await page.getByRole("tab",{name:"局域网"}).click();
    await visible("配对码");
    await page.getByRole("tab",{name:"私聊"}).click();
    await visible("与模型直接对话");
    await page.getByRole("tab",{name:"设置"}).click();
    await visible("连接与密钥");
    assert.equal(await page.getByLabel("API 密钥").getAttribute("type"),"password");
    assert.deepEqual(errors,[]);
    await page.close();
  }
} finally {
  await browser.close();
}
