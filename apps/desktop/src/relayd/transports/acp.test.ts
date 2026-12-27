import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getAgentManifest } from "../adapters/manifests.js";
import { checkAgentCompatibility } from "../compatibility.js";
import { findUnexpectedChanges } from "../chat.js";
import { parseAcpCommand, probeAcpEndpoint, runAcpSession } from "./acp.js";
import { JsonRpcStreamClient } from "./jsonrpc.js";

const MOCK_ACP_SCRIPT = `#!/usr/bin/env node
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

let lastDecision = "";
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id && msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "mock-acp", version: "1.2.3" },
        agentCapabilities: { loadSession: true },
      },
    });
    return;
  }
  if (msg.id && msg.method === "session/load") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.id && msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp_sess_1" } });
    return;
  }
  if (msg.id && msg.method === "session/prompt") {
    send({
      jsonrpc: "2.0",
      id: 9001,
      method: "session/request_permission",
      params: {
        options: [
          { optionId: "opt_allow", kind: "allow_once" },
          { optionId: "opt_reject", kind: "reject_once" },
        ],
      },
    });
    global.__pendingPromptId = msg.id;
    return;
  }
  if (msg.id === 9001 && msg.result) {
    lastDecision = msg.result.outcome && msg.result.outcome.optionId || "cancelled";
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { update: { sessionUpdate: "future_custom_event" } },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "decision:" + lastDecision },
        },
      },
    });
    send({ jsonrpc: "2.0", id: global.__pendingPromptId, result: { stopReason: "end_turn" } });
  }
});
`;

describe("ACP standard transport & read-only isolation", () => {
  let tmpDir = "";
  let mockBin = "";

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "relay-acp-test-"));
    mockBin = join(tmpDir, "mock-acp.cjs");
    writeFileSync(mockBin, MOCK_ACP_SCRIPT, "utf8");
    chmodSync(mockBin, 0o755);
  });

  afterAll(() => {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  it("handles incoming JSON-RPC requests bidirectionally", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const replies: Array<Record<string, unknown>> = [];
    output.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split("\n")) {
        if (line.trim()) replies.push(JSON.parse(line));
      }
    });
    const client = new JsonRpcStreamClient(input, output, undefined, (method, params) => {
      if (method === "ping") return { pong: params.v };
      throw new Error("nope");
    });
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping", params: { v: 42 } }) + "\n");
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 8, method: "unknown", params: {} }) + "\n");
    await new Promise((r) => setTimeout(r, 30));
    expect(replies).toContainEqual({ jsonrpc: "2.0", id: 7, result: { pong: 42 } });
    expect(replies).toContainEqual({
      jsonrpc: "2.0",
      id: 8,
      error: { code: -32000, message: "nope" },
    });
    client.close();
  });

  it("parses ACP commands safely without a shell", () => {
    expect(parseAcpCommand("opencode acp")).toEqual({ command: "opencode", args: ["acp"] });
    expect(parseAcpCommand(`"/usr/local/bin/my agent" --mode 'acp'`)).toEqual({
      command: "/usr/local/bin/my agent",
      args: ["--mode", "acp"],
    });
    expect(parseAcpCommand("")).toBeNull();
    expect(parseAcpCommand("--flag-first")).toBeNull();
    expect(parseAcpCommand(`unterminated "quote`)).toBeNull();
  });

  it("probes ACP initialize handshake and reports capabilities", async () => {
    const res = await probeAcpEndpoint(`${JSON.stringify(process.execPath)} ${JSON.stringify(mockBin)}`, 5000);
    expect(res.status).toBe("available");
    expect(res.protocolVersion).toBe(1);
    expect(res.agentInfo).toEqual({ name: "mock-acp", version: "1.2.3" });
    expect(res.capabilities?.loadSession).toBe(true);
    expect(res.detail).toContain("mock-acp 1.2.3");
  });

  it("enforces read-only permission denial and records unknown session updates", async () => {
    const onInput = vi.fn();
    const ro = await runAcpSession({
      onInput,
      command: process.execPath,
      args: [mockBin],
      prompt: "review",
      readOnly: true,
      signal: new AbortController().signal,
      timeoutMs: 5000,
    });
    expect(ro.ok).toBe(true);
    expect(ro.sessionId).toBe("acp_sess_1");
    expect(ro.reply).toBe("decision:opt_reject");
    expect(ro.unknownUpdateTypes).toEqual(["future_custom_event"]);

    expect(onInput).toHaveBeenCalledExactlyOnceWith({
      resumed: false, messages: [{ role: "user", content: "review" }],
    });
    const rw = await runAcpSession({
      onInput,
      sessionId: ro.sessionId,
      command: process.execPath,
      args: [mockBin],
      prompt: "edit",
      readOnly: false,
      signal: new AbortController().signal,
      timeoutMs: 5000,
    });
    expect(rw.ok).toBe(true);
    expect(rw.reply).toBe("decision:opt_allow");
    expect(onInput).toHaveBeenLastCalledWith({
      resumed: true, messages: [{ role: "user", content: "edit" }],
    });
  });

  it("declares acp_stdio manifest and detects read-only workspace mutations", () => {
    const manifest = getAgentManifest("acp_stdio");
    expect(manifest.capabilities.acp).toBe(true);
    expect(manifest.capabilities.readOnlySandbox).toBe(true);
    expect(checkAgentCompatibility("acp_stdio", "1").level).toBe("observed");

    const before = new Map([["a.ts", " M"]]);
    const after = new Map([
      ["a.ts", " M"],
      ["b.ts", "??"],
    ]);
    expect(findUnexpectedChanges(before, after)).toEqual(["?? b.ts"]);
    expect(findUnexpectedChanges(before, before)).toEqual([]);
    expect(findUnexpectedChanges(null, after)).toEqual([]);
  });
});
