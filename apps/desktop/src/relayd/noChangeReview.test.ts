import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { chatDispatch, ensureChatTables, recoverStaleRuns } from "./chat.js";
import { closeDatabase, openDatabase, type Data } from "./db.js";
import { createGroup } from "./groups.js";
import * as antigravity from "./nativeAntigravity.js";
import * as codex from "./nativeCodex.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    closeDatabase(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

const initial = "limit=20\n";
const requirement = "Investigate the existing limit before changing it";
const answer = "Inspected limits.txt at HEAD.\nThe configured limit is 20. No files were modified.";
const marker = "【无差异报告复核】";
const ok = (reply: string) => ({ok:true, reply, error:"", threadId:""});
const report = (outcome: string, evidence = "limits.txt:1 sets limit=20 at the checked revision") =>
  ok(JSON.stringify({outcome, summary:"Checked the configured limit against the request", evidence}));
const patchApproval = ok(JSON.stringify({verdict:"approved", summary:"Checked limits.txt:1", blocking:[], resolved:[]}));

function git(cwd: string, ...args: string[]) {
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgsign=false", ...args], {cwd, stdio:"pipe"});
}

function fixture(outcome = "investigation") {
  const dir = mkdtempSync(join(tmpdir(), "relay-report-"));
  dirs.push(dir);
  const repo = join(dir, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q");
  git(repo, "config", "core.excludesFile", join(dir, "no-global-excludes"));
  writeFileSync(join(repo, "limits.txt"), initial);
  git(repo, "add", "limits.txt");
  git(repo, "commit", "-qm", "base");
  const db = openDatabase(dir);
  ensureChatTables(db);
  for (const id of ["dev", "review"]) {
    db.prepare(`INSERT INTO agent_connections
      (id,name,kind,endpoint,model,status,detail,checked_at,created_at)
      VALUES (?,?,'codex_desktop','fixture','','available','','','')`).run(id, id);
  }
  const groupId = createGroup(dir, {
    name:"Report", workspacePath:repo, members:[
      {displayName:"Dev", agentId:"dev", role:"developer"},
      {displayName:"Review", agentId:"review", role:"code_reviewer"},
    ],
  }).id;
  vi.spyOn(codex, "resolveCodexSocket").mockReturnValue("fixture");
  const turn = vi.spyOn(codex, "runCodexDesktopTurn").mockImplementation(async o =>
    o.readOnly ? report(outcome) : ok(answer));
  const call = (method: string, args: Data = {}) => chatDispatch(dir, "chat." + method, {groupId, ...args});
  const send = () => String((call("send", {mode:"repair_review", content:"@Dev @Review " + requirement}).run as Data).id);
  const state = () => call("state").activeRun as Data;
  const messages = () => call("state").messages as Data[];
  const idle = async () => {
    await expect.poll(() => state().state, {timeout:8000}).not.toBe("running");
    return state();
  };
  const control = (action: string, args: Data = {}) =>
    call("reviewControl", {runId:state().id, epoch:state().controlEpoch, action, ...args});
  const accept = (version: unknown) => call("accept", {runId:state().id, version});
  return {dir, db, repo, turn, call, send, state, messages, idle, control, accept};
}

it.each([
  ["investigation", "approved"], ["no_change_needed", "approved"],
  ["repair_incomplete", "needs_info"], ["needs_info", "needs_info"],
])("records a separate %s decision and enforces its acceptance rules", async (outcome, latestVerdict) => {
  const t = fixture(outcome);
  t.send();
  const final = await t.idle();
  expect(final).toMatchObject({state:"awaiting_accept", reportOutcome:outcome, latestVerdict,
    latestDiff:"", canExtend:false, steps:[
      {memberName:"Dev", status:"succeeded"}, {memberName:"Review", status:"succeeded"},
    ]});
  expect(final.version).toBeTruthy();
  expect(final.test).toBeUndefined();
  expect(final.workspace).not.toBe(t.repo);
  expect(t.turn).toHaveBeenCalledTimes(2);
  const [review] = t.turn.mock.calls[1];
  expect(review).toMatchObject({readOnly:true, ephemeral:true, workspacePath:final.workspace});
  expect(review.threadId).toBeFalsy();
  expect(review.prompt).toContain(marker);
  expect(review.prompt).toContain(requirement);
  expect(review.prompt).toContain(JSON.stringify(answer));
  expect(review.outputSchema).toMatchObject({required:expect.arrayContaining(["outcome","summary","evidence"])});
  expect(t.messages()).toContainEqual(expect.objectContaining({memberName:"Dev", content:answer, diffText:""}));
  expect(() => t.control("test", {version:final.version, status:"passed", detail:"limits.txt checked"})).toThrow();
  expect(() => t.accept("different-version")).toThrow();
  if (latestVerdict === "approved") {
    closeDatabase(t.dir);
    t.accept(final.version);
    expect(t.state()).toMatchObject({state:"accepted", reportOutcome:outcome});
  } else {
    expect(() => t.accept(final.version)).toThrow();
    expect(t.state().state).toBe("awaiting_accept");
  }
});

it("resumes the saved Antigravity report with only a fresh Codex review after restart", async () => {
  const t = fixture();
  t.db.prepare("UPDATE agent_connections SET kind='antigravity_desktop' WHERE id='dev'").run();
  const developer = vi.spyOn(antigravity, "runAntigravityDesktopTurn").mockImplementation(async o => {
    o.beforeSend?.("fixture", 0, "fixture-digest");
    return {ok:true, reply:answer, error:"", conversationId:"fixture", unconfirmed:false};
  });
  const runId = t.send();
  t.call("pause", {runId});
  await expect.poll(() => t.state().version).toBeTruthy();
  expect(t.turn).not.toHaveBeenCalled();
  closeDatabase(t.dir);
  recoverStaleRuns(t.dir);
  expect(t.state().state).toBe("paused");
  t.call("resume", {runId});
  const result = await t.idle();
  expect(result).toMatchObject({reportOutcome:"investigation", latestVerdict:"approved"});
  expect(developer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    workspacePath:result.workspace, prompt:expect.stringContaining(JSON.stringify({root:result.workspace})),
  }));
  expect(developer.mock.calls[0][0].prompt).not.toContain(t.repo);
  expect(t.turn.mock.calls[0][0].prompt).not.toContain(String(result.workspace));
  expect(t.turn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    readOnly:true, ephemeral:true, prompt:expect.stringContaining(JSON.stringify(answer)),
  }));
  t.accept(result.version);
});

