import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAgentManifest } from "./adapters/manifests.js";
import { saveAgent, testAgent } from "./agents.js";
import { chatDispatch } from "./chat.js";
import { conversationDispatch } from "./conversations.js";
import { closeDatabase, openDatabase, type Data } from "./db.js";
import { createDirectThread, getDirectState, sendDirectMessage } from "./direct.js";
import { createGroup, getGroup, updateGroup } from "./groups.js";
import { desktopCommand, inspectClaude, runClaudeTurn } from "./nativeClaude.js";
import { dispatch } from "./server.js";

let dir: string, endpoint: string, log: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "claude-test-"));
  vi.stubEnv("HOME", dir);
  const app = join(dir, "Applications/Claude.app/Contents/MacOS");
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "Claude"), "");
  endpoint = join(dir, "test cli.cjs");
  log = join(dir, "calls");
  writeFileSync(endpoint, '#!/usr/bin/env node\n' + [
    'const fs = require("node:fs"), args = process.argv.slice(2);',
    'if (args[0] === "--version") { console.log("3.0.0 (Claude Code)"); process.exit(); }',
    'if (args[0] === "--help") { console.log("--safe-mode --tools --no-session-persistence --session-id --resume --strict-mcp-config --disable-slash-commands --desktop"); process.exit(); }',
    'const input = args.includes("--print") ? fs.readFileSync(0,"utf8") : "";',
    'fs.appendFileSync(__dirname+"/calls",JSON.stringify({input,args,cwd:process.cwd()})+"\\n");',
    'if (args[0] === "--desktop") process.exit();',
    'const sid = args[args.indexOf(args.includes("--resume")?"--resume":"--session-id")+1];',
    'const result = { type:"result",subtype:"success",is_error:false,result:input.split(" ").at(-1),session_id:sid };',
    'if (input === "auth") Object.assign(result,{is_error:true,result:"invalid API key: private-value"});',
    'if (input === "silent") setInterval(()=>{},5000);',
    'if (input === "exit") process.exitCode=3;',
    'if (input === "mismatch") result.session_id = "other";',
    'if (input === "denied") result.permission_denials = [{}];',
    'console.log(JSON.stringify(result));',
  ].join("\n"), { mode: 0o700 });
});

