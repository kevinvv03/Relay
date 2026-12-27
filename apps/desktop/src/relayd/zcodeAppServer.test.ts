import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { inspectZcodeDesktop, runZcodeTurn } from "./nativeZcode.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});

// Match the strict desktop NDJSON transport, including the reverse preference
// request, separate subscribe ACK / initial snapshot, then ordered V4 frames.
function fixture(scenario = "normal") {
  const workspacePath = mkdtempSync(join(tmpdir(), "relay-zcode-"));
  dirs.push(workspacePath);
  const endpoint = join(workspacePath, "ZCode.app");
  const dir = join(endpoint, "Contents", "Resources", "glm");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "zcode.cjs"), `
const assert = require("node:assert/strict");
const scenario = ${JSON.stringify(scenario)};
if (process.argv[2] === "--version") { console.log("0.18.4"); process.exit(0); }
assert.deepEqual(process.argv.slice(2), ["app-server","--stdio","--surface","desktop"]);
const send = message => console.log(JSON.stringify(message));
let workspace, sessionId, topic, subscriptionId = "test", commandId;
const ref = {providerId:"configured",modelId:"example",options:{reasoningLevel:"low"}};
const model = {available:[{ref:{providerId:"other",modelId:"costly"}},{ref}],current:ref};
const frame = (fromSeq,toSeq,payload) => {
  const emit = wire => send({method:"v4/conversation/frame",params:{subscriptionId,topic,...wire}});
  const frame={topic,subscriptionId,fromSeq,toSeq,payload};
  if(!scenario.startsWith("fragment")) return emit({kind:"complete",frame});
  const data=Buffer.from(JSON.stringify(frame));
  const checksum={algorithm:"crc32",value:require("node:zlib").crc32(data).toString(16).padStart(8,"0")};
  if (scenario==="fragmentBad") checksum.value="bad";
  for(const i of [0,1]) emit({kind:"fragment",logicalFrameId:String(toSeq),fragmentIndex:i,
    fragmentCount:2,logicalBytes:data.length,checksum,
    dataBase64:(i ? data.subarray(12) : data.subarray(0,12)).toString("base64")});
};
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const m = JSON.parse(line), {id,method,params} = m;
  assert(!("jsonrpc" in m));
  if (id === 1) {
    workspace=params.workspace;
    assert.equal(workspace.workspacePath, ${JSON.stringify(workspacePath)});
    assert.deepEqual(params.mcpServers,[]);
    assert.deepEqual(params.toolAllowlist,["resume","disconnect"].includes(scenario) ? ["Read","Glob","Grep","Edit","Write"] : []);
    if(scenario === "resume" || scenario === "wrong") {
      assert.equal(method,"session/resume");
      assert.equal(params.sessionId,"sess_fixture");
    } else assert.equal(method,"session/create");
    if(scenario === "hang") return;
    if(scenario === "auth") return send({id,error:{message:"401 unauthorized private-debug"}});
    if(scenario === "missing") delete model.current;
    if(scenario === "unlisted") model.available=[];
    sessionId=scenario === "wrong" ? "sess_missing" : "sess_fixture";
    send({id:"preferences",method:"session/requestRuntimePreferences",params:{sessionId}});
  } else if (id === "preferences") {
    assert.equal(m.result.askUserQuestionAutoResolutionEnabled,false);
    send({id:1,result:{session:{sessionId,workspace},settings:{model}}});
  } else if (id === 2) {
    topic="conversation/"+sessionId;
    assert.equal(params.topic,topic);
    assert.equal(params.clientMode,"desktop-continuous");
    assert.equal(method,"v4/conversation/subscribe");
    send({id,result:{ack:{subscriptionId,mode:"snapshot"}}});
    frame(0,0,{kind:"snapshot",snapshot:{sessionId,seq:0}});
  } else if (id === 3) {
    assert.equal(method,"v4/command");
    assert.equal(params.type,"sendText");
    assert.equal(params.sessionId,sessionId);
    assert.equal(params.payload.text,"role\\n\\n--arg");
    assert.deepEqual(params.payload.modelSelection,ref);
    assert.equal(params.payload.planEnabled,!["resume","disconnect"].includes(scenario));
    commandId = params.commandId;
    send({id,result:{commandId,status:"accepted",result:{delivery:"startNow"}}});
    const row = (kind,values) => ({op:"row.upserted",row:{kind,turnId:"this",visibility:"visible",...values}});
    frame(0,3,{kind:"deltas",deltas:[
      row("turnHeader",{sourceCommandId:commandId,state:"running"}),
      row("assistantText",{rowId:1,turnId:"other",text:"old"}),
      row("assistantText",{rowId:2,visibility:"hidden",text:"hidden"}),
      row("reasoning",{rowId:3,text:"private"}),
      row("assistantText",{rowId:4,text:"A"}),
    ]});
    if(scenario === "blocked") return send({id:"p",method:"interaction/requestPermission",params:{}});
    if(scenario === "ackOnly" || scenario === "disconnect") return process.exit(0);
    frame(scenario==="gap" ? 4 : 3,8,{kind:"deltas",deltas:[
      {op:"row.delta",rowId:4,append:"B"},
      row("turnHeader",{sourceCommandId:commandId,state:"completedSuccess"}),
    ]});
  } else process.exit(2);
});
`);
  return { endpoint, desktop: true, workspacePath, systemPrompt: "role", prompt: "--arg",
    readOnly: true, noTools: true, signal: new AbortController().signal, maxTimeoutMs: 3000 };
}

