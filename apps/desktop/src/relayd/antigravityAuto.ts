import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readActivation, setEnabled } from "./antigravityConfig.js";
import { inspectScope, selectionFor } from "./antigravityConnections.js";
import { digest, prepareSidecar, registration, sidecarPath, workspaceUri } from "./antigravitySidecar.js";
import { withDb, withTx } from "./db.js";

const reconnect = "连接已停用，请在 Relay 的 Antigravity 设置中重新连接。";
const pending = new Map<string, string>();
const profile = (dir: string) => digest(realpathSync.native(dir)) + "-";

// The empty registration stores the current desktop consent. Other rows
// distinguish pre-existing host grants from entries enabled by this profile.
function epoch(dir: string) {
  if (!existsSync(join(dir, "workspace.sqlite3"))) return;
  const value = withDb(
    dir,
    (db) =>
      db.prepare("SELECT epoch FROM antigravity_access WHERE registration=''").get()?.epoch as
        string | undefined,
  );
  return value?.startsWith(profile(dir)) ? value : undefined;
}

export function automatic(dir: string) {
  return !!epoch(dir);
}

function track(dir: string, id: string, consent: string, owned: boolean, repairRun?: string) {
  withDb(dir, (db) =>
    db
      .prepare(
        `INSERT INTO antigravity_access (registration, epoch, owned, repair_run) VALUES (?, ?, ?, ?)
         ON CONFLICT(registration) DO UPDATE SET epoch=excluded.epoch, owned=max(owned,excluded.owned),
         repair_run=excluded.repair_run`,
      )
      .run(id, consent, Number(owned), repairRun ?? null),
  );
}

function enable(dir: string, path: string, consent: string, repairRun?: string) {
  const uri = workspaceUri(path);
  const selected = selectionFor(dir, uri);
  if (selected) {
    // An explicit external selection may be reused, never activated here.
    if (registration(selected)?.uri !== uri || readActivation(selected).state !== "enabled")
      throw Error("所选连接不可用，请切回独立连接后重试。");
    return { id: selected, changed: false };
  }
  const id = basename(sidecarPath(dir, path));
  const previous = withDb(dir, (db) =>
    db.prepare("SELECT epoch FROM antigravity_access WHERE registration=?").get(id),
  );
  const state = readActivation(id).state;
  if (state === "unknown") throw Error("无法读取 Antigravity 的连接设置，请核对访问权限。");
  const active = state === "enabled";
  const existing = registration(id);
  if (previous?.epoch === consent && (!active || !existing)) throw Error(reconnect);
  if (active && !existing) throw Error("原连接配置已变化，请先核对 Antigravity 的授权。");
  if (!existing) prepareSidecar(dir, path);
  const entry = registration(id);
  if (!entry || entry.uri !== uri || (!active && !entry.current))
    throw Error("连接位置已变更，请从原安装位置重新连接。");
  const changed = !active && setEnabled([id], true).includes(id);
  try {
    track(dir, id, consent, changed, repairRun);
  } catch (error) {
    if (changed) setEnabled([id], false);
    throw error;
  }
  return { id, changed };
}

// Only undo an activation made by this attempt. A host-side revocation
// leaves the row in place so the next send cannot reactivate the entry.
function rollback(dir: string, attempt: { id: string; changed: boolean }, consent: string) {
  if (!attempt.changed) return;
  withTx(dir, (db) => {
    const { id } = attempt;
    if (
      !db
        .prepare("SELECT 1 FROM antigravity_access WHERE registration=? AND epoch=? AND owned=1")
        .get(id, consent)
    )
      return;
    if (setEnabled([id], false).includes(id))
      db.prepare("DELETE FROM antigravity_access WHERE registration=?").run(id);
  });
}

// A terminal repair releases its temporary worker. Pauses, revisions and
// review rounds keep the same grant until the run actually finishes.
function ownedByProfile(dir: string, id: string, consent: string) {
  const local = profile(dir);
  return (
    consent.startsWith(local) &&
    [local, digest(dir) + "-"].some((prefix) => id.startsWith("relay-" + prefix))
  );
}

export function retireWorktree(dir: string, runId: string) {
  if (!runId) return;
  withTx(dir, (db) => {
    const row = db
      .prepare("SELECT registration, epoch FROM antigravity_access WHERE owned=1 AND repair_run=?")
      .get(runId);
    if (!row) return;
    const id = String(row.registration);
    if (!ownedByProfile(dir, id, String(row.epoch))) return;
    setEnabled([id], false);
    db.prepare("DELETE FROM antigravity_access WHERE registration=?").run(id);
  });
}

