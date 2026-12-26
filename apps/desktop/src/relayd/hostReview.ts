import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { withDb, validText, type Data } from "./db.js";
import { assertVersion, selectSections, snapshot } from "./reviewEvidence.js";
import { buildExecutionPrompt, resolveRole } from "./roles.js";
import { resolveCodexSocket, runCodexDesktopTurn } from "./nativeCodex.js";

type Request = {
  id:string; owner:string; workspace:string; requirement:string; digest:string;
  state:string; report:string; seen:number; delivered:number;
};
const active = new Map<string,AbortController>();
function store(dir:string) {
  return withDb(dir, db => {
    db.exec(`CREATE TABLE IF NOT EXISTS host_reviews (
      id TEXT PRIMARY KEY, owner TEXT UNIQUE NOT NULL, workspace TEXT NOT NULL,
      requirement TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL,
      report TEXT DEFAULT '', seen INTEGER DEFAULT 0, delivered INTEGER DEFAULT 0
    )`);
    return db;
  });
}

export function recoverHostReviews(dir:string) {
  store(dir).prepare("UPDATE host_reviews SET state='failed', report='后台重启，审查中断' WHERE state='running'").run();
}

export function stopHostReviews() {
  for (const controller of active.values()) controller.abort();
}

export function hostReview(dir:string,method:string,p:Data):Data {
  const db = store(dir);
  if (["review.request","review.ack"].includes(method)) {
    const token = validText(p.token,128);
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("无效的来源凭据");
    const owner = createHash("sha256").update(token).digest("hex");
    const prior = db.prepare("SELECT * FROM host_reviews WHERE owner=?").get(owner) as Request | undefined;
    if (method === "review.ack") {
      if (!prior || prior.id !== p.id || !["done","failed","declined"].includes(prior.state))
        throw new Error("无法确认此回执");
      db.prepare("UPDATE host_reviews SET delivered=1 WHERE id=?").run(prior.id);
      return {ok:true};
    }
    const workspace = realpathSync(validText(p.workspace,4096));
    const requirement = validText(p.requirement,8000);
    if (prior) {
      if (p.expectedDigest !== undefined && p.expectedDigest !== prior.digest)
        throw new Error("请求与预授权的审查版本不符");
      if (workspace !== prior.workspace || requirement !== prior.requirement)
        throw new Error("请求标识冲突，请为新任务使用新标识");
      if (prior.delivered) return {id:prior.id,state:"delivered"};
      return {id:prior.id,state:prior.state,report:prior.report};
    }
    const version = snapshot(workspace);
    if (p.expectedDigest !== undefined && p.expectedDigest !== version.digest)
      throw new Error("当前改动与预授权的审查版本不符");
    const id = randomUUID();
    db.prepare("INSERT INTO host_reviews (id,owner,workspace,requirement,digest,state) VALUES (?,?,?,?,?,'pending')")
      .run(id,owner,workspace,requirement,version.digest);
    return {id,state:"pending"};
  }

  if (method === "review.next") {
    const item = db.prepare("SELECT id,workspace,requirement,state,report FROM host_reviews WHERE seen=0 ORDER BY rowid LIMIT 1").get();
    return {item:item ?? null};
  }
  const item = db.prepare("SELECT * FROM host_reviews WHERE id=?").get(validText(p.id,128)) as Request | undefined;
  if (!item) throw new Error("没有此审查");
  if (method === "review.close") {
    if (["pending","running"].includes(item.state)) {
      active.get(item.id)?.abort();
      db.prepare("UPDATE host_reviews SET state='declined',report='用户已取消' WHERE id=?").run(item.id);
    }
    db.prepare("UPDATE host_reviews SET seen=1 WHERE id=?").run(item.id);
    return {ok:true};
  }
  if (item.state !== "pending" || !["review.scope","review.approve"].includes(method))
    throw new Error("审查状态已变化");
  const version = snapshot(item.workspace);
  if (version.digest !== item.digest) throw new Error("申请后改动已变化，请取消并重新申请");
  if (method === "review.scope") return {sections:version.sections};
  const chosen = selectSections(version,p.sections);
  const socketPath = resolveCodexSocket();
  if (!socketPath) throw new Error("请先连接本机 Codex");
  const workspacePath = join(dir,"reviews",item.id);
  mkdirSync(workspacePath,{recursive:true,mode:0o700});
  const systemPrompt = buildExecutionPrompt(resolveRole(dir,"code_reviewer"));
  const signal = new AbortController();
  const change = db.prepare("UPDATE host_reviews SET state='running' WHERE id=? AND state='pending'").run(item.id);
  if (!change.changes) throw new Error("已启动审查");
  active.set(item.id,signal);
  const finish = (state:string,report:string) => db.prepare(
    "UPDATE host_reviews SET state=?, report=? WHERE id=? AND state='running'").run(state,report,item.id);
  void runCodexDesktopTurn({
    readOnly:true,ephemeral:true,workspacePath,systemPrompt,socketPath,signal:signal.signal,
    threadTitle:"Relay · 独立审查",
    prompt:"仅审查以下片段，禁止使用外部文件，清楚列出未验证项。原始要求：\n"+item.requirement+"\n差异：\n"+chosen.diff,
  }).then(result=>{
    if (signal.signal.aborted) return;
    if (!result.ok) throw new Error(result.error);
    assertVersion(item.workspace,chosen);
    finish("done",result.reply);
  }).catch(err=>{
    if (!signal.signal.aborted) finish("failed",String(err));
  }).finally(()=>active.delete(item.id));
  return {ok:true};
}
