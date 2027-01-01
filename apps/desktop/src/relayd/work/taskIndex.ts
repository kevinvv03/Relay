import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { withDb, withTx } from "../db.js";
import { ensureChatTables } from "../chat.js";

const formal = "r.mode IN ('team', 'repair_review', 'review_once')";
const missing = `FROM group_runs r
  WHERE ${formal} AND NOT EXISTS (SELECT 1 FROM tw_task_owner o WHERE o.run_id=r.id)`;

const initialized = new WeakSet<DatabaseSync>();

// A legacy run has exactly one owner. No user content, steps or mutable run
// state is copied into the index. The number is local; links use the stable ID.
function install(db: DatabaseSync) {
  // Two restorations of a profile predating the index must produce the
  // same links. Keep any already-issued identity when reopening a profile.
  db.function("tw_legacy_id", {deterministic:true,directOnly:true}, (group,run)=>
    createHash("sha256").update(JSON.stringify(["relay-task-v1",group,run])).digest("hex").slice(0,32));
  db.exec(`
    CREATE TABLE IF NOT EXISTS tw_task_owner (
      number INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL UNIQUE,
      engine TEXT NOT NULL DEFAULT 'legacy' CHECK(engine='legacy'),
      run_id TEXT NOT NULL UNIQUE, group_id TEXT NOT NULL, source_id TEXT
    );
    CREATE INDEX IF NOT EXISTS tw_group_tasks ON tw_task_owner(group_id,number);
    CREATE INDEX IF NOT EXISTS tw_sources ON tw_task_owner(group_id,source_id);
    CREATE TRIGGER IF NOT EXISTS tw_forget_run AFTER DELETE ON group_runs BEGIN
      DELETE FROM tw_task_owner WHERE run_id=OLD.id;
    END;
    CREATE INDEX IF NOT EXISTS tw_run_steps ON run_steps(run_id,step_index);
  `);
}

// Old user messages often lack a run_id. Only an explicit receipt, source
// pointer or unambiguous run link can associate one with a task.
function registerMissing(db: DatabaseSync, historical: boolean) {
  db.exec(`
    INSERT INTO tw_task_owner(task_id,run_id,group_id,source_id)
    SELECT tw_legacy_id(r.group_id,r.id),r.id,r.group_id,
      (SELECT CASE WHEN json_valid(payload) THEN json_extract(payload,'$.sourceMessageId') END
       FROM run_checkpoints WHERE run_id=r.id)
    ${missing} ORDER BY r.rowid;
  `);
  if (!historical) return;
  db.exec(`
    WITH candidates AS (
      SELECT group_id, run_id, id AS source_id FROM group_messages
        WHERE sender_kind='user' AND run_id<>''
      UNION ALL
      SELECT group_id, json_extract(receipt,'$.run.id'), json_extract(receipt,'$.message.id')
        FROM chat_commands WHERE json_valid(receipt)
    ), sources AS (
      SELECT group_id,run_id,min(source_id) AS source_id FROM candidates
        WHERE run_id IS NOT NULL AND source_id IS NOT NULL
        GROUP BY group_id,run_id HAVING count(DISTINCT source_id)=1
    )
    UPDATE tw_task_owner AS o SET source_id=s.source_id FROM sources s
      WHERE o.group_id=s.group_id AND o.run_id=s.run_id AND o.source_id IS NULL;
  `);
}

export function taskIndex(dir: string) {
  return withDb(dir, db => {
    const first = !initialized.has(db);
    if (first) ensureChatTables(db);
    else if (!db.prepare(`SELECT 1 ${missing} LIMIT 1`).get()) return db;
    try {
      // Install and import together. SQLite rolls the entire change back on
      // interruption or SQLITE_FULL. Older binaries ignore the additive table.
      withTx(dir, tx => {
        if (first) install(tx);
        if (!first || tx.prepare(`SELECT 1 ${missing} LIMIT 1`).get()) registerMissing(tx, first);
      });
    } catch (error) {
      // An open outer transaction or a rollback failure is not a recovery point.
      if (db.isTransaction || !(error instanceof Error) || !("errcode" in error) || error.errcode !== 13)
        throw error;
      throw Object.assign(new Error(
        "本机存储空间不足，任务索引更新已回滚。可在原群查看上次保存的记录。请释放空间后重试。",
        {cause:error},
      ), {errcode:error.errcode});
    }
    initialized.add(db);
    return db;
  });
}
