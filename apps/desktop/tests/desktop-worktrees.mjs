import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron } from "playwright-core";
import { createRunWorktree } from "../dist/relayd/worktree.js";

const profile=realpathSync(mkdtempSync(join(tmpdir(),"relay-trees-")));
const repo=join(profile,"test-project");
const git=(...args)=>execFileSync("git",["-c","user.name=Test","-c","user.email=test@example.org",
  "-c","core.hooksPath=/dev/null","-c","commit.gpgsign=false",...args],{cwd:profile,encoding:"utf8",stdio:"pipe"}).trim();
git("init",repo);
writeFileSync(join(repo,".gitignore"),"keep.log\n");
git("-C",repo,"add",".gitignore");
git("-C",repo,"commit","-qm","base");
const app=await electron.launch({
  executablePath:resolve(process.argv[2] || "build/Relay.app/Contents/MacOS/Relay"),
  args:["--user-data-dir="+profile], timeout:20000,
});
try {
  const page=await app.firstWindow();
  page.setDefaultTimeout(10000);
  const click=name=>page.getByRole("button",{name,exact:true}).first().click();
  await page.getByText("本机已连接",{exact:true}).first().waitFor();
  const group=await page.evaluate(async workspacePath=>{
    const {agent}=await window.relay.saveAgent({
      name:"Test",kind:"openai_compat",endpoint:"http://127.0.0.1:9/v1",model:"offline",
    });
    const {group}=await window.relay.createGroup({name:"Sample project",workspacePath,
      members:["developer","code_reviewer"].map(role=>({role,displayName:role,agentId:agent.id}))});
    await window.relay.listWorktrees();
    return group.id;
  },repo);
  const db=new DatabaseSync(join(profile,"workspace.sqlite3"));
  const trees=["clean","modified"].map(runId=>createRunWorktree({dataDir:profile,repoPath:repo,runId}));
  try{
    for (const tree of trees) {
      db.prepare(`INSERT INTO group_runs(id,group_id,state,mode,requirement,created_at,updated_at,latest_verdict)
        VALUES(?,?,'accepted','repair_review',?,'now','now','approved')`).run(tree.runId,group,tree.runId);
      db.prepare("INSERT INTO run_checkpoints VALUES(?,?)").run(tree.runId,JSON.stringify({workspace:tree.worktreePath}));
    }
  } finally {db.close();}
  await click("打开设置");
  await click("任务与工作树");
  const row=id=>page.locator(".tree-manager article").filter({hasText:"relay/"+id});
  const check=id=>row(id).getByText("检查能否移除").click();
  await check("modified");
  await row("modified").getByText("确认移除").waitFor();
  writeFileSync(join(trees[1].worktreePath,"keep.log"),"retain");
  await click("确认移除");
  await page.locator('.tree-manager [role=alert]').filter({hasText:"本地改动"}).waitFor();
  await check("clean");
  await row("clean").getByText("取消").click();
  assert.ok(existsSync(trees[0].worktreePath));
  await check("clean");
  await click("确认移除");
  await row("clean").waitFor({state:"detached"});
  assert.ok(!existsSync(trees[0].worktreePath));
  assert.ok(existsSync(join(trees[1].worktreePath,"keep.log")));
  assert.equal(git("-C",repo,"rev-parse","relay/clean"),git("-C",repo,"rev-parse","HEAD"));
  console.log("Desktop worktrees: stale approval blocked, cancel and removal verified");
} finally {
  await app.close();
}
