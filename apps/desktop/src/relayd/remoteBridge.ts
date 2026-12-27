import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { BrowserDevices, cloudBrowserLink, hasBrowserClient, isPrivateLan, serveBrowserClient } from "./browserClient.js";
import { networkInterfaces } from "node:os";
import { nowIso, withDb, type Data } from "./db.js";
import { buildTunnelPairUri, generateRoomId, generateRoomKey } from "./e2ee.js";
import { logInfo, logWarn } from "./logger.js";
import {
  DEFAULT_CLOUD_RELAY_URL,
  RelayTunnelClient,
  type TunnelStatus,
} from "./relayTunnelClient.js";
import {
  isPlainObject,
  REMOTE_RPC_ALLOWLIST,
  remoteMethods,
  sanitizeRemoteResponse,
  remoteParams,
  validateRemoteChatSendMode,
} from "./remoteRpcPolicy.js";

import { directSummaries, readDirectHistory } from "./remoteHistory.js";

export { REMOTE_RPC_ALLOWLIST };

const PAIR_TTL_MS = 5 * 60 * 1000;
const PAIR_MAX_ATTEMPTS = 5;
const MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_PORT = 43817;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_PAIR_PER_IP = 15;
const RATE_MAX_UNAUTH_PER_IP = 30;
const WARN_LOG_INTERVAL_MS = 10 * 1000;
const LAST_SEEN_THROTTLE_MS = 60 * 1000;

interface PendingPairCode {
  client: "app" | "browser";
  pairedId?: string;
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
  allowDirectHistory: boolean;
  directGrants: Set<string>;
  allowedHosts: Set<string>;
  pendingPair: PendingPairCode | null;
  browsers: BrowserDevices;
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

function servesBrowser(bridge:ActiveBridge,req:IncomingMessage) {
  const address = req.socket.localAddress ?? "";
  return bridge.host === "0.0.0.0" && !bridge.tunnel &&
    (address === "127.0.0.1" || isPrivateLan(address)) && hasBrowserClient();
}

function isOriginAllowed(bridge:ActiveBridge, req:IncomingMessage):boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true; // Native client.
  return servesBrowser(bridge,req) &&
    origin==="http://"+req.headers.host && req.headers["sec-fetch-site"]!=="cross-site";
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
    return [...(bridges.get(dataDir)?.browsers.list() ?? []), ...rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
    }))];
  });
}

export function revokeRemoteDevice(dataDir: string, deviceId: string): Data {
  const clean = deviceId.trim();
  if (!clean) throw new Error("缺少设备 ID");
  bridges.get(dataDir)?.directGrants.delete(clean);
  if (bridges.get(dataDir)?.browsers.revoke(clean)) return {revoked:true,id:clean};
  return withDb(dataDir, (db) => {
    const info = db
      .prepare("UPDATE remote_devices SET revoked_at = ? WHERE id = ? AND revoked_at = ''")
      .run(nowIso(), clean);
    return { revoked: info.changes > 0, id: clean };
  });
}

