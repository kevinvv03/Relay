import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { chatDispatch, ensureChatTables } from "./chat.js";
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
