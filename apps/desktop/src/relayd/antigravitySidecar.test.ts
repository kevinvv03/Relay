import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chmodSync,
  realpathSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
  statSync,
  symlinkSync,
  rmSync,
  existsSync,
} from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  hostFailure,
  prepareSidecar,
  sidecarPath,
  connectSidecar,
  serveSidecar,
} from "./antigravitySidecar.js";
import {
  observeAntigravityTurn,
  inspectAntigravityDesktop,
  checkAntigravityScope,
  runAntigravityDesktopTurn,
  transcriptPath,
  bindConversation,
} from "./nativeAntigravity.js";
import { dispatch } from "./server.js";
import { closeAllDatabases } from "./db.js";

const sid = "01234567-1234-4321-abcd-123456789abc";
const dirs: string[] = [];
const clean: Array<() => void> = [];
function fixture() {
  const home = realpathSync(mkdtempSync(join("/tmp", "rag-")));
  dirs.push(home);
  vi.stubEnv("HOME", home);
  vi.stubEnv("ANTIGRAVITY_LS_ADDRESS", "");
  const project = join(home, "项目 测试");
  mkdirSync(project);
  const bin = join(home, ".gemini/antigravity/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "agentapi"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  return { home, project };
}
afterEach(() => {
  for (const close of clean.splice(0)) close();
  closeAllDatabases();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("Antigravity managed Sidecar", () => {
  it("returns only known host errors and never command arguments",()=>{
    for (const [stderr,message] of [["EADDRNOTAVAIL","端口"],["AI credits balance is too low","点数不足"],["unknown","宿主状态"]]) {
      const error=hostFailure("new-conversation",{stderr:stderr+" A_PRIVATE_PROMPT"});
      expect(error.message).toContain(message);
      expect(error.message).not.toContain("A_PRIVATE_PROMPT");
      expect(error.cause).toBeUndefined();
    }
  });
  it("does not infer logout from the independent desktop environment", async () => {
    const { home } = fixture();
    expect(await inspectAntigravityDesktop(home)).toMatchObject({
      status: "unverified",
      diagnostics: { handshakeOk: false },
    });
    await expect(
      dispatch(home, "agent.prepareAntigravity", {}),
    ).rejects.toThrow(/桌面/);
  });
  it("keeps detection usable if the host sidecars path is invalid", async () => {
    const { home } = fixture();
    mkdirSync(join(home, ".gemini/config"));
    writeFileSync(join(home, ".gemini/config/sidecars"), "not a directory");
    expect((await inspectAntigravityDesktop(home)).status).toBe("unverified");
  });
  it("prepares only the canonical workspace, leaving global activation to the host", () => {
    const { home, project } = fixture();
    const alias = join(home, "alias");
    symlinkSync(project, alias);
    expect(prepareSidecar(home, alias)).toEqual(prepareSidecar(home, project));
    const dir = sidecarPath(home, project);
    const spec = JSON.parse(readFileSync(join(dir, "sidecar.json"), "utf8"));
    expect(spec.agent_permissions.workspace_uris).toEqual([
      pathToFileURL(project).href,
    ]);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(existsSync(join(home, ".gemini/config/config.json"))).toBe(false);
    expect(sidecarPath(home, "")).not.toBe(dir);
    expect(sidecarPath(join(home, "other"), project)).not.toBe(dir);
    writeFileSync(join(dir, "sidecar.json"), "{}");
    expect(() => prepareSidecar(home, project)).toThrow();
  });
});

function metadata(
  workspaceUris: string[] | undefined,
  rootConversationId = sid,
) {
  return JSON.stringify({
    response: {
      conversationMetadata: { metadata: { workspaceUris, rootConversationId } },
    },
  });
}
function transcript(input: string, reply: string, status = "DONE") {
  return [
    {
      type: "USER_INPUT",
      status: "DONE",
      content: "<USER_REQUEST>\n" + input + "\n</USER_REQUEST>",
    },
    { type: "PLANNER_RESPONSE", status, content: reply },
  ]
    .map((s) => JSON.stringify(s) + "\n")
    .join("");
}
function writeSteps(text: string) {
  const path = transcriptPath(sid);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text, { flag: "a" });
}
async function startWorker(
  dataDir: string,
  project: string,
  api: (argv: string[]) => string,
) {
  prepareSidecar(dataDir, project);
  const dir = sidecarPath(dataDir, project);
  // Only the simulated host may activate a worker. The root is the fixture's
  // private HOME, independent of the Relay profile that prepared the manifest.
  const config = join(dirs.at(-1)!, ".gemini/config/config.json");
  const settings = existsSync(config)
    ? JSON.parse(readFileSync(config, "utf8"))
    : { sidecars: {}, unrelated: "keep" };
  settings.sidecars[basename(dir)] = { enabled: true };
  writeFileSync(config, JSON.stringify(settings, null, 2), { mode: 0o600 });
  const close = await serveSidecar(
    dir,
    project ? pathToFileURL(project).href : "",
    api,
  );
  clean.push(close);
  return dir;
}
function options(home: string, project: string) {
  return {
    dataDir: home,
    runId: "test",
    conversationId: sid,
    workspacePath: project,
    title: "test",
    prompt: "actual instruction",
    signal: new AbortController().signal,
    idleTimeoutMs: 800,
    maxTimeoutMs: 2000,
  };
}

describe("Scoped native conversation", () => {
  it("reuses the exact authorized scope without turning a polling check into a grant", async () => {
    const { home, project } = fixture();
    const api = vi.fn(() => "unexpected");
    expect((await checkAntigravityScope(home, "", true)).ready).toBe(false);
    expect(existsSync(sidecarPath(home, ""))).toBe(false);
    const setup = await checkAntigravityScope(home, project, false);
    expect(setup.ready).toBe(false);
    expect(setup.detail).toContain("自动检查");
    await startWorker(home, project, api);
    expect((await checkAntigravityScope(home, project, true)).ready).toBe(true);
    expect((await checkAntigravityScope(home, "", true)).ready).toBe(false);
    expect((await inspectAntigravityDesktop(home)).diagnostics).toMatchObject({ directConnected: false });
    await startWorker(home, "", api);
    expect((await checkAntigravityScope(home, "", false)).ready).toBe(true);
    expect((await inspectAntigravityDesktop(home)).diagnostics).toMatchObject({ directConnected: true });
    expect(api).not.toHaveBeenCalled();
  });

  it("reuses a managed launch without writing a second manifest", async () => {
    const { home, project } = fixture();
    vi.stubEnv("ANTIGRAVITY_LS_ADDRESS", "managed");
    expect((await checkAntigravityScope(home, project, false)).ready).toBe(true);
    expect((await inspectAntigravityDesktop(home)).diagnostics).toMatchObject({ lsAddressPresent: true, handshakeOk: false });
    expect(existsSync(sidecarPath(home, project))).toBe(false);
  });

  it("handshakes only with a live worker for this Relay profile", async () => {
    const { home, project } = fixture();
    const api = vi.fn(() => {
      throw new Error("probe must not start a model");
    });
    const dir = await startWorker(home, project, api);
    expect((await inspectAntigravityDesktop(home)).status).toBe("available");
    expect((await inspectAntigravityDesktop(home + "-other")).status).toBe(
      "unverified",
    );
    await expect(connectSidecar(dir, "")({ op: "probe" })).rejects.toThrow();
    await expect(
      connectSidecar(dir, pathToFileURL(project).href)({ op: "exec" } as never),
    ).rejects.toThrow(/不支持/);
    expect(api).not.toHaveBeenCalled();
    clean.pop()?.();
    expect((await inspectAntigravityDesktop(home)).status).toBe("unverified");
  });
  it.each(["missing", "empty", "different", "multiple", "wrong id"])(
    "denies %s metadata before sending",
    async (invalid) => {
      const { home, project } = fixture(),
        uri = pathToFileURL(project).href;
      const api = vi.fn(() =>
        metadata(
          invalid === "missing"
            ? undefined
            : invalid === "empty"
              ? []
              : invalid === "different"
                ? [uri + "-other"]
                : invalid === "multiple"
                  ? [uri, uri + "-other"]
                  : [uri],
          invalid === "wrong id" ? sid.replace("0", "9") : sid,
        ),
      );
      await startWorker(home, project, api);
      const result = await runAntigravityDesktopTurn(options(home, project));
      expect(result).toMatchObject({ ok: false, unconfirmed: false });
      expect(api.mock.calls).toEqual([[["get-conversation-metadata", sid]]]);
    },
  );
  it("rejects a shared socket before transmitting any requests", async () => {
    const { home, project } = fixture();
    const api = vi.fn(() => "");
    const dir = await startWorker(home, project, api);
    chmodSync(join(dir, "relay.sock"), 0o666);
    await expect(
      connectSidecar(
        dir,
        pathToFileURL(project).href,
      )({ op: "metadata", id: sid }),
    ).rejects.toThrow(/权限/);
    expect(api).not.toHaveBeenCalled();
  });
  it("checks new session scope before disclosing the task or persisting the binding", async () => {
    const { home, project } = fixture();
    const api = vi.fn((args: string[]) =>
      args[0] === "new-conversation" ? sid : metadata([]),
    );
    await startWorker(home, project, api);
    const created = vi.fn(), onInput = vi.fn(),
      opts = options(home, project);
    expect(
      await runAntigravityDesktopTurn({
        ...opts,
        conversationId: "",
        onInput,
        onConversationCreated: created,
      }),
    ).toMatchObject({ ok: false, conversationId: "" });
    expect(JSON.stringify(api.mock.calls)).not.toContain(opts.prompt);
    expect(created).not.toHaveBeenCalled();
    expect(onInput).not.toHaveBeenCalled();
  });
  it.each(["reply", "mismatch", "cancel"] as const)(
    "keeps a received check in the same conversation past halfway (%s)",
    async (outcome) => {
      const { home, project } = fixture();
      const controller = new AbortController();
      const onInput = vi.fn();
      const api = vi.fn((args: string[]) => {
        if (args[0] === "new-conversation") {
          const input = args.at(-1)!;
          const marker = input.match(/[0-9a-f]{24}/)![0];
          const [request, response] = transcript(input, outcome === "reply" ? marker : "wrong").split("\n");
          writeSteps(request + "\n");
          const timer = setTimeout(() => {
            if (outcome === "cancel") controller.abort();
            else writeSteps(response + "\n");
          }, 1300);
          clean.push(() => clearTimeout(timer));
          return sid;
        }
        if (args[0] === "send-message") {
          writeSteps(transcript(args.at(-1)!, "done"));
          return "";
        }
        return metadata([pathToFileURL(project).href]);
      });
      await startWorker(home, project, api);
      const opts = options(home, project);
      const result = await runAntigravityDesktopTurn({
        ...opts, conversationId: "", signal: controller.signal, onInput,
        idleTimeoutMs: 2400, maxTimeoutMs: 3000,
      });
      const calls = api.mock.calls.map(([args]) => args);
      expect(calls.filter(a => a[0] === "new-conversation")).toHaveLength(1);
      const sends = calls.filter(a => a[0] === "send-message");
      if (outcome === "reply") {
        expect(result).toMatchObject({ ok: true, conversationId: sid, reply: "done" });
        expect(sends).toEqual([["send-message", "--as-user", sid, opts.prompt]]);
        expect(onInput).toHaveBeenCalledOnce();
      } else {
        expect(result).toMatchObject({
          ok: false, unconfirmed: false, notSent: false,
          error: outcome === "cancel" ? "任务已被用户终止" : "Antigravity 会话初始化未确认",
        });
        expect(sends).toHaveLength(0);
        expect(onInput).not.toHaveBeenCalled();
      }
    },
  );
  it("does not create another conversation after the host received a check without returning an answer",async()=>{
    const {home,project}=fixture();
    const api=vi.fn((args:string[])=>{
      if (args[0]==="new-conversation") {
        writeSteps(transcript(args.at(-1)!,"").split("\n")[0]+"\n");
        return sid;
      }
      return metadata([pathToFileURL(project).href]);
    });
    await startWorker(home,project,api);
    const opts=options(home,project);
    const onInput=vi.fn();
    const onDispatched=vi.fn();
    const result=await runAntigravityDesktopTurn({...opts,conversationId:"",onInput,onDispatched});
    expect(onDispatched).not.toHaveBeenCalled();
    expect(result).toMatchObject({ok:false,unconfirmed:false,notSent:true,error:expect.stringMatching(/尚未发送.*额度/)});
    expect(onInput).not.toHaveBeenCalled();
    expect(api.mock.calls.map(([a])=>a[0])).toEqual(["new-conversation","get-conversation-metadata"]);
  });
  it("honors the chosen model on both the check and original task, rejecting unrecognized aliases",async()=>{
    const {home,project}=fixture();
    const api=vi.fn((args:string[])=>{
      if (args[0]==="new-conversation") {
        const marker=args.at(-1)!.match(/[0-9a-f]{24}/)![0];
        writeSteps(transcript(args.at(-1)!,marker));
        return sid;
      }
      if (args[0]==="send-message") {
        writeSteps(transcript(args.at(-1)!,"done"));
        return "";
      }
      return metadata([pathToFileURL(project).href]);
    });
    await startWorker(home,project,api);
    const opts={...options(home,project),conversationId:""};
    expect(await runAntigravityDesktopTurn({...opts,model:"unknown"})).toMatchObject({ok:false});
    expect(api).not.toHaveBeenCalled();
    expect(await runAntigravityDesktopTurn({...opts,model:"flash"})).toMatchObject({ok:true,reply:"done"});
    expect(api.mock.calls[0][0][1]).toBe("--model=flash");
    expect(api.mock.calls.find(([a])=>a[0]==="send-message")?.[0])
      .toEqual(["send-message","--as-user","--model=flash",sid,opts.prompt]);
  });
  it("retries only an unanswered bootstrap and submits once to the revalidated session",async()=>{
    const {home,project}=fixture();
    const cold="11234567-1234-4321-abcd-123456789abc";
    const probes:string[]=[];
    const sent:string[][]=[];
    const onInput=vi.fn();
    const api=(args:string[])=>{
      if (args[0]==="new-conversation") {
        const marker=args.at(-1)!.match(/[0-9a-f]{24}/)![0];
        probes.push(marker);
        if (probes.length===1) return cold;
        writeSteps(transcript(args.at(-1)!,marker));
        return sid;
      }
      if (args[0]==="send-message") {
        sent.push(args);
        writeSteps(transcript(args.at(-1)!,"done"));
        return "";
      }
      return metadata([pathToFileURL(project).href],args[1]);
    };
    await startWorker(home,project,api);
    const opts=options(home,project);
    const r=await runAntigravityDesktopTurn({...opts,conversationId:"",onInput,idleTimeoutMs:1700});
    expect(r).toMatchObject({ok:true,conversationId:sid,reply:"done"});
    expect(new Set(probes).size).toBe(2);
    expect(sent).toEqual([["send-message","--as-user",sid,opts.prompt]]);
    expect(onInput).toHaveBeenCalledOnce();
  });
  it("sends once, ignores the bootstrap and old transcript, and returns a completed reply", async () => {
    const { home, project } = fixture();
    const api = vi.fn((args: string[]) => {
      if (args[0] === "new-conversation") {
        const marker = args.at(-1)!.match(/[0-9a-f]{24}/)![0];
        writeSteps(transcript(args.at(-1)!, marker));
        return sid;
      }
      if (args[0] === "send-message") {
        writeSteps(transcript(args.at(-1)!, "current"));
        return "";
      }
      return metadata([pathToFileURL(project).href]);
    });
    await startWorker(home, project, api);
    const opts = options(home, project),
      created = vi.fn(), onInput = vi.fn();
    expect(
      await runAntigravityDesktopTurn({
        ...opts,
        conversationId: "",
        onInput,
        onConversationCreated: created,
      }),
    ).toMatchObject({ ok: true, reply: "current" });
    expect(created).toHaveBeenCalledWith(sid);
    expect(
      api.mock.calls.filter(([args]) => args[0] === "send-message"),
    ).toEqual([[["send-message", "--as-user", sid, opts.prompt]]]);
    expect((await bindConversation(home, sid, project)).conversationId).toBe(
      sid,
    );
    expect(await runAntigravityDesktopTurn({...opts,onInput,prompt:"another task"}))
      .toMatchObject({ok:true,reply:"current"});
    expect(onInput.mock.calls).toEqual([
      [{resumed:false,messages:[{role:"user",content:opts.prompt}]}],
      [{resumed:true,messages:[{role:"user",content:"another task"}]}],
    ]);
  });
  it("rejects changes to the role binding while waiting for the host", async () => {
    const { home, project } = fixture();
    const api = vi.fn(() => metadata([pathToFileURL(project).href]));
    await startWorker(home, project, api);
    const onInput = vi.fn();
    const result = await runAntigravityDesktopTurn({
      ...options(home, project),
      onInput,
      beforeSend() {
        throw Error("changed");
      },
    });
    expect(result).not.toMatchObject({notSent:true});
    expect(result).toMatchObject({
      ok: false,
      unconfirmed: false,
      error: "changed",
    });
    expect(api).toHaveBeenCalledTimes(1);
    expect(onInput).not.toHaveBeenCalled();
  });
  it("does not accept a foreign input or retry an uncertain write", async () => {
    const { home, project } = fixture();
    const api = vi.fn((args: string[]) => {
      if (args[0] === "send-message")
        writeSteps(transcript("someone else", "wrong answer"));
      return metadata([pathToFileURL(project).href]);
    });
    await startWorker(home, project, api);
    expect(
      await runAntigravityDesktopTurn(options(home, project)),
    ).toMatchObject({ ok: false, reply: "", unconfirmed: true });
    expect(
      api.mock.calls.filter(([a]) => a[0] === "send-message"),
    ).toHaveLength(1);
  });
  it("keeps the turn unsettled on cancellation instead of accepting in-progress text", async () => {
    const { home, project } = fixture(),
      controller = new AbortController();
    const opts = options(home, project);
    await startWorker(home, project, (args) => {
      if (args[0] === "send-message") {
        writeSteps(transcript(opts.prompt, "partial", "RUNNING"));
        setTimeout(() => controller.abort(), 100);
      }
      return metadata([pathToFileURL(project).href]);
    });
    const result = await runAntigravityDesktopTurn({
      ...opts,
      signal: controller.signal,
    });
    expect(result).toMatchObject({ ok: false, reply: "", unconfirmed: true });
    expect(result).not.toMatchObject({notSent:true});
    expect(existsSync(join(home, "antigravity_cancel.json"))).toBe(true);
  });
});

describe("Project and private desktop entry points", () => {
  it("keeps a private native id across sends and drops it when conversation history is cleared", async () => {
    const { home } = fixture();
    const { saveAgent } = await import("./agents.js");
    const {
      createDirectThread,
      sendDirectMessage,
      getDirectState,
      clearDirectThread,
    } = await import("./direct.js");
    const { closeDatabase, withDb } = await import("./db.js");
    const api = vi.fn((args: string[]) => {
      if (args[0] === "new-conversation") {
        const marker = args.at(-1)!.match(/[0-9a-f]{24}/)![0];
        writeSteps(transcript(args.at(-1)!, marker));
        return sid;
      }
      if (args[0] === "send-message")
        writeSteps(transcript(args.at(-1)!, "ok"));
      return metadata([]);
    });
    await startWorker(home, "", api);
    try {
      const agent = await saveAgent(home, {
        kind: "antigravity_desktop",
        name: "Desktop",
      });
      expect(agent.status).toBe("available");
      const thread = createDirectThread(home, {
        agentId: agent.id,
        title: "fixture",
      });
      const id = String(thread.id);
      for (const content of ["one", "two"]) {
        sendDirectMessage(home, { threadId: id, content });
        await vi.waitFor(() =>
          expect(getDirectState(home, id).streaming).toBe(false),
        );
      }
      const sends = api.mock.calls.filter(
        ([args]) => args[0] === "send-message",
      );
      expect(sends).toHaveLength(2);
      expect(sends[1][0]).toEqual(["send-message", "--as-user", sid, "two"]);
      expect(
        api.mock.calls.filter(([args]) => args[0] === "new-conversation"),
      ).toHaveLength(1);
      clearDirectThread(home, { id });
      expect(
        withDb(home, (db) =>
          db.prepare("SELECT session FROM direct_bindings WHERE id=?").get(id),
        ),
      ).toBeUndefined();
    } finally {
      closeDatabase(home);
    }
  });

  it("waits for a separate repair workspace grant without sending through the project worker", async () => {
    const { home, project } = fixture();
    const tree = join(home, "worktrees", "test");
    mkdirSync(tree, { recursive: true });
    const api = vi.fn(() => {
      throw Error("wrong scope");
    });
    await startWorker(home, project, api);
    const controller = new AbortController();
    const result = await runAntigravityDesktopTurn({
      ...options(home, tree),
      conversationId: "",
      sourceProject: project,
      signal: controller.signal,
      onDelta: (text) => {
        if (text.includes("Automations")) controller.abort();
      },
    });
    expect(result).toMatchObject({ ok: false, unconfirmed: false });
    expect(api).not.toHaveBeenCalled();
    const path = join(sidecarPath(home, tree), "sidecar.json");
    expect(
      JSON.parse(readFileSync(path, "utf8")).agent_permissions.workspace_uris,
    ).toEqual([pathToFileURL(tree).href]);
  });

  it("refuses a late permission change on the worker before invoking send-message", async () => {
    const { home, project } = fixture();
    let checks = 0;
    const api = vi.fn(() =>
      metadata(++checks === 1 ? [pathToFileURL(project).href] : []),
    );
    await startWorker(home, project, api);
    expect(
      await runAntigravityDesktopTurn(options(home, project)),
    ).toMatchObject({ ok: false });
    expect(api.mock.calls).toEqual([
      [["get-conversation-metadata", sid]],
      [["get-conversation-metadata", sid]],
    ]);
  });
});

describe("confirmed input and late Antigravity writes", () => {
  it("keeps a quiet accepted turn alive and sends only once", async () => {
    const { home, project } = fixture();
    const opts = options(home, project);
    const onDelta = vi.fn();
    const api = vi.fn((args: string[]) => {
      if (args[0] === "send-message") {
        writeSteps(transcript(opts.prompt, "working", "RUNNING"));
        setTimeout(() => writeSteps(JSON.stringify({
          type: "PLANNER_RESPONSE", status: "DONE", content: "late",
        }) + "\n"), 800);
      }
      return metadata([pathToFileURL(project).href]);
    });
    await startWorker(home, project, api);
    const result = await runAntigravityDesktopTurn({
      ...opts, idleTimeoutMs: 150, maxTimeoutMs: 3500, onDelta,
    });
    expect(result).toMatchObject({ok: true, reply: "late", unconfirmed: false});
    expect(onDelta).toHaveBeenCalledWith(expect.stringContaining("仍在等待"));
    expect(api.mock.calls.filter(([args]) => args[0] === "send-message")).toHaveLength(1);
    expect(existsSync(join(home, "antigravity_cancel.json"))).toBe(false);
  });

  it.each([true, false])("bounds the wait and requests cancellation for the exact input, seen=%s", async seen => {
    const { home, project } = fixture();
    const opts = options(home, project);
    await startWorker(home, project, args => {
      if (seen && args[0] === "send-message") writeSteps(transcript(opts.prompt, "working", "RUNNING"));
      return metadata([pathToFileURL(project).href]);
    });
    const onDispatched=vi.fn();
    const result = await runAntigravityDesktopTurn({...opts, idleTimeoutMs: 100, maxTimeoutMs: 800, onDispatched});
    expect(onDispatched).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ok:false, unconfirmed:true, notSent:false, reply:""});
    expect(result.error).toContain(seen ? "总时长" : "未确认接收");
    const markers = JSON.parse(readFileSync(join(home, "antigravity_cancel.json"), "utf8"));
    expect(markers.cancelled[sid]).toMatchObject({runId: opts.runId, prompt: opts.prompt});
  });

  it("persists the exact turn before sending and reconciles late evidence after reopening", async () => {
    const { home, project } = fixture();
    const { closeDatabase, openDatabase } = await import("./db.js");
    const { createGroup } = await import("./groups.js");
    const { saveAgent } = await import("./agents.js");
    const { chatDispatch, recoverStaleRuns } = await import("./chat.js");
    const db = openDatabase(home);
    let sent = 0, recorded = false;
    writeSteps(transcript("older", "old"));
    const api = (args: string[]) => {
      if (args[0] === "send-message") {
        sent++;
        const row = db.prepare("SELECT * FROM antigravity_writes").get();
        recorded = row?.session === sid && row.start_line === 2 && !JSON.stringify(row).includes("private request");
        writeSteps(transcript(args.at(-1)!, "partial", "RUNNING"));
      }
      return metadata([pathToFileURL(project).href]);
    };
    await startWorker(home, project, api);
    try {
      const agent = await saveAgent(home, { kind: "antigravity_desktop", name: "Desktop" });
      const groupId = createGroup(home, {name: "test", workspacePath: project,
        members: [{displayName: "Dev", role: "developer", agentId: agent.id, sessionId: sid}]}).id;
      const call = (method: string, data: Record<string, unknown> = {}) =>
        chatDispatch(home, "chat." + method, { groupId, ...data });
      const msg = {mode: "chat", content: "@Dev private request"};
      const runId = (call("send", msg).run as {id: string}).id;
      await expect.poll(() => sent).toBe(1);
      expect(recorded).toBe(true);
      call("stop", {runId});
      await expect.poll(() => call("state").pendingWriter).toMatchObject({
        runId, settling: false, antigravity: "pending",
      });
      closeDatabase(home);
      recoverStaleRuns(home);
      expect(call("state").pendingWriter).toMatchObject({antigravity: "pending"});
      writeSteps(JSON.stringify({type:"PLANNER_RESPONSE",status:"DONE",content:"late"}) + "\n");
      expect(call("state").pendingWriter).toMatchObject({antigravity: "reply"});
      expect(call("state").activeRun).toMatchObject({state:"stopped"});
      expect(() => call("send",msg)).toThrow(/写入/);
      expect(() => call("reconcile", {runId,_remoteWrite:true})).toThrow();
      writeSteps(transcript("someone else", "other"));
      expect(call("state").pendingWriter).toMatchObject({antigravity:"conflict"});
      call("reconcile",{runId});
      expect(openDatabase(home).prepare("SELECT * FROM antigravity_writes").all()).toHaveLength(0);
      expect(sent).toBe(1);
    } finally {
      closeDatabase(home);
    }
  });
});