it.each(["placeholder evidence", "patch approval"])("rejects %s on a report", async invalid => {
  const t = fixture();
  t.turn.mockResolvedValueOnce(ok(answer)).mockResolvedValueOnce(
    invalid === "patch approval" ? patchApproval : report("no_change_needed", "ＰＡＳＳ"));
  t.send();
  const result = await t.idle();
  expect(t.turn.mock.calls[1][0].prompt).toContain(marker);
  expect(result).toMatchObject({state:"awaiting_accept", latestVerdict:"needs_info", reportOutcome:"needs_info"});
  expect(() => t.accept(result.version)).toThrow();
});

it("requires both original messages and an unchanged workspace and baseline at acceptance", async () => {
  const t = fixture();
  t.send();
  const {version, workspace, latestVerdict} = await t.idle();
  expect(latestVerdict).toBe("approved");
  const replaceAnswer = t.db.prepare("UPDATE group_messages SET content=? WHERE id=?");
  const agents = t.messages().filter(m => m.senderKind === "agent");
  expect(agents.map(m => m.memberName)).toEqual(["Dev", "Review"]);
  for (const message of agents) {
    expect(replaceAnswer.run("different findings", String(message.id)).changes).toBe(1);
    expect(() => t.accept(version)).toThrow("报告");
    replaceAnswer.run(String(message.content), String(message.id));
  }
  const path = join(String(workspace), "limits.txt");
  writeFileSync(path, "limit=9\n");
  expect(() => t.accept(version)).toThrow("版本");
  writeFileSync(path, initial);
  git(String(workspace), "commit", "--allow-empty", "-qm", "new base");
  expect(() => t.accept(version)).toThrow("版本");
  expect(t.state().state).toBe("awaiting_accept");
});

