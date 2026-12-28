import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Data = Record<string, unknown>;

export function nowIso(): string {
  return new Date().toISOString();
}

export function validText(value: unknown, limit = 4000): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new Error("请填写有效内容");
  }
  if (Buffer.byteLength(value, "utf8") > limit) {
    throw new Error(`内容超过 ${limit} 字节`);
  }
  return value;
}

export function ensureDataDir(dataDir: string): string {
  if (!existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  }
  return dataDir;
}

const dbPool = new Map<string, DatabaseSync>();

export function openDatabase(dataDir: string): DatabaseSync {
  const key = resolve(ensureDataDir(dataDir));
  const cached = dbPool.get(key);
  if (cached) return cached;

  const dbPath = join(key, "workspace.sqlite3");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  ensureSchema(db);
  try {
    chmodSync(dbPath, 0o600);
  } catch {
    /* ignore chmod failure on restricted filesystems */
  }
  dbPool.set(key, db);
  return db;
}

export function closeDatabase(dataDir: string): void {
  const key = resolve(dataDir);
  const db = dbPool.get(key);
  if (!db) return;
  dbPool.delete(key);
  try {
    db.close();
  } catch {
    /* ignore close errors */
  }
}

export function closeAllDatabases(): void {
  for (const [key, db] of dbPool.entries()) {
    dbPool.delete(key);
    try {
      db.close();
    } catch {
      /* ignore close errors */
    }
  }
}

export function withDb<T>(dataDir: string, fn: (db: DatabaseSync) => T): T {
  const db = openDatabase(dataDir);
  return fn(db);
}

export function withTx<T>(dataDir: string, fn: (db: DatabaseSync) => T): T {
  return withDb(dataDir, (db) => {
    if (db.isTransaction) return fn(db);
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn(db);
      db.exec("COMMIT");
      return result;
    } catch (err) {
      // SQLite may already have rolled back the transaction (e.g. SQLITE_FULL).
      if (db.isTransaction) {
        try {
          db.exec("ROLLBACK");
        } catch (rollbackError) {
          throw new AggregateError([err, rollbackError], String(err), { cause: rollbackError });
        }
      }
      throw err;
    }
  });
}

function getTableColumns(db: DatabaseSync, table: string): Set<string> {
  return new Set(
    (
      db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    ).map((r) => r.name),
  );
}