it("waits for all native background jobs and a final reply after their exact host receipts", async () => {
  const { home, project } = fixture();
  const opts = options(home, project);
  const emit = (type: string, status: string, content: string, source = "MODEL") =>
    writeSteps(JSON.stringify({type, status, content, source}) + "\n");
  const task = (n: number) => sid + "/task-" + n;
  const receipt = (n: number) =>
    '[Message] timestamp=now sender=' + task(n) + ' priority=HIGH content=Task id "' + task(n) + '" finished with result:';
  await startWorker(home, project, args => {
    if (args[0] === "send-message") {
      emit("USER_INPUT", "DONE", opts.prompt);
      for (const n of [1,2])
        emit("GENERIC", "RUNNING", "Tool is running as a background task with task id: " + task(n));
      emit("SYSTEM_MESSAGE", "DONE", receipt(1) + "\n" + receipt(2), "SYSTEM");
      emit("SYSTEM_MESSAGE", "DONE", receipt(2), "MODEL");
      emit("SYSTEM_MESSAGE", "DONE", receipt(3), "SYSTEM");
      emit("PLANNER_RESPONSE", "DONE", "waiting for job two");
      setTimeout(() => {
        emit("SYSTEM_MESSAGE", "DONE", receipt(2), "SYSTEM");
        writeSteps(JSON.stringify({type:"PLANNER_RESPONSE",status:"DONE",content:"one more tool",tool_calls:[{}]})+"\n");
      }, 300);
      setTimeout(() => emit("PLANNER_RESPONSE", "DONE", "final"), 840);
    }
    return metadata([pathToFileURL(project).href]);
  });
  expect(await runAntigravityDesktopTurn({...opts, maxTimeoutMs: 3400}))
    .toMatchObject({ok:true,reply:"final",unconfirmed:false});
});

