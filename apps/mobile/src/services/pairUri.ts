export interface TunnelPairPayload {
  relayUrl: string;
  roomId: string;
  roomKey: string;
}

const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
// 32 raw bytes encoded as unpadded base64url is always 43 characters.
const KEY_B64URL_RE = /^[A-Za-z0-9_-]{43}$/;

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

/**
 * Strictly parse and validate a desktop E2EE pairing URI:
 * `relay://pair?relay=wss://...&room=<id>&key=<base64url-32-bytes>`
 */
export function parseTunnelPairUri(raw: string): TunnelPairPayload {
  const input = raw.trim();
  if (!input.startsWith("relay://pair?")) {
    throw new Error("无效的配对链接（必须以 relay://pair? 开头）");
  }
  const url = new URL(input);
  const relayRaw = (url.searchParams.get("relay") ?? "").trim().replace(/\/+$/, "");
  const roomId = (url.searchParams.get("room") ?? "").trim();
  const roomKey = (url.searchParams.get("key") ?? "").trim();

  if (!relayRaw) {
    throw new Error("配对链接缺少中继地址");
  }
  const relayParsed = new URL(relayRaw);
  const protocol = relayParsed.protocol.toLowerCase();
  const isSecure = protocol === "https:" || protocol === "wss:";
  const isLocalHttp =
    (protocol === "http:" || protocol === "ws:") && isLoopbackHost(relayParsed.hostname);
  if (!isSecure && !isLocalHttp) {
    throw new Error("云中继地址必须使用 wss:// 或 https:// 加密协议");
  }

  if (!ROOM_ID_RE.test(roomId)) {
    throw new Error("配对链接中的房间 ID 格式无效");
  }
  if (!KEY_B64URL_RE.test(roomKey)) {
    throw new Error("配对链接中的 E2EE 密钥长度无效");
  }

  return { relayUrl: relayRaw, roomId, roomKey };
}