export function ensureSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_archives (
      kind TEXT NOT NULL, owner TEXT NOT NULL, archived_at TEXT NOT NULL, PRIMARY KEY (kind, owner)
    );
    CREATE TABLE IF NOT EXISTS codex_session_owners (
      thread TEXT PRIMARY KEY, kind TEXT NOT NULL, owner TEXT NOT NULL, member TEXT NOT NULL,
      agent TEXT NOT NULL, endpoint TEXT NOT NULL, workspace TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'active'
    );
    CREATE INDEX IF NOT EXISTS codex_session_owner ON codex_session_owners(kind, owner);
    CREATE TABLE IF NOT EXISTS antigravity_access (
      registration TEXT PRIMARY KEY, epoch TEXT NOT NULL, owned INTEGER NOT NULL, repair_run TEXT
    );
    CREATE TABLE IF NOT EXISTS antigravity_session_owners (
      session TEXT PRIMARY KEY, connection TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS direct_bindings (
      id TEXT PRIMARY KEY, session TEXT NOT NULL, endpoint TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      body TEXT NOT NULL,
      modified INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS commands (
      id TEXT PRIMARY KEY,
      digest TEXT NOT NULL,
      task TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_connections (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      model TEXT NOT NULL,
      protocol TEXT NOT NULL DEFAULT 'openai_chat',
      models_json TEXT NOT NULL DEFAULT '[]',
      has_secret INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      detail TEXT NOT NULL,
      checked_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS role_configs (
      role_id TEXT PRIMARY KEY,
      prompt_mode TEXT NOT NULL,
      prompt_text TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS custom_roles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      access_mode TEXT NOT NULL,
      prompt_text TEXT NOT NULL,
      structured_verdict INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      workspace_path TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS group_members (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      prompt_mode TEXT NOT NULL DEFAULT '',
      prompt_text TEXT NOT NULL DEFAULT '',
      session_id TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS group_messages (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      sender_kind TEXT NOT NULL,
      member_id TEXT NOT NULL DEFAULT '',
      member_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sent',
      run_id TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL DEFAULT 'chat',
      verdict TEXT NOT NULL DEFAULT '',
      diff_text TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS group_runs (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      control_epoch INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL,
      mode TEXT NOT NULL,
      requirement TEXT NOT NULL,
      round INTEGER NOT NULL DEFAULT 0,
      max_rounds INTEGER NOT NULL DEFAULT 2,
      active_member_id TEXT NOT NULL DEFAULT '',
      latest_diff TEXT NOT NULL DEFAULT '',
      latest_verdict TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS direct_threads (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      context_limit INTEGER NOT NULL DEFAULT 20,
      auto_title INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0,
      last_message_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS direct_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      reasoning TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'sent',
      error TEXT NOT NULL DEFAULT '',
      model_used TEXT NOT NULL DEFAULT '',
      images_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS direct_alternates (
      message_id TEXT PRIMARY KEY, selected_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_direct_alternates_selected ON direct_alternates(selected_id);
    CREATE TRIGGER IF NOT EXISTS direct_message_delete_alternate AFTER DELETE ON direct_messages BEGIN
      DELETE FROM direct_alternates WHERE message_id=OLD.id OR selected_id=OLD.id;
    END;
    CREATE TABLE IF NOT EXISTS turn_revisions (
      kind TEXT NOT NULL, owner_id TEXT NOT NULL, message_id TEXT NOT NULL,
      user_id TEXT NOT NULL, run_id TEXT NOT NULL, action TEXT NOT NULL,
      created_at TEXT NOT NULL, PRIMARY KEY (kind, message_id)
    );
    CREATE INDEX IF NOT EXISTS turn_revisions_owner ON turn_revisions(kind,owner_id,user_id);
    CREATE TRIGGER IF NOT EXISTS group_message_delete_revision AFTER DELETE ON group_messages BEGIN
      DELETE FROM turn_revisions WHERE kind='group' AND message_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS direct_message_delete_revision AFTER DELETE ON direct_messages BEGIN
      DELETE FROM turn_revisions WHERE kind='direct' AND message_id=OLD.id;
    END;
    CREATE TABLE IF NOT EXISTS agent_inputs (
      kind TEXT NOT NULL CHECK (kind IN ('group', 'direct')),
      owner_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (kind, owner_id, message_id)
    );
    CREATE TRIGGER IF NOT EXISTS group_message_delete_input AFTER DELETE ON group_messages BEGIN
      DELETE FROM agent_inputs WHERE kind='group' AND owner_id=OLD.group_id AND message_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS direct_message_delete_input AFTER DELETE ON direct_messages BEGIN
      DELETE FROM agent_inputs WHERE kind='direct' AND owner_id=OLD.thread_id AND message_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS group_delete_inputs AFTER DELETE ON groups BEGIN
      DELETE FROM agent_inputs WHERE kind='group' AND owner_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS direct_thread_delete_inputs AFTER DELETE ON direct_threads BEGIN
      DELETE FROM agent_inputs WHERE kind='direct' AND owner_id=OLD.id;
    END;
    CREATE INDEX IF NOT EXISTS idx_direct_messages_thread
      ON direct_messages (thread_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_group_messages_group_created
      ON group_messages (group_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_group_runs_group_created
      ON group_runs (group_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_group_members_group
      ON group_members (group_id);
    CREATE TABLE IF NOT EXISTS remote_devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL DEFAULT '',
      revoked_at TEXT NOT NULL DEFAULT ''
    );
  `);

  const memberCols = getTableColumns(db, "group_members");
  if (!memberCols.has("prompt_mode")) {
    db.exec(
      "ALTER TABLE group_members ADD COLUMN prompt_mode TEXT NOT NULL DEFAULT ''",
    );
  }
  if (!memberCols.has("prompt_text")) {
    db.exec(
      "ALTER TABLE group_members ADD COLUMN prompt_text TEXT NOT NULL DEFAULT ''",
    );
  }
  if (!memberCols.has("session_id")) {
    db.exec(
      "ALTER TABLE group_members ADD COLUMN session_id TEXT NOT NULL DEFAULT ''",
    );
  }

  // Older clients persisted version-only probes as successful connections.
  db.exec(`UPDATE agent_connections SET status='detected', detail='已检测到，尚未调用模型'
    WHERE status='available' AND kind IN ('zcode_cli','zcode_desktop','deepseek_cli','deepseek_desktop')
    AND detail LIKE '%未验证登录状态%'`);
  // Legacy desktop tests used the CLI transport and cannot vouch for the bundled servers.
  db.exec(`UPDATE agent_connections SET status='detected', detail='桌面连接已更新，请重新验证对话'
    WHERE kind IN ('zcode_desktop','deepseek_desktop') AND status='available'
    AND detail='已收到模型的测试回复'`);
  const agentCols = getTableColumns(db, "agent_connections");
  if (!agentCols.has("protocol")) {
    db.exec(
      "ALTER TABLE agent_connections ADD COLUMN protocol TEXT NOT NULL DEFAULT 'openai_chat'",
    );
  }
  if (!agentCols.has("models_json")) {
    db.exec(
      "ALTER TABLE agent_connections ADD COLUMN models_json TEXT NOT NULL DEFAULT '[]'",
    );
  }

  const groupCols = getTableColumns(db, "groups");
  // NULL uses the existing revision, preserving all pre-migration bindings.
  if (!groupCols.has("scope_revision")) db.exec("ALTER TABLE groups ADD COLUMN scope_revision INTEGER");
  if (!groupCols.has("pinned")) {
    db.exec("ALTER TABLE groups ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
  }
  const directCols = getTableColumns(db, "direct_threads");
  if (!directCols.has("history_revision")) {
    db.exec("ALTER TABLE direct_threads ADD COLUMN history_revision INTEGER NOT NULL DEFAULT 0");
  }
  // The implicit rowid suffix lets both directions of cursor pagination seek
  // within a conversation, without sorting on every streaming refresh.
  db.exec("CREATE INDEX IF NOT EXISTS direct_cursor ON direct_messages(thread_id)");
  db.exec("CREATE INDEX IF NOT EXISTS group_cursor ON group_messages(group_id)");
  // Latest-turn controls only need the last authored row. A long imported
  // thread may have thousands of assistant entries before a user message.
  db.exec("CREATE INDEX IF NOT EXISTS direct_last_user ON direct_messages(thread_id) WHERE role='user'");
  db.exec("CREATE INDEX IF NOT EXISTS group_last_user ON group_messages(group_id) WHERE sender_kind='user'");
  if (!directCols.has("auto_title")) {
    // Preserve legacy titles. Their creation intent is unknown.
    db.exec("ALTER TABLE direct_threads ADD COLUMN auto_title INTEGER NOT NULL DEFAULT 0");
  }
  if (!directCols.has("pinned")) {
    db.exec(
      "ALTER TABLE direct_threads ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0",
    );
  }
  const directMsgCols = getTableColumns(db, "direct_messages");
  if (!directMsgCols.has("images_json")) {
    db.exec(
      "ALTER TABLE direct_messages ADD COLUMN images_json TEXT NOT NULL DEFAULT '[]'",
    );
  }
}
