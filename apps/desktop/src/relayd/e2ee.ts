import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export interface E2eeEnvelope {
  v: 1;
  iv: string;
  ct: string;
  tag: string;
}

const KEY_BYTES = 32; // AES-256
const IV_BYTES = 12; // GCM recommended 96-bit nonce
const TAG_BYTES = 16; // 128-bit auth tag

export function generateRoomId(): string {
  return randomBytes(24).toString("base64url");
}

export function generateRoomKey(): string {
  return randomBytes(KEY_BYTES).toString("base64url");
}

function decodeKey(keyB64Url: string): Buffer {
  const buf = Buffer.from(keyB64Url, "base64url");
  if (buf.length !== KEY_BYTES) {
    throw new Error("无效的 E2EE 密钥长度（必须为 32 字节 AES-256 密钥）");
  }
  return buf;
}

export function encryptEnvelope(keyB64Url: string, plaintext: string): E2eeEnvelope {
  const key = decodeKey(keyB64Url);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    iv: iv.toString("base64url"),
    ct: ct.toString("base64url"),
    tag: tag.toString("base64url"),
  };
}

export function decryptEnvelope(keyB64Url: string, raw: unknown): string {
  const key = decodeKey(keyB64Url);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("无效的 E2EE 密文信封");
  }
  const env = raw as Record<string, unknown>;
  if (
    env.v !== 1 ||
    typeof env.iv !== "string" ||
    typeof env.ct !== "string" ||
    typeof env.tag !== "string"
  ) {
    throw new Error("不支持的 E2EE 信封版本或字段");
  }
  const iv = Buffer.from(env.iv, "base64url");
  const ct = Buffer.from(env.ct, "base64url");
  const tag = Buffer.from(env.tag, "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("E2EE 密文 nonce 或认证标签长度非法");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

export function buildTunnelPairUri(opts: {
  relayUrl: string;
  roomId: string;
  key: string;
}): string {
  const params = new URLSearchParams({
    relay: opts.relayUrl.replace(/\/+$/, ""),
    room: opts.roomId,
    key: opts.key,
  });
  return `relay://pair?${params.toString()}`;
}
