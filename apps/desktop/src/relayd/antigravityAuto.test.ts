import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  automatic,
  beginAutomatic,
  disconnectAntigravity,
  ensureProject,
  retireWorktree,
  verifyProject,
  waitForPrivate,
} from "./antigravityAuto.js";
import { privateHistoryGrant, projectHistoryGrant } from "./antigravityConnections.js";
import { readActivation, setEnabled } from "./antigravityConfig.js";
import { prepareSidecar, serveSidecar, sidecarPath, workspaceUri } from "./antigravitySidecar.js";
import { checkAntigravityScope } from "./nativeAntigravity.js";
import { closeAllDatabases, withDb } from "./db.js";
import { bindReviewChannel, dispatch } from "./server.js";
import { createGroup } from "./groups.js";
import { REMOTE_RPC_ALLOWLIST } from "./remoteRpcPolicy.js";

const cleanup: (() => void)[] = [];
function fixture() {
  const home = realpathSync.native(mkdtempSync("/tmp/ra-"));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  vi.stubEnv("HOME", home);
  vi.stubEnv("ANTIGRAVITY_LS_ADDRESS", "");
  const dir = join(home, "profile");
  const project = join(home, "repo");
  const config = join(home, ".gemini/config/config.json");
  for (const path of [dir, project]) mkdirSync(path);
  const id = (path: string) => basename(sidecarPath(dir, path));
  const model = vi.fn(() => {
    throw Error("probes must not start conversations");
  });
  async function start(path: string) {
    const close = await serveSidecar(sidecarPath(dir, path), workspaceUri(path), model);
    cleanup.push(close);
  }
  async function connect() {
    const result = beginAutomatic(dir);
    await start("");
    expect(await result).toMatchObject({ ready: true, automatic: true });
  }
  const grant = (path: string, signal = new AbortController().signal) =>
    ensureProject(dir, path, project, "run", false, signal);
  return { dir, home, project, config, start, id, connect, grant, model };
}

