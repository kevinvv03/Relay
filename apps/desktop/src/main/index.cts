import { app, BrowserWindow, ipcMain, session, dialog, safeStorage, shell } from "electron";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { credentialAccess, guardDiagnosticPipe } from "./processIO.cjs";

guardDiagnosticPipe(process.stderr);
guardDiagnosticPipe(process.stdout);

const allowed = new Set([
  "system.status",
  "system.logs",
  "system.openLogsDir",
  "work.list",
  "work.get",
  "work.cards",
  "work.revision",
  "local.list",
  "local.get",
  "local.remove",
  "local.create",
  "local.update",
  "copy.export",
  "workspace.pick",
  "agent.detect",
  "agent.presets",
  "agent.fetchModels",
  "agent.list",
  "agent.save",
  "agent.remove",
  "agent.test",
  "agent.startCodexDaemon",
  "agent.bindAntigravitySession",
  "agent.prepareAntigravity",
  "agent.input",
  "agent.connectAntigravity",
  "agent.disconnectAntigravity",
  "role.list",
  "role.configure",
  "role.reset",
  "role.createCustom",
  "role.updateCustom",
  "role.removeCustom",
  "group.list",
  "group.get",
  "group.create",
  "group.update",
  "group.pin",
  "group.remove",
  "chat.state",
  "chat.search",
  "worktree.manage",
  "chat.memory",
  "question.submit",
  "question.list",
  "question.receipt",
  "question.cancel",
  "question.release",
  "chat.send",
  "chat.revise",
  "chat.stop",
  "chat.reconcile",
  "chat.pause",
  "chat.resume",
  "review.next", "review.scope", "review.approve", "review.close",
  "chat.accept",
  "chat.preview",
  "chat.reviewControl",
  "conversation.originalTurn",
  "conversation.preview",
  "conversation.change",
  "conversation.archived",
  "conversation.openClaude",
  "direct.list",
  "direct.create",
  "direct.update",
  "direct.pin",
  "direct.remove",
  "direct.clear",
  "direct.state",
  "direct.send",
  "direct.revise",
  "direct.selectReply",
  "direct.regenerate",
  "direct.stop",
  "remote.status",
  "remote.start",
  "remote.stop",
  "remote.createPairCode",
  "remote.cancelPairCode",
  "remote.listDevices",
  "remote.revokeDevice",
]);

function secretsPath() {
  return join(app.getPath("userData"), "secrets.json");
}

