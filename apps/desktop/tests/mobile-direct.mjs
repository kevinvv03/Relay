import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {resolve,sep,extname} from "node:path";

// Simulate keyboards that shrink the visual viewport but leave the layout viewport unchanged.
export async function checkVisualKeyboard(page, input) {
  await input.focus();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport,"height",{configurable:true,value:360});
    visualViewport.dispatchEvent(new Event("resize"));
  });
  try {
    await page.waitForFunction(() => {
      const box=document.querySelector("textarea")?.getBoundingClientRect();
      return box && box.height > 0 && box.top >= 0 && box.bottom <= visualViewport.height;
    });
  } finally {
    await page.evaluate(() => {
      delete visualViewport.height;
      visualViewport.dispatchEvent(new Event("resize"));
    });
  }
}

export async function checkDirectChat(browser,root) {
  const types = {".png":"image/png",".ttf":"font/ttf",".js":"text/javascript",".html":"text/html; charset=utf-8",".css":"text/css"};
  const page = await browser.newPage({viewport:{width:360,height:780},isMobile:true,hasTouch:true,colorScheme:"dark"});
  page.setDefaultTimeout(7000);
  const errors=[], requests=[], external=[];
  const origin="https://mobile.test";
  page.on("pageerror",e=>errors.push(e.message));
  page.on("websocket",()=>external.push("unexpected desktop connection"));
  let release;
  const stalled = new Promise(r=>{release=r;});
  await page.route("**/*",async route=>{
    const req=route.request(),url=new URL(req.url());
    if (url.origin===origin || url.origin==="http://mobile.test") {
      const path=resolve(root,"."+(url.pathname==="/"?"/index.html":decodeURIComponent(url.pathname)));
      const body=path.startsWith(root+sep) && await readFile(path).catch(()=>null);
      return body ? route.fulfill({body,contentType:types[extname(path)]}) : route.fulfill({status:404});
    }
    if (!["https://first.test","https://second.test","https://api.anthropic.com"].includes(url.origin)) {
      external.push(url.origin);return route.abort();
    }
    const headers={"access-control-allow-origin":origin,"access-control-allow-headers":"*"};
    if (req.method()==="OPTIONS") return route.fulfill({headers});
    const body=req.postDataJSON();
    const question=body.messages.at(-1).content;
    requests.push({url:req.url(),body,auth:req.headers().authorization,api:req.headers()["x-api-key"]});
    if (question==="First question") await stalled;
    if (question==="Forget me") return route.fulfill({status:401,headers,json:{error:{message:"echo-secret"}}});
    if (question==="Cannot reach") return route.abort();
    if (question==="Redirect") return route.fulfill({status:307,headers:{...headers,location:"https://other.test/"}});
    const json=url.hostname==="api.anthropic.com" ? {content:[{type:"text",text:"Anthropic reply"}]}
      : {choices:[{message:{content:"Answer for "+question}}]};
    return route.fulfill({headers,json});
  });
  const tap = name=>page.getByText(name,{exact:true}).first().click();
  const visible = async name=>{
    await page.getByText(name,{exact:true}).first().waitFor();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name);
  };
  const tab = name=>page.getByRole("tab",{name,exact:true}).click();
  const input = page.getByLabel("模型消息"),key=page.getByLabel("API 密钥");
  const send=async text=>{
    await input.fill(text);
    await page.getByRole("button",{name:"发送给模型"}).click();
  };
  const add=async name=>{
    await tap("自定义 API");
    await page.getByLabel("服务地址").fill("https://"+name+".test/v1");
    await page.getByLabel("模型名称").fill(name);
    await key.fill("fixture-"+name);
    await tap("保存至当前会话");
    await visible(name+".test · "+name);
  };
  try {
    await page.goto(origin);
    await visible("今天想做什么？");
    if (process.env.RELAY_UI_SHOTS) {
      await page.evaluate(()=>document.fonts.ready);
      await page.screenshot({path:resolve(process.env.RELAY_UI_SHOTS,"mobile-start-dark.png")});
    }
    await tap("与模型对话");
    await tap("添加模型连接");
    assert.equal(await page.getByLabel("模型名称").inputValue(),"deepseek-flash");
    await key.fill("previous-value");
    await page.getByLabel("服务地址").fill("http://first.test");
    assert.equal(await key.inputValue(),"");
    await key.fill("insecure-fixture");
    await tap("保存至当前会话");
    await visible("请使用不含账号、参数和片段的 HTTPS 服务地址");
    await tap("OpenAI");
    assert.equal(await key.inputValue(),"");
    assert.equal(requests.length,0);
    await add("first");
    await send("First question");
    await input.fill("First draft");
    await tab("设置");
    await add("second");
    assert.equal(await input.inputValue(),"");
    await send("Only second");
    await visible("Answer for Only second");
    await checkVisualKeyboard(page,input);
    release();
    await tap("first.test · first");
    await visible("Answer for First question");
    assert.equal(await input.inputValue(),"First draft");
    await tab("远程控制");
    await visible("连接桌面端");
    await tab("模型对话");
    assert.equal(await input.inputValue(),"First draft");
    await tap("second.test · second");
    assert.equal(await page.getByText("Answer for First question",{exact:true}).count(),0);
    await send("Forget me");
    await visible("错误：请求失败（HTTP 401），请核对密钥和模型权限");
    assert.equal(await page.getByText(/echo-secret/).count(),0);
    await send("Another");
    await visible("Answer for Another");
    assert.equal(requests.length,4);
    assert.deepEqual(requests.map(r=>r.auth),["Bearer fixture-first",...Array(3).fill("Bearer fixture-second")]);
    assert.deepEqual(requests[3].body.messages.map(m=>m.content),["Only second","Answer for Only second","Another"]);
    assert.ok(!JSON.stringify(requests[3].body).includes("First"));
    await send("Redirect");
    await visible("错误：无法连接服务商，请检查网络或该服务是否允许浏览器跨域访问");
    await tap("清空");await tap("确认清空");
    await visible("本机直连 · 无需电脑在线");
    await tap("first.test · first");
    await visible("Answer for First question");
    await tab("设置");
    await page.getByRole("button",{name:"移除 first"}).click();
    await tap("确认移除");
    await page.getByRole("button",{name:"移除 first"}).waitFor({state:"hidden"});
    await tap("Anthropic");
    await key.fill("messages-fixture");
    await tap("保存至当前会话");
    await send("One more");
    await visible("Anthropic reply");
    assert.equal(requests.at(-1).api,"messages-fixture");
    assert.equal(requests.at(-1).url,"https://api.anthropic.com/v1/messages");
    assert.deepEqual(requests.at(-1).body.messages,[{role:"user",content:"One more"}]);
    await page.getByRole("button",{name:"返回首页"}).click();
    await visible("今天想做什么？");
    assert.ok(await page.evaluate(()=>!localStorage.length&&!sessionStorage.length));
    await page.reload();await tap("与模型对话");await visible("添加模型连接");
    await page.goto("http://mobile.test");
    await tap("与模型对话");
    await visible("请通过 HTTPS 打开网页后再添加密钥。");
    await tab("设置");
    assert.equal(await key.count(),0);
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
    console.log("Mobile direct chat, provider isolation, request limits and secret handling passed");
  } finally {
    release();
    await page.close();
  }
}
