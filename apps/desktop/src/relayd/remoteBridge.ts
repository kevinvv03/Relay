import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { nowIso, withDb, type Data } from "./db.js";
import { logInfo, logWarn } from "./logger.js";

/**
 * Strictly allowlisted RPC methods exposed to paired mobile devices.
 * Credentials, agent management, filesystem ops and remote.* admin RPCs are
 * intentionally excluded so desktop API keys can never leave the host.
 */
export const REMOTE_RPC_ALLOWLIST = new Set([
  "system.status",
  "group.list",
  "group.get",
  "chat.state",
  "chat.send",
  "chat.stop",
  "chat.pause",
  "chat.resume",
  "chat.accept",
]);

const PAIR_TTL_MS = 5 * 60 * 1000;
const MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_PORT = 43817;

interface PendingPairCode {
  code: string;
  expiresAt: number;
  consumed: boolean;
}

interface ActiveBridge {
  server: Server;
  host: string;
  port: number;
  dataDir: string;
  pendingPair: PendingPairCode | null;
}

type LocalDispatchFn = (
  dataDir: string,
  method: string,
  params: Data,
) => Promise<Data>;

const bridges = new Map<string, ActiveBridge>();

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function getLanIpv4(): string | null {
  const ifaces = networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const info of list ?? []) {
      if (info.family === "IPv4" && !info.internal) {
        return info.address;
      }
    }
  }
  return null;
}

function verifyDeviceToken(dataDir: string, bearer: string): { id: string; name: string } | null {
  const clean = bearer.trim();
  if (!clean) return null;
  const candidateHash = Buffer.from(hashToken(clean), "hex");
  return withDb(dataDir, (db) => {
    const rows = db
      .prepare(
        "SELECT id, name, token_hash FROM remote_devices WHERE revoked_at = ''",
      )
      .all() as Array<{ id: string; name: string; token_hash: string }>;
    for (const row of rows) {
      const stored = Buffer.from(row.token_hash, "hex");
      if (stored.length === candidateHash.length && timingSafeEqual(stored, candidateHash)) {
        db.prepare("UPDATE remote_devices SET last_seen_at = ? WHERE id = ?").run(
          nowIso(),
          row.id,
        );
        return { id: row.id, name: row.name };
      }
    }
    return null;
  });
}

