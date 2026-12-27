import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  connectSidecar,
  conversationIdPattern,
  digest,
  prepareSidecar,
  protocol,
  registration,
  sidecarPath,
  sidecarRoot,
  workspaceUri,
  type Channel,
} from "./antigravitySidecar.js";
import { readActivation as activation } from "./antigravityConfig.js";
import { withDb } from "./db.js";

type Registration = NonNullable<ReturnType<typeof registration>>;
type Choice = Pick<Registration, "id" | "name" | "installed"> & { ready: boolean };
export type ScopeStatus = {
  ready: boolean;
  detail: string;
  name?: string;
  choices?: Choice[];
  state?: "ready" | "waiting" | "unknown" | "disabled";
  selected?: string;
  automatic?: boolean;
};

function binding(dataDir: string, uri: string) {
  return join(dataDir, "antigravity-" + digest(uri) + ".link");
}

export function selectionFor(dataDir: string, uri: string) {
  const file = binding(dataDir, uri);
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isFile() && stat.uid === process.getuid?.() && !(stat.mode & 0o077) && stat.size <= 64) {
      const id = readFileSync(file, "utf8");
      if (/^relay-[a-f0-9]{16}-[a-f0-9]{16}$/.test(id) && id.endsWith("-" + digest(uri))) return id;
    }
  } catch {
    return "invalid";
  }
  // Never silently switch back to a different project after losing a selection.
  return "invalid";
}

// A fresh conversation has no session owner to check against an earlier
// turn. Replay only while the same verifiable private grant is selected.
export function privateHistoryGrant(dataDir: string) {
  return projectHistoryGrant(dataDir, "");
}

export function projectHistoryGrant(dataDir: string, workspace: string) {
  if (process.env.ANTIGRAVITY_LS_ADDRESS?.trim()) return;
  const uri = workspaceUri(workspace);
  const id = selectionFor(dataDir, uri) ?? basename(sidecarPath(dataDir, workspace));
  if (registration(id)?.uri !== uri) return;
  const key = activation(id).key;
  if (key) return createHash("sha256").update(key).digest("hex");
}