afterEach(() => {
  closeAllDatabases();
  bindReviewChannel("");
  while (cleanup.length) cleanup.pop()!();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("Desktop consent for Antigravity", () => {
  it("never grants access on detection or via an untrusted request", async () => {
    const { dir, config, project, grant } = fixture();
    for (const method of ["agent.connectAntigravity", "agent.disconnectAntigravity"]) {
      expect(REMOTE_RPC_ALLOWLIST.has(method)).toBe(false);
      await expect(dispatch(dir, method, {})).rejects.toThrow("桌面");
      bindReviewChannel("test");
      await expect(dispatch(dir, method, { _reviewKey: "test", _remoteWrite: true })).rejects.toThrow(
        "桌面",
      );
    }
    await checkAntigravityScope(dir, project, true);
    await expect(grant(project)).rejects.toThrow("停用");
    expect(existsSync(config)).toBe(false);
    expect(existsSync(sidecarPath(dir, project))).toBe(false);
  });

  it("connects once and grants exactly the selected directory on first use across restarts", async () => {
    const { dir, home, project, config, id, start, connect, grant, model } = fixture();
    await connect();
    closeAllDatabases();
    expect(automatic(dir)).toBe(true);
    expect(existsSync(sidecarPath(dir, project))).toBe(false);
    const denied = join(home, "elsewhere");
    mkdirSync(denied);
    await expect(grant(denied)).rejects.toThrow("项目目录");
    expect(existsSync(sidecarPath(dir, denied))).toBe(false);
    const first = grant(project);
    await start(project);
    await first;
    const before = readFileSync(config, "utf8");
    const active = projectHistoryGrant(dir, project);
    expect(active).toBeTruthy();
    expect(active).not.toBe(privateHistoryGrant(dir));
    expect(projectHistoryGrant(dir, denied)).toBeUndefined();
    await grant(project);
    const alias = join(home, "alias");
    symlinkSync(project, alias);
    await grant(alias);
    expect(projectHistoryGrant(dir, alias)).toBe(active);
    expect(readFileSync(config, "utf8")).toBe(before);
    expect(Object.keys(JSON.parse(before).sidecars).sort()).toEqual([id(""), id(project)].sort());
    expect(model).not.toHaveBeenCalled();
    disconnectAntigravity(dir);
    expect(automatic(dir)).toBe(false);
    expect(projectHistoryGrant(dir, project)).toBeUndefined();
    for (const scope of ["", project]) expect(readActivation(id(scope)).state).toBe("disabled");
    await expect(grant(project)).rejects.toThrow("停用");
  });

  it("does not grant an unrelated worktree or send the source grant to the repair worker", async () => {
    const { dir, project, id, start, connect, model } = fixture();
    const tree = join(dir, "worktrees", "run");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: project, stdio: "ignore" });
    git("init", "-q");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "isolated fixture",
      "--allow-empty",
    );
    git("worktree", "add", "-b", "relay/run", tree, "HEAD");
    await connect();
    expect(() => verifyProject(dir, tree, project, "other", true)).toThrow("工作区");
    expect(() => verifyProject(dir, project, project, "run", true)).toThrow("工作区");
    const signal = new AbortController().signal;
    const pending = ensureProject(dir, tree, project, "run", true, signal);
    await start(tree);
    await pending;
    expect(readActivation(id(tree)).state).toBe("enabled");
    expect(existsSync(sidecarPath(dir, project))).toBe(false);
    await ensureProject(dir, tree, project, "run", true, signal);
    retireWorktree(dir, "another");
    expect(readActivation(id(tree)).state).toBe("enabled");
    retireWorktree(dir, "run");
    expect(readActivation(id(tree)).state).toBe("disabled");
    expect(readActivation(id("")).state).toBe("enabled");
    expect(model).not.toHaveBeenCalled();
  });

  it("preserves a manually enabled registration and never silently restores a revoked one", async () => {
    const { dir, project, id, grant, connect, start } = fixture();
    prepareSidecar(dir, "");
    setEnabled([id("")], true);
    await connect();
    const first = grant(project);
    await start(project);
    await first;
    setEnabled([id(project)], false);
    closeAllDatabases();
    await expect(grant(project)).rejects.toThrow("停用");
    expect(readActivation(id(project)).state).toBe("disabled");
    await beginAutomatic(dir);
    await grant(project);
    expect(readActivation(id(project)).state).toBe("enabled");
    disconnectAntigravity(dir);
    expect(readActivation(id("")).state).toBe("enabled");
    expect(readActivation(id(project)).state).toBe("disabled");
  });

  it("does not carry personal history across private grant changes", async () => {
    const { dir, config, connect, id } = fixture();
    expect(privateHistoryGrant(dir)).toBeUndefined();
    await connect();
    const initial = privateHistoryGrant(dir);
    expect(initial).toMatch(/^[a-f0-9]{64}$/);
    const settings = JSON.parse(readFileSync(config, "utf8"));
    settings.sidecars[id("")].projectId = "new-project";
    writeFileSync(config, JSON.stringify(settings));
    expect(privateHistoryGrant(dir)).toBeTruthy();
    expect(privateHistoryGrant(dir)).not.toBe(initial);
    vi.stubEnv("ANTIGRAVITY_LS_ADDRESS", "managed");
    expect(privateHistoryGrant(dir)).toBeUndefined();
    vi.stubEnv("ANTIGRAVITY_LS_ADDRESS", "");
    setEnabled([id("")], false);
    expect(privateHistoryGrant(dir)).toBeUndefined();
  });

  it("fails closed on a revoked private connection and honors abort before a grant", async () => {
    const { dir, project, id, connect, grant } = fixture();
    await connect();
    await expect(grant(project, AbortSignal.abort())).rejects.toThrow();
    setEnabled([id("")], false);
    await expect(grant(project)).rejects.toThrow("停用");
    expect(existsSync(sidecarPath(dir, project))).toBe(false);
  });

  it("rolls back a failed first connection without touching another profile", async () => {
    const { dir, home, id } = fixture();
    const other = join(home, "other");
    prepareSidecar(other, "");
    const external = basename(sidecarPath(other, ""));
    setEnabled([external], true);
    vi.useFakeTimers();
    const connecting = expect(beginAutomatic(dir)).rejects.toThrow("暂无响应");
    await expect(beginAutomatic(dir)).rejects.toThrow("正在连接");
    await vi.advanceTimersByTimeAsync(37000);
    await connecting;
    expect(automatic(dir)).toBe(false);
    expect(readActivation(id("")).state).toBe("disabled");
    expect(readActivation(external).state).toBe("enabled");
  });

  it("pins a selected alias at group creation without opening it", async () => {
    const { dir, config, home, project } = fixture();
    const alias = join(home, "alias");
    symlinkSync(project, alias);
    withDb(dir, (db) =>
      db
        .prepare(
          "INSERT INTO agent_connections (id,name,kind,endpoint,model,status,detail,checked_at,created_at) VALUES ('test','Agent','antigravity_desktop','','','available','','','')",
        )
        .run(),
    );
    const group = createGroup(dir, {
      name: "group",
      workspacePath: alias,
      members: [{ displayName: "worker", agentId: "test", role: "developer" }],
    });
    expect(group.workspacePath).toBe(project);
    expect(existsSync(config)).toBe(false);
  });

  it("rejects a replaced project before creating a connection", async () => {
    const { home, project, connect, grant, dir } = fixture();
    await connect();
    renameSync(project, join(home, "moved"));
    symlinkSync(join(home, "moved"), project);
    await expect(grant(project)).rejects.toThrow("目录已变化");
    expect(existsSync(sidecarPath(dir, project))).toBe(false);
  });

  it("undoes a grant cancelled during startup and allows a later deliberate send", async () => {
    const { project, connect, grant, id, start } = fixture();
    await connect();
    const control = new AbortController();
    const waiting = grant(project, control.signal);
    expect(readActivation(id(project)).state).toBe("enabled");
    control.abort();
    await expect(waiting).rejects.toThrow();
    expect(readActivation(id(project)).state).toBe("disabled");
    const retry = grant(project);
    await start(project);
    await retry;
    expect(readActivation(id(project)).state).toBe("enabled");
  });

  it("cancels a pending consent even with a previously enabled manual worker", async () => {
    const { dir, id, start } = fixture();
    prepareSidecar(dir, "");
    setEnabled([id("")], true);
    const connecting = beginAutomatic(dir);
    disconnectAntigravity(dir);
    await start("");
    await expect(connecting).rejects.toThrow("停用");
    expect(automatic(dir)).toBe(false);
    expect(readActivation(id("")).state).toBe("enabled");
  });

  it("does not keep a revoked private scope enabled after a failed reconnect", async () => {
    const { dir, id, connect, project, grant } = fixture();
    await connect();
    const launch = vi.fn();
    await waitForPrivate(dir, new AbortController().signal, launch);
    expect(launch).toHaveBeenCalledOnce();
    setEnabled([id("")], false);
    await expect(waitForPrivate(dir, new AbortController().signal, launch)).rejects.toThrow("停用");
    expect(launch).toHaveBeenCalledOnce();
    cleanup.pop()!(); // stop the private worker
    vi.useFakeTimers();
    const attempt = expect(beginAutomatic(dir)).rejects.toThrow("暂无响应");
    await vi.advanceTimersByTimeAsync(37000);
    await attempt;
    expect(readActivation(id("")).state).toBe("disabled");
    await expect(grant(project)).rejects.toThrow("停用");
  });

  it("does not inherit another profile's consent or disable its registrations", async () => {
    const { dir, home, id, connect } = fixture();
    await connect();
    const other = join(home, "copy");
    const rows = withDb(dir, (db) => db.prepare("SELECT * FROM antigravity_access").all());
    withDb(other, (db) => {
      for (const row of rows)
        db.prepare("INSERT INTO antigravity_access VALUES (?, ?, ?, NULL)").run(
          row.registration,
          row.epoch,
          row.owned,
        );
    });
    expect(automatic(other)).toBe(false);
    disconnectAntigravity(other);
    expect(readActivation(id("")).state).toBe("enabled");
  });

  it("rejects changed launchers before changing host activation", async () => {
    const { dir, config } = fixture();
    prepareSidecar(dir, "");
    writeFileSync(join(sidecarPath(dir, ""), "sidecar.json"), "{}");
    await expect(beginAutomatic(dir)).rejects.toThrow();
    expect(existsSync(config)).toBe(false);
  });
});
