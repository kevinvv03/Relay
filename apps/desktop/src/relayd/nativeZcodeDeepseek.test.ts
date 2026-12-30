import { existsSync, readFileSync, mkdirSync, chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createGroup, getGroup, updateGroup } from "./groups.js";
import { createDirectThread, sendDirectMessage } from "./direct.js";
import { chatDispatch } from "./chat.js";
import { saveAgent, testAgent, listAgents } from "./agents.js";
import { closeDatabase, openDatabase } from "./db.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, afterEach, describe, expect, it } from "vitest";
import { getAgentManifest } from "./adapters/manifests.js";
import { checkAgentCompatibility, extractVersionToken } from "./compatibility.js";
import {
  buildDeepseekHeadlessArgs,
  extractDeepseekSessionId,
  inspectDeepseekDesktop,
  resolveDeepseekBinary,
  runDeepseekTurn,
} from "./nativeDeepseek.js";
import {
  buildZcodeCommandArgs,
  extractZcodeSessionId,
  resolveZcodeInvocation,
  runZcodeTurn,
} from "./nativeZcode.js";

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "relay-adapter-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("ZCode and DeepSeek Harness adapters (hardened)", () => {
  it("declares honest manifests and preserves prerelease versions", () => {
    expect(getAgentManifest("zcode_desktop").capabilities.readOnlySandbox).toBe(false);
    expect(getAgentManifest("zcode_cli").capabilities.resume).toBe(false);
    expect(getAgentManifest("deepseek_desktop").capabilities.readOnlySandbox).toBe(false);
    expect(getAgentManifest("deepseek_cli").capabilities.streaming).toBe(true);

    expect(extractVersionToken("DeepSeek Harness 0.3.0-rc.3")).toBe("0.3.0-rc.3");
    expect(checkAgentCompatibility("deepseek_desktop", "0.3.0-rc.3").level).toBe("observed");
    expect(checkAgentCompatibility("deepseek_desktop", "0.3.0-alpha.1").level).toBe("observed");
    expect(checkAgentCompatibility("zcode_desktop", "4.1.2").level).toBe("observed");
    expect(checkAgentCompatibility("zcode_cli", "0.18.3").level).toBe("observed");
  });

  it("hardens CLI arguments against leading '-' flags and invalid sessionIds", () => {
    const zArgs = buildZcodeCommandArgs({
      prompt: "--mode yolo",
      cwd: "/tmp/repo",
      readOnly: true,
      sessionId: "--evil",
    });
    expect(zArgs[1]).toBe(" --mode yolo");
    expect(zArgs).toContain("plan");
    expect(zArgs).not.toContain("--resume");

    expect(
      buildDeepseekHeadlessArgs({
        sessionId: "session-valid_123",
        useStdin: false,
        prompt: "-flag-like",
      }),
    ).toEqual(["headless", "--session-id", "session-valid_123", "--", "-flag-like"]);
  });

  it.each(["zcode_cli", "deepseek_cli"])("distinguishes detection from an attested reply for %s", async kind => {
    const dir = makeTmp();
    const endpoint = join(dir, "probe");
    const write = (valid: boolean) => writeFileSync(endpoint, `#!/usr/bin/env node
if (process.argv.includes("--version")) console.log("1.2.3");
else {
  const input = process.argv.join(" ") + require("node:fs").readFileSync(0, "utf8");
  const marker = input.match(/Reply only with this number,[^0-9]+([1-9][0-9]{8})(?![0-9])/)?.[1];
  if (!marker) process.exit(2);
  console.log(${valid} ? marker : "unexpected response " + marker);
}
`, { mode: 0o755 });
    write(true);
    const {id, status} = await saveAgent(dir, {kind, name:"Local", endpoint});
    expect(status).toBe("detected");
    expect((await testAgent(dir, {id})).status).toBe("detected");
    expect((await testAgent(dir, {id, verifyResponse:true})).status).toBe("available");
    expect(listAgents(dir)[0]?.detail).toContain("测试回复");
    write(false);
    expect((await testAgent(dir, {id, verifyResponse:true})).status).toBe("error");
    expect(listAgents(dir)[0]?.detail).toContain("回复内容与测试要求不一致");
    expect(listAgents(dir)[0]?.detail).not.toContain("unexpected response");
  });

  it("retires version-only checks and superseded desktop probes but keeps current results", () => {
    const dir = makeTmp();
    const insert = openDatabase(dir).prepare(`INSERT INTO agent_connections
      (id,name,kind,endpoint,model,status,detail,checked_at,created_at)
      VALUES (?,?,?,'','','available',?,'','')`);
    const kinds = ["zcode_cli", "zcode_desktop", "deepseek_cli", "deepseek_desktop"];
    for (const kind of kinds) insert.run(kind, kind, kind, "1.2.3 · 已检测到（未验证登录状态）");
    for (const kind of ["deepseek_desktop", "zcode_desktop"]) {
      insert.run("legacy-" + kind, kind + " old", kind, "已收到模型的测试回复");
      insert.run("current-" + kind, kind + " new", kind, "已收到桌面引擎的测试回复");
    }
    insert.run("verified", "live", "deepseek_cli", "已收到模型的测试回复");
    closeDatabase(dir);
    try {
      const records = listAgents(dir);
      for (const kind of kinds) {
        expect(records.find(agent => agent.id === kind)).toMatchObject({
          status: "detected", detail: "已检测到，尚未调用模型",
        });
      }
      for (const kind of ["deepseek_desktop", "zcode_desktop"]) {
        expect(records.find(agent => agent.id === "legacy-" + kind)?.status).toBe("detected");
        expect(records.find(agent => agent.id === "current-" + kind)?.status).toBe("available");
      }
      expect(records.find(agent => agent.id === "verified")?.status).toBe("available");
    } finally {
      closeDatabase(dir);
    }
  });

  it("captures the actual CLI argument or stdin without session IDs or option flags", async () => {
    const endpoint = join(makeTmp(),"fixture");
    writeFileSync(endpoint, "#!/usr/bin/env node\nconst args=process.argv.slice(2);\n"+
      "console.log(JSON.stringify(args[0]==='-p'?args[1]:require('node:fs').readFileSync(0,'utf8')));\n",
      {mode:0o700});
    const onInput = vi.fn();
    const opts = {endpoint,signal:new AbortController().signal,prompt:"--note",systemPrompt:"  - role  ",onInput};
    const z = await runZcodeTurn({...opts,sessionId:"--invalid"});
    const d = await runDeepseekTurn({...opts,sessionId:"session-valid"});
    expect(JSON.parse(z.reply)).toBe(" - role\n\n--note");
    expect(JSON.parse(d.reply)).toBe("- role\n\n--note");
    expect(onInput.mock.calls).toEqual([
      [{resumed:false,messages:[{role:"user",content:JSON.parse(z.reply)}]}],
      [{resumed:true,messages:[{role:"user",content:JSON.parse(d.reply)}]}],
    ]);
  });

  it("extracts session IDs only from explicit header lines, never prose", () => {
    expect(extractZcodeSessionId("use sess_example123 in your test")).toBe("");
    expect(extractZcodeSessionId("session_id: sess_real456")).toBe("sess_real456");
    expect(extractDeepseekSessionId("adjust session-timeout to 30s")).toBe("");
    expect(extractDeepseekSessionId("Session ID: session-real789")).toBe("session-real789");
  });

  it("rejects directories, arbitrary JS files, and flag-like endpoints", () => {
    const dir = makeTmp();
    const randomJs = join(dir, "evil.js");
    writeFileSync(randomJs, "console.log('nope');");
    expect(resolveZcodeInvocation(dir)).toBeNull();
    expect(resolveZcodeInvocation(randomJs)).toBeNull();
    expect(resolveZcodeInvocation("-p")).toBeNull();
    expect(resolveDeepseekBinary(dir)).toBeNull();
    expect(resolveDeepseekBinary("--help")).toBeNull();
  });

  it("streams cumulative stdout, ignores pre-aborted runs, and kills cleanly on abort", async () => {
    const dir = makeTmp();
    const fakeCli = join(dir, "fake-dsh");
    writeFileSync(
      fakeCli,
      `#!/usr/bin/env node
const fs = require("node:fs");
const input = fs.readFileSync(0, "utf8");
if (input.includes("SLEEP")) {
  setTimeout(() => console.log("late"), 5000);
} else {
  process.stdout.write("hello ");
  setTimeout(() => {
    process.stdout.write("world");
    process.stderr.write("session_id: session-abc123\\n");
  }, 40);
}
`,
    );
    chmodSync(fakeCli, 0o755);

    const deltas: string[] = [];
    const okCtrl = new AbortController();
    const res = await runDeepseekTurn({
      endpoint: fakeCli,
      prompt: "say hi",
      signal: okCtrl.signal,
      onDelta: (t) => deltas.push(t),
    });
    expect(res.ok).toBe(true);
    expect(res.reply).toBe("hello world");
    expect(res.sessionId).toBe("session-abc123");
    // Must pass cumulative text, never overwriting prior chunks.
    expect(deltas[deltas.length - 1]).toBe("hello world");

    const preAborted = new AbortController();
    preAborted.abort();
    const skipped = await runZcodeTurn({
      endpoint: fakeCli,
      prompt: "never run",
      signal: preAborted.signal,
    });
    expect(skipped.ok).toBe(false);
    expect(skipped.error).toContain("取消");

    const killCtrl = new AbortController();
    const runPromise = runDeepseekTurn({
      endpoint: fakeCli,
      prompt: "SLEEP",
      signal: killCtrl.signal,
    });
    setTimeout(() => killCtrl.abort(), 60);
    const killed = await runPromise;
    expect(killed.ok).toBe(false);
    expect(killed.error).toContain("取消");
  });
});