export function disconnectAntigravity(dir: string) {
  pending.delete(dir);
  const count = withTx(dir, (db) => {
    const owned = db
      .prepare("SELECT registration, epoch FROM antigravity_access WHERE owned=1")
      .all()
      .filter((row) => ownedByProfile(dir, String(row.registration), String(row.epoch)));
    const changed = setEnabled(
      owned.map((row) => String(row.registration)),
      false,
    );
    db.exec("DELETE FROM antigravity_access");
    return changed.length;
  });
  return {
    automatic: false,
    ready: false,
    detail: count ? "已断开自动管理的连接。" : "已关闭自动管理，原有手动连接保持不变。",
  };
}

async function waitForScope(
  dir: string,
  path: string,
  id: string,
  signal: AbortSignal,
  valid: () => boolean,
) {
  const until = Date.now() + 35000;
  while (Date.now() < until) {
    signal.throwIfAborted();
    if (!valid() || readActivation(id).state !== "enabled") throw Error(reconnect);
    const result = await inspectScope(dir, path, true);
    if (result.ready && valid() && (result.selected ?? basename(sidecarPath(dir, path))) === id) return;
    await delay(400, undefined, { signal });
  }
  throw Error("Antigravity 暂无响应，请确认应用已打开并登录后重试。");
}

export async function beginAutomatic(dir: string) {
  if (pending.has(dir)) throw Error("正在连接 Antigravity，请稍候。");
  const consent = profile(dir) + randomUUID();
  const old = epoch(dir);
  pending.set(dir, consent);
  const valid = () => pending.get(dir) === consent && epoch(dir) === old;
  let attempt: ReturnType<typeof enable> | undefined;
  try {
    attempt = enable(dir, "", consent);
    await waitForScope(dir, "", attempt.id, AbortSignal.timeout(45000), valid);
    if (!valid()) throw Error(reconnect);
    track(dir, "", consent, false);
    return { ready: true, automatic: true, detail: "Antigravity 已连接。" };
  } catch (error) {
    if (attempt) rollback(dir, attempt, consent);
    throw error;
  } finally {
    if (pending.get(dir) === consent) pending.delete(dir);
  }
}

export async function waitForPrivate(dir: string, signal: AbortSignal, launch: () => void) {
  const consent = epoch(dir);
  const chat = selectionFor(dir, "") ?? basename(sidecarPath(dir, ""));
  if (!consent || registration(chat)?.uri !== "" || readActivation(chat).state !== "enabled")
    throw Error(reconnect);
  signal.throwIfAborted();
  launch();
  await waitForScope(dir, "", chat, signal, () => epoch(dir) === consent);
}

export function verifyProject(dir: string, path: string, project: string, runId: string, repair: boolean) {
  const root = realpathSync.native(project);
  if (!project || !path || root === homedir() || root === "/" || root === realpathSync.native(dir))
    throw Error("请选择独立的项目目录。");
  if (root !== project) throw Error("项目目录已变化，请重新选择。");
  const target = realpathSync.native(path);
  if (!repair) {
    if (target !== root) throw Error("项目目录已变化，请重新选择。");
    return;
  }
  const expected = join(realpathSync.native(dir), "worktrees", runId);
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(runId) || target !== expected)
    throw Error("修复工作区与本次任务不符。");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  const common = (cwd: string) =>
    realpathSync.native(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  if (common(target) !== common(root) || git(target, "branch", "--show-current") !== "relay/" + runId)
    throw Error("修复工作区已变化，请核对原项目和任务。");
}

// Only a desktop-initiated turn carries a validated project from its group.
// Never accept a workspace path on the one-click IPC.
export async function ensureProject(
  dir: string,
  path: string,
  project: string,
  runId: string,
  repair: boolean,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const consent = epoch(dir);
  if (!consent) throw Error(reconnect);
  const chat = selectionFor(dir, "") ?? basename(sidecarPath(dir, ""));
  const valid = () => epoch(dir) === consent && readActivation(chat).state === "enabled";
  if (!valid() || registration(chat)?.uri !== "") throw Error(reconnect);
  verifyProject(dir, path, project, runId, repair);
  const attempt = enable(dir, path, consent, repair ? runId : undefined);
  try {
    await waitForScope(dir, path, attempt.id, signal, valid);
    signal.throwIfAborted();
    verifyProject(dir, path, project, runId, repair);
  } catch (error) {
    rollback(dir, attempt, consent);
    throw error;
  }
}
