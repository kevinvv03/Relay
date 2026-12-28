import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { ensureChatTables } from "./chat.js";
import { withDb, withTx, validText, type Data } from "./db.js";
import { availableRoot } from "./workspaceWriters.js";

const execute = promisify(execFile);
const validId = /^[A-Za-z0-9_-]{1,64}$/;
const timeout = 5000;
const prefix = ["--no-optional-locks","-c","core.fsmonitor=false"];
const changed = "工作树已变化，请重新检查";
const unreadable = "无法核对 Git 工作树，请保留";

function worktrees(dir:string) {
  const path=join(realpathSync.native(dir),"worktrees");
  if (existsSync(path) && (!lstatSync(path).isDirectory() || realpathSync.native(path)!==path))
    throw Error("工作树目录已变化");
  return path;
}

function owner(db:DatabaseSync,dir:string,id:string) {
  if (!validId.test(id)) throw Error(changed);
  const path=join(worktrees(dir),id);
  const row=db.prepare(`SELECT g.name, g.workspace_path AS project,r.state,r.mode,r.control_epoch AS epoch,
      substr(r.requirement,1,96) AS title,r.created_at AS created,
      json_extract(c.payload,'$.workspace') AS workspace,
      json_extract(c.payload,'$.retryReview.kind') AS retry,
      json_extract(c.payload,'$.takeover') AS takeover,
      EXISTS(SELECT 1 FROM antigravity_access WHERE repair_run=r.id) AS connected,
      EXISTS(SELECT 1 FROM workspace_writers WHERE run_id=r.id) AS writing
    FROM group_runs r JOIN groups g ON g.id=r.group_id
    JOIN run_checkpoints c ON c.run_id=r.id AND json_valid(c.payload) WHERE r.id=?`).get(id);
  const project=String(row?.project ?? "");
  const item={id,path,project,group:String(row?.name ?? "未关联群聊"),title:String(row?.title ?? ""),
    state:String(row?.state ?? ""),created:String(row?.created ?? ""),epoch:Number(row?.epoch ?? 0)};
  const protect=(reason:string)=>({...item,reason});
  if (!row || row.mode!=="repair_review" || row.workspace!==path || !project) return protect("归属待核对");
  if (row.writing || row.connected || row.takeover) return protect("仍有连接或写入占用");
  if (row.retry) return protect("可恢复复审");
  if (!["accepted","failed","stopped"].includes(item.state)) return protect("任务尚未结束");
  try {
    if (!lstatSync(path).isDirectory() || !lstatSync(join(path,".git")).isFile() ||
        realpathSync.native(path)!==path || realpathSync.native(project)!==project) return protect(unreadable);
    availableRoot(db,path);
  } catch { return protect("目录不可用或有写入占用"); }
  return protect("");
}