it.each(["workspace", "binding"])("discards a review if the %s changes during the read-only turn", async target => {
  const t = fixture();
  t.turn.mockResolvedValueOnce(ok(answer)).mockImplementationOnce(async o => {
    if (target === "workspace") writeFileSync(join(o.workspacePath, "untracked.txt"), "late edit");
    else t.db.prepare("UPDATE agent_connections SET endpoint='replacement' WHERE id='review'").run();
    return report("investigation");
  });
  t.send();
  const result = await t.idle();
  expect(t.turn).toHaveBeenCalledTimes(2);
  expect(result.state).toBe("failed");
  expect(result.latestVerdict).not.toBe("approved");
  expect(() => t.accept(result.version)).toThrow();
});

it.each([
  [".env", "SAMPLE=fixture", "敏感文件"], ["binary.dat", "data\0bytes", "非文本"],
])("retains the full developer answer when the snapshot rejects %s", async (file, content, reason) => {
  const t = fixture();
  const full = "Details\n" + "source reference ".repeat(500) + "\nEnd of investigation.";
  t.turn.mockImplementationOnce(async o => {
    writeFileSync(join(o.workspacePath, file), content);
    return ok(full);
  });
  t.send();
  const result = await t.idle();
  expect(result.state).toBe("failed");
  expect(result.reportOutcome).toBeFalsy();
  expect(t.turn).toHaveBeenCalledTimes(1);
  expect(t.messages()).toContainEqual(expect.objectContaining({memberName:"Dev", content:full}));
  expect(t.messages().some(m => String(m.error).includes(reason))).toBe(true);
  expect(() => t.accept(result.version)).toThrow();
});

it("binds a supplemental report to a new version even if the repository is unchanged", async () => {
  const t = fixture("needs_info");
  t.send();
  const first = await t.idle();
  const detail = "Confirm the limit applies to batch exports.";
  const revised = "Batch exports read limits.txt:1 and stop after 20 rows.";
  t.turn.mockResolvedValueOnce(ok(revised)).mockResolvedValueOnce(report("investigation"));
  t.control("return", {detail});
  const next = await t.idle();
  expect(next).toMatchObject({reportOutcome:"investigation", latestVerdict:"approved"});
  expect(t.turn.mock.calls.map(([o]) => o.readOnly)).toEqual([false,true,false,true]);
  for (const [o] of t.turn.mock.calls.slice(2)) {
    expect(o.prompt).toContain(requirement);
    expect(o.prompt).toContain(detail);
  }
  expect(t.turn.mock.calls[3][0].prompt).toContain(revised);
  expect(next.version).not.toBe(first.version);
  expect(() => t.accept(first.version)).toThrow();
  t.accept(next.version);
});

it("rechecks an unchanged handback without repeating the developer turn or reusing approval", async () => {
  const t = fixture();
  t.send();
  const first = await t.idle();
  expect(first.latestVerdict).toBe("approved");
  t.control("takeover");
  expect(() => t.accept(first.version)).toThrow();
  t.turn.mockResolvedValueOnce(report("needs_info"));
  t.control("handback");
  expect(await t.idle()).toMatchObject({
    state:"awaiting_accept", latestVerdict:"needs_info", reportOutcome:"needs_info",
  });
  expect(t.turn.mock.calls.map(([o]) => o.readOnly)).toEqual([false,true,true]);
  expect(t.turn.mock.calls[2][0].prompt).toContain(JSON.stringify(answer));
  expect(() => t.accept(first.version)).toThrow();
});

