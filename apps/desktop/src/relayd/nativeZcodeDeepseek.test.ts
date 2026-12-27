import { existsSync, readFileSync, mkdirSync, chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dispatch } from "./server.js";
import { createGroup } from "./groups.js";
import { createDirectThread, sendDirectMessage } from "./direct.js";
import { chatDispatch } from "./chat.js";
import { saveAgent, testAgent, listAgents, setHarnessAuth } from "./agents.js";
import { closeDatabase, openDatabase } from "./db.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, afterEach, describe, expect, it } from "vitest";
import { getAgentManifest } from "./adapters/manifests.js";
import { checkAgentCompatibility, extractVersionToken } from "./compatibility.js";
import {
  buildDeepseekHeadlessArgs,
  extractDeepseekSessionId,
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

  it("migrates version-only records without erasing previously verified responses", () => {
    const dir = makeTmp();
    const insert = openDatabase(dir).prepare(`INSERT INTO agent_connections
      (id,name,kind,endpoint,model,status,detail,checked_at,created_at)
      VALUES (?,?,?,'','','available',?,'','')`);
    const kinds = ["zcode_cli", "zcode_desktop", "deepseek_cli", "deepseek_desktop"];
    for (const kind of kinds) insert.run(kind, kind, kind, "1.2.3 · 已检测到（未验证登录状态）");
    insert.run("verified", "live", "deepseek_cli", "已收到模型的测试回复");
    closeDatabase(dir);
    try {
      const records = listAgents(dir);
      for (const kind of kinds) {
        expect(records.find(agent => agent.id === kind)).toMatchObject({
          status: "detected", detail: "已检测到，尚未调用模型",
        });
      }
      expect(records.find(agent => agent.id === "verified")?.status).toBe("available");
    } finally {
      closeDatabase(dir);
    }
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
else { console.error("Select a model before sending a message (private-diagnostic)"); process.exitCode = 1; }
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

it("scopes managed auth to one desktop endpoint across verification, group and direct turns", async () => {
  const dir = makeTmp();
  const endpoint = join(dir, "Harness.app");
  const bin = join(endpoint, "Contents/Resources/runtime/cli/bin");
  mkdirSync(bin, { recursive: true });
  const log = join(dir, "overlays");
  writeFileSync(join(bin, "dsh"), `#!/usr/bin/env node
const fs = require('node:fs');
const [mode, flag, file] = process.argv.slice(2);
if (mode === '--version') console.log('0.3.0');
else if (mode === 'headless' && flag === '--patch') {
  const auth = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({file, auth}) + '\\n');
  const input = fs.readFileSync(0, 'utf8');
  console.log(input.match(/Reply only with this number,[^0-9]+([1-9][0-9]{8})/)?.[1] || 'done');
} else {
  console.error('MISSING_CREDENTIAL private-diagnostic');
  process.exitCode = 1;
}
`, {mode:0o755});
  const entry = { kind: "deepseek_desktop", name: "Harness", endpoint };
  const {id} = await saveAgent(dir, {...entry, useHarnessAuth: true});
  const verify = () => testAgent(dir, {id, verifyResponse: true});
  const first = await verify();
  expect(first).toMatchObject({status: "error", useHarnessAuth: false});
  expect(first.detail).toContain("headless");
  expect(first.detail).not.toContain("private-diagnostic");
  const enable = { id, checkedAt: first.checkedAt, enabled: true };
  await expect(dispatch(dir, "agent.setHarnessAuth", enable)).rejects.toThrow("仅限桌面端");
  expect(() => setHarnessAuth(dir, {...enable, checkedAt:"stale"})).toThrow("变更");
  setHarnessAuth(dir, enable);
  expect(await verify()).toMatchObject({status:"available", useHarnessAuth:true});
  closeDatabase(dir);
  expect(listAgents(dir)[0]?.useHarnessAuth).toBe(true);
  const group = createGroup(dir, {name:"Team", members:[{displayName:"Writer",role:"developer",agentId:id}]});
  const thread = createDirectThread(dir, {agentId:id});
  sendDirectMessage(dir, {threadId:thread.id,content:"hello"});
  chatDispatch(dir, "chat.send", {groupId:group.id, mode:"chat", content:"@Writer hello"});
  const entries = () => readFileSync(log,"utf8").trim().split("\n").map(line => JSON.parse(line));
  await expect.poll(() => entries().length === 3 && entries().every(item => !existsSync(item.file)), {timeout:3000}).toBe(true);
  expect(new Set(entries().map(item => item.file)).size).toBe(3);
  for (const item of entries()) {
    expect(item.auth).toEqual(["credentials","authorization","deepseek-account"].map(id => ({id,disabled:false})));
  }
  const current = () => listAgents(dir).find(row => row.id === id)!;
  setHarnessAuth(dir, {id, checkedAt:current().checkedAt, enabled:false});
  expect(await verify()).toMatchObject({status:"error",useHarnessAuth:false});
  expect(entries()).toHaveLength(3);
  setHarnessAuth(dir, {id, checkedAt:current().checkedAt, enabled:true});
  expect((await saveAgent(dir, {...entry,id,endpoint:join(dir,"Other.app")})).useHarnessAuth).toBe(false);
  const cli = await saveAgent(dir, {kind:"deepseek_cli",endpoint:join(bin,"dsh"),name:"cli"});
  expect(() => setHarnessAuth(dir, {...cli,enabled:true})).toThrow("变更");
  closeDatabase(dir);
});
