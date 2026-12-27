import { randomBytes } from "node:crypto";
import type { Data } from "./db.js";
import { decryptEnvelope, decryptEnvelopeV2, encryptEnvelope, encryptEnvelopeV2, ReplayGuard } from "./e2ee.js";
import { directSummaries, readDirectHistory } from "./remoteHistory.js";
import { logInfo, logWarn } from "./logger.js";
import {
  remoteMethods,
  sanitizeRemoteResponse,
  remoteParams,
  validateRemoteChatSendMode,
} from "./remoteRpcPolicy.js";

export const DEFAULT_CLOUD_RELAY_URL =
  "wss://relay-cloud-relay.yb0119yb.workers.dev";

const MIN_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const MAX_INCOMING_FRAME_BYTES = 256 * 1024;

export type TunnelStatus = "disconnected" | "connecting" | "connected";

export interface RelayTunnelOptions {
  relayUrl: string;
  roomId: string;
  roomKey: string;
  dataDir: string;
  allowRemoteWrite: boolean;
  allowDirectHistory?: boolean;
  dispatch: (dataDir: string, method: string, params: Data) => Promise<Data>;
  onStatusChange?: (status: TunnelStatus) => void;
}

interface TunnelRpcRequest {
  id: string;
  method: string;
  params?: Data;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
}

export function toWebSocketUrl(relayUrl: string, roomId: string): string {
  const base = relayUrl.trim().replace(/\/+$/, "");
  const parsed = new URL(base);
  if (parsed.protocol === "http:" || parsed.protocol === "ws:") {
    if (!isLoopbackHost(parsed.hostname)) {
      throw new Error("非本机云中继地址必须使用 wss:// 或 https://");
    }
    parsed.protocol = "ws:";
  } else if (parsed.protocol === "https:" || parsed.protocol === "wss:") {
    parsed.protocol = "wss:";
  } else {
    throw new Error("不支持的云中继协议");
  }
  parsed.search = "";
  parsed.hash = "";
  const pathname = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `${pathname}/ws/${encodeURIComponent(roomId)}`;
  parsed.searchParams.set("role", "host");
  return parsed.toString();
}

/**
 * Outbound E2EE WebSocket tunnel client (inspired by slopus/happy).
 * Connects Relay Desktop outbound to a zero-knowledge Cloud Relay Worker so
 * mobile clients can control the host globally without port forwarding or VPNs.
 */
export class RelayTunnelClient {
  private ws: WebSocket | null = null;
  private stopped = false;
  private backoffMs = MIN_BACKOFF_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private status: TunnelStatus = "disconnected";
  private readonly hostToken = randomBytes(24).toString("base64url");
  private readonly replayGuard = new ReplayGuard();
  private outSeq = 1;

  constructor(private readonly opts: RelayTunnelOptions) {}

  getStatus(): TunnelStatus {
    return this.status;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, "Client stopped");
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.setStatus("disconnected");
  }

  private setStatus(next: TunnelStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.opts.onStatusChange?.(next);
  }

  private connect(): void {
    if (this.stopped) return;
    this.setStatus("connecting");
    const targetUrl = toWebSocketUrl(this.opts.relayUrl, this.opts.roomId);
    const ws = new WebSocket(targetUrl, ["relay-v1", `auth.${this.hostToken}`]);
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.stopped) {
        ws.close(1000, "Stopped");
        return;
      }
      this.backoffMs = MIN_BACKOFF_MS;
      this.setStatus("connected");
      logInfo("remote.tunnel.connected", { relayUrl: this.opts.relayUrl }, this.opts.dataDir);
    });

    ws.addEventListener("message", (event) => {
      const data = typeof event.data === "string" ? event.data : "";
      if (!data || Buffer.byteLength(data, "utf8") > MAX_INCOMING_FRAME_BYTES) return;
      void this.handleCiphertext(ws, data);
    });

    ws.addEventListener("close", () => {
      if (this.ws === ws) this.ws = null;
      this.setStatus("disconnected");
      if (!this.stopped) this.scheduleReconnect();
    });

    ws.addEventListener("error", () => {
      logWarn("remote.tunnel.error", { relayUrl: this.opts.relayUrl }, this.opts.dataDir);
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.stopped) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  private sendEncrypted(
    ws: WebSocket,
    payload: Record<string, unknown>,
    useV2 = true,
  ): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    const envelope = useV2
      ? encryptEnvelopeV2(this.opts.roomKey, JSON.stringify(payload), {
          roomId: this.opts.roomId,
          dir: "h2c",
          seq: this.outSeq++,
        })
      : encryptEnvelope(this.opts.roomKey, JSON.stringify(payload));
    ws.send(JSON.stringify(envelope));
  }

  private async handleCiphertext(ws: WebSocket, raw: string): Promise<void> {
    let req: TunnelRpcRequest;
    let isV2 = false;
    try {
      const env = JSON.parse(raw) as Record<string, unknown>;
      let plaintext: string;
      if (env && env.v === 2) {
        isV2 = true;
        plaintext = decryptEnvelopeV2(this.opts.roomKey, env, {
          roomId: this.opts.roomId,
          dir: "c2h",
          replayGuard: this.replayGuard,
        }).plaintext;
      } else {
        plaintext = decryptEnvelope(this.opts.roomKey, env);
      }
      const parsed = JSON.parse(plaintext) as Record<string, unknown>;
      if (typeof parsed.id !== "string" || typeof parsed.method !== "string") return;
      req = {
        id: parsed.id,
        method: parsed.method.trim(),
        params:
          parsed.params && typeof parsed.params === "object" && !Array.isArray(parsed.params)
            ? (parsed.params as Data)
            : {},
      };
    } catch {
      // Silently drop invalid/tampered/replayed ciphertext frames without leaking oracle details.
      return;
    }

    const direct = isV2 && this.opts.allowDirectHistory === true;
    if (!remoteMethods(direct).has(req.method)) {
      this.sendEncrypted(ws, { id: req.id, ok: false, error: "方法不在远程白名单内" }, isV2);
      return;
    }
    const cleanParams = remoteParams(req.params ?? {},req.method,this.opts.allowRemoteWrite);
    if (req.method === "chat.send") {
      const check = validateRemoteChatSendMode(cleanParams, this.opts.allowRemoteWrite);
      if (!check.ok) {
        this.sendEncrypted(ws, { id: req.id, ok: false, error: check.error }, isV2);
        return;
      }
      cleanParams.mode = check.mode;
    }
    try {
      if (req.method === "direct.history") {
        const result = readDirectHistory(this.opts.dataDir, cleanParams);
        this.sendEncrypted(ws, { id: req.id, ok: true, result }, isV2);
        return;
      }
      const rawResult = await this.opts.dispatch(this.opts.dataDir, req.method, cleanParams);
      const result = sanitizeRemoteResponse(req.method, cleanParams, rawResult, {
        transport: "e2ee-wss",
        encrypted: true,
        allowRemoteWrite: this.opts.allowRemoteWrite,
      });
      if (req.method === "group.list" && cleanParams.includeDirect === true)
        result.direct = direct ? directSummaries(this.opts.dataDir) : null;
      this.sendEncrypted(ws, { id: req.id, ok: true, result }, isV2);
    } catch (err) {
      this.sendEncrypted(
        ws,
        {
          id: req.id,
          ok: false,
          error: err instanceof Error ? err.message : "远程调用失败",
        },
        isV2,
      );
    }
  }
}