it.each(["return","handback"])("restores patch-only review and test gates after %s with edits", async action => {
  const t = fixture("repair_incomplete");
  t.send();
  const first = await t.idle();
  expect(first.reportOutcome).toBe("repair_incomplete");
  const edit = () => writeFileSync(join(String(first.workspace), "limits.txt"), "limit=25\n");
  if (action === "handback") {
    t.control("takeover");
    edit();
  } else {
    t.turn.mockImplementationOnce(async () => { edit(); return ok("developer patch notes"); });
  }
  t.turn.mockResolvedValueOnce(patchApproval);
  t.control(action, {detail:"Increase the limit to 25"});
  const next = await t.idle();
  expect(next.reportOutcome).toBeFalsy();
  expect(next.latestVerdict).toBe("approved");
  expect(next.latestDiff).toContain("+limit=25");
  const [review] = t.turn.mock.calls.at(-1)!;
  expect(review).toMatchObject({readOnly:true, ephemeral:true});
  expect(review.prompt).toContain("+limit=25");
  expect(review.prompt).not.toContain(marker);
  expect(review.prompt).not.toMatch(/Inspected limits|developer patch notes/);
  expect(() => t.accept(next.version)).toThrow("测试");
  t.control("test", {version:next.version, status:"passed", detail:"Exported 25 rows"});
  t.accept(next.version);
  expect(readFileSync(join(t.repo, "limits.txt"), "utf8")).toBe(initial);
});

it.each(["return", "blocker"])("never converts a cleared patch to a report after %s", {timeout:15000}, async reason => {
  const t = fixture();
  const blocker = "limits.txt:1 exceeds the allowed maximum";
  let writes = 0;
  t.turn.mockImplementation(async o => {
    if (!o.readOnly) {
      writeFileSync(join(o.workspacePath, "limits.txt"), ++writes === 1 ? "limit=99\n" : initial);
      return ok(writes === 1 ? "Changed the limit." : "Reverted to the original value.");
    }
    if (o.prompt.includes(marker)) return report("no_change_needed");
    if (o.systemPrompt?.startsWith("阻塞项核验")) {
      const developer = o.systemPrompt.includes("你是开发者");
      return ok(JSON.stringify({version:t.state().version, items:[{id:"B1",
        decision:developer ? "repair" : "accept", evidence:"limits.txt:1 exceeds 25",
        ...(developer ? {plan:"Set the limit to 25 and rerun the export"} : {}),
      }]}));
    }
    return reason === "return" ? patchApproval : ok(JSON.stringify({
      verdict:"changes_required", summary:"Excessive limit", blocking:[blocker], resolved:[],
    }));
  });
  t.send();
  if (reason === "return") {
    expect((await t.idle()).latestVerdict).toBe("approved");
    t.control("return", {detail:"Use a smaller value"});
  }
  const result = await t.idle();
  expect(writes).toBe(2);
  expect(t.turn.mock.calls.some(([o]) => o.prompt.includes(marker))).toBe(false);
  expect(result.reportOutcome).toBeFalsy();
  expect(t.messages()).toContainEqual(expect.objectContaining({content:"Reverted to the original value."}));
  if (reason === "blocker") expect(result.findings).toEqual([{id:"B1", text:blocker, opened:expect.any(String)}]);
  expect(() => t.accept(result.version)).toThrow();
});

it("still requires an explicitly previewed difference for review-only requests", () => {
  const t = fixture();
  expect(() => t.call("preview")).toThrow("没有可审查");
  expect(() => t.call("send", {mode:"review_once", content:"@Review inspect"})).toThrow("没有可审查");
  expect(t.turn).not.toHaveBeenCalled();
});

