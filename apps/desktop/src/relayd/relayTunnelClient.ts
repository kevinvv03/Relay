import type { Data } from "./db.js";
import { decryptEnvelope, encryptEnvelope } from "./e2ee.js";
import { logInfo, logWarn } from "./logger.js";
import { REMOTE_RPC_ALLOWLIST } from "./remoteBridge.js";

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
  dispatch: (dataDir: string, method: string, params: Data) => Promise<Data>;
  onStatusChange?: (status: TunnelStatus) => void;
}

interface TunnelRpcRequest {
  id: string;
  method: string;
  params?: Data;
}

function stripInternalParams(raw: Data): Data {
  const out: Data = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith("_")) continue;
    out[k] = v;
  }
  return out;
}

function toWebSocketUrl(relayUrl: string, roomId: string): string {
  const base = relayUrl.trim().replace(/\/+$/, "");
  const wsBase = base
    .replace(/^https:\/\//i, "wss://")
    .replace(/^http:\/\//i, "ws://");
  return `${wsBase}/ws/${encodeURIComponent(roomId)}?role=host`;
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
    const ws = new WebSocket(targetUrl);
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

  private sendEncrypted(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    const envelope = encryptEnvelope(this.opts.roomKey, JSON.stringify(payload));
    ws.send(JSON.stringify(envelope));
  }

  private async handleCiphertext(ws: WebSocket, raw: string): Promise<void> {
    let req: TunnelRpcRequest;
    try {
      const env = JSON.parse(raw) as unknown;
      const plaintext = decryptEnvelope(this.opts.roomKey, env);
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
      // Silently drop invalid/tampered ciphertext frames without leaking oracle details.
      return;
    }

    if (!REMOTE_RPC_ALLOWLIST.has(req.method)) {
      this.sendEncrypted(ws, { id: req.id, ok: false, error: "方法不在远程白名单内" });
      return;
    }
    const cleanParams = stripInternalParams(req.params ?? {});
    if (req.method === "chat.send") {
      const mode = String(cleanParams.mode ?? "chat");
      if ((mode === "repair_review" || mode === "team") && !this.opts.allowRemoteWrite) {
        this.sendEncrypted(ws, {
          id: req.id,
          ok: false,
          error: "桌面端未开启远程修改代码权限",
        });
        return;
      }
    }
    try {
      const result = await this.opts.dispatch(this.opts.dataDir, req.method, cleanParams);
      this.sendEncrypted(ws, { id: req.id, ok: true, result });
    } catch (err) {
      this.sendEncrypted(ws, {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : "远程调用失败",
      });
    }
  }
}
