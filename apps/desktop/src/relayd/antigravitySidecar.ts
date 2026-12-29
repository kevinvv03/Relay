import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const protocol = "relay.antigravity/1";
const socketName = "relay.sock";
const limit = 256 * 1024;
export const conversationIdPattern =
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex").slice(0, 16);
const prefix = (dataDir: string) => "relay-" + digest(dataDir) + "-";
export const sidecarRoot = () => join(homedir(), ".gemini/config/sidecars");

export function workspaceUri(path: string) {
  if (!path) return "";
  if (!isAbsolute(path)) throw new Error("项目必须使用绝对路径");
  const canonical = realpathSync.native(path);
  if (!lstatSync(canonical).isDirectory() || canonical === "/")
    throw new Error("请选择有效的项目目录");
  return pathToFileURL(canonical).href;
}

export function sidecarPath(dataDir: string, path: string) {
  const suffix = digest(workspaceUri(path));
  // Retain IDs registered by an older client through a profile alias.
  const original = join(sidecarRoot(), prefix(dataDir) + suffix);
  if (existsSync(original) || !existsSync(dataDir)) return original;
  return join(sidecarRoot(), prefix(realpathSync.native(dataDir)) + suffix);
}

function checkDir(dir: string) {
  const info = lstatSync(dir);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077
  )
    throw new Error("Sidecar 目录必须由当前用户独占");
  if (Buffer.byteLength(join(dir, socketName)) > 103)
    throw new Error("Sidecar 套接字路径过长");
}

const local = {
  command: process.execPath,
  worker: fileURLToPath(new URL("./antigravitySidecar.js", import.meta.url)),
};

function manifestText(uri: string, name: string, runtime = local) {
  const spec = {
    display_name: name,
    command: runtime.command,
    args: [runtime.worker, uri || "-"],
    env: { ELECTRON_RUN_AS_NODE: "1" },
    restart_policy: "on-failure",
    ...(uri ? { agent_permissions: { workspace_uris: [uri] } } : {}),
  };
  return JSON.stringify(spec, null, 2) + "\n";
}

function label(id: string, uri: string, legacy = false) {
  const scope = uri ? basename(fileURLToPath(uri)) : "私聊";
  return "Relay · " + scope + " · " + (legacy ? "" : id.slice(6, 14) + "-") + id.slice(-6);
}

function checkRoot() {
  const root = lstatSync(sidecarRoot(), { throwIfNoEntry: false });
  if (root && (!root.isDirectory() || root.uid !== process.getuid?.() || root.mode & 0o022))
    throw new Error("请检查 Antigravity 连接目录的权限");
}

function readManifest(dir: string) {
  checkRoot();
  checkDir(dir);
  const file = join(dir, "sidecar.json");
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077 || stat.size > 32768)
    throw new Error("Sidecar 清单权限无效");
  return readFileSync(file, "utf8");
}

// A display name, a directory prefix or a live socket alone is not a grant.
// Recognize only Relay's exact launch template, including the complete permissions.
export function registration(id: string) {
  if (!/^relay-[0-9a-f]{16}-[0-9a-f]{16}$/.test(id)) return;
  try {
    const dir = join(sidecarRoot(), id);
    const text = readManifest(dir);
    const spec = JSON.parse(text);
    const uri = spec.args[1] === "-" ? "" : spec.args[1];
    if (typeof uri !== "string" || !id.endsWith("-" + digest(uri))) return;
    const name = spec.display_name;
    if (name !== label(id, uri) && name !== label(id, uri, true)) return;
    const runtime = ["/Applications", join(homedir(), "Applications")].map((base) => ({
      command: join(base, "Relay.app/Contents/MacOS/Relay"),
      worker: join(base, "Relay.app/Contents/Resources/relayd/antigravitySidecar.js"),
    })).find(({ command, worker }) =>
      spec.command === command && spec.args[0] === worker && existsSync(command) && existsSync(worker),
    );
    if (text !== manifestText(uri, name, runtime ?? local)) return;
    return {
      id, dir, name: String(name), uri, installed: !!runtime,
      current: spec.command === local.command && spec.args[0] === local.worker,
    };
  } catch {
    return;
  }
}