export function getRemoteStatus(dataDir: string): Data {
  const active = bridges.get(dataDir);
  // Never advertise public interfaces as trusted Wi-Fi invitations.
  const lanIps = getAllLanIpv4().filter(ip=>isPrivateLan(ip) &&
    (!active || active.allowedHosts.has(ip+":"+active.port)));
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
          client: active.pendingPair.client,
          code: active.pendingPair.code,
          expiresAt: new Date(active.pendingPair.expiresAt).toISOString(),
          attemptsLeft: PAIR_MAX_ATTEMPTS - active.pendingPair.attempts,
          qrPayload: active.pendingPair.client==="browser"
            ? lanIp ? baseUrl+"/connect#relay-lan="+active.pendingPair.code : ""
            : JSON.stringify({ url: baseUrl, code: active.pendingPair.code }),
        }
      : null;

  const pairUri = active?.tunnel ? buildTunnelPairUri({
    relayUrl:active.tunnel.relayUrl,roomId:active.tunnel.roomId,key:active.tunnel.roomKey,
  }) : "";
  return {
    browserAvailable: hasBrowserClient(),
    enabled: Boolean(active),
    host: active?.host ?? "127.0.0.1",
    port: active?.port ?? DEFAULT_PORT,
    allowRemoteWrite: Boolean(active?.allowRemoteWrite),
    allowDirectHistory: Boolean(active?.allowDirectHistory),
    lanIp,
    lanIps,
    url: baseUrl,
    pendingPair: pending,
    pairedId: active?.pendingPair?.pairedId,
    tunnel: active?.tunnel
      ? {
          status: active.tunnel.status,
          relayUrl: active.tunnel.relayUrl,
          pairUri,
          browserUrl: cloudBrowserLink(pairUri),
        }
      : null,
    defaultRelayUrl: DEFAULT_CLOUD_RELAY_URL,
    devices: listRemoteDevices(dataDir),
    allowlist: Array.from(remoteMethods(Boolean(active?.allowDirectHistory))),
  };
}

export function createPairCode(dataDir: string, client:"app"|"browser"="app"): Data {
  const active = bridges.get(dataDir);
  if (!active) {
    throw new Error("请先开启手机远程控制服务");
  }
  if (client==="browser" && (active.host!=="0.0.0.0" || active.tunnel || !hasBrowserClient()))
    throw Error("请使用包含网页客户端的桌面版并开启局域网连接");
  const code = String(randomInt(100000, 1000000));
  const expiresAt = Date.now() + PAIR_TTL_MS;
  active.pendingPair = { client, code, expiresAt, consumed: false, attempts: 0 };
  const status = getRemoteStatus(dataDir);
  return {...(status.pendingPair as Data),url:status.url};
}