describe("Explicit Antigravity profile selection", () => {
  function profiles() {
    const { home, project } = fixture();
    const local = join(home, "local");
    const other = join(home, "other");
    for (const dir of [local, other]) mkdirSync(dir, { mode: 0o700 });
    const config = join(home, ".gemini/config/config.json");
    return { home, project, local, other, config };
  }

  it.each(["private", "project"])(
    "routes only the selected %s scope through the saved worker after reopening",
    async (scope) => {
      const { local, other, project, config } = profiles();
      const path = scope === "project" ? project : "";
      const own = sidecarPath(local, path);
      const api = vi.fn((args: string[]) => {
        if (args[0] === "new-conversation") {
          const input = args.at(-1)!;
          writeSteps(transcript(input, input.match(/[0-9a-f]{24}/)![0]));
          return sid;
        }
        if (args[0] === "send-message") {
          writeSteps(transcript(args.at(-1)!, "selected worker"));
          return "";
        }
        return metadata(path ? [pathToFileURL(path).href] : []);
      });
      const dir = await startWorker(other, path, api);
      const enabled = readFileSync(config, "utf8");
      const id = basename(dir);
      const manifest = join(dir, "sidecar.json");
      const original = readFileSync(manifest);
      const opts = { ...options(local, path), conversationId: "" };

      expect((await checkAntigravityScope(local, path, true)).ready).toBe(false);
      expect((await checkAntigravityScope(local, path, true, id)).ready).toBe(false);
      expect((await inspectAntigravityDesktop(local)).status).toBe("unverified");
      expect(readdirSync(local)).toEqual([]);
      expect(await runAntigravityDesktopTurn(opts)).toMatchObject({ ok: false });
      const setup = await checkAntigravityScope(local, path, false);
      expect(setup).toMatchObject({ ready: false, choices: [{ id, ready: true }] });
      expect(existsSync(own)).toBe(false);
      expect((await checkAntigravityScope(local, path, true)).ready).toBe(false);

      expect(await checkAntigravityScope(local, path, false, id))
        .toMatchObject({ ready: true, selected: id });
      expect(existsSync(own)).toBe(false);
      const profileFiles = () => readdirSync(local).map(file => {
        const { ino, mtimeMs } = statSync(join(local, file));
        return { file, ino, mtimeMs };
      });
      const saved = profileFiles();
      vi.resetModules();
      const reopened = await import("./nativeAntigravity.js");
      clean.push((await import("./db.js")).closeAllDatabases);
      expect(await reopened.checkAntigravityScope(local, path, true)).toMatchObject({ ready: true });
      expect(await reopened.checkAntigravityScope(local, path, true, "own"))
        .toMatchObject({ ready: true, selected: id });
      expect((await reopened.checkAntigravityScope(local, path ? "" : project, true)).ready).toBe(false);
      expect(await reopened.inspectAntigravityDesktop(local)).toMatchObject({
        status: "available",
        diagnostics: { directConnected: path === "", handshakeOk: true },
      });
      expect(profileFiles()).toEqual(saved);
      expect(api).not.toHaveBeenCalled();
      expect(await reopened.runAntigravityDesktopTurn(opts)).toMatchObject({ ok: true, reply: "selected worker" });
      expect(api.mock.calls.filter(([args]) => args[0] === "send-message"))
        .toEqual([[["send-message", "--as-user", sid, opts.prompt]]]);

      const reset = await reopened.checkAntigravityScope(local, path, false, "own");
      expect(reset.ready).toBe(false);
      expect(existsSync(join(own, "sidecar.json"))).toBe(true);
      expect((await reopened.checkAntigravityScope(local, path, true)).ready).toBe(false);
      expect(readFileSync(config, "utf8")).toBe(enabled);
      const ownSid = sid.replace("0123", "abcd");
      const ownApi = vi.fn(() => metadata(path ? [pathToFileURL(path).href] : [], ownSid));
      await startWorker(local, path, ownApi);
      const both = readFileSync(config, "utf8");
      api.mockClear();
      await expect(reopened.bindConversation(local, sid, path)).rejects.toThrow("切回原连接");
      expect(ownApi).not.toHaveBeenCalled();
      await reopened.bindConversation(local, ownSid, path);
      expect(ownApi.mock.calls).toEqual([[["get-conversation-metadata", ownSid]]]);
      await reopened.checkAntigravityScope(local, path, false, id);
      await expect(reopened.bindConversation(local, ownSid, path)).rejects.toThrow("切回原连接");
      await expect(reopened.bindConversation(local, sid.replace("0123", "babe"), path))
        .rejects.toThrow("切回原连接");
      expect(api).not.toHaveBeenCalled();
      await reopened.bindConversation(local, sid, path);
      expect(api.mock.calls).toEqual([[["get-conversation-metadata", sid]]]);
      expect(readFileSync(manifest)).toEqual(original);
      expect(readFileSync(config, "utf8")).toBe(both);
    },
  );

  it("offers an inactive manifest without granting it, then discovers its worker on a read-only poll", async () => {
    const { local, other, project, config } = profiles();
    prepareSidecar(other, project);
    const id = basename(sidecarPath(other, project));
    const own = sidecarPath(local, project);
    expect(await checkAntigravityScope(local, project, false)).toMatchObject({
      ready: false, choices: [{ id, ready: false }],
    });
    expect(existsSync(own)).toBe(false);
    expect(await checkAntigravityScope(local, project, false, id)).toMatchObject({ selected: id, ready: false });
    expect(existsSync(own)).toBe(false);
    expect(existsSync(config)).toBe(false);
    const api = vi.fn(() => "");
    await startWorker(other, project, api);
    const enabled = readFileSync(config, "utf8");
    expect((await checkAntigravityScope(local, project, true)).ready).toBe(true);
    expect(existsSync(own)).toBe(false);
    expect(readFileSync(config, "utf8")).toBe(enabled);
    expect(api).not.toHaveBeenCalled();
  });

  it.each(["disabled", "unlisted", "missing", "changed", "broken binding", "shared binding"])(
    "does not silently fall back to a working local socket if a selection is %s",
    async (reason) => {
      const { local, other, project, config } = profiles();
      const localApi = vi.fn(() => metadata([pathToFileURL(project).href]));
      const otherApi = vi.fn(() => metadata([pathToFileURL(project).href]));
      await startWorker(local, project, localApi);
      const dir = await startWorker(other, project, otherApi);
      const id = basename(dir);
      const manifest = join(dir, "sidecar.json");
      const enabled = readFileSync(config, "utf8");
      expect((await checkAntigravityScope(local, project, false, id)).ready).toBe(true);
      expect(readFileSync(config, "utf8")).toBe(enabled);
      if (reason === "disabled" || reason === "unlisted") {
        const settings = JSON.parse(enabled);
        if (reason === "disabled") settings.sidecars[id].enabled = false;
        else delete settings.sidecars[id];
        writeFileSync(config, JSON.stringify(settings));
      }
      if (reason === "missing") rmSync(manifest);
      if (reason === "changed") writeFileSync(manifest, "{}");
      if (reason === "broken binding" || reason === "shared binding") {
        const link = join(local, readdirSync(local).find(file => file.endsWith(".link"))!);
        expect(readFileSync(link, "utf8")).toBe(id);
        if (reason === "broken binding") writeFileSync(link, "missing");
        else chmodSync(link, 0o644);
      }
      const current = readFileSync(config, "utf8");
      expect((await checkAntigravityScope(local, project, true)).ready).toBe(false);
      expect((await inspectAntigravityDesktop(local)).status).toBe("unverified");
      expect(await runAntigravityDesktopTurn(options(local, project))).toMatchObject({ ok: false });
      expect(localApi).not.toHaveBeenCalled();
      expect(otherApi).not.toHaveBeenCalled();
      expect((await checkAntigravityScope(local, project, false, "own")).ready).toBe(true);
      expect(readFileSync(config, "utf8")).toBe(current);
    },
  );

  it("rejects unrelated identifiers, private grants, and parent/child workspace substitutions", async () => {
    const { local, other, project, config } = profiles();
    const nested = join(project, "child");
    mkdirSync(nested);
    const api = vi.fn(() => "");
    const dir = await startWorker(other, project, api);
    const id = basename(dir);
    const enabled = readFileSync(config, "utf8");
    for (const scope of ["", nested]) {
      await expect(checkAntigravityScope(local, scope, false, id)).rejects.toThrow();
      expect(existsSync(sidecarPath(local, scope))).toBe(false);
    }
    prepareSidecar(other, "");
    prepareSidecar(other, nested);
    for (const invalid of [basename(sidecarPath(other, "")), basename(sidecarPath(other, nested)),
      "unknown", dir, "../" + id, id + "-extra"]) {
      await expect(checkAntigravityScope(local, project, false, invalid)).rejects.toThrow();
    }
    expect((await checkAntigravityScope(local, project, false)).choices?.map(item => item.id)).toEqual([id]);
    expect(existsSync(sidecarPath(local, project))).toBe(false);
    expect(readFileSync(config, "utf8")).toBe(enabled);
    expect(api).not.toHaveBeenCalled();
  });

  it.each(["disabled", "removed", "invalid"])(
    "honors the host setting on a live local worker when configuration is %s",
    async (reason) => {
      const { local, config } = profiles();
      const api = vi.fn(() => metadata([]));
      const id = basename(await startWorker(local, "", api));
      expect((await checkAntigravityScope(local, "", true)).ready).toBe(true);
      const disabled = reason === "invalid" ? "{" : JSON.stringify({ sidecars: { [id]: { enabled: false } } });
      if (reason === "removed") rmSync(config);
      else writeFileSync(config, disabled);
      expect((await checkAntigravityScope(local, "", true)).ready).toBe(false);
      expect((await checkAntigravityScope(local, "", false)).ready).toBe(false);
      expect((await inspectAntigravityDesktop(local)).diagnostics).toMatchObject({
        directConnected: false, handshakeOk: false,
      });
      await expect(bindConversation(local, sid, "")).rejects.toThrow();
      expect(api).not.toHaveBeenCalled();
      if (reason === "removed") expect(existsSync(config)).toBe(false);
      else expect(readFileSync(config, "utf8")).toBe(disabled);
    },
  );

  it("keeps alternatives accessible while preserving a damaged local manifest", async () => {
    const { local, other } = profiles();
    prepareSidecar(local, "");
    const file = join(sidecarPath(local, ""), "sidecar.json");
    writeFileSync(file, "custom");
    const id = basename(await startWorker(other, "", () => ""));
    expect(await checkAntigravityScope(local, "", false)).toMatchObject({
      ready: false, choices: [{ id, ready: true }],
    });
    expect((await checkAntigravityScope(local, "", false, id)).ready).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("custom");
  });

  it("refuses to resume a session if the host replaces the dedicated project", async () => {
    const { local, config } = profiles();
    const api = vi.fn(() => metadata([]));
    const id = basename(await startWorker(local, "", api));
    await bindConversation(local, sid, "");
    api.mockClear();
    writeFileSync(config, JSON.stringify({ sidecars: { [id]: { enabled: true, projectId: "new" } } }));
    await expect(bindConversation(local, sid, "")).rejects.toThrow("切回原连接");
    expect(api).not.toHaveBeenCalled();
  });

  it("rechecks host authorization after metadata and before sending the actual prompt", async () => {
    const { local, project, config } = profiles();
    const id = basename(sidecarPath(local, project));
    const disabled = JSON.stringify({ sidecars: { [id]: { enabled: false } } });
    const api = vi.fn((args: string[]) => {
      if (args[0] !== "get-conversation-metadata") throw Error("unexpected model call");
      writeFileSync(config, disabled);
      return metadata([pathToFileURL(project).href]);
    });
    await startWorker(local, project, api);
    expect((await checkAntigravityScope(local, project, true)).ready).toBe(true);
    const beforeSend = vi.fn();
    const result = await runAntigravityDesktopTurn({ ...options(local, project), beforeSend });
    expect(result.ok).toBe(false);
    expect(api.mock.calls).toEqual([[["get-conversation-metadata", sid]]]);
    expect(beforeSend).not.toHaveBeenCalled();
    expect(readFileSync(config, "utf8")).toBe(disabled);
  });

  it.each(["launcher", "worker", "arguments", "permissions", "workspaces"])(
    "rejects another profile's edited %s even if its socket still responds",
    async (change) => {
      const { local, other, project, config } = profiles();
      const api = vi.fn(() => "");
      const dir = await startWorker(other, project, api);
      const path = join(dir, "sidecar.json");
      const enabled = readFileSync(config, "utf8");
      const spec = JSON.parse(readFileSync(path, "utf8"));
      if (change === "launcher") spec.command = join(other, "custom-launcher");
      if (change === "worker") spec.args[0] = join(other, "custom-worker.js");
      if (change === "arguments") spec.args.push("extra");
      if (change === "permissions") spec.agent_permissions.extra = true;
      if (change === "workspaces") spec.agent_permissions.workspace_uris.push(pathToFileURL(other).href);
      const edited = JSON.stringify(spec, null, 2) + "\n";
      writeFileSync(path, edited);
      await expect(checkAntigravityScope(local, project, false, basename(dir))).rejects.toThrow();
      expect((await checkAntigravityScope(local, project, true)).ready).toBe(false);
      expect(existsSync(sidecarPath(local, project))).toBe(false);
      expect(readFileSync(path, "utf8")).toBe(edited);
      expect(readFileSync(config, "utf8")).toBe(enabled);
      expect(api).not.toHaveBeenCalled();
    },
  );
});

