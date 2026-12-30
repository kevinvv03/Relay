import { saveAgent } from "./agents.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { chatDispatch, ensureChatTables, recoverStaleRuns } from "./chat.js";
import { closeDatabase, openDatabase, type Data } from "./db.js";
import { createGroup, updateGroup } from "./groups.js";
import * as codex from "./nativeCodex.js";
import * as antigravity from "./nativeAntigravity.js";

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
    await expect.poll(() => state().state, {timeout:8000}).not.toBe("running");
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
  const messages = t.call("state").messages as Data[];
  expect(messages).toContainEqual(expect.objectContaining({ content: "SELF_ASSESSMENT" }));
  expect(messages).toContainEqual(expect.objectContaining({
    senderKind: "system", content: expect.stringContaining("已从暂停状态恢复"),
  }));
});

it("announces an explicit resume while the original turn is still active", async () => {
  const t = fixture();
  const runId = t.send().id;
  t.call("pause", { runId });
  t.call("resume", { runId, source: "review" });
  expect((await t.idle()).latestVerdict).toBe("approved");
  const notices = (t.call("state").messages as Data[]).filter(m=>m.content==="已恢复自动交接。");
  expect(notices).toHaveLength(1);
  expect(t.turn).toHaveBeenCalledTimes(2);
});

it("routes a failed test once, requires fresh evidence and honors the round limit", { timeout: 20000 }, async () => {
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
  const third = await t.idle();
  expect(third).toMatchObject({round: 3, maxRounds: 3});
  t.call("reviewControl", { ...fail, version: third.version, epoch: third.controlEpoch });
  const exhausted = t.state();
  expect(exhausted).toMatchObject({state: "awaiting_accept", canExtend: true});
  expect(t.turn).toHaveBeenCalledTimes(6);
  expect(() => t.call("accept", { runId, version: third.version })).toThrow();
  t.call("reviewControl", { runId, epoch: exhausted.controlEpoch, action: "extend", version: third.version });
  expect((await t.idle()).round).toBe(4);
  expect(t.turn.mock.calls[6][0].prompt).toContain(fail.detail);
  const notices = (t.call("state").messages as Data[]).filter(m=>m.senderKind==="system");
  expect(notices.filter(m=>String(m.content).includes(fail.detail))).toHaveLength(3);
  expect(notices.some(m=>String(m.content).includes("从暂停状态恢复"))).toBe(false);
});

const rejection = (blocking: string[], resolved: { id: string; evidence: string }[] = []) =>
  ok(JSON.stringify({ verdict: "changes_required", blocking, resolved, summary: "review" }));

function position(prompt: string, decision: string, evidence = "result.txt:1 observed") {
  const {version} = JSON.parse(prompt.split("只输出 JSON，结构为 ").at(-1)!);
  const issues = JSON.parse(prompt.split("待核验项：").at(-1)!.split("\n")[0]) as {id:string}[];
  return ok(JSON.stringify({version,items:issues.map(({id})=>({
    id, decision, evidence,
    ...(["repair","dispute"].includes(decision) ? {plan:"amend line one"} : {}),
  }))}));
}

function reviews(t: ReturnType<typeof fixture>, reports: ReturnType<typeof ok>[], same = false) {
  let n = 0;
  t.turn.mockImplementation(async o => {
    if (o.systemPrompt?.startsWith("阻塞项核验")) return position(o.prompt,o.systemPrompt.includes("你是开发者")?"repair":"accept");
    if (o.readOnly) return reports[n++] ?? approved();
    writeFileSync(join(o.workspacePath, "result.txt"), same ? "unchanged" : "revision " + n);
    return ok("done");
  });
}

it("spends the second retry only on the new finding and accepts the final verified version", { timeout: 20000 }, async () => {
  const t = fixture();
  reviews(t, [rejection(["old blocker"]), rejection(["new blocker"], [{ id: "B1", evidence: "line one" }]),
    ok(JSON.stringify({ verdict: "approved", summary: "done", blocking: [], resolved: [{ id: "B2", evidence: "line two" }] }))]);
  const runId = t.send().id;
  const final = await t.idle();
  expect(final).toMatchObject({ round: 3, maxRounds: 3, latestVerdict: "approved", canExtend: false });
  expect(t.turn.mock.calls.map(([o]) => o.readOnly)).toEqual([false, true, true, true, false, true, true, true, false, true]);
  expect(t.turn.mock.calls[8][0].prompt).toContain("new blocker");
  expect(t.turn.mock.calls[8][0].prompt).not.toContain("old blocker");
  expect(t.turn.mock.calls[8][0].prompt).toContain("amend line one");
  expect(t.turn.mock.calls[9][0].prompt).not.toContain("amend line one");
  t.call("reviewControl", { runId, epoch: final.controlEpoch, action: "test", status: "passed", detail: "result.txt content verified", version: final.version });
  t.call("accept", { runId, version: final.version });
  expect(t.state().state).toBe("accepted");
});

