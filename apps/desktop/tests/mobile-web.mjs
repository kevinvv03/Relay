// Run after building desktop, against a fresh Expo web export with Chrome installed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright-core";
import {
  buildTunnelPairUri, decryptEnvelopeV2, encryptEnvelopeV2, generateRoomId, generateRoomKey,
} from "../dist/relayd/e2ee.js";

assert(process.argv[2], "Pass the Expo web export directory");
const root = resolve(process.argv[2]);
const origin = "https://mobile.test";
const browser = await chromium.launch({channel:"chrome", headless:true});
const types = {".png":"image/png",".ttf":"font/ttf",".js":"text/javascript",".html":"text/html; charset=utf-8",".css":"text/css"};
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
    const roomId = generateRoomId();
    const key = generateRoomKey();
    const uri = buildTunnelPairUri({relayUrl:"wss://relay.test",roomId,key});
    let attempts = 0;
    let seq = 0;
    let testStatus;
    await page.routeWebSocket("wss://relay.test/**", socket => {
      const offline = ++attempts === 1;
      socket.onMessage(frame => {
        if (offline) return socket.close({code:1000});
        const {plaintext} = decryptEnvelopeV2(key, JSON.parse(String(frame)), {roomId,dir:"c2h"});
        const {id,method} = JSON.parse(plaintext);
        const result = method === "group.list"
          ? {groups:["Alpha","Beta"].map(name=>({id:name,name,members:[{id:"1",displayName:"Dev"}]}))}
          : {messages:[],allowRemoteWrite:Boolean(testStatus),activeRun:testStatus ? {
              id:"run", mode:"repair_review", state:"awaiting_accept",
              latestVerdict:"approved", testStatus, version:"current", steps:[],
            } : null};
        const response = JSON.stringify({id,ok:true,result});
        socket.send(JSON.stringify(encryptEnvelopeV2(key,response,{roomId,dir:"h2c",seq:++seq})));
      });
    });
    await page.goto(origin);
    const visible = async label => {
      await page.getByText(label,{exact:true}).first().waitFor();
      assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), label);
    };
    await visible("今天想做什么？");
    await page.getByRole("button",{name:"连接电脑"}).click();
    await visible("连接桌面端");
    assert.equal(await page.getByRole("tab",{name:"局域网"}).count(),0);
    await page.getByLabel("配对链接").fill(uri);
    const connect = page.getByRole("button",{name:"连接设备"});
    await connect.click();
    await visible("加密连接已断开，请重试");
    await visible("未连接");
    assert.equal(await page.getByLabel("配对链接").inputValue(),uri);
    await connect.click();
    await visible("已配对");
    await visible("只读连接 · 写入需在桌面授权");
    await page.getByText("@Dev",{exact:true}).click();
    const draft = page.getByPlaceholder("@ 成员，输入消息…");
    assert.equal((await draft.inputValue()).trim(),"@Dev");
    await page.getByText("Beta",{exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("textarea")?.value==="");
    assert.equal(await draft.inputValue(),"");
    assert.equal(attempts,2);
    for (const [status,label] of [["error","环境故障，待处理"],["not_run","未执行，待验证"],["failed","测试失败"],["passed","测试通过"]]) {
      testStatus = status;
      await page.getByText(label,{exact:false}).first().waitFor({timeout:12000});
      assert.equal(await page.getByText("验收通过",{exact:true}).count(),status === "passed" ? 1 : 0);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), label);
    }
    await page.getByRole("tab",{name:"模型对话"}).click();
    await visible("与模型直接对话");
    await page.getByRole("tab",{name:"设置"}).click();
    await visible("连接与密钥");
    assert.equal(await page.getByLabel("API 密钥").getAttribute("type"),"password");
    // A browser invitation opens a remote-only session on the trusted HTTPS
    // client. Visiting a link alone must not open a connection.
    testStatus=undefined;
    const openInvite=async value=>{
      await page.goto("about:blank");
      await page.goto(origin+"/#relay-cloud="+encodeURIComponent(value));
      await visible("Relay 远程控制");
      assert.ok(page.url()===origin+"/","Remove all invitation data before confirmation");
    };
    const before=attempts;
    await openInvite(uri.replace("wss://","ws://").replace("wss%3A","ws%3A"));
    await visible("此页面没有有效的配对信息");
    await openInvite(uri);
    await page.getByText(/relay\.test/).first().waitFor();
    assert.equal(attempts,before);
    await connect.click();
    await visible("加密连接");
    await visible("Alpha");
    assert.equal(attempts,before+1);
    assert.equal(await page.getByRole("tab").count(),0);
    await page.getByRole("button",{name:"断开"}).click();
    await visible("已断开连接");
    assert.ok(await page.evaluate(()=>!localStorage.length && !sessionStorage.length));
    assert.deepEqual(errors,[]);
    await page.close();
  }
  const {checkDirectChat} = await import("./mobile-direct.mjs");
  await checkDirectChat(browser, root);
} finally {
  await browser.close();
}
