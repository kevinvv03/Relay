import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { closeAllDatabases, openDatabase } from "./db.js";
import { ensureChatTables } from "./chat.js";
import { dispatch } from "./server.js";
import { createRunWorktree } from "./worktree.js";
import { inventory, manageWorktree } from "./worktreeInventory.js";

const roots:string[]=[];
afterEach(()=>{
  closeAllDatabases();
  for (const path of roots.splice(0)) rmSync(path,{force:true,recursive:true});
});

function fixture(){
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),"relay-tree-")));
  roots.push(dir);
  const db=openDatabase(dir);
  ensureChatTables(db);
  const repo=join(dir,"origin repo");
  const git=(cwd:string,...args:string[])=>execFileSync("git",["-c","user.name=Test","-c","user.email=test@example.org",
    "-c","commit.gpgsign=false","-c","core.hooksPath=/dev/null",...args],
    {cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
  git(dir,"init",repo);
  writeFileSync(join(repo,".gitignore"),"artifact.log\n");
  writeFileSync(join(repo,"tracked.txt"),"initial");
  git(repo,"add",".");
  git(repo,"commit","-qm","base");
  const id="tree01";
  const wt=createRunWorktree({dataDir:dir,repoPath:repo,runId:id});
  const path=wt.worktreePath;
  db.prepare("INSERT INTO groups(id,workspace_path,name,created_at) VALUES('g',?,'核验','now')").run(repo);
  const run=(runId:string,mode:string,payload:object,state="accepted",verdict="")=>{
    db.prepare(`INSERT INTO group_runs(id,group_id,state,mode,requirement,created_at,updated_at,latest_verdict)
      VALUES(?,'g',?,?,'测试','now','now',?)`).run(runId,state,mode,verdict);
    db.prepare("INSERT INTO run_checkpoints VALUES(?,?)").run(runId,JSON.stringify(payload));
  };
  run(id,"repair_review",{workspace:path},"accepted","approved");
  const inspect=()=>manageWorktree(dir,{action:"inspect",id});
  const remove=(stamp:unknown)=>manageWorktree(dir,{action:"remove",id,stamp});
  return {dir,id,path,db,repo,git,run,inspect,remove};
}

it("lists separate counts and removes only a confirmed clean merged tree, retaining its branch",async()=>{
  const {dir,repo,path,db,run,git,inspect,remove}=fixture();
  run("talk","chat",{});
  run("broken","chat",{},"failed");
  run("discussion","team",{discussion:true});
  run("review","review_once",{},"awaiting_accept","changes_required");
  run("team","team",{team:{approved:{}}});
  db.exec("UPDATE group_runs SET retry_count=2 WHERE id='team'");
  expect(inventory(dir)).toMatchObject({stats:{conversations:2,accepted:2,reviewed:3,retries:2},
    rows:[{id:"tree01",group:"核验",reason:""}]});
  await expect(dispatch(dir,"worktree.manage",{action:"list",_remoteWrite:true})).rejects.toThrow(/桌面/);
  const check=await inspect();
  expect(check.reason).toBe("");
  if(!("stamp" in check)) throw Error("missing inspection");
  await expect(remove("outdated")).rejects.toThrow();
  expect(existsSync(path)).toBe(true);
  await remove(check.stamp);
  expect(existsSync(path)).toBe(false);
  expect(git(repo,"rev-parse","relay/tree01")).toBe(git(repo,"rev-parse","HEAD"));
  expect(inventory(dir).rows).toEqual([]);
});

it("checks ignored files and unpublished commits again after confirmation",async()=>{
  const {path,git,inspect,remove}=fixture();
  const before=await inspect();
  if (!("stamp" in before)) throw Error("expected clean tree");
  writeFileSync(join(path,"artifact.log"),"keep");
  await expect(remove(before.stamp)).rejects.toThrow(/本地改动/);
  git(path,"add","-f","artifact.log");
  git(path,"commit","-qm","local work");
  await expect(remove(before.stamp)).rejects.toThrow(/尚未合入/);
  expect(existsSync(join(path,"artifact.log"))).toBe(true);
});

it("retains worktrees with a pending writer, a resumable review or an unknown owner",async()=>{
  const {dir,db,path,repo,id,git,inspect}=fixture();
  db.prepare("INSERT INTO workspace_writers VALUES ('elsewhere',?)").run(path);
  expect((await inspect()).reason).toMatch(/占用/);
  db.exec("DELETE FROM workspace_writers");
  db.exec("UPDATE group_runs SET state='awaiting_accept'");
  expect((await inspect()).reason).toMatch(/尚未/);
  db.exec("UPDATE group_runs SET state='failed'");
  db.exec("UPDATE run_checkpoints SET payload=json_set(payload,'$.retryReview.kind','diff')");
  expect((await inspect()).reason).toMatch(/复审/);
  db.exec("UPDATE run_checkpoints SET payload=json_remove(payload,'$.retryReview')");
  git(repo,"worktree","lock",path);
  expect((await inspect()).reason).toMatch(/锁定/);
  db.exec("DELETE FROM group_runs");
  symlinkSync(repo,join(dir,"worktrees","linked"));
  expect(inventory(dir).rows.map(r=>r.id).sort()).toEqual(["linked",id]);
  expect((await inspect()).reason).toMatch(/归属/);
  await expect(manageWorktree(dir,{action:"remove",id:"../../",stamp:"x"})).rejects.toThrow();
  expect(existsSync(path)).toBe(true);
});