it.each([
  ["no progress", rejection(["same"]), "changes_required"],
  ["missing previous finding", rejection(["different"]), "needs_info"],
  ["empty evidence", rejection(["different"], [{ id: "B1", evidence: "  " }]), "needs_info"],
  ["contradictory evidence", rejection(["same"], [{ id: "B1", evidence: "fixed" }]), "needs_info"],
] as const)("halts without extending on %s", async (_, report, expected) => {
  const t = fixture();
  reviews(t, [rejection(["same"]), report], true);
  const runId = t.send().id;
  const final = await t.idle();
  expect(final).toMatchObject({ latestVerdict: expected, canExtend: false });
  expect(() => t.call("reviewControl", { runId, action: "extend", epoch: final.controlEpoch, version: final.version })).toThrow();
  expect(() => t.call("accept", { runId, version: final.version })).toThrow();
  expect(t.turn).toHaveBeenCalledTimes(6);
});

it("requires agreement again after a disputed return, with no write while in dispute", {timeout:20000}, async () => {
  const t = fixture();
  let writes=0, assessments=0;
  t.turn.mockImplementation(async o=>{
    if (!o.readOnly) {
      writes++;
      writeFileSync(join(o.workspacePath, "result.txt"), "one");
      return ok("submitted");
    }
    if (o.systemPrompt?.startsWith("阻塞项核验")) {
      assessments++;
      expect(o.ephemeral).toBe(true);
      if (assessments===3) expect(o.prompt).toContain("counter evidence");
      if (assessments===5) return ok("not a decision");
      return o.systemPrompt.includes("你是开发者") ? position(o.prompt,"dispute") :
        position(o.prompt,"contest","counter evidence");
    }
    return rejection(["unresolved"]);
  });
  const runId = t.send().id;
  const paused = await t.idle();
  expect(paused).toMatchObject({state:"awaiting_accept",latestVerdict:"needs_info",canExtend:false});
  expect(assessments).toBe(4);
  expect(writes).toBe(1);
  expect(() => t.call("accept",{runId,version:paused.version})).toThrow();
  t.call("reviewControl",{runId,epoch:paused.controlEpoch,action:"return",detail:"recheck the boundary"});
  expect((await t.idle()).latestVerdict).toBe("needs_info");
  expect(assessments).toBe(5);
  expect(writes).toBe(1);
});

it("stops a legacy agreement before writing and resumes with fresh evidence after a return", {timeout:20000}, async () => {
  const t = fixture();
  let writes=0, confirmations=0;
  t.turn.mockImplementation(async o=>{
    if (!o.readOnly) {
      writeFileSync(join(o.workspacePath,"result.txt"),"version "+ ++writes);
      return ok("submitted");
    }
    if (o.systemPrompt?.startsWith("阻塞项核验")) {
      if (o.systemPrompt.includes("你是开发者")) return position(o.prompt,"repair");
      if (++confirmations===1) t.call("pause",{runId:t.state().id});
      return position(o.prompt,"accept");
    }
    if (writes===1) return rejection(["missing guard"]);
    return ok(JSON.stringify({verdict:"approved",summary:"guard added",blocking:[],
      resolved:[{id:"B1",evidence:"result.txt:1 guard verified"}]}));
  });
  const runId = t.send().id;
  expect((await t.idle()).state).toBe("paused");
  const row = t.db.prepare("SELECT payload FROM run_checkpoints WHERE run_id=?").get(runId);
  const point = JSON.parse(String(row?.payload));
  point.agreement.exchanges[0].reviewer[0].evidence = "PASS";
  t.db.prepare("UPDATE run_checkpoints SET payload=? WHERE run_id=?").run(JSON.stringify(point),runId);
  t.call("resume",{runId});
  const stopped = await t.idle();
  expect(stopped).toMatchObject({state:"awaiting_accept",latestVerdict:"needs_info"});
  expect(writes).toBe(1);
  t.call("reviewControl",{runId,epoch:stopped.controlEpoch,action:"return",detail:"Verify result.txt:1"});
  const fresh = await t.idle();
  expect(fresh).toMatchObject({state:"awaiting_accept",latestVerdict:"approved",round:2});
  expect(confirmations).toBe(2);
  expect(writes).toBe(2);
});

it("keeps the same version on a substantiated withdrawal and still runs independent review", async () => {
  const t = fixture();
  let writes=0, reviews=0;
  t.turn.mockImplementation(async o=>{
    if (!o.readOnly) {
      writes++;
      writeFileSync(join(o.workspacePath, "result.txt"), "guard");
      return ok("submitted");
    }
    if (o.systemPrompt?.startsWith("阻塞项核验"))
      return o.systemPrompt.includes("你是开发者") ? position(o.prompt,"dispute","app:1 has guard") :
        position(o.prompt,"withdraw","confirmed early exit");
    expect(o.prompt).not.toContain("confirmed early exit");
    return ++reviews===1 ? rejection(["check null"]) : approved();
  });
  const runId=t.send().id;
  const fresh=await t.idle();
  expect(fresh.latestVerdict).toBe("approved");
  expect(writes).toBe(1);
  expect(reviews).toBe(2);
  expect(fresh.findings).toMatchObject([{closed:{version:fresh.version,evidence:"confirmed early exit"}}]);
  expect(() => t.call("accept",{runId,version:fresh.version})).toThrow("测试");
});

