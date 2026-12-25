import type { TunnelConfig } from "../types";
import { decryptEnvelope, encryptEnvelope } from "./e2ee";

const RPC_TIMEOUT_MS = 12_000;

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function toClientWsUrl(relayUrl: string, roomId: string): string {
  const base = relayUrl.trim().replace(/\/+$/, "");
  const wsBase = base
    .replace(/^https:\/\//i, "wss://")
    .replace(/^http:\/\//i, "ws://");
  return `${wsBase}/ws/${encodeURIComponent(roomId)}?role=client`;
}

class MobileTunnelManager {
  private ws: WebSocket | null = null;
  private activeKey = "";
  private activeRoomKey = "";
  private openPromise: Promise<WebSocket> | null = null;
  private readonly pending = new Map<string, PendingCall>();
  private reqSeq = 1;

  private ensureSocket(tunnel: TunnelConfig): Promise<WebSocket> {
    const key = `${tunnel.relayUrl}|${tunnel.roomId}`;
    if (this.ws && this.activeKey === key && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve(this.ws);
    }
    if (this.openPromise && this.activeKey === key) {
      return this.openPromise;
    }
    this.disconnect();
    this.activeKey = key;
    this.activeRoomKey = tunnel.roomKey;

    const url = toClientWsUrl(tunnel.relayUrl, tunnel.roomId);
    const promise = new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      const connectTimer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(new Error("连接全球中继超时"));
      }, 10_000);

      ws.onopen = () => {
        clearTimeout(connectTimer);
        this.openPromise = null;
        resolve(ws);
      };
      ws.onmessage = (event) => {
        const raw = typeof event.data === "string" ? event.data : "";
        if (!raw) return;
        this.handleMessage(raw);
      };
      ws.onerror = () => {
        clearTimeout(connectTimer);
        this.openPromise = null;
        reject(new Error("无法连接到云中继服务"));
      };
      ws.onclose = () => {
        clearTimeout(connectTimer);
        this.openPromise = null;
        if (this.ws === ws) this.ws = null;
        this.failAll(new Error("加密连接已断开，请重试"));
      };
    });
    this.openPromise = promise;
    return promise;
  }

  private handleMessage(raw: string): void {
    try {
      const env = JSON.parse(raw) as unknown;
      const plaintext = decryptEnvelope(this.activeRoomKey, env);
      const msg = JSON.parse(plaintext) as {
        id?: string;
        ok?: boolean;
        result?: unknown;
        error?: string;
      };
      if (!msg.id || !this.pending.has(msg.id)) return;
      const entry = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || "桌面端执行失败"));
    } catch {
      /* ignore invalid or tampered frames */
    }
  }

  private failAll(err: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  disconnect(): void {
    this.openPromise = null;
    this.activeKey = "";
    if (this.ws) {
      try {
        this.ws.close(1000, "Disconnected");
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.failAll(new Error("已断开连接"));
  }

  async call<T>(
    tunnel: TunnelConfig,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const ws = await this.ensureSocket(tunnel);
    const id = `m_${Date.now()}_${this.reqSeq++}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("桌面端响应超时，请确认桌面 Relay 已开启"));
      }, RPC_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer,
      });
      const env = encryptEnvelope(
        tunnel.roomKey,
        JSON.stringify({ id, method, params }),
      );
      ws.send(JSON.stringify(env));
    });
  }
}

export const mobileTunnel = new MobileTunnelManager();