it.each([true, false])("distinguishes Codex CLI final output from JSONL progress, final file=%s", async present => {
  const t = fixture();
  const binary = join(t.dir, "test-codex");
  const final = "  limits.txt:1 sets the limit to 20.\n";
  writeFileSync(binary, `#!/usr/bin/env node
const args = process.argv.slice(2);
console.log(JSON.stringify({type:"thread.started",thread_id:"synthetic"}));
console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"In progress"}}));
if (${present}) {
  console.log(JSON.stringify({type:"item.completed",item:{type:"command_execution",output:"x".repeat(2200000)}}));
  require("node:fs").writeFileSync(args[args.indexOf("-o")+1],${JSON.stringify(final)});
}
console.log(JSON.stringify({type:"turn.completed"}));
`, {mode:0o755});
  t.db.prepare("UPDATE agent_connections SET kind='codex_cli',endpoint=? WHERE id='dev'").run(binary);
  t.send();
  const run = await t.idle();
  if (!present) {
    expect(run.state).toBe("failed");
    expect(t.turn).not.toHaveBeenCalled();
    expect(JSON.stringify(t.messages())).not.toContain("thread.started");
    return;
  }
  expect(run.reportOutcome).toBe("investigation");
  expect(t.messages()).toContainEqual(expect.objectContaining({memberName:"Dev", content:final}));
  expect(t.turn.mock.calls[0][0].prompt).toContain(JSON.stringify(final));
});

it.each([true,false])("recovers only review after a terminal clipped result (diff=%s)",async patch=>{
  const t = fixture();
  t.db.prepare("UPDATE agent_connections SET kind='antigravity_desktop' WHERE id='dev'").run();
  const partial = answer.slice(0,35);
  const developer = vi.spyOn(antigravity,"runAntigravityDesktopTurn").mockImplementation(async opts=>{
    opts.beforeSend?.("fixture",0,"fixture-digest");
    if (patch) writeFileSync(join(opts.workspacePath,"limits.txt"),"limit=21\n");
    return {ok:false,reply:partial,truncated:true,error:"clipped",unconfirmed:false,conversationId:"fixture"};
  });
  const runId = t.send();
  const failed = await t.idle();
  expect(failed.state).toBe("failed");
  expect(t.turn).not.toHaveBeenCalled();
  const retry = failed.retryReview as Data;
  expect(retry.kind).toBe(patch?"diff":"report");
  const params = {runId,action:"retryReview",epoch:failed.controlEpoch,version:retry.stamp,_desktop:true,detail:answer};
  expect(()=>t.call("reviewControl",{...params,_desktop:false})).toThrow("桌面");
  if (!patch) expect(()=>t.call("reviewControl",{...params,detail:partial})).toThrow("完整答复");
  const path = join(String(failed.workspace),"limits.txt");
  const old = readFileSync(path);
  writeFileSync(path,"unexpected\n");
  expect(()=>t.call("reviewControl",params)).toThrow("工作树已变化");
  writeFileSync(path,old);
  if (patch) t.turn.mockResolvedValueOnce(patchApproval);
  t.call("reviewControl",params);
  const reviewed = await t.idle();
  expect(reviewed).toMatchObject({state:"awaiting_accept",latestVerdict:"approved"});
  expect(developer).toHaveBeenCalledTimes(1);
  expect(t.turn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({readOnly:true,ephemeral:true}));
  expect(t.turn.mock.calls[0][0].prompt).toContain(patch?"+limit=21":"用户从原应用补交");
  expect(t.messages()).toContainEqual(expect.objectContaining({status:"failed",content:partial}));
  expect(t.messages().filter(m=>String(m.content).includes("仅重试独立审查"))).toHaveLength(1);
  expect(t.messages().some(m=>String(m.content).includes("从暂停状态恢复"))).toBe(false);
  if (!patch) t.call("accept",{runId,version:reviewed.version});
});

it("retries the failed independent reviewer without dispatching the writer again",async()=>{
  const t = fixture();
  t.turn.mockResolvedValueOnce(ok(answer)).mockResolvedValueOnce({...ok(""),ok:false,error:"disconnected"});
  const runId = t.send();
  const failed = await t.idle();
  expect(failed.retryReview).toMatchObject({kind:"review"});
  t.call("reviewControl",{runId,action:"retryReview",epoch:failed.controlEpoch,version:failed.version,_desktop:true});
  expect((await t.idle()).latestVerdict).toBe("approved");
  expect(t.turn.mock.calls.map(([o])=>o.readOnly)).toEqual([false,true,true]);
});
