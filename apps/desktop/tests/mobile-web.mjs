// Run after building desktop, against a fresh Expo web export with Chrome installed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright-core";
import {checkDirectChat, checkVisualKeyboard} from "./mobile-direct.mjs";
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
    let testStatus, report, lostReceipt;
    let groups = ["Alpha", "Beta"];
    let direct;
    const calls = [];
    await page.routeWebSocket("wss://relay.test/**", socket => {
      const offline = ++attempts === 1;
      socket.onMessage(frame => {
        if (offline) return socket.close({code:1000});
        const {plaintext} = decryptEnvelopeV2(key, JSON.parse(String(frame)), {roomId,dir:"c2h"});
        const {id,method,params} = JSON.parse(plaintext);
        calls.push({method,params});
        if (report && (method === "chat.reviewControl" || method === "chat.accept")) {
          report.activeRun = null;
        }
        if (method === "chat.send" && params.content === "@Dev once") {
          assert.equal(lostReceipt,undefined);
          lostReceipt = params.commandId;
          return socket.close({code:1000});
        }
        const result = method === "chat.state" && params.receiptId
          ? {messages:[], receipt:params.receiptId===lostReceipt, activeRun:null}
          : method === "chat.preview" ? {digest:"preview",size:30,choices:[
          {index:0,label:"a.js",size:10},{index:1,label:"b.js",size:20}]}
          : method === "chat.send" ? {run:{id:"delivery",state:"running"}}
          : method === "group.list"
          ? {groups:groups.map(name=>({id:name,name,members:[{id:"1",displayName:"Dev"}]})),direct}
          : method === "direct.history"
          ? {messages:params.before ? [{id:"d1",role:"user",cursor:1,content:"Earlier"}]
            : [{id:"d2",role:"assistant",cursor:2,content:"Latest"}], hasOlder:!params.before}
          : report ?? {messages:testStatus ? [{id:"notice",senderKind:"agent",memberName:"Dev",
              cursor:1,content:"Review summary"}] : [],allowRemoteWrite:Boolean(testStatus),activeRun:testStatus ? {
              id:"run", mode:"repair_review", state:"awaiting_accept",
              latestVerdict:"approved", testStatus, version:"current", steps:[],
            } : null};
        if (method==="chat.state" && params.groupId==="Alpha" && params.taskSummary===1 && !testStatus && !report) {
          result.taskSummary={version:1,counts:{pending:1,check:1,active:0,closed:1},
            rows:[{number:14,mode:"team",state:"stopped",lane:"check",round:1},
              {number:15,mode:"review_once",state:"awaiting_accept",lane:"pending",round:1},
              {number:16,mode:"team",state:"accepted",lane:"closed",round:3}]};
        }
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
    await visible("桌面会话");
    await visible("当前桌面版本仅共享群聊，请更新桌面端。");
    const open = name => page.getByRole("button",{name:"打开群聊 "+name, exact:true}).click();
    const back = () => page.getByRole("button",{name:"返回会话列表"}).click();
    const refresh = () => page.getByRole("button",{name:"刷新会话"}).click();
    const search = page.getByLabel("搜索会话或成员");
    assert.ok(calls.every(call=>call.method === "group.list"));
    await search.fill("Alpha");
    await page.getByText("Beta",{exact:true}).waitFor({state:"hidden"});
    await open("Alpha");
    await visible("只读连接 · 写入需在桌面授权");
    const taskSummary=page.getByRole("button",{name:"本群任务摘要"});
    await taskSummary.click();
    await visible("回电脑核对");
    await page.getByText(/T-14 ·/).waitFor();
    await page.getByText(/T-15 ·/).waitFor();
    await page.getByText(/T-16 ·/).waitFor();
    await page.getByText("已完成",{exact:true}).waitFor();
    assert.equal(await page.getByText("已验收",{exact:true}).count(),0);
    await page.getByText("待处理",{exact:true}).waitFor();
    assert.equal(calls.filter(c=>c.method.startsWith("work.")).length,0);
    await page.getByText("@Dev",{exact:true}).click();
    const draft = page.getByPlaceholder("@ 成员，输入消息…");
    assert.equal((await draft.inputValue()).trim(),"@Dev");
    await back();
    await visible("桌面会话");
    assert.equal(await search.inputValue(),"Alpha");
    await page.getByRole("button",{name:"清除搜索"}).click();
    await open("Beta");
    await page.waitForFunction(()=>document.querySelector("textarea")?.value==="");
    // An earlier desktop omits the optional versioned field.
    await taskSummary.waitFor({state:"hidden"});
    assert.equal(await draft.inputValue(),"");
    assert.equal(attempts,2);
    await back();
    await open("Alpha");
    await page.waitForFunction(()=>document.querySelector("textarea")?.value.trim()==="@Dev");
    await page.getByText("仅审查",{exact:true}).click();
    await page.getByPlaceholder("输入任务要求…").fill("Review only B");
    await page.getByText("核对",{exact:true}).click();
    await page.getByText(/b\.js · 20/).click();
    await page.getByText("确认",{exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("textarea")?.value==="");
    assert.deepEqual(calls.find(c=>c.method==="chat.send")?.params.sections,[1]);
    await page.getByText("对话",{exact:true}).click();
    await draft.fill("@Dev once");
    await page.getByText("发送",{exact:true}).click();
    await visible("核对送达");
    await back();
    await open("Beta");
    assert.equal(await draft.inputValue(),"");
    await back();
    await open("Alpha");
    await page.getByText("核对送达",{exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("textarea")?.value==="");
    assert(lostReceipt);
    assert.equal(calls.filter(c=>c.method==="chat.send" && c.params.content==="@Dev once").length,1);
    assert(calls.some(c=>c.method==="chat.state" && c.params.receiptId===lostReceipt && c.params.groupId==="Alpha"));
    await back();
    await open("Beta");
    await draft.waitFor();
    for (const [status,label] of [["error","环境故障，待处理"],["not_run","未执行，待验证"],["failed","测试失败"],["passed","测试通过"]]) {
      testStatus = status;
      await page.getByText(label,{exact:false}).first().waitFor({timeout:12000});
      assert.equal(await page.getByText("验收通过",{exact:true}).count(),status === "passed" ? 1 : 0);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), label);
    }
    // Reports have a version and independent verdict, but no patch or test record.
    const reportButton = page.getByText("确认验收报告",{exact:true});
    const showReport = async (reportOutcome,label,allowRemoteWrite,latestVerdict) => {
      report = {messages:[], allowRemoteWrite, activeRun:{
        id:"report", mode:"repair_review", state:"awaiting_accept", controlEpoch:4,
        reportOutcome, latestVerdict, version:"report-1",
      }};
      await page.getByText(label+" · 无代码变更").waitFor();
      assert.equal(await page.getByText(/请在电脑核对测试|免测|测试通过|验收通过/).count(),0);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),label);
    };
    await showReport("investigation","调查完成",false,"approved");
    assert.equal(await reportButton.count(),0);
    assert.equal(await page.getByText("接管",{exact:true}).count(),0);
    await showReport("repair_incomplete","修复未完成",true,"needs_info");
    assert.equal(await reportButton.count(),0);
    await showReport("needs_info","证据不足",true,"needs_info");
    assert.equal(await reportButton.count(),0);
    await draft.fill("Confirm whether the plan is tracked.");
    await page.getByText("退回补充",{exact:true}).click();
    await page.getByText(/证据不足/).waitFor({state:"hidden"});
    assert.deepEqual(calls.find(c=>c.method==="chat.reviewControl")?.params,{
      runId:"report", version:"report-1", epoch:4, action:"return", detail:"Confirm whether the plan is tracked.",
    });
    await showReport("no_change_needed","无需修改",true,"approved");
    await draft.fill("Unsent draft");
    await reportButton.click();
    await reportButton.waitFor({state:"hidden"});
    assert.deepEqual(calls.find(c=>c.method==="chat.accept")?.params,{
      runId:"report", version:"report-1", epoch:4, action:"accept",
    });
    assert.equal(await draft.inputValue(),"Unsent draft");
    await draft.fill("");
    report = undefined;
    await page.getByText("验收通过",{exact:true}).waitFor();
    // The full client also reserves space for the app header and bottom tabs.
    await page.setViewportSize({width:568,height:320});
    const compactTools = page.getByRole("button",{name:"查看任务与切换模式"});
    await compactTools.waitFor();
    const summary = page.getByText("Review summary",{exact:true});
    await summary.scrollIntoViewIfNeeded();
    const inView = locator => locator.evaluate(el => {
      const box=el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0 &&
        box.right <= innerWidth && box.bottom <= innerHeight &&
        el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    });
    assert(await inView(summary),"Group history should remain reachable on short screens");
    await compactTools.click();
    const accept = page.getByText("验收通过",{exact:true});
    assert(await inView(accept),"Run controls should remain reachable");
    await page.getByText("团队协作",{exact:true}).click();
    const task=page.getByPlaceholder("输入任务要求…");
    await task.fill("Check this");
    assert(await inView(task));
    assert(await inView(page.getByText("发送",{exact:true})));
    await page.setViewportSize({width,height:780});
    await compactTools.waitFor({state:"hidden"});
    assert.equal(await task.inputValue(),"Check this");
    await checkVisualKeyboard(page,task);
    await compactTools.waitFor({state:"hidden"});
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
    groups = ["1"];
    direct = null;
    await openInvite(uri);
    await page.getByText(/relay\.test/).first().waitFor();
    assert.equal(attempts,before);
    await connect.click();
    await visible("加密连接");
    await visible("桌面会话");
    await page.getByText(/私聊未共享/).waitFor();
    assert.equal(await draft.count(),0);
    await page.setViewportSize({width:320,height:568});
    const largeText=await page.addStyleTag({content:"html { -webkit-text-size-adjust: 150% !important; text-size-adjust: 150% !important; }"});
    await search.fill("1");
    const clear=page.getByRole("button",{name:"清除搜索"});
    assert(await inView(clear),"The clear button must fit a narrow screen with larger text");
    assert(await search.evaluate(el=>el.getBoundingClientRect().right<=320));
    await clear.click();
    assert.equal(await search.inputValue(),"");
    await largeText.evaluate(el=>el.remove());
    await page.setViewportSize({width,height:780});
    await open("1");
    await visible("发起对话");
    report={messages:[{id:"before",senderKind:"user",cursor:1,content:"Obsolete text"}],historyRevision:0};
    await visible("Obsolete text");
    report={messages:[{id:"after",senderKind:"system",cursor:1,content:"已撤回一轮对话"}],historyRevision:1};
    await visible("已撤回一轮对话");
    assert.equal(await page.getByText("Obsolete text",{exact:true}).count(),0);
    assert.ok(calls.some(c=>c.method==="chat.state" && c.params.after===1 && c.params.historyRevision===0));
    report=undefined;
    assert.equal(page.url(),origin+"/");
    await page.goBack();
    await visible("桌面会话");
    groups = [];
    direct = [{id:"1",title:"Release notes",agentName:"Sam"}];
    await refresh();
    await visible("暂无群聊，请先在电脑上新建群聊。");
    await page.getByRole("button",{name:"打开私聊 Release notes"}).click();
    await visible("只读 · 回复和附件请在电脑查看");
    await visible("Latest");
    assert.equal(await draft.count(),0);
    await page.getByRole("button",{name:"加载更早消息"}).click();
    await visible("Earlier");
    assert.ok(calls.some(c=>c.method==="direct.history" && c.params.before===2));
    await back();
    await visible("桌面会话");
    direct = [];
    await refresh();
    await visible("暂无未归档的桌面私聊。");
    assert.equal(attempts,before+1);
    assert.equal(await page.getByRole("tab").count(),0);
    await page.getByRole("button",{name:"断开"}).click();
    await visible("已断开连接");
    assert.ok(await page.evaluate(()=>!localStorage.length && !sessionStorage.length));
    assert.deepEqual(errors,[]);
    await page.close();
  }
  await checkDirectChat(browser, root);
} finally {
  await browser.close();
}