export async function startRemoteBridge(
  dataDir: string,
  opts: {
    allowLan?: boolean;
    allowRemoteWrite?: boolean;
    allowDirectHistory?: boolean;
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
  const allowDirectHistory = opts.allowDirectHistory === true;

  const startPromise = (async () => {
    const server = createServer((req, res) => {
      void (async () => {
        const bridge = bridges.get(dataDir);
        if (!bridge) return sendJson(res, 503, { error: "服务不可用" });

        // Defend against DNS rebinding and cross-origin browser requests.
        if (!isHostAllowed(bridge, req) || !isOriginAllowed(bridge,req)) {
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

        const origin = req.headers.origin;
        if (req.method==="GET" && servesBrowser(bridge,req) &&
            req.url===url.pathname && serveBrowserClient(url.pathname,res)) return;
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
            if (bridges.get(dataDir)!==bridge) return sendJson(res,401,{error:"服务已关闭"});
            const pending = bridge.pendingPair;
            if (
              !pending ||
              pending.client!==(origin ? "browser" : "app") ||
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
            if (origin) bridge.browsers.add(hashToken(rawToken),id,deviceName,origin);
            else withDb(dataDir, (db) => {
              db.prepare(
                `INSERT INTO remote_devices (id, name, token_hash, created_at, last_seen_at, revoked_at)
                 VALUES (?, ?, ?, ?, ?, '')`,
              ).run(id, deviceName, hashToken(rawToken), nowIso(), nowIso());
            });
            // A persistent device from an earlier service never inherits this opt-in.
            if (bridge.allowDirectHistory) bridge.directGrants.add(id);
            pending.pairedId = id;
            logInfo("remote.pair.ok", { deviceId: id, deviceName }, dataDir);
            return sendJson(res, 200, {
              ok: true,
              deviceId: id,
              token: rawToken,
              allowlist: Array.from(remoteMethods(bridge.allowDirectHistory)),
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

        if (req.method==="POST" && origin && url.pathname==="/disconnect") {
          const device=bridge.browsers.verify(hashToken(extractBearer(req)),origin);
          if (!device) return sendJson(res,401,{error:"授权已失效"});
          bridge.directGrants.delete(device.id);
          bridge.browsers.revoke(device.id);
          return sendJson(res,200,{ok:true});
        }

        if (req.method === "POST" && url.pathname === "/rpc") {
          if (!hasJsonContentType(req)) {
            return sendJson(res, 415, { error: "Content-Type 必须为 application/json" });
          }
          const token = extractBearer(req);
          const device = origin ? bridge.browsers.verify(hashToken(token),origin) : verifyDeviceToken(dataDir,token);
          if (!device) {
            if (!checkRateLimit(bridge, `unauth:${remoteIp}`, RATE_MAX_UNAUTH_PER_IP)) {
              return sendJson(res, 429, { error: "未授权请求过于频繁" });
            }
            logThrottledWarn(bridge, "remote.rpc.unauthorized", { path: url.pathname });
            return sendJson(res, 401, { error: "未授权设备或令牌已撤销" });
          }
          try {
            const body = await readJsonBody(req);
            // Recheck after reading the body. Revoking a grant while a request is
            // in flight must prevent it from reaching the group dispatcher.
            if (bridges.get(dataDir)!==bridge || (origin && !bridge.browsers.verify(hashToken(token),origin)))
              return sendJson(res,401,{error:"授权已失效"});
            const method = typeof body.method === "string" ? body.method.trim() : "";
            const safeMethod = method.slice(0, 64);
            const direct = bridge.directGrants.has(device.id);
            if (!remoteMethods(direct).has(method)) {
              logThrottledWarn(bridge, "remote.rpc.blocked", {
                deviceId: device.id,
                method: safeMethod,
              });
              return sendJson(res, 403, { error: `远程端禁止调用此方法：${safeMethod}` });
            }
            const rawParams = isPlainObject(body.params) ? body.params : {};
            const params = remoteParams(rawParams,method,bridge.allowRemoteWrite);

            if (method === "chat.send") {
              const check = validateRemoteChatSendMode(params, bridge.allowRemoteWrite);
              if (!check.ok) {
                return sendJson(res, check.status, { error: check.error });
              }
              params.mode = check.mode;
            }

            if (method === "direct.history") {
              return sendJson(res, 200, {ok: true, result: readDirectHistory(dataDir, params)});
            }
            const raw = await opts.dispatchFn(dataDir, method, params);
            const result = sanitizeRemoteResponse(method, params, raw, {
              transport: "http",
              encrypted: false,
              allowRemoteWrite: bridge.allowRemoteWrite,
              recommendedTunnel: "Cloud Relay E2EE / Tailscale / WireGuard",
            });
            if (method === "group.list" && params.includeDirect === true)
              result.direct = bridge.directGrants.has(device.id) ? directSummaries(dataDir) : null;
            return sendJson(res, 200, {ok: true, result});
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
      allowDirectHistory,
      directGrants: new Set(),
      allowedHosts: buildAllowedHosts(host, actualPort, lanIps),
      pendingPair: null,
      browsers: new BrowserDevices(),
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
        allowDirectHistory,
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
      allowDirectHistory: params.allowDirectHistory === true,
      useCloudTunnel: Boolean(params.useCloudTunnel),
      relayUrl: typeof params.relayUrl === "string" ? params.relayUrl : undefined,
      port: typeof params.port === "number" ? params.port : DEFAULT_PORT,
      dispatchFn,
    });
  }
  if (method === "remote.stop") return await stopRemoteBridge(dataDir);
  if (method === "remote.createPairCode") return createPairCode(dataDir,params.client==="browser" ? "browser" : "app");
  if (method === "remote.cancelPairCode") {
    const active=bridges.get(dataDir);
    const pending=active?.pendingPair;
    if (active && pending && pending.code===params.code && !pending.consumed)
      active.pendingPair=null;
    return getRemoteStatus(dataDir);
  }
  if (method === "remote.listDevices") return { devices: listRemoteDevices(dataDir) };
  if (method === "remote.revokeDevice") {
    return revokeRemoteDevice(dataDir, String(params.id ?? ""));
  }
  throw new Error("不支持的远程控制操作");
}