export function prepareSidecar(dataDir: string, path: string) {
  const uri = workspaceUri(path);
  const dir = sidecarPath(dataDir, path);
  const id = basename(dir);
  const name = label(id, uri);
  checkRoot();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  checkDir(dir);
  const manifest = join(dir, "sidecar.json");
  const contents = manifestText(uri, name);
  const legacy = manifestText(uri, label(id, uri, true));
  const changed = () => new Error(
    "Sidecar 清单已变更，请先在 Antigravity 停用并核对 " + id,
  );
  const existing = lstatSync(manifest, { throwIfNoEntry: false });
  const previous = existing && readManifest(dir);
  if (existing && previous !== contents && previous !== legacy) throw changed();
  if (previous !== contents) {
    // Publish only a complete file. A new registration must never clobber
    // a competing creator. Upgrade only an unmodified, legacy Relay label.
    const staged = join(dir, ".manifest-" + randomUUID() + ".tmp");
    const fd = openSync(staged, "wx", 0o600);
    try {
      try {
        writeFileSync(fd, contents);
      } finally {
        closeSync(fd);
      }
      if (existing) {
        if (lstatSync(manifest).ino !== existing.ino || readManifest(dir) !== legacy)
          throw changed();
        renameSync(staged, manifest);
      } else {
        try {
          linkSync(staged, manifest);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
          if (readManifest(dir) !== contents) throw changed();
        }
      }
    } finally {
      if (existsSync(staged)) unlinkSync(staged);
    }
  }
  return { name };
}

export type Action =
  | { op: "probe" }
  | { op: "metadata"; id: string }
  | { op: "model"; model: string }
  | { op: "create"; title: string; marker: string; model?: string }
  | { op: "send"; id: string; prompt: string; model?: string };
export type AgentApi = (args: string[]) => string;
export type Channel = (
  request: Action,
  beforeWrite?: () => void,
) => Promise<string>;

// Process errors expose argv and may contain private task content. Never
// forward stderr, an Error object or its cause across the channel.
export function hostFailure(op:string,err:unknown) {
  const status=String((err as {stderr?:string})?.stderr ?? "");
  if (/EADDRNOTAVAIL|can(?:not|'t) assign requested address/i.test(status))
    return Error("本机无法分配网络端口，请检查系统网络连接");
  if (/AI credits balance is too low|AI 点数不足/i.test(status))
    return Error("Antigravity 的 AI 点数不足，请在应用中查看用量");
  return Error("Antigravity " + op + " 失败，请查看宿主状态与授权");
}

export function agentApi(binary: string): AgentApi {
  return (args) => {
    try {
      return execFileSync(binary, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 35000,
      });
    } catch (err) {
      throw hostFailure(args[0],err);
    }
  };
}

function validateMetadata(api: AgentApi, id: string, uri: string) {
  if (typeof id !== "string" || !conversationIdPattern.test(id))
    throw new Error("会话 ID 格式无效");
  const raw = api(["get-conversation-metadata", id]);
  let meta;
  try {
    meta = JSON.parse(raw)?.response?.conversationMetadata?.metadata;
  } catch {
    throw new Error("Antigravity 会话元数据格式异常");
  }
  if (meta?.rootConversationId?.toLowerCase() !== id.toLowerCase())
    throw new Error("会话 ID 不匹配");
  const uris = meta.workspaceUris;
  if (
    !Array.isArray(uris) ||
    (uri ? uris.length !== 1 || uris[0] !== uri : uris.length !== 0)
  )
    throw new Error("Antigravity 会话目录与当前授权范围不一致，已阻止发送");
}

export function antigravityModelArgs(model?: string): string[] {
  if (model === undefined || model === "") return [];
  if (model !== "flash_lite" && model !== "flash" && model !== "pro")
    throw Error("所选 Antigravity 模型不受支持");
  return ["--model=" + model];
}

// Only the host-launched worker invokes agentapi. Never forward the host's environment.
export function perform(api: AgentApi, uri: string, req: Action): string {
  switch (req.op) {
    case "probe":
      return protocol;
    case "model":
      // Older workers ignore extra fields on create/send. Refuse to run
      // through one of those workers with a different model than requested.
      return antigravityModelArgs(req.model)[0] ?? "";
    case "metadata":
      validateMetadata(api, req.id, uri);
      return req.id;
    case "create": {
      if (typeof req.title !== "string" || !/^[a-f0-9]{24}$/.test(req.marker))
        throw new Error("无效的会话参数");
      // agentapi cannot set the workspace on the command line. No task data before validation.
      const raw = api([
        "new-conversation",
        ...antigravityModelArgs(req.model),
        "--title=" + req.title.slice(0, 100),
        "Reply only with " +
          req.marker +
          ". This is a connection check. Do not use tools or change files.",
      ]);
      const id = raw.match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i)?.[0];
      if (!id) throw new Error("Antigravity 未返回有效会话 ID");
      return id.toLowerCase();
    }
    case "send":
      if (
        typeof req.prompt !== "string" ||
        !req.prompt.trim() ||
        req.prompt.startsWith("-")
      )
        throw new Error("消息参数无效");
      validateMetadata(api, req.id, uri);
      api(["send-message", "--as-user", ...antigravityModelArgs(req.model), req.id, req.prompt]);
      return req.id;
    default:
      throw new Error("不支持的 Sidecar 操作");
  }
}

