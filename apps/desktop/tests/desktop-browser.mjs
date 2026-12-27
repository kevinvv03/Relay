import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { _electron as electron, chromium } from "playwright-core";

const profile=mkdtempSync(join(tmpdir(),"relay-web-ui-"));
const app=await electron.launch({
  executablePath:resolve(process.argv[2] || "build/Relay.app/Contents/MacOS/Relay"),
  args:["--user-data-dir="+profile],timeout:20000,
});
let browser;
try {
  const desktop=await app.firstWindow();
  desktop.setDefaultTimeout(10000);
  const errors=[];
  desktop.on("pageerror",e=>errors.push(e.message));
  const button=name=>desktop.getByRole("button",{name,exact:true}).first();
  const radio=name=>desktop.getByRole("radio",{name,exact:true});
  const status=()=>desktop.evaluate(()=>window.relay.remoteStatus());
  const qr=desktop.getByRole("img",{name:"配对二维码"});
  const readCode=async()=>{
    const state=await status();
    if (!state.lanIp) {
      // A fully offline runner has no routable QR. The loopback bridge can
      // still exercise the packaged page without simulating a network adapter.
      await desktop.getByText(/未检测到可访问的局域网地址/).waitFor();
      assert.equal(await qr.count(),0);
      return state.url+"/connect#relay-lan="+state.pendingPair.code;
    }
    await qr.waitFor();
    const expected=state.pendingPair.qrPayload;
    if (process.platform!=="darwin") return expected;
    // Decode pixels from the Electron window with the OS QR reader.
    // Neither the PNG nor the link is logged or written to disk.
    const decoded=execFileSync("/usr/bin/swift",["-e",`
      import Foundation
      import CoreImage
      let data = FileHandle.standardInput.readDataToEndOfFile()
      let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil,
        options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])!
      let code = detector.features(in: CIImage(data: data)!).first as? CIQRCodeFeature
      print(code?.messageString ?? "")
    `],{input:await qr.screenshot(),encoding:"utf8",timeout:60000}).trim();
    assert.ok(decoded && decoded===expected,"Displayed QR should resolve to the current invitation");
    return decoded;
  };
  await desktop.getByText("本机已连接",{exact:true}).first().waitFor();
  const id=await desktop.evaluate(async()=>{
    const {agent}=await window.relay.saveAgent({name:"助手",kind:"openai_compat",model:"demo",endpoint:"http://127.0.0.1:9/v1"});
    const {thread}=await window.relay.createDirectThread({agentId:agent.id,title:"梳理验收清单"});
    await window.relay.directSend({threadId:thread.id,content:"检查版本号和安装说明"});
    const {group}=await window.relay.createGroup({name:"导出问题排查",workspacePath:"",
      members:["developer","code_reviewer"].map((role,i)=>({role,agentId:agent.id,displayName:i?"Review":"Dev"})),
    });
    return group.id;
  });
  await button("打开设置").click();
  await button("手机远程控制").click();
  await button("浏览器扫码").click();
  await radio("应用扫码").click();
  await desktop.waitForFunction(async()=> (await window.relay.remoteStatus()).pendingPair?.client==="app");
  await radio("浏览器扫码").click();
  await desktop.waitForFunction(async()=> (await window.relay.remoteStatus()).pendingPair?.client==="browser");
  const link=await readCode();
  const {origin}=new URL(link);
  assert.equal((await status()).allowRemoteWrite,false);
  assert.equal((await status()).allowDirectHistory,false);
  browser=await chromium.launch({channel:"chrome",headless:true});
  const screen={viewport:{width:390,height:844},isMobile:true,hasTouch:true};
  const phone=await browser.newPage(screen);
  phone.setDefaultTimeout(10000);
  phone.on("pageerror",e=>errors.push(e.message));
  const requests=[];
  phone.on("request",request=>requests.push(new URL(request.url())));
  const page=await phone.goto(link);
  assert.match(page.headers()["content-security-policy"],/connect-src 'self'/);
  assert.equal(page.headers()["referrer-policy"],"no-referrer");
  assert.equal(page.headers()["cache-control"],"no-store");
  await phone.getByText("桌面会话",{exact:true}).waitFor();
  await phone.getByText(/私聊未共享/).waitFor();
  assert.equal(await phone.getByText("梳理验收清单").count(),0);
  assert.equal(await phone.getByPlaceholder("@ 成员，输入消息…").count(),0);
  const openGroup=()=>phone.getByRole("button",{name:"打开群聊 导出问题排查"}).click();
  await openGroup();
  assert.ok(phone.url()===origin+"/connect","The page must remove the invitation fragment");
  assert.equal(await phone.getByRole("tab").count(),0);
  assert.equal(await phone.getByText(/API Key|API 密钥/).count(),0);
  assert.ok(await phone.evaluate(()=>!localStorage.length && !sessionStorage.length));
  assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await phone.getByText("只读连接 · 写入需在桌面授权").waitFor();
  await desktop.getByText("设备已连接",{exact:true}).waitFor();
  await button("保持连接").click();
  assert.ok((await status()).devices.some(d=>d.browser));
  const note="Checked on the mobile page";
  await phone.getByPlaceholder("@ 成员，输入消息…").fill(note);
  await phone.getByText("留言",{exact:true}).click();
  await phone.getByText("已留言，未调用成员",{exact:true}).waitFor();
  // A matching draft in the textarea is not a delivery receipt.
  await phone.getByText("我",{exact:true}).first().waitFor();
  await phone.getByText(note,{exact:true}).first().waitFor();
  const visible=await desktop.evaluate(async({id,note})=>{
    const state=await window.relay.chatState(id);
    return state.messages.some(message=>message.content===note);
  },{id,note});
  assert.ok(visible);
  assert.ok(requests.every(url=>url.origin===origin && !url.search && !url.hash));
  const replay=await browser.newPage(screen);
  await replay.goto(link);
  await replay.getByText("配对码已失效，或电脑已离线").waitFor({timeout:8000});
  assert.ok(replay.url()===origin+"/connect");
  await replay.close();
  await button("撤销访问权限").click();
  await phone.getByRole("alert").filter({hasText:/已撤销|已失效/}).waitFor();
  assert.equal((await status()).devices.length,0);
  await button("浏览器扫码").click();
  await radio("应用扫码").waitFor();
  await button("取消本次配对").click();
  const cancelled=await status();
  assert.ok(cancelled.enabled && !cancelled.pendingPair);
  await desktop.locator(".toggle-switch").filter({has:desktop.getByLabel("允许查看桌面私聊")}).click();
  await desktop.waitForFunction(async()=> (await window.relay.remoteStatus()).allowDirectHistory);
  assert.equal((await status()).allowRemoteWrite,false);
  await button("浏览器扫码").click();
  await radio("应用扫码").waitFor();
  await phone.goto("about:blank");
  await phone.goto(await readCode());
  await phone.getByText("导出问题排查",{exact:true}).waitFor();
  await phone.getByText("梳理验收清单",{exact:true}).waitFor();
  await button("完成").click();
  if (process.env.RELAY_UI_SHOTS)
    await phone.screenshot({path:join(process.env.RELAY_UI_SHOTS,"mobile-conversations.png")});
  await phone.getByRole("button",{name:"打开私聊 梳理验收清单"}).click();
  await phone.getByText("检查版本号和安装说明",{exact:true}).waitFor();
  assert.equal(await phone.locator("textarea").count(),0);
  await phone.getByRole("button",{name:"返回会话列表"}).click();
  await openGroup();
  await phone.getByText(note,{exact:true}).first().waitFor();
  await phone.goBack();
  await phone.getByText("桌面会话",{exact:true}).waitFor();
  assert.ok(await phone.evaluate(()=>!localStorage.length && !sessionStorage.length));
  await phone.getByRole("button",{name:"断开"}).click();
  await phone.getByText("已断开连接",{exact:true}).waitFor();
  await desktop.waitForFunction(async()=> (await window.relay.remoteStatus()).devices.length===0);
  assert.deepEqual(errors,[]);
  console.log("Desktop browser pairing, message, revocation and disconnect assertions passed");
} finally {
  await browser?.close();
  await app.windows()[0]?.evaluate(()=>window.relay.remoteStop()).catch(()=>{});
  await app.close();
}
