import { test } from "node:test";
import assert from "node:assert/strict";
import { routePairingScan } from "../src/services/pairingScan.ts";

const address = "http://192.168.1.6:43817";
const app = JSON.stringify({url:address, code:"123456"});
const url = address + "/connect#relay-lan=123456";

function actions() {
  const calls=[];
  return {calls,
    busy:value=>calls.push(value),
    tunnel:async()=>{ calls.push("tunnel"); },
    native:async()=>{ calls.push("native"); },
    confirmBrowser:host=>calls.push("confirm "+host),
    explain:hint=>calls.push(hint),
  };
}

test("a failed native pair leaves the scanner ready for an immediate retry", async()=>{
  const api=actions();
  await routePairingScan(app,"ios",{...api,native:async()=>{throw Error("expired");}});
  await routePairingScan(app,"ios",api);
  assert.deepEqual(api.calls,[true,"配对失败，请检查电脑是否在线并重新扫码",false,true,"native",false]);
});

test("Android retains encrypted pairing and shows instructions for native HTTP codes", async()=>{
  const api=actions();
  await routePairingScan(app,"android",api);
  assert.match(api.calls[1],/浏览器扫码/);
  await routePairingScan("relay://pair?relay=wss://relay.example","android",api);
  assert.deepEqual(api.calls.slice(2),[false,true,"tunnel",false]);
});

test("browser scans present only the LAN address for confirmation", async()=>{
  for (const ip of ["192.168.1.6","172.16.10.5","172.31.10.5","10.1.1.6"]) {
    const api=actions();
    await routePairingScan(url.replace("192.168.1.6",ip),"android",api);
    assert.deepEqual(api.calls,[true,"confirm "+ip+":43817",false]);
  }
});

test("unexpected destinations and malformed scans never open a website or pair a device", async()=>{
  for (const value of ["", "null", "{}", "https://example.org/#relay-cloud=example",
    app.replace("123456","123"),url.replace("123456","a"),
    url.replace("/connect","/"),url.replace(":43817",":65536"),url+"?next=example",
    ...["192.168.1.6@example.org","example.org","127.0.0.1","172.32.10.5","192.168.1.266","10.1.1.01"]
      .map(ip=>url.replace("192.168.1.6",ip))]) {
    const api=actions();
    await routePairingScan(value,"android",api);
    assert.equal(api.calls.length,3);
    assert.match(api.calls[1],/未识别|系统相机/);
    assert.equal(api.calls.at(-1),false);
  }
});