it("resolves a packaged provider without overriding the host configuration", () => {
  const app = join(makeTmp(),"ZCode.app");
  const resources = join(app,"Contents","Resources");
  const manifest = join(resources,"config","provider","zcode-builtin.json");
  mkdirSync(join(resources,"glm"),{recursive:true});
  mkdirSync(join(resources,"config","provider"),{recursive:true});
  writeFileSync(join(resources,"glm","zcode.cjs"),"");
  const key = "ZCODE_BUILTIN_PROVIDER_CONFIG_FILE";
  vi.stubEnv(key,undefined);
  expect(resolveZcodeInvocation(app)?.envExtra?.[key]).toBeUndefined();
  writeFileSync(manifest,"{}");
  expect(resolveZcodeInvocation(app)?.envExtra?.[key]).toBe(manifest);
  vi.stubEnv(key,"custom");
  expect(resolveZcodeInvocation(app)?.envExtra?.[key]).toBeUndefined();
});

it("keeps a cold model timeout distinct from an authentication problem", async () => {
  const dir = makeTmp();
  const endpoint = join(dir, "slow-host");
  writeFileSync(endpoint, "#!/bin/sh\necho 1.2.3\n", {mode:0o755});
  const {id} = await saveAgent(dir, {kind:"deepseek_cli", name:"Slow", endpoint});
  const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
  try {
    const result = await testAgent(dir, {id, verifyResponse:true});
    expect(timer).toHaveBeenCalledWith(60_000);
    expect(result.status).toBe("error");
    expect(result.detail).toContain("超过 60 秒");
    expect(result.detail).not.toMatch(/登录|凭据|授权/);
  } finally {
    timer.mockRestore();
  }
});