describe("Antigravity task cancellation and incomplete host answers", () => {
  const task = sid + "/task-6";
  const launched = {type:"GENERIC",source:"MODEL",status:"RUNNING",
    content:"Created At: 2026-01-01T00:00:00Z\nTool is running as a background task with task id: " + task + "\nTask Description: example"};
  const receipt = '[Message] timestamp=now sender=' + task + ' priority=LOW content=Task id "' + task + '" was canceled with result:';
  const cancelled = {type:"SYSTEM_MESSAGE",source:"SYSTEM",status:"DONE",content:"<SYSTEM_MESSAGE>\n" + receipt + "\nTool execution was canceled"};
  const answer = {type:"PLANNER_RESPONSE",source:"MODEL",status:"DONE",content:"Available answer"};
  const emit = (...records: object[]) => writeSteps(records.map(s=>JSON.stringify(s)+"\n").join(""));

  it("matches the exact canceled task and still waits for the final answer", async () => {
    const {home,project}=fixture();
    const opts=options(home,project);
    await startWorker(home,project,args=>{
      if (args[0]==="send-message") {
        emit({type:"USER_INPUT",content:opts.prompt},launched,cancelled,
          {...answer,tool_calls:[{name:"read"}]});
        setTimeout(()=>emit({...answer,content:"finished",truncated_fields:["thinking"]}),100);
      }
      return metadata([pathToFileURL(project).href]);
    });
    expect(await runAntigravityDesktopTurn(opts)).toMatchObject({ok:true,reply:"finished",unconfirmed:false});
    expect(existsSync(join(home,"antigravity_cancel.json"))).toBe(false);
  });

  it("ignores mismatched senders, fake receipts and foreign output during reconciliation", async () => {
    fixture();
    const digest=createHash("sha256").update("request").digest("hex");
    const observe=()=>observeAntigravityTurn(sid,0,digest);
    emit({type:"USER_INPUT",content:"request"},launched,
      {...cancelled,source:"MODEL"},
      {...cancelled,content:receipt.replace("sender="+task,"sender=other")},
      {...cancelled,content:receipt.replaceAll(task,task+"1")+"\n"+receipt},answer);
    expect(observe()).toBe("pending");
    emit(cancelled);
    expect(observe()).toBe("pending");
    emit({...answer,truncated_fields:["content"]});
    expect(observe()).toBe("truncated");
    emit({type:"USER_INPUT",content:"outside"},answer);
    expect(observe()).toBe("conflict");
  });

  it("keeps a clipped reply visible, releases the completed writer, and never hands it off", async () => {
    const {home,project}=fixture();
    const {openDatabase}=await import("./db.js");
    const {createGroup}=await import("./groups.js");
    const {saveAgent}=await import("./agents.js");
    const {chatDispatch}=await import("./chat.js");
    const db=openDatabase(home);
    let sent=0;
    await startWorker(home,project,args=>{
      if(args[0]==="new-conversation"){
        const marker=args.at(-1)!.match(/[a-f0-9]{24}/)![0];
        writeSteps(transcript(args.at(-1)!,marker));
        return sid;
      }
      if(args[0]==="send-message"){
        sent++;
        emit({type:"USER_INPUT",content:args.at(-1)},launched,cancelled,{...answer,truncated_fields:["content"]});
      }
      return metadata([pathToFileURL(project).href]);
    });
    const agent=await saveAgent(home,{kind:"antigravity_desktop",name:"Desktop"});
    const groupId=createGroup(home,{name:"test",workspacePath:project,members:["Dev","Next"].map(
      displayName=>({displayName,role:"developer",agentId:agent.id}))}).id;
    chatDispatch(home,"chat.send",{groupId,mode:"chat",content:"@Dev @Next inspect"});
    await expect.poll(()=>db.prepare("SELECT state FROM group_runs").get()?.state).toBe("failed");
    expect(db.prepare("SELECT content,status,error FROM group_messages WHERE sender_kind='agent'").all())
      .toEqual([expect.objectContaining({status:"failed",content:"Available answer",error:expect.stringContaining("截断")})]);
    expect(db.prepare("SELECT * FROM workspace_writers").all()).toHaveLength(0);
    expect(sent).toBe(1);
  });
});

