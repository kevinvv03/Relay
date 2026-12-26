import { app, BrowserWindow, ipcMain, session, dialog, safeStorage, shell } from "electron";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";

const allowed = new Set([
  "system.status",
  "system.logs",
  "system.openLogsDir",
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
  "chat.send",
  "chat.stop",
  "chat.reconcile",
  "chat.pause",
  "chat.resume",
  "review.next", "review.scope", "review.approve", "review.close",
  "chat.accept",
  "chat.preview",
  "chat.reviewControl",
  "direct.list",
  "direct.create",
  "direct.update",
  "direct.pin",
  "direct.remove",
  "direct.clear",
  "direct.state",
  "direct.send",
  "direct.regenerate",
  "direct.stop",
  "remote.status",
  "remote.start",
  "remote.stop",
  "remote.createPairCode",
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

function saveSecret(id: string, secret: string) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("当前系统安全存储不可用，无法安全保存 API Key");
  }
  const map = readSecrets();
  map[id] = safeStorage.encryptString(secret).toString("base64");
  writeSecrets(map);
}

function loadSecret(id: string): string {
  const map = readSecrets();
  const encoded = map[id];
  if (!encoded) return "";
  if (!safeStorage.isEncryptionAvailable()) return "";
  try {
    return safeStorage.decryptString(Buffer.from(encoded, "base64"));
  } catch {
    return "";
  }
}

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
        ...(process.env.CODEX_HOME
          ? { CODEX_HOME: process.env.CODEX_HOME }
          : {}),
        ...(process.env.ANTIGRAVITY_LS_ADDRESS
          ? { ANTIGRAVITY_LS_ADDRESS: process.env.ANTIGRAVITY_LS_ADDRESS }
          : {}),
        ...(process.env.ANTIGRAVITY_CSRF_TOKEN
          ? { ANTIGRAVITY_CSRF_TOKEN: process.env.ANTIGRAVITY_CSRF_TOKEN }
          : {}),
        ...(process.env.ANTIGRAVITY_AGENTAPI_EXE
          ? { ANTIGRAVITY_AGENTAPI_EXE: process.env.ANTIGRAVITY_AGENTAPI_EXE }
          : {}),
        ...(process.env.ANTIGRAVITY_APP_DATA_DIR
          ? { ANTIGRAVITY_APP_DATA_DIR: process.env.ANTIGRAVITY_APP_DATA_DIR }
          : {}),
        ...(process.env.ANTIGRAVITY_LS_VERSION
          ? { ANTIGRAVITY_LS_VERSION: process.env.ANTIGRAVITY_LS_VERSION }
          : {}),
        ...(process.env.ANTIGRAVITY_PROJECT_ID
          ? { ANTIGRAVITY_PROJECT_ID: process.env.ANTIGRAVITY_PROJECT_ID }
          : {}),
      },
    },
  );
  // Private parent/child channel. The renderer and paired devices cannot invoke this resolver.
  child.on("message", (msg: {request?:string; ids?:unknown}) => {
    if (!msg.request || !Array.isArray(msg.ids) || !child.connected) return;
    const secrets:Record<string,string> = {};
    for (const key of Object.keys(readSecrets())) {
      if (msg.ids.includes(key)) secrets[key] = loadSecret(key);
    }
    child.send({request:msg.request,secrets}, () => {});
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
    if (method.startsWith("review.")) {
      return callBackend(method, {...(params as object), _reviewKey:reviewKey});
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
      if (
        !windowRef ||
        !copy ||
        typeof copy.name !== "string" ||
        typeof copy.source !== "string" ||
        Buffer.byteLength(copy.source) > 65536
      )
        throw new Error("副本格式错误");
      const result = await dialog.showSaveDialog(windowRef, {
        defaultPath: "Relay-" + copy.name.replace(/[^a-zA-Z0-9._一-龥-]/g, "_"),
        title: "导出新副本",
      });
      if (result.canceled || !result.filePath) return false;
      try {
        await writeFile(result.filePath, copy.source, {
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
      if (apiKey) raw.hasSecret = true;
      else if (clearSecret) raw.hasSecret = false;
      const saved = await callBackend(method, raw, 25000);
      if (apiKey) {
        try {
          saveSecret(agentId, apiKey);
        } catch (err) {
          await callBackend("agent.save", { ...raw, hasSecret: false }, 15000).catch(
            () => undefined,
          );
          throw err;
        }
      } else if (clearSecret) {
        deleteSecret(agentId);
      }
      return saved;
    }
    if (method === "agent.test" || method === "agent.fetchModels") {
      const raw =
        params && typeof params === "object"
          ? { ...(params as Record<string, unknown>) }
          : {};
      const id = typeof raw.id === "string" ? raw.id.trim() : "";
      if (id && !raw.apiKey) {
        const secret = loadSecret(id);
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
      return callBackend(method, raw, 30000);
    }
    if (method === "direct.send" || method === "direct.regenerate") {
      const raw =
        params && typeof params === "object"
          ? { ...(params as Record<string, unknown>) }
          : {};
      const threadId = typeof raw.threadId === "string" ? raw.threadId.trim() : "";
      if (threadId) {
        try {
          const st = (await callBackend("direct.state", { threadId }, 10000)) as {
            thread?: { agentId?: string };
          };
          const agentId = String(st.thread?.agentId ?? "").trim();
          const secret = agentId ? loadSecret(agentId) : "";
          if (secret) raw._secret = secret;
        } catch {
          /* backend will report missing thread */
        }
      }
      return callBackend(method, raw, 20000);
    }
    if (method === "agent.remove") {
      const result = await callBackend(method, params, 15000);
      const raw =
        params && typeof params === "object"
          ? (params as Record<string, unknown>)
          : {};
      if (typeof raw.id === "string" && raw.id.trim()) {
        deleteSecret(raw.id.trim());
      }
      return result;
    }
    if (method === "agent.detect" || method === "agent.startCodexDaemon") {
      return callBackend(method, params, 30000);
    }
    if (method === "chat.send" || method === "chat.resume" || method === "chat.reviewControl") {
      const raw =
        params && typeof params === "object"
          ? { ...(params as Record<string, unknown>) }
          : {};
      if (method !== "chat.send") {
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
      const secretsMap = readSecrets();
      const decrypted: Record<string, string> = {};
      for (const id of Object.keys(secretsMap)) {
        if (!allowedAgentIds.has(id)) continue;
        const val = loadSecret(id);
        if (val) decrypted[id] = val;
      }
      raw._secrets = decrypted;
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