function readLine(socket: Socket, receive: (value: string) => void) {
  let buf = "";
  socket.setEncoding("utf8");
  function read(chunk: string) {
    buf += chunk;
    if (Buffer.byteLength(buf) > limit) return socket.destroy();
    const end = buf.indexOf("\n");
    if (end < 0) return;
    socket.off("data", read);
    receive(buf.slice(0, end));
  }
  socket.on("data", read);
}

export async function serveSidecar(dir: string, uri: string, api: AgentApi) {
  checkDir(dir);
  const path = join(dir, socketName);
  if (existsSync(path)) {
    if (!lstatSync(path).isSocket()) throw new Error("Sidecar 路径已被占用");
    await new Promise<void>((resolve, reject) => {
      const test = connect(path);
      test.once("connect", () => {
        test.destroy();
        reject(new Error("Sidecar 已在运行"));
      });
      test.once("error", (err) => {
        if ((err as NodeJS.ErrnoException).code !== "ECONNREFUSED")
          return reject(err);
        resolve();
      });
    });
    unlinkSync(path);
  }
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    socket.write(JSON.stringify({ protocol, uri }) + "\n");
    readLine(socket, (line) => {
      try {
        const result = perform(api, uri, JSON.parse(line));
        socket.end(JSON.stringify({ result }) + "\n");
      } catch (err) {
        socket.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : "Sidecar 请求失败",
          }) + "\n",
        );
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      try {
        chmodSync(path, 0o600);
        resolve();
      } catch (error) {
        server.close();
        reject(error);
      }
    });
  });
  return () => server.close();
}

export function connectSidecar(dir: string, uri: string): Channel {
  return (req, beforeWrite) =>
    new Promise((resolve, reject) => {
      checkDir(dir);
      const path = join(dir, socketName);
      const file = lstatSync(path);
      if (
        !file.isSocket() ||
        file.uid !== process.getuid?.() ||
        file.mode & 0o077
      )
        throw new Error("Antigravity 连接权限无效");
      const payload = JSON.stringify(req) + "\n";
      if (Buffer.byteLength(payload) > limit)
        throw new Error("Antigravity 消息过长");
      const socket = connect(path);
      const fail = () => {
        socket.destroy();
        reject(new Error("Antigravity 暂无响应，请确认应用已打开并登录。"));
      };
      socket.once("error", fail);
      socket.once("close", fail);
      const timeout = setTimeout(fail, req.op === "probe" ? 1500 : 75000);
      socket.once("close", () => clearTimeout(timeout));
      readLine(socket, (line) => {
        try {
          const hello = JSON.parse(line);
          if (hello.protocol !== protocol || hello.uri !== uri) return fail();
          readLine(socket, (body) => {
            socket.destroy();
            try {
              const { result, error } = JSON.parse(body);
              if (typeof result === "string") resolve(result);
              else reject(new Error(error || "Antigravity 未返回结果"));
            } catch {
              fail();
            }
          });
          try {
            beforeWrite?.();
          } catch (err) {
            socket.destroy();
            reject(err);
            return;
          }
          socket.write(payload);
        } catch {
          fail();
        }
      });
    });
}

if (import.meta.main) {
  if (!process.env.ANTIGRAVITY_LS_ADDRESS?.trim())
    throw new Error("请从 Antigravity 启动 Sidecar");
  const uri = process.argv[2];
  if (!uri || (uri !== "-" && workspaceUri(fileURLToPath(uri)) !== uri))
    throw new Error("Sidecar 目录无效");
  const api = agentApi("agentapi");
  api(["--help"]);
  await serveSidecar(process.cwd(), uri === "-" ? "" : uri, api);
}
