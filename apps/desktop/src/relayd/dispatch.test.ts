import { saveAgent } from "./agents.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { chatDispatch, ensureChatTables, recoverStaleRuns } from "./chat.js";
import { closeDatabase, openDatabase, type Data } from "./db.js";
import { createGroup } from "./groups.js";
import * as codex from "./nativeCodex.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    closeDatabase(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

const ok = (reply: string) => ({ ok: true, reply, error: "", threadId: "" });
const approved = () => ok(JSON.stringify({ verdict: "approved", blocking: [], summary: "verified" }));

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "relay-dispatch-"));
  dirs.push(dir);
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "base");
  const db = openDatabase(dir);
  ensureChatTables(db);
  for (const id of ["d", "r"]) {
    db.prepare(`INSERT INTO agent_connections
      (id,name,kind,endpoint,model,status,detail,checked_at,created_at)
      VALUES (?,?,'codex_desktop','fixture','','available','','','')`).run(id, id);
  }
  const group = (workspacePath: string) => createGroup(dir, {
    name: "Test", workspacePath, members: [
      { displayName: "Dev", agentId: "d", role: "developer" },
      { displayName: "Review", agentId: "r", role: "code_reviewer" },
    ],
  }).id;
  const groupId = group(repo);
  const call = (method: string, args: Data = {}) =>
    chatDispatch(dir, "chat." + method, { groupId, ...args });
  const send = (args: Data = {}) =>
    call("send", { mode: "repair_review", content: "@Dev original requirement", ...args }).run as Data;
  const state = () => call("state").activeRun as Data;
  const idle = async () => {
    await expect.poll(() => state().state).not.toBe("running");
    return state();
  };
  vi.spyOn(codex, "resolveCodexSocket").mockReturnValue("fixture");
  let writes = 0;
  const turn = vi.spyOn(codex, "runCodexDesktopTurn").mockImplementation(async (o) => {
    if (o.readOnly) return approved();
    writeFileSync(join(o.workspacePath, "result.txt"), "version " + ++writes);
    return ok("SELF_ASSESSMENT");
  });
  return { dir, db, repo, group, call, send, state, idle, turn };
}

it("keeps self-assessment in chat and out of independent review across a pause", async () => {
  const t = fixture();
  const run = t.send();
  t.call("pause", { runId: run.id });
  await expect.poll(() => t.state().version).toBeTruthy();
  const row = t.db.prepare("SELECT payload FROM run_checkpoints WHERE run_id=?").get(run.id);
  const point = JSON.parse(String(row?.payload));
  point.delivered.artifacts.push({ kind: "summary", preview: "LEGACY_COMMENT" });
  t.db.prepare("UPDATE run_checkpoints SET payload=? WHERE run_id=?").run(JSON.stringify(point), run.id);
  t.call("resume", { runId: run.id });
  expect((await t.idle()).latestVerdict).toBe("approved");
  const [review] = t.turn.mock.calls[1];
  expect(review).toMatchObject({ readOnly: true, ephemeral: true });
  expect(review.prompt).toContain("original requirement");
  expect(review.prompt).toContain("version 1");
  expect(review.prompt).not.toMatch(/SELF_ASSESSMENT|LEGACY_COMMENT/);
  expect(t.call("state").messages).toContainEqual(expect.objectContaining({ content: "SELF_ASSESSMENT" }));
});

it("routes a failed test once, requires fresh evidence and honors the round limit", async () => {
  const t = fixture();
  const runId = t.send().id;
  const first = await t.idle();
  const fail = { runId, action: "test", version: first.version, epoch: first.controlEpoch,
    status: "failed", detail: "expected second line" };
  t.call("reviewControl", fail);
  expect(() => t.call("reviewControl", fail)).toThrow();
  const next = await t.idle();
  expect(t.turn.mock.calls.map(([o]) => o.readOnly)).toEqual([false, true, false, true]);
  expect(t.turn.mock.calls[2][0].prompt).toContain(fail.detail);
  expect(t.turn.mock.calls[3][0].prompt).not.toContain("SELF_ASSESSMENT");
  expect(next.workspace).toBe(first.workspace);
  expect(next.version).not.toBe(first.version);
  expect(() => t.call("accept", { runId, version: first.version })).toThrow();
  expect(() => t.call("accept", { runId, version: next.version })).toThrow();
  t.call("reviewControl", { ...fail, version: next.version, epoch: next.controlEpoch });
  expect(t.state().state).toBe("awaiting_accept");
  expect(t.turn).toHaveBeenCalledTimes(4);
  expect(() => t.call("accept", { runId, version: next.version })).toThrow();
});

