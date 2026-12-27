import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserDevices, cloudBrowserLink, hasBrowserClient, isPrivateLan } from "./browserClient.js";
import {
  createPairCode, getRemoteStatus, listRemoteDevices, revokeRemoteDevice,
  startRemoteBridge, stopRemoteBridge,
} from "./remoteBridge.js";
import { dispatch } from "./server.js";

vi.mock("./browserClient.js", async importOriginal => ({
  ...await importOriginal<typeof import("./browserClient.js")>(),
  hasBrowserClient: vi.fn(() => true),
}));

const profiles: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const path of profiles.splice(0)) {
    await stopRemoteBridge(path);
    rmSync(path, {recursive:true, force:true});
  }
});

async function bridge(allowLan=true) {
  const dir=mkdtempSync(join(tmpdir(),"relay-browser-"));
  profiles.push(dir);
  const status=await startRemoteBridge(dir,{allowLan,port:0,dispatchFn:dispatch});
  const base="http://127.0.0.1:"+status.port;
  const post=(path:string,body:object,token="",origin=base) => fetch(base+path,{
    method:"POST", body:JSON.stringify(body),
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+token,...(origin ? {Origin:origin} : {})},
  });
  const pair=(code:unknown,origin=base)=>post("/pair",{code,deviceName:"Web"},"",origin);
  const rpc=(token:string,origin=base)=>post("/rpc",{method:"group.list",params:{}},token,origin);
  return {dir,base,post,pair,rpc};
}

describe("Browser pairing",()=>{
  it("limits browser invitations to private LAN interfaces",()=>{
    for (const address of ["192.168.0.2","172.16.0.1","172.31.255.1","10.25.0.4"])
      expect(isPrivateLan(address)).toBe(true);
    for (const address of ["198.51.100.7","127.0.0.1","192.168.10.999","172.32.0.1","localhost"])
      expect(isPrivateLan(address)).toBe(false);
  });

  it("offers QR links only with an embedded LAN client or a trusted HTTPS deployment",async()=>{
    const {dir}=await bridge(false);
    expect(()=>createPairCode(dir,"browser")).toThrow(/局域网/);
    const lan=await bridge();
    vi.mocked(hasBrowserClient).mockReturnValueOnce(false);
    expect(()=>createPairCode(lan.dir,"browser")).toThrow(/网页/);
    const uri="relay://pair?relay=wss://tunnel.example&room=room&key=fixture";
    for (const invalid of ["","http://app.example","https://app.example/path","https://me@app.example"])
      expect(cloudBrowserLink(uri,invalid)).toBe("");
    expect(cloudBrowserLink(uri.replace("wss:","ws:"),"https://app.example")).toBe("");
    const url=new URL(cloudBrowserLink(uri,"https://app.example"));
    expect(url.origin).toBe("https://app.example");
    expect(url.search).toBe("");
    expect(decodeURIComponent(url.hash)).toBe("#relay-cloud="+uri);
  });

  it("keeps browser pairing codes single-use, separate and bound to the page origin",async()=>{
    const {dir,pair,rpc,post}=await bridge();
    const app=createPairCode(dir);
    expect((await pair(app.code)).status).toBe(401);
    const native=await (await pair(app.code,"")).json();
    expect((await rpc(native.token)).status).toBe(401);
    expect((await rpc(native.token,"")).status).toBe(200);
    const {code}=createPairCode(dir,"browser");
    expect((await pair(code,"https://other.example")).status).toBe(403);
    expect((await pair(code,"")).status).toBe(401);
    const results=await Promise.all([pair(code),pair(code)]);
    expect(results.map(r=>r.status).sort()).toEqual([200,401]);
    const {deviceId,token}=await results.find(r=>r.ok)!.json();
    expect(getRemoteStatus(dir).pairedId).toBe(deviceId);
    expect((await rpc(token,"")).status).toBe(401);
    expect((await rpc(token)).status).toBe(200);
    expect((await post("/rpc",{method:"remote.status"},token)).status).toBe(403);
    expect((await post("/rpc",{method:"chat.send",params:{mode:"repair_review"}},token)).status).toBe(403);
    expect((await post("/disconnect",{},token)).status).toBe(200);
    expect((await rpc(token)).status).toBe(401);
    expect(listRemoteDevices(dir).map(d=>d.id)).toEqual([native.deviceId]);
  });

  it("expires codes and counts failures, including after regenerating a code",async()=>{
    const {dir,pair}=await bridge();
    const pending=createPairCode(dir,"browser");
    const now=vi.spyOn(Date,"now").mockReturnValue(Date.parse(String(pending.expiresAt)));
    expect((await pair(pending.code)).status).toBe(401);
    now.mockRestore();
    const fresh=createPairCode(dir,"browser");
    for (let i=0; i<Number(fresh.attemptsLeft); i++)
      expect((await pair("000000")).status).toBe(401);
    expect(getRemoteStatus(dir).pendingPair).toBeNull();
    expect((await pair(fresh.code)).status).toBe(401);
  });

  it("removes browser grants on explicit revocation or service stop without persisting them",async()=>{
    const {dir,pair,rpc}=await bridge();
    const grant=async()=> (await pair(createPairCode(dir,"browser").code)).json();
    const first=await grant();
    expect(listRemoteDevices(dir)).toMatchObject([{id:first.deviceId,browser:true}]);
    expect(revokeRemoteDevice(dir,first.deviceId).revoked).toBe(true);
    expect((await rpc(first.token)).status).toBe(401);
    await grant();
    await stopRemoteBridge(dir);
    expect(listRemoteDevices(dir)).toEqual([]);
  });

  it("enforces an absolute eight-hour grant and never exposes hashes to the device list",()=>{
    const now=Date.now();
    const time=vi.spyOn(Date,"now").mockReturnValue(now);
    const devices=new BrowserDevices();
    devices.add("hash","1","Web","http://localhost");
    expect(devices.verify("hash","http://localhost:1234")).toBeNull();
    expect(devices.list()[0]).not.toHaveProperty("hash");
    time.mockReturnValue(now+8*3600000-1);
    expect(devices.verify("hash","http://localhost")).toMatchObject({id:"1"});
    time.mockReturnValue(now+8*3600000);
    expect(devices.verify("hash","http://localhost")).toBeNull();
    expect(devices.list()).toEqual([]);
  });
});