function readJsonBody(req: IncomingMessage): Promise<Data> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error("请求体过大"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? (JSON.parse(raw) as Data) : {});
      } catch {
        reject(new Error("无效的 JSON 请求"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: Data): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function extractBearer(req: IncomingMessage): string {
  const auth = String(req.headers.authorization ?? "");
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return "";
}

export function listRemoteDevices(dataDir: string): Data[] {
  return withDb(dataDir, (db) => {
    const rows = db
      .prepare(
        `SELECT id, name, created_at, last_seen_at, revoked_at
         FROM remote_devices
         WHERE revoked_at = ''
         ORDER BY created_at DESC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      created_at: string;
      last_seen_at: string;
      revoked_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
    }));
  });
}

export function revokeRemoteDevice(dataDir: string, deviceId: string): Data {
  const clean = deviceId.trim();
  if (!clean) throw new Error("缺少设备 ID");
  return withDb(dataDir, (db) => {
    const info = db
      .prepare("UPDATE remote_devices SET revoked_at = ? WHERE id = ? AND revoked_at = ''")
      .run(nowIso(), clean);
    return { revoked: info.changes > 0, id: clean };
  });
}

export function getRemoteStatus(dataDir: string): Data {
  const active = bridges.get(dataDir);
  const lanIp = getLanIpv4();
  const baseUrl = active
    ? `http://${active.host === "0.0.0.0" ? lanIp || "127.0.0.1" : active.host}:${active.port}`
    : "";
  const pending =
    active?.pendingPair &&
    !active.pendingPair.consumed &&
    active.pendingPair.expiresAt > Date.now()
      ? {
          code: active.pendingPair.code,
          expiresAt: new Date(active.pendingPair.expiresAt).toISOString(),
          qrPayload: JSON.stringify({ url: baseUrl, code: active.pendingPair.code }),
        }
      : null;

  return {
    enabled: Boolean(active),
    host: active?.host ?? "127.0.0.1",
    port: active?.port ?? DEFAULT_PORT,
    lanIp: lanIp ?? "",
    url: baseUrl,
    pendingPair: pending,
    devices: listRemoteDevices(dataDir),
    allowlist: Array.from(REMOTE_RPC_ALLOWLIST),
  };
}

export function createPairCode(dataDir: string): Data {
  const active = bridges.get(dataDir);
  if (!active) {
    throw new Error("请先开启手机远程控制服务");
  }
  const code = String(randomInt(100000, 1000000));
  const expiresAt = Date.now() + PAIR_TTL_MS;
  active.pendingPair = { code, expiresAt, consumed: false };
  const lanIp = getLanIpv4();
  const url = `http://${active.host === "0.0.0.0" ? lanIp || "127.0.0.1" : active.host}:${active.port}`;
  return {
    code,
    expiresAt: new Date(expiresAt).toISOString(),
    url,
    qrPayload: JSON.stringify({ url, code }),
  };
}

export async function startRemoteBridge(
  dataDir: string,
  opts: { allowLan?: boolean; port?: number; dispatchFn: LocalDispatchFn },
): Promise<Data> {
  const existing = bridges.get(dataDir);
  if (existing) {
    return getRemoteStatus(dataDir);
  }
  const host = opts.allowLan ? "0.0.0.0" : "127.0.0.1";
  const port = Number.isInteger(opts.port) && (opts.port ?? 0) >= 0 ? Number(opts.port) : DEFAULT_PORT;

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/health") {
        return sendJson(res, 200, { ok: true, service: "relay-remote-bridge" });
      }
      if (req.method === "POST" && url.pathname === "/pair") {
        try {
          const body = await readJsonBody(req);
          const code = String(body.code ?? "").trim();
          const deviceName = String(body.deviceName ?? "Relay Mobile").trim().slice(0, 64) || "Relay Mobile";
          const bridge = bridges.get(dataDir);
          const pending = bridge?.pendingPair;
          if (!pending || pending.consumed || pending.expiresAt <= Date.now()) {
            return sendJson(res, 401, { error: "配对码已过期或无效，请在桌面端重新生成" });
          }
          const a = Buffer.from(code, "utf8");
          const b = Buffer.from(pending.code, "utf8");
          if (a.length !== b.length || !timingSafeEqual(a, b)) {
            return sendJson(res, 401, { error: "配对码不匹配" });
          }
          // Consume immediately so every code is strictly single-use.
          pending.consumed = true;
          const rawToken = randomBytes(32).toString("base64url");
          const id = randomUUID().replaceAll("-", "");
          withDb(dataDir, (db) => {
            db.prepare(
              `INSERT INTO remote_devices (id, name, token_hash, created_at, last_seen_at, revoked_at)
               VALUES (?, ?, ?, ?, ?, '')`,
            ).run(id, deviceName, hashToken(rawToken), nowIso(), nowIso());
          });
          logInfo("remote.pair.ok", { deviceId: id, deviceName }, dataDir);
          return sendJson(res, 200, {
            ok: true,
            deviceId: id,
            token: rawToken,
            allowlist: Array.from(REMOTE_RPC_ALLOWLIST),
          });
        } catch (err) {
          return sendJson(res, 400, {
            error: err instanceof Error ? err.message : "配对请求失败",
          });
        }
      }
      if (req.method === "POST" && url.pathname === "/rpc") {
        const device = verifyDeviceToken(dataDir, extractBearer(req));
        if (!device) {
          logWarn("remote.rpc.unauthorized", { path: url.pathname }, dataDir);
          return sendJson(res, 401, { error: "未授权设备或令牌已撤销" });
        }
        try {
          const body = await readJsonBody(req);
          const method = String(body.method ?? "").trim();
          if (!REMOTE_RPC_ALLOWLIST.has(method)) {
            logWarn("remote.rpc.blocked", { deviceId: device.id, method }, dataDir);
            return sendJson(res, 403, { error: `远程端禁止调用此方法：${method}` });
          }
          const params =
            body.params && typeof body.params === "object" ? (body.params as Data) : {};
          const result = await opts.dispatchFn(dataDir, method, params);
          return sendJson(res, 200, { ok: true, result });
        } catch (err) {
          return sendJson(res, 400, {
            error: err instanceof Error ? err.message : "远程调用失败",
          });
        }
      }
      return sendJson(res, 404, { error: "Not Found" });
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  bridges.set(dataDir, { server, host, port: actualPort, dataDir, pendingPair: null });
  logInfo("remote.started", { host, port: actualPort }, dataDir);
  return getRemoteStatus(dataDir);
}

export async function stopRemoteBridge(dataDir: string): Promise<Data> {
  const existing = bridges.get(dataDir);
  if (existing) {
    bridges.delete(dataDir);
    await new Promise<void>((resolve) => existing.server.close(() => resolve()));
    logInfo("remote.stopped", {}, dataDir);
  }
  return getRemoteStatus(dataDir);
}

export async function remoteDispatch(
  dataDir: string,
  method: string,
  params: Data,
  dispatchFn: LocalDispatchFn,
): Promise<Data> {
  if (method === "remote.status") return getRemoteStatus(dataDir);
  if (method === "remote.start") {
    return await startRemoteBridge(dataDir, {
      allowLan: Boolean(params.allowLan),
      port: typeof params.port === "number" ? params.port : DEFAULT_PORT,
      dispatchFn,
    });
  }
  if (method === "remote.stop") return await stopRemoteBridge(dataDir);
  if (method === "remote.createPairCode") return createPairCode(dataDir);
  if (method === "remote.listDevices") return { devices: listRemoteDevices(dataDir) };
  if (method === "remote.revokeDevice") {
    return revokeRemoteDevice(dataDir, String(params.id ?? ""));
  }
  throw new Error("不支持的远程控制操作");
}
