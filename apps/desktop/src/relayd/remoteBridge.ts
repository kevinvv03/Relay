import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { basename } from "node:path";
import { nowIso, withDb, type Data } from "./db.js";
import { buildTunnelPairUri, generateRoomId, generateRoomKey } from "./e2ee.js";
import { logInfo, logWarn } from "./logger.js";
import {
  DEFAULT_CLOUD_RELAY_URL,
  RelayTunnelClient,
  type TunnelStatus,
} from "./relayTunnelClient.js";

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
const PAIR_MAX_ATTEMPTS = 5;
const MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_PORT = 43817;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_PAIR_PER_IP = 15;
const RATE_MAX_UNAUTH_PER_IP = 30;
const WARN_LOG_INTERVAL_MS = 10 * 1000;
const LAST_SEEN_THROTTLE_MS = 60 * 1000;
const DEFAULT_CHAT_LIMIT = 100;

interface PendingPairCode {
  code: string;
  expiresAt: number;
  consumed: boolean;
  attempts: number;
}

interface ActiveBridge {
  server: Server;
  host: string;
  port: number;
  dataDir: string;
  allowRemoteWrite: boolean;
  allowedHosts: Set<string>;
  pendingPair: PendingPairCode | null;
  rateBuckets: Map<string, number[]>;
  lastWarnAt: number;
  tunnel?: {
    client: RelayTunnelClient;
    relayUrl: string;
    roomId: string;
    roomKey: string;
    status: TunnelStatus;
  };
}

type LocalDispatchFn = (
  dataDir: string,
  method: string,
  params: Data,
) => Promise<Data>;

const bridges = new Map<string, ActiveBridge>();
const startingBridges = new Map<string, Promise<Data>>();

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function getAllLanIpv4(): string[] {
  const out: string[] = [];
  const ifaces = networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const info of list ?? []) {
      if (info.family === "IPv4" && !info.internal && !out.includes(info.address)) {
        out.push(info.address);
      }
    }
  }
  return out;
}