describe("complete Antigravity turn records",()=>{
  const when="2026-02-01T00:00:00Z";
  const user={step_index:2,source:"USER_EXPLICIT",status:"DONE",created_at:when,type:"USER_INPUT"};
  const model={step_index:3,source:"MODEL",status:"DONE",created_at:when,type:"PLANNER_RESPONSE"};
  const prompt="first " + "票数为43张".repeat(300) + " last";
  const request="<USER_REQUEST>\n"+prompt+"\n</USER_REQUEST>\n<ADDITIONAL_METADATA>local</ADDITIONAL_METADATA>";
  const reply="written " + "通知".repeat(850) + " together";
  const clipped=(s:string)=>s.slice(0,45)+"\n<truncated "+Buffer.byteLength(s.slice(45,-55))+" bytes>\n"+s.slice(-55);
  const input={...user,content:clipped(request),truncated_fields:["content"]};
  const output={...model,content:clipped(reply),truncated_fields:["content"]};
  const json=(...rows:object[])=>rows.map(row=>JSON.stringify(row)+"\n").join("");
  const full=()=>join(transcriptPath(sid),"..","transcript_full.jsonl");
  const record={...user,content:request};
  const completed={...model,content:reply};
  const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
  it("waits for the complete input and reply without repeating a single send",async()=>{
    const {home,project}=fixture();
    const opts={...options(home,project),prompt};
    let sends=0;
    await startWorker(home,project,args=>{
      if(args[0]==="send-message"){
        sends++;
        writeSteps(json(input,output));
        const whole=json(record,{...completed,thinking:"not-visible"});
        writeFileSync(full(),whole.slice(0,-1));
        setTimeout(()=>writeFileSync(full(),whole),100);
      }
      return metadata([pathToFileURL(project).href]);
    });
    const result=await runAntigravityDesktopTurn(opts);
    expect(result).toMatchObject({ok:true,reply,unconfirmed:false,truncated:false});
    expect(JSON.stringify(result)).not.toContain("not-visible");
    expect(sends).toBe(1);
  });
  it("requires the complete submitted text even when both ends match",()=>{
    fixture();
    writeSteps(json(input,completed));
    expect(observeAntigravityTurn(sid,0,digest(prompt))).not.toBe("reply");
    writeFileSync(full(),json(record,completed));
    expect(observeAntigravityTurn(sid,0,digest(prompt))).toBe("reply");
    const other=prompt.replace(/43张(?=.{200})/u,"44张");
    expect(observeAntigravityTurn(sid,0,digest(other))).toBe("conflict");
    const middle=request.slice(0,125)+request.slice(125).replace("43张","42张");
    writeFileSync(full(),json({...record,content:middle},completed));
    expect(observeAntigravityTurn(sid,0,digest(prompt))).toBe("conflict");
  });
  it("keeps a clipped answer incomplete with a mismatched or non-terminal record",()=>{
    fixture();
    writeSteps(json(record,output));
    const observed=()=>observeAntigravityTurn(sid,0,digest(prompt));
    for(const item of [{source:"SYSTEM"},{type:"GENERIC"},{step_index:4},{created_at:when+"0"},{status:"RUNNING"},
        {content:"wrong"+reply},{content:reply.slice(0,60)+reply.slice(61)},
        {truncated_fields:["content"]},{tool_calls:[{name:"read"}]}]) {
      writeFileSync(full(),json(record,{...completed,...item}));
      expect(observed()).not.toBe("reply");
    }
    writeFileSync(full(),json({...record,content:"other request"},completed));
    expect(observed()).not.toBe("reply");
    writeFileSync(full(),json(record,completed,{...record,step_index:4}));
    expect(observed()).not.toBe("reply");
    writeFileSync(full(),json(record,completed));
    expect(observed()).toBe("reply");
    writeSteps(json({...record,step_index:4}));
    expect(observed()).toBe("conflict");
  });
  it("does not follow links or trust partial records",()=>{
    const {home}=fixture();
    writeSteps(json(input,completed));
    const other=join(home,"other.jsonl");
    writeFileSync(other,json(record,completed));
    symlinkSync(other,full());
    expect(observeAntigravityTurn(sid,0,digest(prompt))).not.toBe("reply");
  });
});