function select(dataDir: string, uri: string, id: string) {
  const file = binding(dataDir, uri);
  if (id === "own") {
    if (lstatSync(file, { throwIfNoEntry: false })) unlinkSync(file);
    return;
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomUUID();
  try {
    writeFileSync(tmp, id, { flag: "wx", mode: 0o600 });
    renameSync(tmp, file);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}

function entries() {
  try {
    return readdirSync(sidecarRoot()).filter((id) => /^relay-[a-f0-9]{16}-[a-f0-9]{16}$/.test(id));
  } catch {
    return [];
  }
}

async function probe(entry: Registration): Promise<NonNullable<ScopeStatus["state"]>> {
  // Synchronous app detection can occupy the event loop longer than the
  // probe timeout. Retry only the read-only handshake, never a model turn.
  for (let attempt = 0; attempt < 2; attempt++) {
    const { state } = activation(entry.id);
    if (state !== "enabled") return state;
    try {
      if ((await connectSidecar(entry.dir, entry.uri)({ op: "probe" })) === protocol) return "ready";
    } catch {
      // The worker may still be starting.
    }
  }
  return "waiting";
}

async function choicesFor(own: string, uri: string) {
  const candidates = entries()
    .filter((id) => id !== own && id.endsWith("-" + digest(uri)))
    .map(registration)
    .filter((item): item is Registration => item?.uri === uri);
  const choices = await Promise.all(
    candidates.map(async (entry) => ({
      id: entry.id,
      name: entry.name,
      installed: entry.installed,
      ready: (await probe(entry)) === "ready",
    })),
  );
  return choices.sort(
    (a, b) =>
      Number(b.ready) - Number(a.ready) ||
      Number(b.installed) - Number(a.installed) ||
      a.id.localeCompare(b.id),
  );
}

async function resolveScope(dataDir: string, path: string) {
  const uri = workspaceUri(path);
  const selected = selectionFor(dataDir, uri);
  const id = selected ?? basename(sidecarPath(dataDir, path));
  const entry = registration(id);
  if (!entry || entry.uri !== uri) return { selected, entry: undefined };
  return { selected, entry, state: await probe(entry) };
}

export async function inspectScope(
  dataDir: string,
  path: string,
  checkOnly: boolean,
  selection?: string,
): Promise<ScopeStatus> {
  const scope = path ? "当前项目" : "私聊";
  const uri = workspaceUri(path);
  const own = sidecarPath(dataDir, path);
  const choices = checkOnly ? undefined : await choicesFor(basename(own), uri);
  if (choices) {
    if (selection !== undefined && selection !== "own") {
      if (!choices.some((item) => item.id === selection) || registration(selection)?.uri !== uri)
        throw new Error("所选连接无效或授权范围不符，请重新选择");
      select(dataDir, uri, selection);
    } else if (selection === "own" || !selectionFor(dataDir, uri)) {
      if (!selection && choices.length && !existsSync(join(own, "sidecar.json")))
        return { ready: false, choices, detail: "已有相同范围的连接。选择后会自动复用。" };
      // A trusted installed build can serve this profile even when setup
      // is opened from a preview. Do not repoint that manifest or hide
      // valid alternatives if this profile's registration is damaged.
      const existing = registration(basename(own));
      if (!existing && existsSync(join(own, "sidecar.json")) && choices.length && !selection)
        return { ready: false, choices, detail: "独立连接清单已变更，未做修改。可以选择其他连接。" };
      if (!existing || existing.current) prepareSidecar(dataDir, path);
      if (selection === "own") select(dataDir, uri, selection);
    }
  }
  const { selected, entry, state } = await resolveScope(dataDir, path);
  if (!entry) {
    const detail = selected
      ? "复用的连接已失效，请重新选择或切回独立连接。"
      : existsSync(join(own, "sidecar.json"))
        ? "连接清单与当前应用不符，请在 Automations 核对启动位置和权限。"
        : scope + "尚未设置，请在管理连接中设置。";
    return { ready: false, detail, selected, choices };
  }
  const name = entry.name;
  const detail =
    state === "ready"
      ? scope + "已连接，后续会自动重连。"
      : state === "disabled"
        ? "在 Antigravity 的 Automations 中核对并启用「" + name + "」。Relay 会自动检查连接。"
        : state === "waiting"
          ? "「" + name + "」已启用，正在等待 Antigravity 响应。请确认应用运行中。"
          : "无法读取 Antigravity 的启用状态，请在 Automations 核对「" + name + "」。";
  return { ready: state === "ready", state, name, detail, choices, selected };
}

export async function projectConnected(dataDir: string) {
  // Discovery is read-only. Only the exact local or explicitly selected
  // registration may contribute a successful project handshake.
  const scopes = new Set<string>();
  for (const id of entries()) {
    if (!existsSync(join(sidecarRoot(), id, "relay.sock"))) continue;
    const entry = registration(id);
    if (!entry?.uri) continue;
    try {
      const path = fileURLToPath(entry.uri);
      if (
        workspaceUri(path) === entry.uri &&
        (selectionFor(dataDir, entry.uri) ?? basename(sidecarPath(dataDir, path))) === id
      )
        scopes.add(path);
    } catch {
      // Ignore unavailable project directories.
    }
  }
  const states = await Promise.allSettled([...scopes].map((path) => resolveScope(dataDir, path)));
  return states.some((result) => result.status === "fulfilled" && result.value.state === "ready");
}

// Bind native conversations to the grant that created them. Pre-upgrade
// sessions can only be resumed on the profile's own connection.
export function pinSessions(dataDir: string, key: string, local: boolean, call: Channel): Channel {
  function check(id: string, remember: boolean) {
    if (!conversationIdPattern.test(id)) throw new Error("会话 ID 格式无效");
    const hash = createHash("sha256").update(id.toLowerCase()).digest("hex");
    withDb(dataDir, (db) => {
      if (remember)
        db.prepare("INSERT OR IGNORE INTO antigravity_session_owners VALUES (?, ?)").run(hash, key);
      const owner = db
        .prepare("SELECT connection FROM antigravity_session_owners WHERE session=?")
        .get(hash);
      if (owner ? owner.connection !== key : !local)
        throw new Error("此会话属于另一条 Antigravity 连接，请切回原连接或新建会话");
    });
  }
  return async (request, beforeWrite) => {
    if ("id" in request) check(request.id, false);
    const result = await call(request, beforeWrite);
    if (request.op === "create") check(result, true);
    if (request.op === "metadata" && local) check(request.id, true);
    return result;
  };
}

export async function sidecarChannel(dataDir: string, path: string): Promise<Channel> {
  const { entry, state, selected } = await resolveScope(dataDir, path);
  const grant = entry && activation(entry.id);
  if (!entry || state !== "ready" || grant?.state !== "enabled" || !grant.key)
    throw new Error("请在 Relay 的「管理连接」中点击「连接 Antigravity」，然后重试");
  const call = connectSidecar(entry.dir, entry.uri);
  return pinSessions(dataDir, grant.key, !selected, (request, beforeWrite) =>
    call(request, () => {
      // Recheck after hello, immediately before each write. Do not redirect
      // a turn to a new selection, including between metadata and send.
      const id = selectionFor(dataDir, entry.uri) ?? basename(sidecarPath(dataDir, path));
      if (
        id !== entry.id ||
        workspaceUri(path) !== entry.uri ||
        registration(id)?.uri !== entry.uri ||
        activation(id).key !== grant.key
      )
        throw new Error("Antigravity 授权或连接已变更，请重新检查");
      beforeWrite?.();
    }),
  );
}