function isPlainObject(value: unknown): value is Data {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stripInternalParams(raw: Data): Data {
  const out: Data = {};
  for (const [k, v] of Object.entries(raw)) {
    // Strip all underscore-prefixed internal keys (e.g. _secret, _secrets).
    if (k.startsWith("_")) continue;
    out[k] = v;
  }
  return out;
}

function sanitizeRemoteGroup(group: Data): Data {
  const members = Array.isArray(group.members)
    ? group.members.map((raw) => {
        const m = isPlainObject(raw) ? raw : {};
        return {
          id: m.id,
          displayName: m.displayName,
          role: m.role,
          roleName: m.roleName,
          agentName: m.agentName,
          agentKind: m.agentKind,
          agentStatus: m.agentStatus,
        };
      })
    : [];
  const rawWs = typeof group.workspacePath === "string" ? group.workspacePath : "";
  return {
    id: group.id,
    name: group.name,
    workspacePath: rawWs ? basename(rawWs) : "",
    description: group.description,
    pinned: Boolean(group.pinned),
    revision: group.revision,
    members,
  };
}

function sanitizeRemoteChatState(state: Data, limit: number): Data {
  const rawMessages = Array.isArray(state.messages) ? state.messages : [];
  const sliced = rawMessages.slice(-limit).map((raw) => {
    const m = isPlainObject(raw) ? raw : {};
    return {
      id: m.id,
      senderKind: m.senderKind,
      memberId: m.memberId,
      memberName: m.memberName,
      role: m.role,
      content: m.content,
      status: m.status,
      error: m.error,
      createdAt: m.createdAt,
    };
  });
  const activeRun = isPlainObject(state.activeRun)
    ? {
        id: state.activeRun.id,
        state: state.activeRun.state,
        round: state.activeRun.round,
        maxRounds: state.activeRun.maxRounds,
        requirement: state.activeRun.requirement,
        activeMemberId: state.activeRun.activeMemberId,
      }
    : null;
  return { messages: sliced, activeRun };
}

function checkRateLimit(
  bridge: ActiveBridge,
  key: string,
  maxHits: number,
  windowMs = RATE_WINDOW_MS,
): boolean {
  const now = Date.now();
  const prev = bridge.rateBuckets.get(key) ?? [];
  const fresh = prev.filter((ts) => now - ts < windowMs);
  if (fresh.length >= maxHits) {
    bridge.rateBuckets.set(key, fresh);
    return false;
  }
  fresh.push(now);
  bridge.rateBuckets.set(key, fresh);
  // Keep bucket map bounded under IP churn.
  if (bridge.rateBuckets.size > 512) {
    for (const [k, list] of bridge.rateBuckets.entries()) {
      const keep = list.filter((ts) => now - ts < windowMs);
      if (keep.length === 0) bridge.rateBuckets.delete(k);
      else bridge.rateBuckets.set(k, keep);
    }
  }
  return true;
}

function logThrottledWarn(
  bridge: ActiveBridge,
  event: string,
  meta: Data,
): void {
  const now = Date.now();
  if (now - bridge.lastWarnAt < WARN_LOG_INTERVAL_MS) return;
  bridge.lastWarnAt = now;
  logWarn(event, meta, bridge.dataDir);
}

function buildAllowedHosts(host: string, port: number, lanIps: string[]): Set<string> {
  const allowed = new Set<string>([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
  ]);
  if (host === "0.0.0.0") {
    for (const ip of lanIps) allowed.add(`${ip}:${port}`);
  } else {
    allowed.add(`${host}:${port}`);
  }
  return allowed;
}

function isHostAllowed(bridge: ActiveBridge, req: IncomingMessage): boolean {
  const rawHost = String(req.headers.host ?? "").trim().toLowerCase();
  if (!rawHost) return false;
  return bridge.allowedHosts.has(rawHost);
}

function isOriginAllowed(req: IncomingMessage): boolean {
  // Native mobile clients omit Origin; reject browser cross-origin calls to prevent DNS rebinding / CSRF.
  const origin = req.headers.origin;
  return origin === undefined || String(origin).trim() === "";
}

function verifyDeviceToken(dataDir: string, bearer: string): { id: string; name: string } | null {
  const clean = bearer.trim();
  if (!clean || clean.length > 256) return null;
  const hashHex = hashToken(clean);
  const candidateBuf = Buffer.from(hashHex, "hex");
  return withDb(dataDir, (db) => {
    const row = db
      .prepare(
        "SELECT id, name, token_hash, last_seen_at FROM remote_devices WHERE token_hash = ? AND revoked_at = ''",
      )
      .get(hashHex) as
      | { id: string; name: string; token_hash: string; last_seen_at: string }
      | undefined;
    if (!row) return null;
    const stored = Buffer.from(row.token_hash, "hex");
    if (stored.length !== candidateBuf.length || !timingSafeEqual(stored, candidateBuf)) {
      return null;
    }
    const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : 0;
    if (!lastSeenMs || Date.now() - lastSeenMs > LAST_SEEN_THROTTLE_MS) {
      db.prepare("UPDATE remote_devices SET last_seen_at = ? WHERE id = ?").run(
        nowIso(),
        row.id,
      );
    }
    return { id: row.id, name: row.name };
  });
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("请求体过大");
  }
}

function readJsonBody(req: IncomingMessage): Promise<Data> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let rejected = false;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      if (rejected) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejected = true;
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (rejected) return;
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) return resolve({});
        const parsed: unknown = JSON.parse(raw);
        if (!isPlainObject(parsed)) {
          return reject(new Error("请求体必须为 JSON 对象"));
        }
        resolve(parsed);
      } catch {
        reject(new Error("无效的 JSON 请求"));
      }
    });
    req.on("error", (err) => {
      if (!rejected) reject(err);
    });
  });
}

function sendJson(res: ServerResponse, status: number, payload: Data): void {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  });
  res.end(body);
}