it("detects the selected app and rejects other paths without falling back to a default", async () => {
  const opts = fixture();
  const info = inspectZcodeDesktop(opts.endpoint);
  expect(info.status).toBe("available");
  expect(info.detail).not.toContain("CLI");
  for (const endpoint of ["zcode", "relative.app", process.execPath, join(opts.endpoint, "Contents/Resources/glm/zcode.cjs")]) {
    expect(inspectZcodeDesktop(endpoint).status).toBe("unavailable");
    expect((await runZcodeTurn({ ...opts, endpoint })).ok).toBe(false);
  }
});

it("uses the current model, waits for the matching terminal frame and streams cumulative visible text", async () => {
  const updates: string[] = [];
  const result = await runZcodeTurn({ ...fixture(), onDelta: text => updates.push(text) });
  expect(result).toMatchObject({ ok: true, sessionId: "sess_fixture", reply: "AB" });
  expect(updates).toEqual(["A", "AB"]);
});

it("validates fragmented snapshots and deltas even without a stream callback", async () => {
  expect(await runZcodeTurn(fixture("fragment"))).toMatchObject({ ok: true, reply: "AB" });
});

it("restores only the supplied session and reasserts writer file tools", async () => {
  const onInput = vi.fn();
  const opts = { ...fixture("resume"), readOnly: false, noTools: false, onInput };
  expect((await runZcodeTurn({ ...opts, sessionId: "other" })).ok).toBe(false);
  expect((await runZcodeTurn({ ...fixture("wrong"), sessionId: "sess_fixture", onInput })).ok).toBe(false);
  expect(onInput).not.toHaveBeenCalled();
  expect(await runZcodeTurn({ ...opts, sessionId: "sess_fixture" })).toMatchObject({ ok: true, reply: "AB" });
  expect(onInput.mock.calls).toEqual([[{resumed:true, model:"example",
    messages:[{role:"user",content:"role\n\n--arg"}]}]]);
});

it("keeps the writer reserved after an interrupted desktop command", async () => {
  const res = await runZcodeTurn({ ...fixture("disconnect"), readOnly: false, noTools: false });
  expect(res).toMatchObject({ ok: false, unconfirmed: true });
});

it.each([
  ["missing", "ZCode 尚未选择模型"], ["unlisted", "ZCode 尚未选择模型"], ["auth", "授权"],
  ["fragmentBad", "协议"], ["blocked", "人工确认"], ["gap", "协议"], ["ackOnly", "协议"],
])("fails safely on %s without echoing raw diagnostics", async (scenario, hint) => {
  const result = await runZcodeTurn(fixture(scenario));
  expect(result.ok).toBe(false);
  expect(result.error).toContain(hint);
  expect(result.error).not.toMatch(/private-debug|CLI/);
});

it("cancels stalled engines and distinguishes an idle timeout", async () => {
  const opts = fixture("hang");
  const ctrl = new AbortController();
  const pending = runZcodeTurn({ ...opts, signal: ctrl.signal });
  ctrl.abort();
  expect((await pending).error).toContain("取消");
  expect((await runZcodeTurn({ ...opts, idleTimeoutMs: 100 })).error).toContain("无响应");
});