it("never treats a test record as permission to write in review-only mode", async () => {
  const t = fixture();
  writeFileSync(join(t.repo, "note.txt"), "sample");
  const version = t.call("preview").digest;
  const runId = t.send({ mode: "review_once", content: "@Review check", version }).id;
  const review = await t.idle();
  expect(review.latestVerdict).toBe("approved");
  expect(() => t.call("reviewControl", {
    runId, epoch: review.controlEpoch, version, action: "test", status: "failed", detail: "failure",
  })).toThrow();
  expect(t.turn.mock.calls.map(([o]) => o.readOnly)).toEqual([true]);
});

it("invalidates a paused review if the connection changes under the same ID", async () => {
  const t = fixture();
  const runId = t.send().id;
  t.call("pause", { runId });
  await expect.poll(() => t.state().version).toBeTruthy();
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 400 }));
  await saveAgent(t.dir, {
    id: "r", name: "replaced", kind: "openai_compat", model: "test", endpoint: "http://127.0.0.1:9",
  });
  expect(() => t.call("resume", { runId })).toThrow(/变化/);
  expect(fetch).not.toHaveBeenCalled();
  expect(t.turn).toHaveBeenCalledTimes(1);
  expect(t.state().state).toBe("paused");
});

it("checks member authority again between development and automatic review", async () => {
  const t = fixture();
  t.send();
  t.db.prepare("UPDATE agent_connections SET endpoint='other' WHERE id='r'").run();
  expect((await t.idle()).state).toBe("failed");
  expect(t.turn).toHaveBeenCalledTimes(1);
});

function interruptAfterCommit(t: ReturnType<typeof fixture>, options: Data = {}) {
  const exec = t.db.exec.bind(t.db);
  const spy = vi.spyOn(t.db, "exec").mockImplementation((sql) => {
    exec(sql);
    if (sql === "COMMIT") throw new Error("interrupted after commit");
  });
  const cmd = { commandId: "recovery", ...options };
  expect(() => t.send(cmd)).toThrow();
  spy.mockRestore();
  expect(t.turn).not.toHaveBeenCalled();
  closeDatabase(t.dir);
  return cmd;
}

it("claims committed unsent work once after restart and refreshes its receipt", async () => {
  const t = fixture();
  const cmd = interruptAfterCommit(t);
  const before = t.state();
  recoverStaleRuns(t.dir);
  const final = await t.idle();
  expect(final.state).toBe("awaiting_accept");
  expect(final.id).toBe(before.id);
  expect(t.turn).toHaveBeenCalledTimes(2);
  recoverStaleRuns(t.dir);
  expect(t.send(cmd)).toMatchObject({ id: before.id, state: final.state });
  expect(t.turn).toHaveBeenCalledTimes(2);
});

it("never redispatches an uncertain write or returns a stale running receipt", async () => {
  const t = fixture();
  t.turn.mockImplementationOnce(() => new Promise(() => {}));
  const cmd = { commandId: "uncertain" };
  const first = t.send(cmd);
  expect(t.turn).toHaveBeenCalledTimes(1);
  closeDatabase(t.dir);
  recoverStaleRuns(t.dir);
  expect(t.send(cmd)).toMatchObject({ id: first.id, state: "stopped" });
  expect(t.turn).toHaveBeenCalledTimes(1);
});

it("rejects stale authority when recovering a committed request", () => {
  const t = fixture();
  const cmd = interruptAfterCommit(t);
  openDatabase(t.dir).exec("UPDATE groups SET revision=revision+1");
  recoverStaleRuns(t.dir);
  expect(t.state().state).not.toBe("running");
  expect(t.send(cmd).state).toBe(t.state().state);
  expect(t.turn).not.toHaveBeenCalled();
});

it("requires confirmation before recovering remote work or local credentials", () => {
  const t = fixture();
  const cmd = interruptAfterCommit(t, { _remoteWrite: true, _secrets: { d: "private-fixture" } });
  recoverStaleRuns(t.dir);
  expect(t.send(cmd).state).toBe("paused");
  const {id, controlEpoch} = t.state();
  expect(() => t.call("resume", {runId: id, epoch: controlEpoch, _remoteWrite: true})).toThrow(/桌面/);
  const db = openDatabase(t.dir);
  expect(JSON.stringify(db.prepare("SELECT * FROM run_checkpoints").all())).not.toContain("private-fixture");
  expect(t.turn).not.toHaveBeenCalled();
});

