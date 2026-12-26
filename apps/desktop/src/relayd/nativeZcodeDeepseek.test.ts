import { mkdirSync, chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { saveAgent, testAgent, listAgents } from "./agents.js";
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
  console.log(${valid} ? input.match(/RELAY_[a-f0-9]+/)?.[0] : "unexpected response");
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
    expect(listAgents(dir)[0]?.detail).not.toContain("unexpected response");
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