afterEach(() => {
  closeDatabase(dir);
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const calls = () => readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
const run = (prompt: string, options: Partial<Parameters<typeof runClaudeTurn>[0]> = {}) =>
  runClaudeTurn({ kind: "claude_cli", endpoint, workspacePath: dir, prompt,
    signal: new AbortController().signal, ...options });

describe("Claude Code and desktop handoff", () => {
  it("distinguishes discovery from an explicit temporary model probe", async () => {
    expect(inspectClaude("claude_cli", join(dir, "missing/claude")).status).toBe("unavailable");
    for (const kind of ["claude_cli", "claude_desktop"] as const) {
      expect(getAgentManifest(kind).capabilities).toMatchObject({ ephemeralReview: true, streaming: false });
      const agent = await saveAgent(dir, { name: "Claude", kind, endpoint });
      expect(agent.status).toBe("detected");
      expect((await testAgent(dir, { id: agent.id })).status).toBe("detected");
      expect((await testAgent(dir, { id: agent.id, verifyResponse: true })).status).toBe("available");
    }
    expect(calls()).toHaveLength(2);
    for (const { args } of calls()) {
      expect(args).toContain("--no-session-persistence");
      expect(args[args.indexOf("--tools") + 1]).toBe("");
    }
  });

  it("opens only the app when the installed CLI requires a manual /resume", () => {
    const command = desktopCommand(endpoint, "Claude.app", randomUUID(), "--resume --print");
    expect(command).toEqual({ bin: "/usr/bin/open", args: ["Claude.app"], manual: true });
  });

  it("uses stdin, a fresh explicit ID and a non-persistent tool-free review", async () => {
    const result = await run("--private text", { write: true, systemPrompt: "private role" });
    expect(result.ok).toBe(true);
    expect(result.sessionId).toBeTruthy();
    await run("review", { ephemeral: true, sessionId: result.sessionId });
    const [write, read] = calls();
    expect(write.args.join(" ")).not.toMatch(/private|Bash|skip-permissions/);
    expect(write.input).toContain("private role\n\n--private text");
    expect(write.args).toContain("Read,Glob,Grep,Edit,Write");
    expect(read.args).toEqual(expect.arrayContaining(["--no-session-persistence", "--safe-mode",
      "--strict-mcp-config", "--disable-slash-commands", "mcp__*", "dontAsk"]));
    expect(read.args).not.toContain("--resume");
    expect(read.args[read.args.indexOf("--tools") + 1]).toBe("");
  });

  it("records the actual stdin text once and distinguishes resumed and temporary sessions", async () => {
    const onInput = vi.fn();
    const opts = {model:"test",onInput,sessionId:randomUUID()};
    await run("invalid",{...opts,sessionId:"--continue"});
    expect((await run("current", {...opts,kind:"claude_desktop",systemPrompt:" role "})).ok).toBe(true);
    expect((await run("new task",{...opts,ephemeral:true})).ok).toBe(true);
    const [resumed,fresh] = calls();
    expect(resumed.input).toBe(" role \n\ncurrent");
    expect(onInput.mock.calls).toEqual([
      [{model:"test",resumed:true,messages:[{role:"user",content:resumed.input}]}],
      [{model:"test",resumed:false,messages:[{role:"user",content:fresh.input}]}],
    ]);
  });

  it("fails on invalid IDs, failed results, denied tools and process errors without exposing diagnostics", async () => {
    expect((await run("invalid", { sessionId: "--continue" })).ok).toBe(false);
    expect((await run("invalid", { model: "--continue" })).ok).toBe(false);
    const login = await run("auth");
    expect(login.error).toContain("登录");
    expect(JSON.stringify(login)).not.toContain("private-value");
    for (const input of ["exit", "mismatch", "denied"]) expect((await run(input)).ok).toBe(false);
    expect(calls()).toHaveLength(4);
  });

  it("stops a hung process when cancelled or timed out", async () => {
    const controller = new AbortController();
    const pending = run("silent", { signal: controller.signal });
    controller.abort();
    expect((await pending).error).toContain("取消");
    const write = await run("silent", { maxTimeoutMs: 100, write: true });
    expect(write.error).toContain("超时");
    expect(write.unconfirmed).toBe(true);
  });

  it("resumes only its own private thread, then detaches after a local handoff", async () => {
    const agent = await saveAgent(dir, { name: "Claude", kind: "claude_desktop", endpoint });
    const { id } = createDirectThread(dir, { agentId: agent.id });
    const params = { kind: "direct", id, session: randomUUID() };
    const method = "conversation.openClaude";
    await expect(dispatch(dir, method, params)).rejects.toThrow(/仅限桌面端/);
    for (const content of ["first", "second"]) {
      sendDirectMessage(dir, { threadId: id, content });
      await expect(conversationDispatch(dir, method, params)).rejects.toThrow(/等待/);
      await expect.poll(() => getDirectState(dir, String(id)).streaming).toBe(false);
    }
    expect(getDirectState(dir, String(id)).canOpenClaude).toBe(true);
    await conversationDispatch(dir, method, params);
    expect(getDirectState(dir, String(id)).canOpenClaude).toBe(false);
    const [first, second, desktop] = calls();
    const sid = first.args.at(-1);
    expect(second.args.slice(-2)).toEqual(["--resume", sid]);
    expect(second.input).toBe("second");
    expect(desktop.args).toEqual(["--desktop", "--resume", sid]);
    expect(desktop.cwd).toBe(first.cwd);
    await expect(conversationDispatch(dir, method, params)).rejects.toThrow(/普通对话/);
    expect(openDatabase(dir).prepare("SELECT * FROM direct_bindings").all()).toHaveLength(0);
  });

  it("isolates group members, ignores injected sessions and keeps read-only calls off the project", async () => {
    const agent = await saveAgent(dir, { name: "Claude", kind: "claude_desktop", endpoint });
    const members = ["A", "B"].map(displayName => ({
      displayName, role: "general", agentId: agent.id, sessionId: randomUUID(),
    }));
    const group = createGroup(dir, { name: "Team", members, workspacePath: dir });
    expect((group.members as Data[])[0]!.sessionId).toBe("");
    const req = { groupId: group.id, mode: "chat", content: "@A test" };
    chatDispatch(dir, "chat.send", req);
    await expect.poll(() => (chatDispatch(dir, "chat.state", req).activeRun as Data).state).toBe("accepted");
    const [a, b] = getGroup(dir, group).members as Data[];
    expect(a!.sessionId).toBeTruthy();
    expect(b!.sessionId).toBe("");
    expect(calls()[0].cwd).toContain("claude-sandbox");
    const edited = updateGroup(dir, { ...group, members: [a, { ...b, sessionId: a!.sessionId }] });
    expect((edited.members as Data[])[1]!.sessionId).toBe("");
    await conversationDispatch(dir, "conversation.openClaude", { kind: "group", id: group.id, member: a!.id });
    expect(calls().at(-1).cwd).toBe(calls()[0].cwd);
    expect((getGroup(dir, group).members as Data[])[0]!.sessionId).toBe("");
  });
});
