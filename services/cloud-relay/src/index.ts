/**
 * Zero-knowledge WebSocket relay for Relay (inspired by slopus/happy).
 *
 * Security invariants:
 * - Relays opaque E2EE ciphertext frames only; never inspects, stores, or logs payloads.
 * - Strict roomId format (^[A-Za-z0-9_-]{16,64}$) and role ("host" | "client").
 * - Hosts only receive client frames; clients only receive host frames (no client->client fanout).
 * - Hard caps on frame size (256 KiB) and room occupancy (1 host + up to 7 clients).
 */

export const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
export const MAX_FRAME_BYTES = 256 * 1024;
export const MAX_CLIENTS_PER_ROOM = 7;

export type RelayRole = "host" | "client";

export interface RelaySocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface RoomPeer<T extends RelaySocketLike = RelaySocketLike> {
  socket: T;
  role: RelayRole;
}

export function isValidRoomId(roomId: string): boolean {
  return ROOM_ID_RE.test(roomId);
}

export function parseRole(raw: string | null): RelayRole | null {
  if (raw === "host" || raw === "client") return raw;
  return null;
}

/**
 * Pure frame forwarding helper (shared between Durable Object runtime and unit tests).
 * Returns number of peers forwarded to, or -1 if frame exceeds MAX_FRAME_BYTES.
 */
export function forwardCiphertextFrame<T extends RelaySocketLike>(
  peers: Iterable<RoomPeer<T>>,
  sender: T,
  senderRole: RelayRole,
  payload: string,
): number {
  if (new TextEncoder().encode(payload).byteLength > MAX_FRAME_BYTES) {
    return -1;
  }
  const targetRole: RelayRole = senderRole === "host" ? "client" : "host";
  let sent = 0;
  for (const peer of peers) {
    if (peer.socket === sender || peer.role !== targetRole) continue;
    try {
      peer.socket.send(payload);
      sent += 1;
    } catch {
      /* drop stale socket; close handler cleans up */
    }
  }
  return sent;
}

// Minimal Cloudflare Workers / Durable Objects ambient types so this file needs no extra npm install.
interface DurableObjectStubLike {
  fetch(request: Request): Promise<Response>;
}

interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

interface DurableObjectStateLike {
  acceptWebSocket(ws: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): WebSocket[];
}

export interface Env {
  RELAY_ROOM: DurableObjectNamespaceLike;
}

declare const WebSocketPair: {
  new (): { 0: WebSocket; 1: WebSocket };
};

export class RelayRoom {
  private readonly ctx: DurableObjectStateLike;

  constructor(ctx: DurableObjectStateLike) {
    this.ctx = ctx;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response(JSON.stringify({ error: "Expected WebSocket upgrade" }), {
        status: 426,
        headers: { "Content-Type": "application/json" },
      });
    }
    const url = new URL(request.url);
    const role = parseRole(url.searchParams.get("role"));
    if (!role) {
      return new Response(JSON.stringify({ error: "Invalid role" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const existingHosts = this.ctx.getWebSockets("host");
    const existingClients = this.ctx.getWebSockets("client");

    if (role === "client" && existingClients.length >= MAX_CLIENTS_PER_ROOM) {
      return new Response(JSON.stringify({ error: "Room client limit reached" }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Replace previous host socket cleanly on desktop reconnect.
    if (role === "host") {
      for (const oldHost of existingHosts) {
        try {
          oldHost.close(1000, "Replaced by new host session");
        } catch {
          /* ignore */
        }
      }
    }

    const pair = new WebSocketPair();
    const clientSide = pair[0];
    const serverSide = pair[1];
    this.ctx.acceptWebSocket(serverSide, [role]);

    return new Response(null, {
      status: 101,
      webSocket: clientSide,
    } as ResponseInit & { webSocket: WebSocket });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") {
      ws.close(1003, "Only UTF-8 JSON ciphertext frames are supported");
      return;
    }
    const isHost = this.ctx.getWebSockets("host").includes(ws);
    const senderRole: RelayRole = isHost ? "host" : "client";
    const targetRole: RelayRole = isHost ? "client" : "host";
    const targets = this.ctx.getWebSockets(targetRole);
    const peers: RoomPeer<WebSocket>[] = targets.map((socket) => ({
      socket,
      role: targetRole,
    }));
    const sent = forwardCiphertextFrame(peers, ws, senderRole, message);
    if (sent === -1) {
      ws.close(1009, "Frame too large");
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close(1000, "Closed");
    } catch {
      /* ignore */
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return new Response(
        JSON.stringify({ ok: true, service: "relay-cloud-relay" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Route: /ws/:roomId?role=host|client
    const match = url.pathname.match(/^\/ws\/([^/]+)$/);
    if (!match) {
      return new Response(JSON.stringify({ error: "Not Found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    const roomId = match[1] ?? "";
    if (!isValidRoomId(roomId)) {
      return new Response(JSON.stringify({ error: "Invalid roomId" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }
    const id = env.RELAY_ROOM.idFromName(roomId);
    const stub = env.RELAY_ROOM.get(id);
    return stub.fetch(request);
  },
};