it("binds a withdrawal to its original version and only repairs the agreed finding", async () => {
  const t = fixture();
  let writes = 0;
  let original = "";
  t.turn.mockImplementation(async o => {
    if (!o.readOnly) {
      writes++;
      if (writes === 2) {
        expect(o.prompt).toContain("correct line one");
        expect(o.prompt).not.toMatch(/obsolete rule|keep line two/);
      }
      writeFileSync(join(o.workspacePath, "result.txt"), "value " + writes);
      return ok("done");
    }
    if (o.systemPrompt?.startsWith("阻塞项核验")) {
      const {version} = JSON.parse(o.prompt.split("只输出 JSON，结构为 ").at(-1)!);
      original = version;
      const dev = o.systemPrompt.includes("你是开发者");
      return ok(JSON.stringify({ version, items: dev ? [
        {id:"B1", decision:"repair", evidence:"line one is missing", plan:"correct line one"},
        {id:"B2", decision:"dispute", evidence:"line two meets the requirement", plan:"keep line two"},
      ] : [
        {id:"B1", decision:"accept", evidence:"confirmed missing line"},
        {id:"B2", decision:"withdraw", evidence:"checked the current requirement"},
      ] }));
    }
    if (writes === 1) return rejection(["missing line", "obsolete rule"]);
    return ok(JSON.stringify({verdict:"approved", summary:"done", blocking:[],
      resolved:[{id:"B1", evidence:"verified line one"}]}));
  });
  const runId = t.send().id;
  const reviewed = await t.idle();
  expect(writes).toBe(2);
  expect(original).toBeTruthy();
  expect(original).not.toBe(reviewed.version);
  expect(reviewed.findings).toMatchObject([
    {id:"B1", closed:{version:reviewed.version, evidence:"verified line one"}},
    {id:"B2", closed:{version:original, evidence:"checked the current requirement"}},
  ]);
  expect(() => t.call("accept", {runId, version:reviewed.version})).toThrow("测试");
  t.call("reviewControl", {runId, action:"test", epoch:reviewed.controlEpoch,
    status:"passed", version:reviewed.version, detail:"verified both requirements"});
  t.call("accept", {runId, version:reviewed.version});
  expect(t.state().state).toBe("accepted");
});

it("rechecks the snapshot before a review agreement can authorize a write", async () => {
  const t = fixture();
  let writes=0;
  t.turn.mockImplementation(async o=>{
    if (!o.readOnly) {
      writes++;
      writeFileSync(join(o.workspacePath, "result.txt"), "one");
      return ok("done");
    }
    if (!o.systemPrompt?.startsWith("阻塞项核验")) return rejection(["one"]);
    if (o.systemPrompt.includes("你是开发者")) return position(o.prompt,"repair");
    writeFileSync(join(o.workspacePath, "external.txt"), "changed after assessment");
    return position(o.prompt,"accept");
  });
  t.send();
  expect((await t.idle()).state).toBe("failed");
  expect(writes).toBe(1);
});

it("persists the developer position across a pause without repeating a model call", {timeout:15000}, async () => {
  const t = fixture();
  const gate = Promise.withResolvers<void>();
  let prompt = "";
  let writes = 0;
  t.turn.mockImplementation(async o=>{
    if (!o.readOnly) {
      writeFileSync(join(o.workspacePath, "result.txt"), String(++writes));
      return ok("done");
    }
    if (!o.systemPrompt?.startsWith("阻塞项核验"))
      return writes===1 ? rejection(["missing test"]) : ok(JSON.stringify({verdict:"approved",summary:"done",
        blocking:[],resolved:[{id:"B1",evidence:"new test"}]}));
    if (o.systemPrompt.includes("你是开发者")) {
      expect(prompt).toBe("");
      prompt = o.prompt;
      await gate.promise;
      return position(o.prompt,"repair");
    }
    expect(o.prompt).toContain("amend line one");
    return position(o.prompt,"accept");
  });
  const runId=t.send().id;
  await expect.poll(()=>prompt,{timeout:5000}).not.toBe("");
  t.call("pause",{runId});
  gate.resolve();
  await expect.poll(()=>String(t.db.prepare("SELECT payload FROM run_checkpoints WHERE run_id=?").get(String(runId))?.payload))
    .toContain("amend line one");
  expect(writes).toBe(1);
  t.call("resume",{runId});
  expect((await t.idle()).latestVerdict).toBe("approved");
  expect(writes).toBe(2);
  expect(t.turn).toHaveBeenCalledTimes(6);
});

it("grants one additional repair only for the current authorized delivery", { timeout: 20000 }, async () => {
  const t = fixture();
  reviews(t, Array(4).fill(rejection(["unresolved"])));
  const runId = t.send().id;
  const atLimit = await t.idle();
  expect(atLimit).toMatchObject({ round: 3, canExtend: true, maxSteps: 6 });
  const more = { runId, epoch: atLimit.controlEpoch, action: "extend", version: atLimit.version };
  for (const invalid of [{ version: "old" }, { epoch: 0 }, { _remoteWrite: true }])
    expect(() => t.call("reviewControl", { ...more, ...invalid })).toThrow();
  t.call("reviewControl", more);
  const fourth = await t.idle();
  expect(fourth).toMatchObject({ round: 4, maxRounds: 4, maxSteps: 8, canExtend: true });
  expect(() => t.call("reviewControl", more)).toThrow();
  writeFileSync(join(String(fourth.workspace), "result.txt"), "external edit");
  expect(() => t.call("reviewControl", { ...more, epoch: fourth.controlEpoch, version: fourth.version })).toThrow();
  expect(t.turn).toHaveBeenCalledTimes(14);
});