it("does not rebind a replaced connection to a late host thread", async () => {
  const t = fixture();
  const gate = Promise.withResolvers<ReturnType<typeof ok> & { threadId: string }>();
  t.turn.mockImplementationOnce(() => gate.promise);
  t.send({ mode: "chat" });
  await saveAgent(t.dir, {
    id: "d", name: "new", kind: "openai_compat", model: "test", endpoint: "http://127.0.0.1:9",
  });
  gate.resolve({ ...ok("done"), threadId: "obsolete" });
  await t.idle();
  expect(t.db.prepare("SELECT session_id FROM group_members WHERE agent_id='d'").get()?.session_id).toBe("");
});

it("excludes aliases and ancestor paths but permits siblings and read-only turns", async () => {
  const t = fixture();
  const child = join(t.repo, "child");
  const sibling = t.repo + "-other";
  const alias = join(t.dir, "alias");
  mkdirSync(child);
  mkdirSync(sibling);
  symlinkSync(t.repo, alias, "dir");
  const gate = Promise.withResolvers<ReturnType<typeof ok>>();
  t.turn.mockImplementationOnce(() => gate.promise);
  t.send({ mode: "chat" });
  for (const workspace of [t.repo, alias, child, t.dir]) {
    expect(() => t.send({ mode: "chat", groupId: t.group(workspace) })).toThrow(/写入/);
  }
  t.send({ mode: "chat", groupId: t.group(t.repo), _remoteWrite: false });
  t.send({ mode: "chat", groupId: t.group(sibling) });
  expect(t.turn.mock.calls.map(([o]) => o.readOnly)).toEqual([false, true, false]);
  gate.resolve(ok("done"));
  await t.idle();
  expect(t.db.prepare("SELECT * FROM workspace_writers").all()).toHaveLength(0);
});

it("holds the workspace after stop until the outstanding host call settles", async () => {
  const t = fixture();
  const gate = Promise.withResolvers<ReturnType<typeof ok>>();
  t.turn.mockImplementationOnce(() => gate.promise);
  const first = t.send({ mode: "chat" });
  t.call("stop", { runId: first.id });
  expect(t.state().state).toBe("stopped");
  expect(() => t.send({ mode: "chat" })).toThrow(/写入/);
  expect(() => t.call("reconcile", { runId: first.id })).toThrow();
  expect(t.turn).toHaveBeenCalledTimes(1);
  gate.resolve(ok("late"));
  await expect.poll(() => t.call("state").pendingWriter).toBeNull();
  expect(t.state().state).toBe("stopped");
  t.send({ mode: "chat" });
  expect((await t.idle()).state).toBe("accepted");
  expect(t.turn).toHaveBeenCalledTimes(2);
});

it("keeps unknown writes fenced across restart until local reconciliation", async () => {
  const t = fixture();
  t.turn.mockResolvedValueOnce({ ...ok(""), ok: false, error: "unconfirmed", unconfirmed: true });
  const { id: runId } = t.send({ mode: "chat" });
  await t.idle();
  closeDatabase(t.dir);
  recoverStaleRuns(t.dir);
  expect(t.call("state").pendingWriter).toMatchObject({ runId, settling: false });
  expect(() => t.send({ mode: "chat" })).toThrow(/写入/);
  expect(() => t.call("reconcile", { runId, _remoteWrite: true })).toThrow();
  t.call("reconcile", { runId });
  expect(() => t.call("reconcile", { runId })).toThrow();
  t.send({ mode: "chat" });
  expect((await t.idle()).state).toBe("accepted");
});

it.each([true, false])("requires the matching terminal event after a Codex interrupt (terminal=%s)", async terminal => {
  const controller = new AbortController();
  const interrupted = Promise.withResolvers<void>();
  vi.spyOn(codex.CodexWsClient, "connect").mockImplementation(async (_path, _timeout, emit) => ({
    close() {},
    async rpc(method: string) {
      if (method === "turn/start") {
        controller.abort();
        return { turn: { id: "current" } };
      }
      if (method === "turn/interrupt") {
        emit?.({ method: "turn/completed", params: {
          threadId: "thread", turn: { id: terminal ? "current" : "unrelated", status: "interrupted" },
        } });
        interrupted.resolve();
        return {};
      }
      return { thread: { id: "thread" } };
    },
  }) as unknown as codex.CodexWsClient);
  vi.useFakeTimers();
  try {
    const response = codex.runCodexDesktopTurn({
      socketPath: "fixture", workspacePath: "", prompt: "fixture", threadTitle: "test",
      ephemeral: true, readOnly: false, signal: controller.signal,
    });
    await interrupted.promise;
    await vi.advanceTimersByTimeAsync(5100);
    expect(await response).toMatchObject({ ok: false, unconfirmed: !terminal });
  } finally {
    vi.useRealTimers();
  }
});