// Only inspect Git for the requested row. Listing many runs must not spawn
// hundreds of processes or block the scheduler on a large repository.
async function inspect(item:ReturnType<typeof owner>) {
  if(item.reason) return {reason:item.reason};
  const {path,project,id}=item;
  async function git(cwd:string,...args:string[]) {
    return (await execute("git",[...prefix,...args],{cwd,timeout,maxBuffer:8*1024*1024})).stdout;
  }
  try {
    const [projectGit,projectHead]= (await git(project,"rev-parse","--path-format=absolute","--git-common-dir","HEAD")).trimEnd().split("\n");
    const [root,common,head,branch]= (await git(path,"rev-parse","--path-format=absolute","--show-toplevel",
      "--git-common-dir","HEAD","--symbolic-full-name","HEAD")).trimEnd().split("\n");
    if(root!==path || projectGit!==common || branch!=="refs/heads/relay/"+id || !head || !projectHead)
      return {reason:"目录或分支已变化"};
    const entry=(await git(project,"worktree","list","--porcelain","-z")).split("\0\0")
      .map(line=>line.split("\0")).find(parts=>parts[0]==="worktree "+path);
    if(!entry?.includes("branch "+branch) || !entry.includes("HEAD "+head)) return {reason:unreadable};
    if(entry.some(value=>/^(locked|prunable)\b/.test(value))) return {reason:"工作树已锁定或失效"};
    // git worktree remove can discard ignored files. Also reject hidden
    // index entries, submodules and pending merge/rebase state.
    const files=await git(path,"ls-files","-v","--stage","-z");
    if(files.split("\0").some(line=>line && !/^H (100644|100755|120000) /.test(line)))
      return {reason:"含子模块或特殊索引项"};
    const metadata=(await git(path,"rev-parse","--absolute-git-dir")).trimEnd();
    if(["MERGE_HEAD","REBASE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD","rebase-merge","rebase-apply","sequencer","BISECT_LOG","index.lock"]
        .some(name=>existsSync(join(metadata,name)))) return {reason:"Git 操作尚未结束"};
    if(await git(path,"status","--porcelain=v1","--ignored","-z","-uall","--ignore-submodules=none"))
      return {reason:"有本地改动或额外文件"};
    const base=(await git(project,"merge-base",head,projectHead)).trim();
    if(base!==head) return {reason:"有提交尚未合入当前项目"};
    const stat=lstatSync(path);
    const stamp=createHash("sha256").update(JSON.stringify([item,head,projectHead,common,stat.dev,stat.ino])).digest("hex");
    return {reason:"",head,stamp};
  } catch { return {reason:unreadable}; }
}

export function inventory(dir:string) {
  return withDb(dir, db=>{
    ensureChatTables(db);
    const root=worktrees(dir);
    const rows=existsSync(root)?readdirSync(root).filter(id=>validId.test(id)).map(id=>owner(db,dir,id))
      .sort((a,b)=>b.created.localeCompare(a.created)):[];
    const stats=db.prepare(`WITH runs AS (
      SELECT r.*,CASE WHEN json_valid(c.payload) THEN coalesce(json_extract(c.payload,'$.discussion'),0) ELSE 0 END AS discussion,
        CASE WHEN json_valid(c.payload) THEN json_type(c.payload,'$.team.approved') IS 'object' ELSE 0 END AS team_ok
        FROM group_runs r LEFT JOIN run_checkpoints c ON r.id=c.run_id)
      SELECT count(*) FILTER (WHERE state='accepted' AND (mode='chat' OR discussion)) AS conversations,
        count(*) FILTER (WHERE latest_verdict IN ('approved','changes_required') OR team_ok) AS reviewed,
        count(*) FILTER (WHERE state='accepted' AND (mode IN ('repair_review','review_once') OR
           (mode='team' AND NOT discussion AND team_ok))) AS accepted,
        coalesce(sum(retry_count),0) AS retries FROM runs`).get();
    return {rows,stats};
  });
}

export async function manageWorktree(dir:string,params:Data) {
  if(params.action==="list") return inventory(dir);
  const id=validText(params.id,64);
  const current=withDb(dir,db=>{ensureChatTables(db);return owner(db,dir,id);});
  const check=await inspect(current);
  if(params.action==="inspect") return check;
  if(params.action!=="remove" || !check.stamp || params.stamp!==check.stamp) throw Error(check.reason || changed);
  return withTx(dir,db=>{
    if(JSON.stringify(owner(db,dir,id))!==JSON.stringify(current)) throw Error(changed);
    const {path,project}=current;
    const git=(cwd:string,...args:string[])=>execFileSync("git",[...prefix,...args],
      {cwd,timeout,stdio:["ignore","pipe","pipe"],encoding:"utf8"});
    try {
      if(git(path,"rev-parse","HEAD").trim()!==check.head ||
         git(path,"symbolic-ref","HEAD").trim()!=="refs/heads/relay/"+id ||
         git(path,"status","--porcelain=v1","--ignored","-z","-uall","--ignore-submodules=none")) throw Error();
      git(project,"merge-base","--is-ancestor",check.head,"HEAD");
      git(project,"worktree","remove",path); // Never force or delete the branch.
    } catch { throw Error(changed); }
    return {removed:true};
  });
}
