import { checkAntigravityScope, connectAntigravity } from "./nativeAntigravity.js";
import { disconnectAntigravity } from "./antigravityAuto.js";
import { hostReview } from "./hostReview.js";
import { QuestionQueue } from "./work/questions.js";
import { randomUUID } from "node:crypto";
import { getGroup } from "./groups.js";
import { chmodSync, existsSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { readAgentInput } from "./agentInput.js";
import { agentDispatch } from "./agents.js";
import { manageWorktree } from "./worktreeInventory.js";
import { chatDispatch } from "./chat.js";
import { ensureDataDir, type Data } from "./db.js";
import { conversationDispatch } from "./conversations.js";
import { directDispatch } from "./direct.js";
import { originalTurn } from "./turnRevision.js";
import { groupDispatch } from "./groups.js";
import { logError, logInfo, readRecentLogs } from "./logger.js";
import { remoteDispatch } from "./remoteBridge.js";
import { roleDispatch } from "./roles.js";
import { companionTasks, getTask, groupCards, listTasks, workRevision } from "./work/tasks.js";
import { workspaceDispatch } from "./workspace.js";

let reviewKey = "";
export function bindReviewChannel(key:string) { reviewKey = key; }

export async function resolveGroupSecrets(dir:string, method:string, params:Data) {
  const groupId = method === "chat.send" ? params.groupId : chatDispatch(dir,"chat.owner",params).groupId;
  const group = getGroup(dir,{id:groupId});
  const ids = (group.members as Data[]).filter(m => m.agentKind === "openai_compat").map(m => String(m.agentId));
  return resolveSecrets(ids);
}

async function resolveSecrets(ids:string[]):Promise<Record<string,string>> {
  if (!ids.length || !process.send) return {};
  const request = randomUUID();
  return new Promise<Record<string,string>>((resolve,reject) => {
    const receive = (reply:{request?:string;unavailable?:boolean;secrets?:Record<string,string>}) => {
      if (reply.request !== request) return;
      clearTimeout(timer);
      process.off("message",receive);
      if (reply.unavailable) return reject(new Error("系统安全存储不可用，请在桌面核对授权"));
      resolve(Object.fromEntries(Object.entries(reply.secrets ?? {}).filter(([id]) => ids.includes(id))));
    };
    const timer = setTimeout(() => {
      process.off("message",receive);
      reject(new Error("无法获取本机群组授权"));
    },5000);
    process.on("message",receive);
    process.send?.({request,ids});
  });
}

const questions=new Map<string,QuestionQueue>();
export function startQuestions(dir:string) {
  if (questions.has(dir)) throw Error("提问服务已运行");
  const queue=new QuestionQueue(dir,resolveSecrets);
  queue.start();
  questions.set(dir,queue);
  return ()=>{questions.delete(dir);queue.close();};
}

export async function dispatch(
  dataDir: string,
  method: string,
  params: Data,
): Promise<Data> {
  if (method === "system.status") {
    return {
      runtime: `node-${process.versions.node}`,
      mode: "local",
      transport: "unix-socket",
    };
  }
  if (method === "system.logs") {
    const limit = typeof params.limit === "number" ? params.limit : 200;
    return readRecentLogs(dataDir, limit);
  }
  const startedAt = Date.now();
  try {
    let result: Data;
    if (["work.list","work.get","work.revision","work.cards"].includes(method)) {
      if (!reviewKey || params._reviewKey !== reviewKey || typeof params._remoteWrite === "boolean")
        throw Error("仅限本机桌面访问任务详情");
      if (method === "work.revision") return {revision:workRevision(dataDir)};
      if (method === "work.cards") return {tasks:groupCards(dataDir,params)};
      result = method === "work.list" ? {...listTasks(dataDir, params)} : {task: getTask(dataDir, params)};
    } else if (method === "worktree.manage") {
      if (!reviewKey || params._reviewKey !== reviewKey || typeof params._remoteWrite === "boolean")
        throw Error("仅限本机桌面管理工作树");
      result = await manageWorktree(dataDir,params);
    } else if (method === "agent.input") {
      if (!reviewKey || params._reviewKey !== reviewKey || typeof params._remoteWrite === "boolean")
        throw new Error("仅限本机桌面查看 Agent 输入");
      result = readAgentInput(dataDir, params);
    } else if (method === "agent.connectAntigravity" || method === "agent.disconnectAntigravity") {
      if (!reviewKey || params._reviewKey !== reviewKey || typeof params._remoteWrite === "boolean")
        throw new Error("请在 Relay 桌面端管理 Antigravity 连接");
      result = method === "agent.connectAntigravity"
        ? await connectAntigravity(dataDir)
        : disconnectAntigravity(dataDir);
    } else if (method === "agent.prepareAntigravity") {
      if (!reviewKey || params._reviewKey !== reviewKey)
        throw new Error("只允许桌面端准备 Sidecar");
      result = await checkAntigravityScope(
        dataDir, String(params.workspacePath ?? ""), params.checkOnly === true,
        typeof params.selection === "string" ? params.selection : undefined,
      );
    } else if (method.startsWith("review.")) {
      if (!["review.request","review.ack"].includes(method) && (!reviewKey || params._reviewKey !== reviewKey))
        throw new Error("只允许桌面端确认审查");
      result = hostReview(dataDir, method, params);
    } else if (method.startsWith("question.")) {
      if (!reviewKey || params._reviewKey!==reviewKey || typeof params._remoteWrite==="boolean")
        throw Error("独立提问仅限本机桌面");
      const queue=questions.get(dataDir);
      if (!queue) throw Error("独立提问服务不可用，请检查本机存储后重启");
      const payload={...params};
      delete payload._reviewKey;
      return queue.dispatch(method,payload);
    } else if (method.startsWith("agent.")) {
      result = await agentDispatch(dataDir, method, params);
    } else if (method.startsWith("chat.")) {
      if (typeof params._remoteWrite === "boolean" && ["chat.send","chat.resume","chat.reviewControl"].includes(method))
        params._secrets = await resolveGroupSecrets(dataDir,method,params);
      const desktop = !!reviewKey && params._reviewKey === reviewKey && typeof params._remoteWrite !== "boolean";
      delete params._reviewKey;
      result = chatDispatch(dataDir, method, { ...params, _desktop: desktop });
      if (method === "chat.state" && params.taskSummary === 1 && typeof params._remoteWrite === "boolean") {
        try {
          result.taskSummary = companionTasks(dataDir, String(params.groupId).trim());
        } catch {
          // A full disk or an interrupted index upgrade must not break the
          // established chat protocol. The desktop exposes the retry action.
          logError("work.summary.unavailable", {}, dataDir);
        }
      }
    } else if (method.startsWith("direct.")) {
      const desktop = !!reviewKey && params._reviewKey === reviewKey && typeof params._remoteWrite !== "boolean";
      delete params._reviewKey;
      result = directDispatch(dataDir, method, {...params,_desktop:desktop});
    } else if (method.startsWith("role.")) {
      result = roleDispatch(dataDir, method, params);
    } else if (method.startsWith("group.")) {
      result = groupDispatch(dataDir, method, params);
    } else if (method.startsWith("conversation.")) {
      if (!reviewKey || params._reviewKey !== reviewKey) throw Error("仅限桌面端管理会话");
      result = method === "conversation.originalTurn" ? originalTurn(dataDir,params) :
        await conversationDispatch(dataDir, method, params);
    } else if (method.startsWith("remote.")) {
      result = await remoteDispatch(dataDir, method, params, dispatch);
    } else {
      result = workspaceDispatch(dataDir, method, params);
    }
    if (!["chat.state", "direct.state", "work.list", "work.get"].includes(method)) {
      logInfo("rpc.ok", { method, durationMs: Date.now() - startedAt }, dataDir);
    }
    return result;
  } catch (err) {
    logError(
      "rpc.error",
      {
        method,
        durationMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : String(err),
      },
      dataDir,
    );
    throw err;
  }
}

export function defaultSocketPath(dataDir: string): string {
  return join(ensureDataDir(dataDir), "relayd.sock");
}

const MAX_SOCKET_BUFFER_BYTES = 18 * 1024 * 1024;

function safeWriteJson(socket: Socket, payload: Record<string, unknown>): void {
  if (socket.destroyed || !socket.writable) return;
  try {
    socket.write(JSON.stringify(payload) + "\n");
  } catch {
    /* ignore broken pipe on disconnected client */
  }
}

function handleConnection(
  socket: Socket,
  dataDir: string,
  handler: (dataDir: string, method: string, params: Data) => Data | Promise<Data>,
): void {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("error", () => {
    /* prevent unhandled EPIPE/ECONNRESET from crashing relayd */
  });
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    if (Buffer.byteLength(buffer, "utf8") > MAX_SOCKET_BUFFER_BYTES) {
      safeWriteJson(socket, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "请求消息体超出大小上限" },
      });
      socket.destroy();
      buffer = "";
      return;
    }
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      newlineIndex = buffer.indexOf("\n");
      if (!line) continue;
      void (async () => {
        let requestId: unknown = null;
        try {
          const req = JSON.parse(line) as {
            id?: unknown;
            method?: string;
            params?: Data;
          };
          requestId = req.id ?? null;
          const result = await handler(
            dataDir,
            String(req.method ?? ""),
            req.params ?? {},
          );
          safeWriteJson(socket, { jsonrpc: "2.0", id: requestId, result });
        } catch (err) {
          const message =
            err instanceof Error ? err.message : "后台处理失败，请重试";
          safeWriteJson(socket, {
            jsonrpc: "2.0",
            id: requestId,
            error: { code: -32603, message },
          });
        }
      })();
    }
  });
}

export async function startUnixServer(
  dataDir: string,
  socketPath = defaultSocketPath(dataDir),
  handler: (dataDir: string, method: string, params: Data) => Data | Promise<Data> = dispatch,
): Promise<{ server: Server; socketPath: string; close: () => Promise<void> }> {
  ensureDataDir(dataDir);
  if (existsSync(socketPath)) {
    try {
      unlinkSync(socketPath);
    } catch {
      /* ignore stale removal errors */
    }
  }
  const server = createServer((socket) =>
    handleConnection(socket, dataDir, handler),
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      try {
        chmodSync(socketPath, 0o600);
      } catch {
        /* ignore chmod errors */
      }
      resolve();
    });
  });
  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (existsSync(socketPath)) {
      try {
        unlinkSync(socketPath);
      } catch {
        /* ignore cleanup errors */
      }
    }
  };
  return { server, socketPath, close };
}