it("directs desktop users to model settings without assuming an installed terminal UI", async () => {
  const dir = makeTmp();
  const desktop = join(dir, "ZCode.app");
  const resources = join(desktop, "Contents", "Resources", "glm");
  mkdirSync(resources, {recursive:true});
  const script = join(resources, "zcode.cjs");
  const failure = `#!/usr/bin/env node
if (process.argv.includes("--version")) console.log("0.18.4");
else if (process.argv.includes("app-server")) {
  const readline = require("node:readline");
  readline.createInterface({input:process.stdin}).on("line", data=>{
    const msg = JSON.parse(data);
    if (msg.method==="session/create") console.log(JSON.stringify({id:msg.id,result:{
      session:{sessionId:"sess_example",workspace:msg.params.workspace},settings:{model:{available:[]}},
    }}));
  });
} else { console.error("Select a model before sending a message (private-diagnostic)"); process.exitCode = 1; }
`;
  const terminal = join(dir, "standalone");
  writeFileSync(terminal, failure, {mode:0o755});
  writeFileSync(script, failure);
  for (const [kind,endpoint,hint] of [
    ["zcode_desktop",desktop,"模型设置"],["zcode_cli",terminal,"/model"],
  ] as const) {
    const {id}=await saveAgent(dir, {kind, name:kind, endpoint});
    const result=await testAgent(dir,{id,verifyResponse:true});
    expect(result.status).toBe("error");
    expect(result.detail).toContain(hint);
    expect(result.detail).not.toContain("private-diagnostic");
    if (kind==="zcode_desktop") expect(result.detail).not.toContain("/model");
  }
});

