import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { captureWorkspaceDiff } from "./chat.js";
import { toWebSocketUrl } from "./relayTunnelClient.js";
import {
  sanitizeRemoteResponse,
  remoteParams,
  stripInternalParams,
  validateRemoteChatSendMode,
} from "./remoteRpcPolicy.js";

describe("remoteRpcPolicy", () => {
  it("strips underscore-prefixed internal parameters", () => {
    expect(
      stripInternalParams({ groupId: "g1", _secret: "sk-1", _secrets: { a: "b" } }),
    ).toEqual({ groupId: "g1" });
  });

  it("validates chat.send mode consistently including team", () => {
    expect(validateRemoteChatSendMode({}, false)).toEqual({ ok: true, mode: "chat" });
    expect(validateRemoteChatSendMode({ mode: "review_once" }, false)).toEqual({
      ok: true,
      mode: "review_once",
    });
    expect(validateRemoteChatSendMode({ mode: "team" }, false)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(validateRemoteChatSendMode({ mode: "team" }, true)).toEqual({
      ok: true,
      mode: "team",
    });
    expect(validateRemoteChatSendMode({ mode: "repair_review" }, true)).toEqual({
      ok: true,
      mode: "repair_review",
    });
    expect(validateRemoteChatSendMode({ mode: "arbitrary" }, true)).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(validateRemoteChatSendMode({ mode: 123 }, true)).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it("sanitizes group paths and clamps chat.state limit", () => {
    const groupRes = sanitizeRemoteResponse(
      "group.get",
      {},
      {
        group: {
          id: "g1",
          name: "Demo",
          workspacePath: "/Users/alice/private/project",
          members: [
            {
              id: "m1",
              displayName: "Dev",
              role: "developer",
              sessionId: "secret-session",
              promptText: "secret-prompt",
            },
          ],
        },
      },
      { transport: "e2ee-wss", encrypted: true, allowRemoteWrite: false },
    );
    expect((groupRes.group as Record<string, unknown>).workspacePath).toBe("project");
    expect(
      ((groupRes.group as Record<string, unknown>).members as Array<Record<string, unknown>>)[0],
    ).not.toHaveProperty("sessionId");

    const messages = Array.from({ length: 10 }, (_, i) => ({
      id: `m${i}`,
      content: `msg-${i}`,
      senderKind: "member",
    }));
    const chatRes = sanitizeRemoteResponse(
      "chat.state",
      { limit: 3 },
      { messages, activeRun: null },
      { transport: "e2ee-wss", encrypted: true, allowRemoteWrite: false },
    );
    expect((chatRes.messages as Array<{ id: string }>).map((m) => m.id)).toEqual([
      "m7",
      "m8",
      "m9",
    ]);
  });

  it("rejects non-loopback insecure relay URLs", () => {
    expect(() => toWebSocketUrl("http://evil.example.com", "room123456789012")).toThrow();
    expect(() => toWebSocketUrl("ws://evil.example.com", "room123456789012")).toThrow();
    expect(toWebSocketUrl("http://127.0.0.1:8787", "room123456789012")).toBe(
      "ws://127.0.0.1:8787/ws/room123456789012?role=host",
    );
    expect(toWebSocketUrl("https://relay.example.com/", "room123456789012")).toBe(
      "wss://relay.example.com/ws/room123456789012?role=host",
    );
  });
});

describe("captureWorkspaceDiff safety", () => {
  it("skips symlink escapes and binary untracked files", () => {
    const base = mkdtempSync(join(tmpdir(), "relay-diff-test-"));
    const repo = join(base, "repo");
    const outside = join(base, "outside-secret.txt");
    try {
      execFileSync("git", ["init", repo], { stdio: "ignore" });
      writeFileSync(outside, "TOP_SECRET_VALUE");
      writeFileSync(join(repo, "hello world.txt"), "safe text content");
      writeFileSync(join(repo, "blob.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
      symlinkSync(outside, join(repo, "leak.txt"));

      const out = captureWorkspaceDiff(repo);
      expect(out).toContain("safe text content");
      expect(out).not.toContain("TOP_SECRET_VALUE");
      expect(out).toContain("outside workspace");
      expect(out).toContain("binary skipped");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

it("uses the host write policy and removes private delivery data", () => {
  expect(remoteParams({_remoteWrite:true,_secrets:{},content:"ok"},"chat.send",false))
    .toEqual({_remoteWrite:false,content:"ok"});
  const meta = {transport:"http" as const,encrypted:false,allowRemoteWrite:false};
  const run = {id:"r",state:"awaiting_accept",version:"v",latestVerdict:"approved",
    workspace:"private",latestDiff:"secret",test:{status:"passed",detail:"private"}};
  const result = sanitizeRemoteResponse("chat.state",{},{
    activeRun:run,messages:[{id:"1",content:"file /Users/test/private/path"}],
  },meta);
  expect(result.activeRun).toMatchObject({version:"v",latestVerdict:"approved",testStatus:"passed"});
  expect(JSON.stringify(result)).not.toMatch(/private|secret/);
  expect(sanitizeRemoteResponse("chat.send",{},{run},meta)).toEqual({run:{id:"r",state:"awaiting_accept"}});
  expect(sanitizeRemoteResponse("chat.preview",{},{digest:"v",diff:"private"},meta)).toEqual({digest:"v",size:7});
});

it("projects only known report outcomes without changing mobile permissions", () => {
  const meta = {transport:"http" as const, encrypted:false, allowRemoteWrite:false};
  const project = (reportOutcome:unknown, mode = "repair_review") => sanitizeRemoteResponse("chat.state",{},{
    activeRun:{mode, state:"awaiting_accept", version:"v", reportOutcome,
      report:{evidence:"private", original:"secret"}, steps:[{inputSummary:"private",outputSummary:"secret"}]},
  },meta);
  for (const outcome of ["investigation","no_change_needed","repair_incomplete","needs_info"]) {
    const result = project(outcome);
    expect(result).toMatchObject({activeRun:{reportOutcome:outcome, version:"v"}, allowRemoteWrite:false});
    expect(JSON.stringify(result)).not.toMatch(/private|secret/);
  }
  for (const value of ["private", {outcome:"investigation",evidence:"secret"}, false]) {
    expect(JSON.stringify(project(value))).not.toContain("reportOutcome");
  }
  expect(JSON.stringify(project("investigation","review_once"))).not.toContain("reportOutcome");
});

it("shares selectable labels and acknowledgement without disclosing code or paths",()=>{
  const meta = {transport:"http" as const,encrypted:false,allowRemoteWrite:false};
  const source = "diff --git a/hidden/note b/hidden/note\n+private implementation";
  const view = sanitizeRemoteResponse("chat.preview",{choices:true},{digest:"v",diff:source,sections:[source]},meta);
  expect(view.choices).toMatchObject([{index:0,label:"note",disabled:false}]);
  expect(JSON.stringify(view)).not.toMatch(/hidden|implementation/);
  const state = sanitizeRemoteResponse("chat.state",{},{receipt:true,activeRun:{desktopResume:true}},meta);
  expect(state).toMatchObject({receipt:true,activeRun:{desktopResume:true}});
});
