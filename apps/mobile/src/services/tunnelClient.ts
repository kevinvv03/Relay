import type { TunnelConfig } from "../types";
import { decryptEnvelopeV2, encryptEnvelopeV2, ReplayGuard } from "./e2ee";

const RPC_TIMEOUT_MS = 12_000;
const MAX_INCOMING_FRAME_BYTES = 256 * 1024;

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function toClientWsUrl(relayUrl: string, roomId: string): string {
  const parsed = new URL(relayUrl.trim());
  if (parsed.protocol === "https:" || parsed.protocol === "wss:") {
    parsed.protocol = "wss:";
  } else if (parsed.protocol === "http:" || parsed.protocol === "ws:") {
    parsed.protocol = "ws:";
  } else {
    throw new Error("不支持的云中继协议");
  }
  parsed.search = "";
  parsed.hash = "";
  const pathname = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `${pathname}/ws/${encodeURIComponent(roomId)}`;
  parsed.searchParams.set("role", "client");
  return parsed.toString();
}

class MobileTunnelManager {
  private ws: WebSocket | null = null;
  private activeKey = "";
  private activeRoomId = "";
  private activeRoomKey = "";
  private openPromise: Promise<WebSocket> | null = null;
  private readonly pending = new Map<string, PendingCall>();
  private replayGuard = new ReplayGuard();
  private reqSeq = 1;
  private outSeq = 1;

  private ensureSocket(tunnel: TunnelConfig): Promise<WebSocket> {
    const key = `${tunnel.relayUrl}|${tunnel.roomId}`;
    const sameRoom = this.activeKey === key && this.activeRoomKey === tunnel.roomKey;
    if (this.ws && sameRoom && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve(this.ws);
    }
    if (this.openPromise && sameRoom) {
      return this.openPromise;
    }
    this.disconnect();
    this.activeKey = key;
    this.activeRoomId = tunnel.roomId;
    this.activeRoomKey = tunnel.roomKey;
    this.replayGuard = new ReplayGuard();

    const url = toClientWsUrl(tunnel.relayUrl, tunnel.roomId);
    const ws = new WebSocket(url, ["relay-v1"]);
    this.ws = ws;
    const promise = new Promise<WebSocket>((resolve, reject) => {
      const connectTimer = setTimeout(() => {
        if (this.ws === ws) this.openPromise = null;
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(new Error("连接全球中继超时"));
      }, 10_000);

      ws.onopen = () => {
        clearTimeout(connectTimer);
        if (this.ws !== ws) return reject(new Error("连接已切换"));
        this.openPromise = null;
        resolve(ws);
      };
      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        const raw = typeof event.data === "string" ? event.data : "";
        if (!raw || raw.length > MAX_INCOMING_FRAME_BYTES) return;
        this.handleMessage(raw);
      };
      ws.onerror = () => {
        clearTimeout(connectTimer);
        if (this.ws === ws) this.openPromise = null;
        reject(new Error("无法连接到云中继服务"));
      };
      ws.onclose = () => {
        clearTimeout(connectTimer);
        reject(new Error("加密连接已断开，请重试"));
        if (this.ws !== ws) return;
        this.openPromise = null;
        this.ws = null;
        this.failAll(new Error("加密连接已断开，请重试"));
      };
    });
    this.openPromise = promise;
    return promise;
  }

  private handleMessage(raw: string): void {
    try {
      const env = JSON.parse(raw) as unknown;
      const { plaintext } = decryptEnvelopeV2(this.activeRoomKey, env, {
        roomId: this.activeRoomId,
        dir: "h2c",
        replayGuard: this.replayGuard,
      });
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
      /* ignore invalid, tampered, or replayed frames */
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
    this.activeRoomId = "";
    this.activeRoomKey = "";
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
    if (ws !== this.ws || ws.readyState !== WebSocket.OPEN) throw new Error("加密连接已断开，请重试");
    const id = `m_${Date.now()}_${this.reqSeq++}`;
    const env = encryptEnvelopeV2(tunnel.roomKey, JSON.stringify({ id, method, params }), {
      roomId: tunnel.roomId,
      dir: "c2h",
      seq: this.outSeq++,
    });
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
      try {
        ws.send(JSON.stringify(env));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
}

export const mobileTunnel = new MobileTunnelManager();