it("distinguishes setup failures from missing executables without echoing diagnostics", async () => {
  const endpoint = join(makeTmp(),"fixture");
  const signal = new AbortController().signal;
  for (const [error,run,reason] of [
    ["MISSING_CREDENTIAL",runDeepseekTurn,"凭据"],
    ["Select a model before sending a message",runZcodeTurn,"选择模型"],
  ] as const) {
    writeFileSync(endpoint,"#!/bin/sh\necho '"+error+" private-diagnostic' >&2\nexit 1\n");
    chmodSync(endpoint,0o755);
    const result = await run({endpoint,signal,prompt:"test"});
    expect(result.ok).toBe(false);
    expect(result.error).toContain(reason);
    expect(result.error).not.toContain("private-diagnostic");
  }
});

function harnessApp(dir:string) {
  const endpoint = join(dir, "Harness.app");
  const bin = join(endpoint, "Contents/Resources/runtime/cli/bin");
  mkdirSync(bin, { recursive: true });
  const log = join(dir, "requests");
  writeFileSync(join(bin, "dsh"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.join(" ") === "--profile acp --help") { console.log("Usage: dsh --profile acp"); process.exit(); }
if (args.join(" ") !== "--profile acp") process.exit(2);
const send = obj => console.log(JSON.stringify({jsonrpc:"2.0", ...obj}));
const sid = "5d54fe34-180b-48c9-8a76-949c90ba48c8";
const model = JSON.stringify(["deepseek-official","deepseek-v4-flash"]);
const account = JSON.stringify(["deepseek-account","deepseek-v4-flash"]);
const flavor = process.env.RELAY_TEST_HARNESS;
const options = [{group:"deepseek-account",options:[{value:account}]}];
let prompt, reply;
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const {id,method,params,result}=JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({method, mode:process.env.DSH_PERMISSION_MODE, params,result})+'\\n');
  if (method === "initialize") send({id,result:{protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}}});
  if (method === "session/new") send({id,result:{sessionId:sid,configOptions:[{
    id:"model",currentValue:flavor==="custom" ? "custom" : model,options:flavor==="missing"?[]:options
  }]}});
  if (method === "session/resume") send({id,result:{}});
  if (method === "session/set_config_option") send({id,result:{configOptions:[
    {id:"model",currentValue:flavor==="invalid" ? model : params.value}
  ]}});
  if (method === "session/prompt") {
    if (flavor==="timeout-text") return send({id,error:{code:-32603,message:"timed out"}});
    if (flavor==="idle") return send({method:"session/update",params:{sessionId:sid,update:{
      sessionUpdate:"agent_message_chunk",content:{type:"text",text:"unfinished"}
    }}});
    if (flavor==="disconnect") return process.exit(0);
    if (flavor==="missing") return send({id,error:{code:-32603,message:"Internal error: no API key for provider route private-diagnostic"}});
    prompt=id;
    reply=params.prompt[0].text.match(/Reply only with this number,[^0-9]+([1-9][0-9]{8})/)?.[1] || 'done';
    send({id:"permission",method:"session/request_permission",params:{sessionId:sid,options:[
      {kind:"allow_once",optionId:"allow"},{kind:"reject_once",optionId:"reject"}
    ]}});
  }
  if (id === "permission") {
    const chunk=sessionId=>send({method:"session/update",params:{sessionId,update:{
      sessionUpdate:"agent_message_chunk",content:{type:"text",text:reply}
    }}});
    chunk("foreign");chunk(sid);
    send({id:prompt,result:{stopReason:"end_turn"}});
  }
});
`, {mode:0o755});
  const entries = () => existsSync(log) ? readFileSync(log,"utf8").trim().split("\n").map(line=>JSON.parse(line)) : [];
  return {endpoint,entries};
}

it("uses the bundled ACP profile for testing, direct messages and group turns without granting extra tools", async () => {
  const dir = makeTmp();
  const {endpoint,entries} = harnessApp(dir);
  const entry = {kind:"deepseek_desktop", name:"Harness", endpoint};
  const {id,status,detail} = await saveAgent(dir, entry);
  expect(status).toBe("detected");
  expect(detail).not.toMatch(/CLI|headless|ACP/);
  expect(entries()).toEqual([]);
  expect((await testAgent(dir,{id,verifyResponse:true})).status).toBe("available");
  const group = createGroup(dir,{name:"Team",members:[{
    displayName:"Writer", role:"general", agentId:id, sessionId:"app-ro:5d54fe34-180b-48c9-8a76-949c90ba48c8",
  }]});
  const members=()=>getGroup(dir,{id:group.id}).members as {id:string;agentId:string;sessionId:string}[];
  expect(members()[0].sessionId).toBe("");
  const thread = createDirectThread(dir, {agentId:id});
  sendDirectMessage(dir, {threadId:thread.id,content:"hello"});
  const ask=()=>chatDispatch(dir, "chat.send",{groupId:group.id,mode:"chat",content:"@Writer hello"});
  ask();
  await expect.poll(()=>members()[0].sessionId,{timeout:4000}).toMatch(/^app-ro:/);
  await expect.poll(()=>entries().filter(e=>e.result).length,{timeout:4000}).toBe(3);
  ask();
  await expect.poll(()=>entries().filter(e=>e.result).length,{timeout:4000}).toBe(4);
  const all = entries();
  expect(all.some(e=>e.params?.cwd === join(dir,"direct-sandbox",String(thread.id)))).toBe(true);
  expect(all.filter(e=>e.method==="session/resume")).toHaveLength(1);
  expect(all.every(e=>e.mode==="read-only")).toBe(true);
  const selections=all.filter(e=>e.method==="session/set_config_option");
  expect(selections).toHaveLength(3);
  expect(selections.every(e=>e.params.value==='["deepseek-account","deepseek-v4-flash"]')).toBe(true);
  expect(all.filter(e=>e.result).every(e=>e.result.outcome.optionId==="reject")).toBe(true);
  await expect.poll(()=>openDatabase(dir).prepare("SELECT count(*) AS n FROM group_runs WHERE state='accepted'").get()?.n,{timeout:3000}).toBe(2);
  updateGroup(dir, {id:group.id,name:"Team",members:[{...members()[0],sessionId:"app-ro:foreign"}]});
  expect(members()[0].sessionId).toBe("");
  closeDatabase(dir);
});

it("respects a custom model, rejects unconfirmed account selection, and never retries a failed turn", async () => {
  for (const flavor of ["custom","invalid","missing"]) {
    vi.stubEnv("RELAY_TEST_HARNESS",flavor);
    const dir=makeTmp();
    const {endpoint,entries}=harnessApp(dir);
    const {id}=await saveAgent(dir,{kind:"deepseek_desktop",name:"Harness",endpoint});
    const result=await testAgent(dir,{id,verifyResponse:true});
    expect(result.status).toBe(flavor==="custom"?"available":"error");
    expect(entries().filter(e=>e.method==="session/prompt")).toHaveLength(flavor==="invalid"?0:1);
    expect(entries().filter(e=>e.method==="session/set_config_option")).toHaveLength(flavor==="invalid"?1:0);
    if (flavor==="missing") expect(result.detail).toContain("登录");
    expect(result.detail).not.toMatch(/private-diagnostic|ACP|headless/);
    closeDatabase(dir);
  }
});

it("marks a local prompt timeout only on fresh read-only Harness sessions", async () => {
  const workspacePath = makeTmp(), {endpoint,entries} = harnessApp(workspacePath);
  const opts = {endpoint, desktop:true, workspacePath, signal:new AbortController().signal,
    readOnly:true, prompt:"review", idleTimeoutMs:1000};
  vi.stubEnv("RELAY_TEST_HARNESS","idle");
  expect(await runDeepseekTurn(opts)).toMatchObject({
    ok:false, reply:"", promptTimedOut:true, error:expect.stringContaining("超时"),
  });
  expect(entries().filter(e=>e.method==="session/prompt")).toHaveLength(1);
  for (const overrides of [{readOnly:false},{sessionId:"5d54fe34-180b-48c9-8a76-949c90ba48c8"}]) {
    const failed=await runDeepseekTurn({...opts,...overrides});
    expect(failed.ok).toBe(false);
    expect(failed).not.toHaveProperty("promptTimedOut",true);
  }
  vi.stubEnv("RELAY_TEST_HARNESS","timeout-text");
  const fake=await runDeepseekTurn(opts);
  expect(fake.error).toContain("超时");
  expect(fake).not.toHaveProperty("promptTimedOut",true);
},10000);

it("records one ACP input per actual Harness prompt, including a resumed session", async () => {
  const workspacePath = makeTmp(), {endpoint,entries} = harnessApp(workspacePath);
  const onInput = vi.fn();
  const opts = {endpoint,desktop:true,workspacePath,onInput,signal:new AbortController().signal};
  const first = await runDeepseekTurn({...opts,systemPrompt:"  role ",prompt:"start"});
  expect(first.ok).toBe(true);
  expect((await runDeepseekTurn({...opts,sessionId:first.sessionId,prompt:"next"})).ok).toBe(true);
  const sent = entries().filter(e=>e.method==="session/prompt").map(e=>e.params.prompt[0].text);
  expect(sent).toEqual(["role\n\nstart","next"]);
  expect(onInput.mock.calls).toEqual([
    [{resumed:false,model:'["deepseek-account","deepseek-v4-flash"]',messages:[{role:"user",content:sent[0]}]}],
    [{resumed:true,messages:[{role:"user",content:sent[1]}]}],
  ]);
});

it("retains the writer reservation if Harness disconnects during a prompt", async () => {
  const dir = makeTmp();
  vi.stubEnv("RELAY_TEST_HARNESS", "disconnect");
  const { endpoint } = harnessApp(dir);
  const result = await runDeepseekTurn({
    endpoint, desktop: true, readOnly: false, workspacePath: dir,
    signal: new AbortController().signal, prompt: "Write a short note", timeoutMs: 2000,
  });
  expect(result).toMatchObject({ ok: false, unconfirmed: true });
});

it("refuses a standalone program in place of either desktop application",async()=>{
  const dir=makeTmp();
  expect(inspectDeepseekDesktop("/").status).toBe("unavailable");
  for (const kind of ["zcode_desktop","deepseek_desktop"]) {
    const agent = await saveAgent(dir,{kind, name:"Invalid",endpoint:process.execPath});
    expect(agent.status).toBe("unavailable");
    expect(agent.endpoint).toBe(process.execPath);
  }
  closeDatabase(dir);
});