it("preserves a saved limit on resume and rejects a superseded grant", { timeout: 20000 }, async () => {
  const t = fixture();
  reviews(t, [rejection(["still blocked"]), rejection(["still blocked"])]);
  const runId = t.send().id;
  t.call("pause", { runId });
  await expect.poll(() => t.state().version).toBeTruthy();
  t.db.prepare("UPDATE group_runs SET max_rounds=2, max_steps=4 WHERE id=?").run(runId);
  t.call("resume", { runId });
  const older = await t.idle();
  expect(older).toMatchObject({ round: 2, maxRounds: 2, canExtend: true });
  expect(t.turn).toHaveBeenCalledTimes(6);
  t.send();
  await t.idle();
  expect(() => t.call("reviewControl", {
    runId, action: "extend", version: older.version, epoch: older.controlEpoch,
  })).toThrow();
  expect(t.turn).toHaveBeenCalledTimes(8);
});

it.each(["error", "not_run"])("stores %s without authorizing a write or acceptance", async status => {
  const t = fixture();
  const runId = t.send().id;
  const first = await t.idle();
  const record = { runId, action: "test", epoch: first.controlEpoch, version: first.version, status, detail: "runner offline" };
  t.call("reviewControl", record);
  const waiting = t.state();
  expect(waiting).toMatchObject({ state: "awaiting_accept", test: { status, digest: first.version }, canExtend: false });
  expect(() => t.call("accept", { runId, version: first.version })).toThrow();
  expect(() => t.call("reviewControl", { ...record, status: "passed" })).toThrow();
  expect(t.turn).toHaveBeenCalledTimes(2);
  t.call("reviewControl", { ...record, epoch: waiting.controlEpoch, status: "passed", detail: "result.txt content verified" });
  t.call("accept", { runId, version: first.version });
  expect(t.state().state).toBe("accepted");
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

it("scopes desktop delivery to a single local message and deduplicates the command", async () => {
  const t = fixture();
  t.db.prepare("UPDATE group_members SET session_id='bound' WHERE agent_id='r'").run();
  const member = t.db.prepare("SELECT id FROM group_members WHERE agent_id='r'").get();
  const req = {mode:"chat", commandId:"cmd", body:"@Review hello", content:"@Review hello",
    desktopThread:"bound",desktopMember:member!.id};
  for (const change of [{_remoteWrite:true},{_remoteWrite:false},{mode:"review_once"},
    {desktopThread:"wrong"},{desktopMember:"other"},{mode:"repair_review"},
    {body:"@Dev @Review hello",content:"@Dev @Review hello"},{content:"quoted"}])
    expect(()=>t.send({...req,...change})).toThrow(/原会话/);
  const connect = vi.spyOn(codex.CodexWsClient,"connect").mockRejectedValue(new Error("offline"));
  const run = t.send(req);
  expect(t.send(req).id).toBe(run.id);
  expect(()=>t.send({...req,desktopThread:undefined})).toThrow(/标识/);
  expect((await t.idle()).state).toBe("failed");
  expect(connect).toHaveBeenCalledOnce();
  expect(t.turn).not.toHaveBeenCalled();
  expect(t.db.prepare("SELECT * FROM workspace_writers").all()).toHaveLength(0);
});

it("requires evidence for every previous finding when supplementing a selected review", {timeout:15000}, async () => {
  const t = fixture();
  writeFileSync(join(t.repo, "a.txt"), "selected");
  writeFileSync(join(t.repo, "b.txt"), "excluded");
  const issue = "a.txt:1 missing range guard";
  const resolve = (evidence: string) => ok(JSON.stringify({
    verdict:"approved", summary:"Checked", blocking:[], resolved:[{id:"B1", evidence}],
  }));
  t.turn.mockResolvedValueOnce(rejection([issue])).mockResolvedValueOnce(approved())
    .mockResolvedValueOnce(resolve("无")).mockResolvedValueOnce(resolve("PASS"))
    .mockResolvedValueOnce(resolve("a.txt:1 meets the clarified requirement"));
  const runId = t.send({mode:"review_once", content:"@Review inspect", version:t.call("preview").digest, sections:[0]}).id;
  let result = await t.idle();
  const version = result.version;
  for (const verdict of ["changes_required", "needs_info", "needs_info", "needs_info"]) {
    expect(result).toMatchObject({latestVerdict:verdict, version, findings:[{id:"B1", text:issue, opened:version}]});
    expect(() => t.call("accept", {runId, version})).toThrow();
    t.call("reviewControl", {runId, epoch:result.controlEpoch, action:"return", detail:"range is inclusive"});
    result = await t.idle();
    expect(t.turn.mock.calls.at(-1)![0].prompt).toContain(issue);
  }
  expect(result).toMatchObject({latestVerdict:"approved", findings:[{id:"B1", closed:{version, reviewer:expect.any(String)}}]});
  for (const [call] of t.turn.mock.calls) {
    expect(call).toMatchObject({readOnly:true, ephemeral:true});
    expect(call.prompt).not.toContain("excluded");
  }
  t.call("accept", {runId, version});
});

it("leaves findings and supplements for the original scope out of a new review selection", async () => {
  const t = fixture();
  writeFileSync(join(t.repo, "a.txt"), "first section");
  writeFileSync(join(t.repo, "b.txt"), "new section");
  const version = t.call("preview").digest;
  const issue = "first section is missing a case";
  t.turn.mockResolvedValueOnce(rejection([issue])).mockResolvedValueOnce(rejection([issue]));
  const runId = t.send({mode:"review_once", content:"check", version, sections:[0]}).id;
  t.call("reviewControl", {runId, epoch:(await t.idle()).controlEpoch, action:"return", detail:"old clarification"});
  t.call("reviewControl", {runId, epoch:(await t.idle()).controlEpoch, action:"takeover"});
  t.call("reviewControl", {runId, epoch:t.state().controlEpoch, action:"handback", version, sections:[1]});
  const fresh = await t.idle();
  expect(t.turn.mock.calls[2][0].prompt).toContain("new section");
  expect(t.turn.mock.calls[2][0].prompt).not.toMatch(/first section|old clarification/);
  expect(fresh).toMatchObject({latestVerdict:"approved", findings:[], blocking:[]});
  expect(t.call("state").messages).toContainEqual(expect.objectContaining({content:expect.stringContaining("未复核")}));
  t.call("accept", {runId,version:fresh.version});
});

it("keeps the named reviewer, role rules and original images throughout independent checks", {timeout:15000}, async () => {
  const t = fixture();
  t.db.prepare("UPDATE group_members SET prompt_mode='override', prompt_text='dev-only-rule' WHERE role='developer'").run();
  t.db.prepare(`INSERT INTO group_members
    (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
    VALUES ('second', ?, 'Second', 'code_reviewer', 'r', 'append', 'second-only-rule', '', 2, '')`).run((t.call("state").group as Data).id);
  const images = ["data:image/png;base64,AA=="];
  reviews(t, [rejection(["Missing guard"]), ok(JSON.stringify({verdict:"approved", summary:"Checked",
    blocking:[], resolved:[{id:"B1", evidence:"result.txt:1 guard verified"}]}))]);
  t.send({content:"@Dev @Second inspect the attached screenshot", images});
  const final = await t.idle();
  expect(final).toMatchObject({latestVerdict:"approved", findings:[{closed:{reviewer:"second"}}]});
  const calls = t.turn.mock.calls.map(([o]) => o);
  expect(calls.map(o=>o.readOnly)).toEqual([false,true,true,true,false,true]);
  for (const [i, call] of calls.entries()) {
    const byReviewer = [1,3,5].includes(i);
    expect(call.images).toEqual(images);
    expect(call.systemPrompt).toContain(byReviewer ? "second-only-rule" : "dev-only-rule");
    expect(call.systemPrompt).not.toContain(byReviewer ? "dev-only-rule" : "second-only-rule");
  }
});

it.each([
  ["d","openai_compat","available"], ["d","antigravity_cli","available"],
  ["r","deepseek_desktop","available"], ["r","acp_stdio","available"], ["r","codex_desktop","unavailable"],
])("checks %s on %s (%s) before creating a repair or attempting a write", (id, kind, status) => {
  const t = fixture();
  t.db.prepare("UPDATE agent_connections SET kind=?,status=? WHERE id=?").run(kind,status,id);
  expect(() => t.send()).toThrow(/连接|开发者|审查/);
  expect(t.turn).not.toHaveBeenCalled();
  expect(t.db.prepare("SELECT id FROM group_runs").all()).toEqual([]);
});

it("checks image support for the selected reviewer before the first development turn", () => {
  const t = fixture();
  t.db.prepare("UPDATE agent_connections SET kind='codex_cli' WHERE id='r'").run();
  expect(() => t.send({images:["data:image/png;base64,AA=="]})).toThrow("图片");
  expect(t.turn).not.toHaveBeenCalled();
});

it("keeps Antigravity development separate from project-free assessment and Codex review", {timeout:15000}, async () => {
  const t = fixture();
  t.db.prepare("UPDATE agent_connections SET kind='antigravity_desktop' WHERE id='d'").run();
  let writes = 0;
  const developer = vi.spyOn(antigravity,"runAntigravityDesktopTurn").mockImplementation(async o => {
    if (o.workspacePath) writeFileSync(join(o.workspacePath,"result.txt"),"revision " + ++writes);
    const reply = o.workspacePath ? "done" : position(o.prompt, "repair").reply;
    return {ok:true, reply, error:"", conversationId:"new", unconfirmed:false};
  });
  reviews(t, [rejection(["missing guard"]), ok(JSON.stringify({verdict:"approved", summary:"Checked",
    blocking:[], resolved:[{id:"B1", evidence:"result.txt:1 guard verified"}]}))]);
  t.send();
  const result = await t.idle();
  expect(result).toMatchObject({round:2, latestVerdict:"approved"});
  expect(developer.mock.calls.map(([o])=>[o.workspacePath, o.conversationId])).toEqual([
    [result.workspace,""], ["",""], [result.workspace,""],
  ]);
  expect(developer.mock.calls[1][0].prompt).toContain("missing guard");
  expect(t.turn.mock.calls.map(([o])=>o.readOnly && o.ephemeral)).toEqual([true,true,true]);
});

it("rejects placeholder test results and waiver reasons before acceptance", async () => {
  const t = fixture();
  const runId = t.send().id;
  const {controlEpoch:epoch, version} = await t.idle();
  for (const [status, detail] of [["passed","无。"],["passed","PASS"],["waived","DONE"],["failed","a..."],
    ["passed","\u3164".repeat(4)],["waived","PASS\u3164"],["failed","™!!!"]])
    expect(() => t.call("reviewControl", {runId, epoch, version, action:"test", status, detail})).toThrow("测试结果");
  expect(() => t.call("accept", {runId, version})).toThrow("测试");
  t.call("reviewControl", {runId, epoch, version, action:"test", status:"waived", detail:"仅修正说明文档中的错字"});
  t.call("accept", {runId,version});
  expect(t.state().state).toBe("accepted");
});

it("rechecks legacy placeholder test evidence at acceptance", async () => {
  const t = fixture();
  const runId = t.send().id;
  const {controlEpoch:epoch, version} = await t.idle();
  const payload = t.db.prepare("SELECT payload FROM run_checkpoints WHERE run_id=?").get(runId)?.payload;
  const point = JSON.parse(String(payload));
  point.test = {status:"passed", digest:version, detail:"PASS"};
  t.db.prepare("UPDATE run_checkpoints SET payload=? WHERE run_id=?").run(JSON.stringify(point),runId);
  expect(() => t.call("accept", {runId, version})).toThrow("测试");
  t.call("reviewControl", {runId, epoch, version, action:"test", status:"passed", detail:"3/3 PASS"});
  t.call("accept", {runId, version});
  expect(t.state().state).toBe("accepted");
});

it.each(["无","DONE"])("reopens legacy placeholder %j closures for a fresh review on the same fragments", async evidence => {
  const t = fixture();
  writeFileSync(join(t.repo, "a.txt"), "selected");
  const version = t.call("preview").digest;
  const runId = t.send({mode:"review_once", content:"check", version}).id;
  const review = await t.idle();
  const payload = t.db.prepare("SELECT payload FROM run_checkpoints WHERE run_id=?").get(runId)?.payload;
  const point = JSON.parse(String(payload));
  point.findings = [{id:"B1", text:"old blocker", opened:version, closed:{version, reviewer:"r", evidence}}];
  t.db.prepare("UPDATE run_checkpoints SET payload=? WHERE run_id=?").run(JSON.stringify(point),runId);
  expect(() => t.call("accept", {runId, version})).toThrow("核销");
  t.call("reviewControl",{runId, epoch:review.controlEpoch, action:"takeover"});
  writeFileSync(join(t.repo, "b.txt"), "unrelated");
  const changed = t.call("preview").digest;
  t.call("reviewControl",{runId, epoch:t.state().controlEpoch, action:"handback", version:changed, sections:[0]});
  expect((await t.idle()).latestVerdict).toBe("needs_info");
  const prompt = t.turn.mock.calls.at(-1)![0].prompt;
  expect(prompt).toContain("old blocker");
  expect(prompt).not.toContain("unrelated");
  const messages = t.call("state").messages as Data[];
  expect(messages.filter(m=>String(m.content).includes("已交还"))).toHaveLength(1);
  expect(messages.some(m=>String(m.content).includes("从暂停状态恢复"))).toBe(false);
});

it("rechecks reviewer availability between agreement and a new write", {timeout:15000}, async () => {
  const t = fixture();
  let writes = 0;
  t.turn.mockImplementation(async o => {
    if (o.systemPrompt?.startsWith("阻塞项核验")) {
      const developer = o.systemPrompt.includes("你是开发者");
      if (!developer) t.db.prepare("UPDATE agent_connections SET status='unavailable' WHERE id='r'").run();
      return position(o.prompt, developer ? "repair" : "accept");
    }
    if (o.readOnly) return rejection(["missing guard"]);
    writeFileSync(join(o.workspacePath,"result.txt"),"revision " + ++writes);
    return ok("done");
  });
  t.send();
  expect((await t.idle()).state).toBe("failed");
  expect(writes).toBe(1);
  expect(t.call("state").messages).toContainEqual(expect.objectContaining({content:expect.stringContaining("连接不可用")}));
});

it.each([
  "请修复 AgentRun 快照。仅修改 result.txt，不要修改其他文件。",
  "请修复快照。不能改变存储或恢复格式。",
  "Please fix the snapshot. Do not change the storage or restore format.",
  "Please fix the snapshot bug. Do not modify other files.",
  "只改 result.txt，禁止改动其它文件。",
])("keeps an explicit chat edit within the existing roles: %s",async text=>{
  const t=fixture();
  const content="@Dev、@Review "+text;
  t.send({mode:"chat",content});
  expect(await t.idle()).toMatchObject({mode:"chat",state:"accepted"});
  expect(t.turn.mock.calls.map(([call])=>call.readOnly)).toEqual([false,true]);
  expect(t.turn.mock.calls[0][0].prompt).toContain(text);
});

it.each([
  "不要修改其他文件，先分析失败原因。",
  "请分析这个修复建议，不要修改其他文件。",
  "修改建议有哪些？禁止改动其他文件。",
  "修复方案先讨论。不要修改其他文件。",
  "Fix options? Do not change other files.",
  "先只读调查，修复问题时不要修改其他文件。",
  "请修复快照，不要修改其他文件。先不要修改。",
  "不要修改其他文件。\n> 请修复快照",
  "不要修改其他文件。\n```\n请修改文件\n```",
  "Discuss the fix. Do not edit unrelated files.",
  "Do not modify other files. Do not edit this file either.",
  "不能改变存储或恢复格式，请给出修复建议。",
  "不能改变存储格式。\n> 请修复快照",
  "请修复快照。不能改变恢复格式。先不要修改。",
  "请修复快照。禁止修改文件。",
  "请修复快照。不能改变存储格式或修改代码。",
  "请修复快照。不能改变存储格式，仅读取，禁止写入。",
  "Discuss the fix. Do not change the storage format.",
  "Please fix it. Do not change the storage format. Do not write.",
])("never treats the exclusion itself as an edit request: %s",async text=>{
  const t=fixture();
  for (const mode of ["chat","repair_review"]) {
    t.send({mode,content:"@Dev "+text});
    expect((await t.idle()).mode).toBe("chat");
    expect(t.turn.mock.calls.at(-1)?.[0]).toMatchObject({readOnly:true,ephemeral:true});
  }
  expect(t.turn).toHaveBeenCalledTimes(2);
});

it("does not upgrade a read-only mobile chat with a scoped edit instruction", async()=>{
  const t = fixture();
  t.send({mode:"chat",content:"@Dev 请修复快照，禁止改动其他文件。不能改变存储格式。",_remoteWrite:false});
  expect((await t.idle()).state).toBe("accepted");
  expect(t.turn.mock.calls.map(([call])=>call.readOnly)).toEqual([true]);
});

it.each([
  "修正减法错误，双方只读核验方案达成一致后再返修",
  "请修复后独立复审。不能改变存储或恢复格式。只改 result.txt，不要修改其他文件。",
  "请修复快照，禁止修改现有快照格式。",
  "Fix the snapshot bug. Do not change the storage or recovery format.",
  "修复问题，禁止改动其他文件，审查者只读复审",
  "Fix this bug. Do not modify unrelated files. Use a read-only reviewer.",
])("keeps scoped verification in repair and review: %s",async text=>{
  const t = fixture();
  t.send({content:"@Dev @Review "+text});
  expect(await t.idle()).toMatchObject({mode:"repair_review",state:"awaiting_accept"});
  expect(t.turn.mock.calls.map(([call])=>call.readOnly)).toEqual([false,true]);
  expect(t.turn.mock.calls[0][0].prompt).toContain(text);
});

it.each([
  "请@Review 确认下问题原因",
  "@Review 请修复快照。不能改变恢复格式。",
  "@Dev 先不要修改，只调查",
  "@Dev 分析修复办法，审查者只读，先不要修改",
  "@Dev 只读调查修复问题",
])("keeps an inquiry isolated from repair writers: %s",async content=>{
  const t = fixture();
  const receipt = t.call("send",{mode:"repair_review",content});
  expect(receipt.targets).toEqual([content.includes("@Review") ? "Review" : "Dev"]);
  expect((await t.idle()).mode).toBe("chat");
  expect(t.turn).toHaveBeenCalledTimes(1);
  expect(t.turn.mock.calls[0][0]).toMatchObject({ephemeral:true,readOnly:true,workspacePath:t.repo});
});

it("never broadens an unresolved adjacent invitation into a broadcast",()=>{
  const t = fixture();
  expect(()=>t.send({mode:"team",content:"/讨论 请@Missing 核对"})).toThrow("没有匹配");
  expect(t.turn).not.toHaveBeenCalled();
});

it("recovers a pending review after another chat and cosmetic settings changes",async()=>{
  const t = fixture();
  writeFileSync(join(t.repo,"note.txt"), "sample");
  const version = t.call("preview").digest;
  const runId = t.send({mode:"review_once",content:"@Review inspect",version}).id;
  await t.idle();
  const group = t.call("state").group as Data;
  updateGroup(t.dir,{...group,description:"new label"});
  t.send({mode:"chat",content:"@Review follow up"});
  expect((await t.idle()).id).not.toBe(runId);
  expect(t.call("state").pendingRuns).toMatchObject([{id:runId}]);
  expect(t.call("state",{pendingRunId:runId}).activeRun).toMatchObject({id:runId,state:"awaiting_accept"});
  expect(t.call("state",{pendingRunId:runId,_remoteWrite:false}).pendingRuns).toBeUndefined();
  t.call("accept",{runId,version});
  expect(t.call("state").pendingRuns).toEqual([]);
});

it("runs the approved version's local test command and requires nonempty results",async()=>{
  const t = fixture();
  t.turn.mockImplementationOnce(async o=>{
    writeFileSync(join(o.workspacePath,"release.test.js"),"require('node:test')('sum',()=>require('node:assert').equal(1+2,3));\n");
    return ok("added test");
  });
  const runId = t.send().id;
  const run = await t.idle();
  const request = {action:"autoTest",runId,epoch:run.controlEpoch,version:run.version,command:run.testCommand,_desktop:true};
  expect(run.testCommand).toBe("node --test --test-reporter=tap");
  expect(()=>t.call("reviewControl",{...request,_remoteWrite:true})).toThrow("桌面");
  expect(()=>t.call("reviewControl",{...request,command:"anything"})).toThrow("命令");
  t.call("reviewControl",request);
  const tested = await t.idle();
  expect(tested.test).toMatchObject({source:"automatic",status:"passed",digest:run.version,exitCode:0});
  t.call("accept",{runId,version:run.version});
});

it.each([
  ["no tests", "require('node:test').skip('later',()=>{});", "error"],
  ["failed", "require('node:test')('check',()=>require('node:assert').fail());", "failed"],
  ["changed tree", "require('node:test')('check',()=>require('node:fs').writeFileSync('extra.txt','changed'));", undefined],
])("does not accept automatic testing with %s",async (_label,content,status)=>{
  const t = fixture();
  t.turn.mockImplementationOnce(async o=>{
    writeFileSync(join(o.workspacePath,"release.test.js"),content!);
    return ok("added test");
  });
  const runId = t.send().id;
  const run = await t.idle();
  t.call("reviewControl",{action:"autoTest",runId,epoch:run.controlEpoch,version:run.version,command:run.testCommand,_desktop:true});
  const tested = await t.idle();
  if (status) expect(tested.test).toMatchObject({source:"automatic",status,digest:run.version});
  else expect(tested.test).toBeUndefined();
  expect(()=>t.call("accept",{runId,version:run.version})).toThrow();
});

it("requires an explicit remote section selection and reconciles a missing mobile receipt", async()=>{
  const t = fixture();
  writeFileSync(join(t.repo,"a.txt"),"A");
  writeFileSync(join(t.repo,"b.txt"),"B");
  const version = t.call("preview").digest;
  const mobile = {mode:"review_once",content:"@Review inspect",version,_remoteWrite:false,commandId:"mobile-test"};
  expect(()=>t.call("send",{...mobile,sections:[0],mentionIds:[]})).toThrow("点名");
  expect(()=>t.call("send",{...mobile,sections:[0],expectedScope:-1})).toThrow("权限");
  expect(()=>t.call("send",mobile)).toThrow("片段");
  expect(t.call("state",{_remoteWrite:false,receiptId:mobile.commandId}).receipt).toBe(false);
  t.call("send",{...mobile,sections:[0]});
  await t.idle();
  expect(t.call("state",{_remoteWrite:false,receiptId:mobile.commandId}).receipt).toBe(true);
  t.call("send",{...mobile,sections:[0]});
  expect(t.turn).toHaveBeenCalledTimes(1);
  expect(t.turn.mock.calls[0][0].prompt).not.toContain("b.txt");
});

it("searches whole group history with literal filters and bounded context, excluding revised turns",()=>{
  const t=fixture();
  const groupId=String((t.call("state").group as Data).id);
  const other=String(t.group(""));
  const add=t.db.prepare(`INSERT INTO group_messages(id,group_id,sender_kind,member_name,content,created_at,updated_at)
    VALUES (?,?,'user','River',?,'1','1')`);
  t.db.exec("BEGIN");
  for(let n=0;n<180;n++) add.run("m"+n,groupId,"fact "+n+(n===7?" 100%_":""));
  add.run("txt",other,"other 100%_");
  t.db.exec("COMMIT");
  const page=t.call("search",{query:"RIVER"});
  expect(page.hasMore).toBe(true);
  const rows=page.messages as Data[];
  expect(rows).toHaveLength(30);
  expect(rows[0].id).toBe("m179");
  const before=rows.at(-1)?.cursor;
  expect((t.call("search",{query:"river",before}).messages as Data[])[0].id).toBe("m149");
  const needle={query:"100%_"};
  expect(t.call("search",needle).messages).toMatchObject([{id:"m7"}]);
  const anchor={...needle,anchor:"m7"};
  const context=t.call("search",anchor).messages as Data[];
  expect(context.map(m=>m.id)).toEqual(Array.from({length:13},(_,i)=>"m"+(i+1)));
  expect(()=>t.call("search",{...needle,anchor:"txt"})).toThrow();
  t.db.prepare("INSERT INTO turn_revisions VALUES ('group',?,'m7','m7','','withdraw','1')").run(groupId);
  expect(t.call("search",needle).messages).toEqual([]);
  expect(()=>t.call("search",anchor)).toThrow("已变更");
  expect(()=>t.call("search",{...needle,_remoteWrite:true})).toThrow();
});