function hasJsonContentType(req: IncomingMessage): boolean {
  const ct = String(req.headers["content-type"] ?? "").toLowerCase();
  return ct.startsWith("application/json");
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
        `SELECT id, name, created_at, last_seen_at
         FROM remote_devices
         WHERE revoked_at = ''
         ORDER BY created_at DESC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      created_at: string;
      last_seen_at: string;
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
  const lanIps = getAllLanIpv4();
  const lanIp = lanIps[0] ?? "";
  const baseUrl = active
    ? `http://${active.host === "0.0.0.0" ? lanIp || "127.0.0.1" : active.host}:${active.port}`
    : "";
  const pending =
    active?.pendingPair &&
    !active.pendingPair.consumed &&
    active.pendingPair.attempts < PAIR_MAX_ATTEMPTS &&
    active.pendingPair.expiresAt > Date.now()
      ? {
          code: active.pendingPair.code,
          expiresAt: new Date(active.pendingPair.expiresAt).toISOString(),
          attemptsLeft: PAIR_MAX_ATTEMPTS - active.pendingPair.attempts,
          qrPayload: JSON.stringify({ url: baseUrl, code: active.pendingPair.code }),
        }
      : null;

  return {
    enabled: Boolean(active),
    host: active?.host ?? "127.0.0.1",
    port: active?.port ?? DEFAULT_PORT,
    allowRemoteWrite: Boolean(active?.allowRemoteWrite),
    lanIp,
    lanIps,
    url: baseUrl,
    pendingPair: pending,
    tunnel: active?.tunnel
      ? {
          status: active.tunnel.status,
          relayUrl: active.tunnel.relayUrl,
          pairUri: buildTunnelPairUri({
            relayUrl: active.tunnel.relayUrl,
            roomId: active.tunnel.roomId,
            key: active.tunnel.roomKey,
          }),
        }
      : null,
    defaultRelayUrl: DEFAULT_CLOUD_RELAY_URL,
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
  active.pendingPair = { code, expiresAt, consumed: false, attempts: 0 };
  const lanIp = getAllLanIpv4()[0] ?? "";
  const url = `http://${active.host === "0.0.0.0" ? lanIp || "127.0.0.1" : active.host}:${active.port}`;
  return {
    code,
    expiresAt: new Date(expiresAt).toISOString(),
    attemptsLeft: PAIR_MAX_ATTEMPTS,
    url,
    qrPayload: JSON.stringify({ url, code }),
  };
}

export async function startRemoteBridge(
  dataDir: string,
  opts: {
    allowLan?: boolean;
    allowRemoteWrite?: boolean;
    port?: number;
    useCloudTunnel?: boolean;
    relayUrl?: string;
    dispatchFn: LocalDispatchFn;
  },
): Promise<Data> {
  const existing = bridges.get(dataDir);
  if (existing) {
    return getRemoteStatus(dataDir);
  }
  const pendingStart = startingBridges.get(dataDir);
  if (pendingStart) {
    return pendingStart;
  }

  const port =
    opts.port === undefined ? DEFAULT_PORT : Number(opts.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("端口号必须是 0 到 65535 之间的整数");
  }

  const host = opts.allowLan ? "0.0.0.0" : "127.0.0.1";
  const allowRemoteWrite = Boolean(opts.allowRemoteWrite);

  const startPromise = (async () => {
    const server = createServer((req, res) => {
      void (async () => {
        const bridge = bridges.get(dataDir);
        if (!bridge) return sendJson(res, 503, { error: "服务不可用" });

        // Defend against DNS rebinding and cross-origin browser requests.
        if (!isHostAllowed(bridge, req) || !isOriginAllowed(req)) {
          logThrottledWarn(bridge, "remote.request.rejected_origin_host", {
            host: String(req.headers.host ?? "").slice(0, 80),
            hasOrigin: Boolean(req.headers.origin),
          });
          return sendJson(res, 403, { error: "禁止的非预期 Host 或 Origin 请求" });
        }

        let url: URL;
        try {
          url = new URL(req.url ?? "/", "http://127.0.0.1");
        } catch {
          return sendJson(res, 400, { error: "无效的请求路径" });
        }

        const remoteIp = String(req.socket.remoteAddress ?? "unknown");

        if (req.method === "GET" && url.pathname === "/health") {
          return sendJson(res, 200, {
            ok: true,
            service: "relay-remote-bridge",
            transport: "http",
            encrypted: false,
            recommendedTunnel: "Tailscale / WireGuard / SSH",
          });
        }

        if (req.method === "POST" && url.pathname === "/pair") {
          if (!checkRateLimit(bridge, `pair:${remoteIp}`, RATE_MAX_PAIR_PER_IP)) {
            return sendJson(res, 429, { error: "配对尝试过于频繁，请稍后再试" });
          }
          if (!hasJsonContentType(req)) {
            return sendJson(res, 415, { error: "Content-Type 必须为 application/json" });
          }
          try {
            const body = await readJsonBody(req);
            const code = typeof body.code === "string" ? body.code.trim() : "";
            const rawName = typeof body.deviceName === "string" ? body.deviceName.trim() : "";
            const deviceName = rawName.slice(0, 64) || "Relay Mobile";
            const pending = bridge.pendingPair;
            if (
              !pending ||
              pending.consumed ||
              pending.attempts >= PAIR_MAX_ATTEMPTS ||
              pending.expiresAt <= Date.now()
            ) {
              return sendJson(res, 401, { error: "配对码已过期或失效，请在桌面端重新生成" });
            }
            const a = Buffer.from(code, "utf8");
            const b = Buffer.from(pending.code, "utf8");
            if (a.length !== b.length || !timingSafeEqual(a, b)) {
              pending.attempts += 1;
              if (pending.attempts >= PAIR_MAX_ATTEMPTS) {
                pending.consumed = true;
                logWarn("remote.pair.lockout", { remoteIp }, dataDir);
                return sendJson(res, 401, { error: "连续失败次数过多，配对码已失效" });
              }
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
              allowRemoteWrite: bridge.allowRemoteWrite,
            });
          } catch (err) {
            if (err instanceof PayloadTooLargeError) {
              return sendJson(res, 413, { error: err.message });
            }
            return sendJson(res, 400, {
              error: err instanceof Error ? err.message : "配对请求失败",
            });
          }
        }

        if (req.method === "POST" && url.pathname === "/rpc") {
          if (!hasJsonContentType(req)) {
            return sendJson(res, 415, { error: "Content-Type 必须为 application/json" });
          }
          const device = verifyDeviceToken(dataDir, extractBearer(req));
          if (!device) {
            if (!checkRateLimit(bridge, `unauth:${remoteIp}`, RATE_MAX_UNAUTH_PER_IP)) {
              return sendJson(res, 429, { error: "未授权请求过于频繁" });
            }
            logThrottledWarn(bridge, "remote.rpc.unauthorized", { path: url.pathname });
            return sendJson(res, 401, { error: "未授权设备或令牌已撤销" });
          }
          try {
            const body = await readJsonBody(req);
            const method = typeof body.method === "string" ? body.method.trim() : "";
            const safeMethod = method.slice(0, 64);
            if (!REMOTE_RPC_ALLOWLIST.has(method)) {
              logThrottledWarn(bridge, "remote.rpc.blocked", {
                deviceId: device.id,
                method: safeMethod,
              });
              return sendJson(res, 403, { error: `远程端禁止调用此方法：${safeMethod}` });
            }
            const rawParams = isPlainObject(body.params) ? body.params : {};
            const params = stripInternalParams(rawParams);

            if (method === "chat.send") {
              const mode = typeof params.mode === "string" ? params.mode : "chat";
              if (
                (mode === "repair_review" || mode === "team") &&
                !bridge.allowRemoteWrite
              ) {
                return sendJson(res, 403, {
                  error: "桌面端未开启远程写代码权限，请使用普通对话或只读模式",
                });
              }
              if (mode !== "chat" && mode !== "review_once" && mode !== "repair_review") {
                return sendJson(res, 400, { error: "不支持的协作模式" });
              }
              params.mode = mode;
            }

            const result = await opts.dispatchFn(dataDir, method, params);
            if (method === "group.list" && Array.isArray(result.groups)) {
              return sendJson(res, 200, {
                ok: true,
                result: { groups: result.groups.map((g) => sanitizeRemoteGroup(g as Data)) },
              });
            }
            if (method === "group.get" && isPlainObject(result.group)) {
              return sendJson(res, 200, {
                ok: true,
                result: { group: sanitizeRemoteGroup(result.group) },
              });
            }
            if (method === "chat.state") {
              const rawLimit = typeof params.limit === "number" ? params.limit : DEFAULT_CHAT_LIMIT;
              const limit = Math.max(1, Math.min(200, Math.floor(rawLimit)));
              return sendJson(res, 200, {
                ok: true,
                result: sanitizeRemoteChatState(result, limit),
              });
            }
            if (method === "system.status") {
              return sendJson(res, 200, {
                ok: true,
                result: {
                  ...result,
                  remoteSecurity: {
                    transport: "http",
                    encrypted: false,
                    allowRemoteWrite: bridge.allowRemoteWrite,
                    recommendedTunnel: "Tailscale / WireGuard / SSH",
                  },
                },
              });
            }
            return sendJson(res, 200, { ok: true, result });
          } catch (err) {
            if (err instanceof PayloadTooLargeError) {
              return sendJson(res, 413, { error: err.message });
            }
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
    const lanIps = getAllLanIpv4();
    const bridgeEntry: ActiveBridge = {
      server,
      host,
      port: actualPort,
      dataDir,
      allowRemoteWrite,
      allowedHosts: buildAllowedHosts(host, actualPort, lanIps),
      pendingPair: null,
      rateBuckets: new Map(),
      lastWarnAt: 0,
    };
    if (opts.useCloudTunnel) {
      const relayUrl = (opts.relayUrl?.trim() || DEFAULT_CLOUD_RELAY_URL).replace(/\/+$/, "");
      const roomId = generateRoomId();
      const roomKey = generateRoomKey();
      const tunnelState = {
        client: null as unknown as RelayTunnelClient,
        relayUrl,
        roomId,
        roomKey,
        status: "connecting" as TunnelStatus,
      };
      const client = new RelayTunnelClient({
        relayUrl,
        roomId,
        roomKey,
        dataDir,
        allowRemoteWrite,
        dispatch: opts.dispatchFn,
        onStatusChange: (next) => {
          tunnelState.status = next;
        },
      });
      tunnelState.client = client;
      bridgeEntry.tunnel = tunnelState;
      client.start();
    }
    bridges.set(dataDir, bridgeEntry);
    logInfo(
      "remote.started",
      { host, port: actualPort, allowRemoteWrite, cloudTunnel: Boolean(opts.useCloudTunnel) },
      dataDir,
    );
    return getRemoteStatus(dataDir);
  })();

  startingBridges.set(dataDir, startPromise);
  try {
    return await startPromise;
  } finally {
    startingBridges.delete(dataDir);
  }
}

export async function stopRemoteBridge(dataDir: string): Promise<Data> {
  const existing = bridges.get(dataDir);
  if (existing) {
    bridges.delete(dataDir);
    existing.tunnel?.client.stop();
    existing.server.closeIdleConnections?.();
    existing.server.closeAllConnections?.();
    await new Promise<void>((resolve) => existing.server.close(() => resolve()));
    logInfo("remote.stopped", {}, dataDir);
  }
  return getRemoteStatus(dataDir);
}

export async function stopAllRemoteBridges(): Promise<number> {
  const keys = Array.from(bridges.keys());
  for (const dataDir of keys) {
    await stopRemoteBridge(dataDir);
  }
  return keys.length;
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
      allowRemoteWrite: Boolean(params.allowRemoteWrite),
      useCloudTunnel: Boolean(params.useCloudTunnel),
      relayUrl: typeof params.relayUrl === "string" ? params.relayUrl : undefined,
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
