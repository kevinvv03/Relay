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
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const protocol = "relay.antigravity/1";
const socketName = "relay.sock";
const limit = 256 * 1024;
export const conversationIdPattern =
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex").slice(0, 16);
const prefix = (dataDir: string) => "relay-" + digest(dataDir) + "-";
const root = () => join(homedir(), ".gemini/config/sidecars");

export function workspaceUri(path: string) {
  if (!path) return "";
  if (!isAbsolute(path)) throw new Error("项目必须使用绝对路径");
  const canonical = realpathSync.native(path);
  if (!lstatSync(canonical).isDirectory() || canonical === "/")
    throw new Error("请选择有效的项目目录");
  return pathToFileURL(canonical).href;
}

export function sidecarPath(dataDir: string, path: string) {
  return join(root(), prefix(dataDir) + digest(workspaceUri(path)));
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

export function prepareSidecar(dataDir: string, path: string) {
  const uri = workspaceUri(path);
  const dir = sidecarPath(dataDir, path);
  const name =
    "Relay · " +
    (path ? basename(fileURLToPath(uri)) : "私聊") +
    " · " +
    basename(dir).slice(-6);
  const spec = {
    display_name: name,
    command: process.execPath,
    args: [
      fileURLToPath(new URL("./antigravitySidecar.js", import.meta.url)),
      uri || "-",
    ],
    env: { ELECTRON_RUN_AS_NODE: "1" },
    restart_policy: "on-failure",
    ...(uri ? { agent_permissions: { workspace_uris: [uri] } } : {}),
  };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  checkDir(dir);
  const manifest = join(dir, "sidecar.json");
  const contents = JSON.stringify(spec, null, 2) + "\n";
  const checkExisting = () => {
    const current = lstatSync(manifest, { throwIfNoEntry: false });
    if (!current?.isFile() || readFileSync(manifest, "utf8") !== contents)
      throw new Error(
        "Sidecar 清单已变更，请先在 Antigravity 停用并核对 " + basename(dir),
      );
  };
  if (existsSync(manifest)) {
    checkExisting();
  } else {
    // A host watcher can open sidecar.json the moment it appears. Publish
    // only a complete file and never replace another creator's manifest.
    const staged = join(dir, ".manifest-" + randomUUID() + ".tmp");
    const fd = openSync(staged, "wx", 0o600);
    try {
      try {
        writeFileSync(fd, contents);
      } finally {
        closeSync(fd);
      }
      try {
        linkSync(staged, manifest);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        checkExisting();
      }
    } finally {
      unlinkSync(staged);
    }
  }
  return {
    name,
    detail: "在 Antigravity 的 Automations 中核对并启用「" + name + "」。Relay 会自动检查连接。",
  };
}

export type Action =
  | { op: "probe" }
  | { op: "metadata"; id: string }
  | { op: "create"; title: string; marker: string }
  | { op: "send"; id: string; prompt: string };
export type AgentApi = (args: string[]) => string;
export type Channel = (
  request: Action,
  beforeWrite?: () => void,
) => Promise<string>;

export function agentApi(binary: string): AgentApi {
  return (args) => {
    try {
      return execFileSync(binary, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 35000,
      });
    } catch {
      // The process error includes argv (which may contain a private prompt).
      throw new Error("Antigravity " + args[0] + " 失败，请查看宿主状态与授权");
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

// Only the host-launched worker invokes agentapi. Never forward the host's environment.
export function perform(api: AgentApi, uri: string, req: Action): string {
  switch (req.op) {
    case "probe":
      return protocol;
    case "metadata":
      validateMetadata(api, req.id, uri);
      return req.id;
    case "create": {
      if (typeof req.title !== "string" || !/^[a-f0-9]{24}$/.test(req.marker))
        throw new Error("无效的会话参数");
      // agentapi cannot set the workspace on the command line. No task data before validation.
      const raw = api([
        "new-conversation",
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
      api(["send-message", "--as-user", req.id, req.prompt]);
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
        throw new Error("Sidecar 套接字权限无效");
      const payload = JSON.stringify(req) + "\n";
      if (Buffer.byteLength(payload) > limit)
        throw new Error("Antigravity 消息过长");
      const socket = connect(path);
      const fail = () => {
        socket.destroy();
        reject(new Error("Antigravity Sidecar 未响应，请检查 Automations"));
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
              else reject(new Error(error || "Sidecar 未返回结果"));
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

export async function hasSidecar(dataDir: string, workspace?: string) {
  if (workspace !== undefined) {
    const uri = workspaceUri(workspace);
    const dir = sidecarPath(dataDir, workspace);
    try {
      checkDir(dir);
      return (await connectSidecar(dir, uri)({ op: "probe" })) === protocol;
    } catch {
      return false;
    }
  }
  let ids: string[];
  try {
    ids = readdirSync(root()).filter((id) => id.startsWith(prefix(dataDir)));
  } catch {
    // A missing or inaccessible host directory must not block other local agents.
    return false;
  }
  const ready = await Promise.all(
    ids.map(async (id) => {
      const dir = join(root(), id);
      try {
        checkDir(dir);
        if (!existsSync(join(dir, socketName))) return false;
        const manifest = join(dir, "sidecar.json");
        if (!lstatSync(manifest).isFile()) return false;
        const spec = JSON.parse(readFileSync(manifest, "utf8"));
        const uri = spec.agent_permissions?.workspace_uris?.[0] ?? "";
        return (
          id === prefix(dataDir) + digest(uri) &&
          (await connectSidecar(dir, uri)({ op: "probe" })) === protocol
        );
      } catch {
        return false;
      }
    }),
  );
  return ready.some(Boolean);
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