function readSecrets(): Record<string, string> {
  const file = secretsPath();
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeSecrets(map: Record<string, string>) {
  writeFileSync(secretsPath(), JSON.stringify(map), { mode: 0o600 });
}

const credentials = credentialAccess(safeStorage, readSecrets);

function deleteSecret(id: string) {
  const map = readSecrets();
  if (id in map) {
    delete map[id];
    writeSecrets(map);
  }
}

function connect() {
  const root = process.resourcesPath;
  const userData = app.getPath("userData");
  const socketPath = join(userData, "relayd.sock");
  const child = spawn(
    process.execPath,
    [join(root, "relayd/main.js"), userData, socketPath],
    {
      stdio: ["ignore", "pipe", "inherit", "ipc"],
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        LANG: "en_US.UTF-8",
        RELAY_TASK_WORKSPACE: process.env.RELAY_TASK_WORKSPACE === "0" ? "0" : "1",
        HOME: process.env.HOME || "",
        PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
        USER: process.env.USER || "",
        NO_PROXY: Array.from(
          new Set(
            `${process.env.NO_PROXY || process.env.no_proxy || ""},127.0.0.1,localhost`
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ).join(","),
        no_proxy: Array.from(
          new Set(
            `${process.env.NO_PROXY || process.env.no_proxy || ""},127.0.0.1,localhost`
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ).join(","),
        RELAY_PARALLEL_READ: process.env.RELAY_PARALLEL_READ === "0" ? "0" : "1",
        ...(process.env.CODEX_HOME
          ? { CODEX_HOME: process.env.CODEX_HOME }
          : {}),
      },
    },
  );
  // Private parent/child channel. The renderer and paired devices cannot invoke this resolver.
  child.on("message", (msg: {request?:string; ids?:unknown}) => {
    if (!msg.request || !Array.isArray(msg.ids) || !child.connected) return;
    const reply = (result: object) => {
      if (child.connected) child.send({request:msg.request, ...result}, () => {});
    };
    void credentials.load(msg.ids.filter((id): id is string => typeof id === "string"))
      .then(secrets => reply({secrets}), () => reply({unavailable:true}));
  });
  const reviewKey = randomUUID();
  child.send({reviewKey});
  let next = 0;
  let offline = false;
  let socket: Socket | null = null;
  const pending = new Map<number, (response: unknown) => void>();
  const readyPromise = new Promise<Socket>((resolve, reject) => {
    if (!child.stdout) return reject(new Error("无法读取后台启动信号"));
    const rl = createInterface({ input: child.stdout });
    const timer = setTimeout(() => {
      reject(new Error("后台启动超时"));
    }, 10000);
    rl.on("line", (line) => {
      if (!line.startsWith("READY ")) return;
      clearTimeout(timer);
      rl.close();
      const targetSock = line.slice("READY ".length).trim() || socketPath;
      const client = createConnection(targetSock);
      let buf = "";
      client.setEncoding("utf8");
      client.on("connect", () => {
        socket = client;
        resolve(client);
      });
      client.on("data", (chunk: string) => {
        buf += chunk;
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const raw = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          idx = buf.indexOf("\n");
          if (!raw) continue;
          try {
            const response = JSON.parse(raw);
            pending.get(response.id)?.(response);
          } catch {
            close();
          }
        }
      });
      client.on("error", (err) => {
        clearTimeout(timer);
        if (!socket) reject(err);
        else close();
      });
      client.on("close", close);
    });
  });
  function close() {
    offline = true;
    for (const finish of pending.values())
      finish({ error: "后台已断开，请退出后重新打开 Relay" });
    pending.clear();
  }
  child.on("exit", close);
  child.on("error", close);
  app.on("before-quit", () => {
    socket?.end();
    child.kill("SIGTERM");
  });

  async function callBackend(
    method: string,
    params: unknown,
    timeoutMs = 15000,
  ): Promise<unknown> {
    if (offline) throw new Error("后台不可用，请重新打开 Relay");
    const client = socket ?? (await readyPromise);
    if (offline) throw new Error("后台不可用，请重新打开 Relay");
    const id = ++next;
    const message = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    if (Buffer.byteLength(message) > 17 * 1024 * 1024)
      throw new Error("请求内容过长");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("请求超时，请刷新后核对结果"));
      }, timeoutMs);
      pending.set(id, (data) => {
        clearTimeout(timer);
        pending.delete(id);
        const reply = data as { error?: string | { message?: string }; result?: unknown };
        if (reply.error) {
          const msg =
            typeof reply.error === "string"
              ? reply.error
              : reply.error.message || "后台处理失败";
          reject(new Error(msg));
        } else resolve(reply.result);
      });
      client.write(message + "\n");
    });
  }

  ipcMain.handle("relay", async (event, method: string, params: unknown) => {
    if (
      !allowed.has(method) ||
      event.senderFrame !== windowRef?.webContents.mainFrame
    ) {
      throw new Error("Request denied");
    }
    if (method === "agent.connectAntigravity" || method === "agent.disconnectAntigravity") {
      return callBackend(method, { _reviewKey: reviewKey }, 60000);
    }
    if (method === "worktree.manage") return callBackend(method,{...(params as object),_reviewKey:reviewKey},60_000);
    if (method.startsWith("work.") || method.startsWith("review.") || method === "agent.prepareAntigravity" || method === "agent.input") {
      return callBackend(method, {...(params as object), _reviewKey:reviewKey});
    }
    if (method.startsWith("question.")) {
      return callBackend(method,{...(params as object),_reviewKey:reviewKey});
    }
    if (method === "system.openLogsDir") {
      const dir = join(app.getPath("userData"), "logs");
      const err = await shell.openPath(dir);
      return { path: dir, ok: !err, error: err || "" };
    }
    if (method === "workspace.pick") {
      if (!windowRef) return "";
      const result = await dialog.showOpenDialog(windowRef, {
        title: "选择项目目录",
        properties: ["openDirectory", "createDirectory"],
      });
      if (result.canceled || !result.filePaths[0]) return "";
      return result.filePaths[0];
    }
    if (method === "copy.export") {
      const copy =
        params && typeof params === "object"
          ? (params as { name?: unknown; source?: unknown })
          : null;
      if (!windowRef || !copy || typeof copy.name !== "string") throw Error("副本格式错误");
      const { source } = copy;
      if (typeof source === "string") {
        if (Buffer.byteLength(source) > 65536) throw Error("副本格式错误");
      } else if (!(source instanceof Uint8Array) || source.byteLength > 2 * 1024 * 1024 ||
          !copy.name.endsWith(".pptx") || Buffer.from(source.subarray(0, 4)).toString("hex") !== "504b0304") {
        throw Error("演示文稿格式错误");
      }
      const deck = typeof source !== "string";
      const result = await dialog.showSaveDialog(windowRef, {
        ...(deck ? {filters: [{name: "PowerPoint", extensions: ["pptx"]}]} : {}),
        defaultPath: "Relay-" + copy.name.replace(/[^a-zA-Z0-9._一-龥-]/g, "_"),
        title: "导出新副本",
      });
      if (result.canceled || !result.filePath) return false;
      if (deck && !result.filePath.toLowerCase().endsWith(".pptx")) throw Error("请使用 .pptx 扩展名");
      try {
        await writeFile(result.filePath, source, {
          flag: "wx",
          mode: 0o600,
        });
      } catch {
        throw new Error("请使用尚不存在的文件名，并检查目录权限。");
      }
      return true;
    }
    if (method === "agent.save") {
      const raw =
        params && typeof params === "object"
          ? { ...(params as Record<string, unknown>) }
          : {};
      const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
      const clearSecret = raw.clearSecret === true;
      delete raw.apiKey;
      delete raw.clearSecret;
      const agentId =
        typeof raw.id === "string" && raw.id.trim()
          ? raw.id.trim()
          : randomUUID().replaceAll("-", "");
      raw.id = agentId;
      return credentials.mutate(agentId, async () => {
        const sealed = apiKey ? await credentials.seal(apiKey) : undefined;
        if (sealed) raw.hasSecret = true;
        else if (clearSecret) raw.hasSecret = false;
        const saved = await callBackend(method, raw, 25000);
        if (sealed) {
          const map = readSecrets();
          const hadSecret = Boolean(map[agentId]);
          map[agentId] = sealed;
          try {
            writeSecrets(map);
          } catch (err) {
            await callBackend("agent.save", { ...raw, hasSecret: hadSecret }, 15000).catch(() => undefined);
            throw err;
          }
        } else if (clearSecret) {
          deleteSecret(agentId);
        }
        return saved;
      });
    }
    if (method === "agent.test" || method === "agent.fetchModels") {
      const raw =
        params && typeof params === "object"
          ? { ...(params as Record<string, unknown>) }
          : {};
      const id = typeof raw.id === "string" ? raw.id.trim() : "";
      if (id && !raw.apiKey) {
        const secret = (await credentials.load([id]))[id];
        if (secret) {
          if (
            (method === "agent.fetchModels" || method === "agent.test") &&
            typeof raw.endpoint === "string" &&
            raw.endpoint.trim()
          ) {
            const listRes = (await callBackend("agent.list", {}, 10000)) as {
              agents?: Array<{ id?: string; endpoint?: string }>;
            };
            const existing = (listRes.agents ?? []).find((a) => a.id === id);
            const norm = (u: string) => u.trim().replace(/\/+$/, "");
            if (!existing || norm(existing.endpoint ?? "") !== norm(raw.endpoint)) {
              throw new Error("修改端点地址后请重新填写 API Key 再测试或拉取模型");
            }
          }
          raw._secret = secret;
        }
      }
      // Explicit host response checks include startup and up to 60 s of inference.
      const checkingReply = method === "agent.test" && raw.verifyResponse === true;
      return callBackend(method, raw, checkingReply ? 80_000 : 30_000);
    }
    if (method.startsWith("conversation.")) {
      return callBackend(method, {...(params as object), _reviewKey:reviewKey}, 120000);
    }
    if (method === "direct.send" || method === "direct.regenerate" || method === "direct.revise") {
      const raw =
        params && typeof params === "object"
          ? { ...(params as Record<string, unknown>) }
          : {};
      const threadId = typeof raw.threadId === "string" ? raw.threadId.trim() : "";
      if (method === "direct.revise") raw._reviewKey = reviewKey;
      if (threadId && !(method === "direct.revise" && raw.action === "withdraw")) {
        const st = await callBackend("direct.state", { threadId,metadataOnly:true }, 10000) as {
          thread?: { agentId?: string };
        };
        const agentId = String(st.thread?.agentId ?? "").trim();
        const secret = agentId && (await credentials.load([agentId]))[agentId];
        if (secret) raw._secret = secret;
      }
      return callBackend(method, raw, 20000);
    }
    if (method === "agent.remove") {
      const raw =
        params && typeof params === "object"
          ? (params as Record<string, unknown>)
          : {};
      const id = typeof raw.id === "string" ? raw.id.trim() : "";
      return credentials.mutate(id, async () => {
        const result = await callBackend(method, params, 15000);
        if (id) deleteSecret(id);
        return result;
      });
    }
    if (method === "agent.detect" || method === "agent.startCodexDaemon") {
      return callBackend(method, params, 30000);
    }
    if (method === "chat.send" || method === "chat.revise" || method === "chat.resume" || method === "chat.reviewControl") {
      const raw =
        params && typeof params === "object"
          ? { ...(params as Record<string, unknown>) }
          : {};
      if (method === "chat.revise" && raw.action === "withdraw")
        return callBackend(method,{...raw,_reviewKey:reviewKey},20000);
      if (method !== "chat.send" && method !== "chat.revise") {
        const owner = await callBackend("chat.owner", { runId: raw.runId }, 10000) as { groupId?: string };
        raw.groupId = owner.groupId;
      }
      const groupId = typeof raw.groupId === "string" ? raw.groupId.trim() : "";
      if (!groupId) {
        throw new Error("缺少群组标识，无法校验成员权限");
      }
      const groupRes = (await callBackend(
        "group.get",
        { id: groupId },
        10000,
      )) as { group?: { members?: Array<{ agentId?: string }> } };
      if (!Array.isArray(groupRes.group?.members)) {
        throw new Error("无法校验群组成员，已拒绝下发密钥");
      }
      const allowedAgentIds = new Set(
        groupRes.group.members
          .map((m) => String(m.agentId ?? "").trim())
          .filter(Boolean),
      );
      raw._secrets = await credentials.load([...allowedAgentIds]);
      raw._reviewKey = reviewKey;
      return callBackend(method, raw, 20000);
    }
    return callBackend(method, params, 15000);
  });
}

let quitting = false;
app.on("before-quit", () => {
  quitting = true;
});
let windowRef: BrowserWindow | undefined;
function openWindow() {
  if (windowRef) {
    if (windowRef.isMinimized()) windowRef.restore();
    windowRef.show();
    return;
  }
  const win = new BrowserWindow({
    title: "Relay",
    width: 1340,
    height: 860,
    minWidth: 390,
    minHeight: 620,
    backgroundColor: "#fafafe",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 19 },
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: join(__dirname, "../preload/index.cjs"),
    },
  });
  windowRef = win;
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        void shell.openExternal(url);
      }
    } catch {
      /* ignore invalid URL */
    }
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on("closed", () => {
    windowRef = undefined;
  });
  void win.loadFile(join(__dirname, "../../ui/index.html"));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (app.isReady()) openWindow();
  });
  app.on("window-all-closed", () => {
    /* Stay resident until Cmd+Q. */
  });
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler(
      (_contents, _permission, callback) => callback(false),
    );
    connect();
    openWindow();
    app.on("activate", openWindow);
  });
}
