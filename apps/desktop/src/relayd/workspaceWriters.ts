import { realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { withTx } from "./db.js";

function contains(root: string, other: string) {
  const path = relative(root, other);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

export function writingGroup(db:DatabaseSync,workspace:string) {
  if (!workspace) return;
  let root;
  try { root = realpathSync.native(workspace); } catch { return; }
  const writers = db.prepare(`SELECT w.root,g.id,g.name,w.run_id FROM workspace_writers w
    JOIN group_runs r ON r.id=w.run_id JOIN groups g ON g.id=r.group_id`).all();
  const writer = writers.find(row=>contains(root,String(row.root)) || contains(String(row.root),root));
  return writer && {groupId:writer.id,name:writer.name,runId:writer.run_id};
}

export function availableRoot(db: DatabaseSync, workspace: string) {
  const root = realpathSync.native(workspace || process.cwd());
  for (const row of db.prepare("SELECT root FROM workspace_writers").all()) {
    const other = String(row.root);
    if (contains(root, other) || contains(other, root)) {
      throw new Error("该目录或关联目录仍有写入任务，请等待结束或在原群核对执行结果");
    }
  }
  return root;
}

export function reserveWriter(dir: string, runId: string, workspace: string) {
  return withTx(dir, db => {
    const root = availableRoot(db, workspace);
    db.prepare("INSERT INTO workspace_writers (run_id, root) VALUES (?, ?)").run(runId, root);
    return root;
  });
}

export function releaseWriter(dir: string, runId: string) {
  withTx(dir, db => {
    const result = db.prepare("DELETE FROM workspace_writers WHERE run_id=?").run(runId);
    if (!result.changes) throw new Error("写入记录已变化，请刷新后核对");
  });
}
