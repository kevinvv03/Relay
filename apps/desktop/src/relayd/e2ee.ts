import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export interface E2eeEnvelope {
  v: 1;
  iv: string;
  ct: string;
  tag: string;
}

export type E2eeDirection = "h2c" | "c2h";

export interface E2eeEnvelopeV2 {
  v: 2;
  dir: E2eeDirection;
  seq: number;
  ts: number;
  iv: string;
  ct: string;
  tag: string;
}

export interface E2eeContext {
  roomId: string;
  dir: E2eeDirection;
  seq: number;
  ts?: number;
}

const KEY_BYTES = 32; // AES-256
const IV_BYTES = 12; // GCM recommended 96-bit nonce
const TAG_BYTES = 16; // 128-bit auth tag
const B64URL_RE = /^[A-Za-z0-9_-]*$/;
export const MAX_CLOCK_SKEW_MS = 120_000;

export function generateRoomId(): string {
  return randomBytes(24).toString("base64url");
}

export function generateRoomKey(): string {
  return randomBytes(KEY_BYTES).toString("base64url");
}

export function deriveDeviceKey(masterKeyB64Url: string, deviceId: string): string {
  const master = decodeKey(masterKeyB64Url);
  const derived = Buffer.from(
    hkdfSync(
      "sha256",
      master,
      Buffer.from(deviceId, "utf8"),
      Buffer.from("relay-device-key-v2", "utf8"),
      KEY_BYTES,
    ),
  );
  return derived.toString("base64url");
}

function decodeBase64UrlStrict(input: string): Buffer {
  const clean = input.replace(/=+$/, "");
  if (!B64URL_RE.test(clean) || clean.length % 4 === 1) {
    throw new Error("无效的 Base64URL 数据");
  }
  return Buffer.from(clean, "base64url");
}

function decodeKey(keyB64Url: string): Buffer {
  const buf = decodeBase64UrlStrict(keyB64Url);
  if (buf.length !== KEY_BYTES) {
    throw new Error("无效的 E2EE 密钥长度（必须为 32 字节 AES-256 密钥）");
  }
  return buf;
}

function buildAad(roomId: string, dir: E2eeDirection, seq: number, ts: number): Buffer {
  return Buffer.from(`relay-e2ee-v2|${roomId}|${dir}|${seq}|${ts}`, "utf8");
}

export class ReplayGuard {
  private readonly seen = new Map<number, number>();
  private readonly maxSkewMs: number;
  private readonly maxWindow: number;

  constructor(maxSkewMs = MAX_CLOCK_SKEW_MS, maxWindow = 2048) {
    this.maxSkewMs = maxSkewMs;
    this.maxWindow = maxWindow;
  }

  checkAndRecord(seq: number, ts: number, now = Date.now()): void {
    if (!Number.isSafeInteger(seq) || seq < 1) {
      throw new Error("无效的 E2EE 序列号");
    }
    if (!Number.isFinite(ts) || Math.abs(now - ts) > this.maxSkewMs) {
      throw new Error("E2EE 消息已过期或时钟偏移过大");
    }
    if (this.seen.has(seq)) {
      throw new Error("检测到重放的 E2EE 消息");
    }
    this.seen.set(seq, now);
    if (this.seen.size > this.maxWindow) {
      for (const [k, seenAt] of this.seen.entries()) {
        if (now - seenAt > this.maxSkewMs || this.seen.size > this.maxWindow) {
          this.seen.delete(k);
        }
      }
    }
  }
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
  const iv = decodeBase64UrlStrict(env.iv);
  const ct = decodeBase64UrlStrict(env.ct);
  const tag = decodeBase64UrlStrict(env.tag);
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("E2EE 密文 nonce 或认证标签长度非法");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

export function encryptEnvelopeV2(
  keyB64Url: string,
  plaintext: string,
  ctx: E2eeContext,
): E2eeEnvelopeV2 {
  const key = decodeKey(keyB64Url);
  const ts = ctx.ts ?? Date.now();
  const iv = randomBytes(IV_BYTES);
  const aad = buildAad(ctx.roomId, ctx.dir, ctx.seq, ts);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 2,
    dir: ctx.dir,
    seq: ctx.seq,
    ts,
    iv: iv.toString("base64url"),
    ct: ct.toString("base64url"),
    tag: tag.toString("base64url"),
  };
}

export function decryptEnvelopeV2(
  keyB64Url: string,
  raw: unknown,
  expected: { roomId: string; dir: E2eeDirection; replayGuard?: ReplayGuard },
): { plaintext: string; seq: number; ts: number } {
  const key = decodeKey(keyB64Url);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("无效的 E2EE 密文信封");
  }
  const env = raw as Record<string, unknown>;
  if (
    env.v !== 2 ||
    env.dir !== expected.dir ||
    typeof env.seq !== "number" ||
    typeof env.ts !== "number" ||
    typeof env.iv !== "string" ||
    typeof env.ct !== "string" ||
    typeof env.tag !== "string"
  ) {
    throw new Error("不支持的 E2EE 信封版本、方向或字段");
  }
  const iv = decodeBase64UrlStrict(env.iv);
  const ct = decodeBase64UrlStrict(env.ct);
  const tag = decodeBase64UrlStrict(env.tag);
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("E2EE 密文 nonce 或认证标签长度非法");
  }
  const aad = buildAad(expected.roomId, expected.dir, env.seq, env.ts);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  expected.replayGuard?.checkAndRecord(env.seq, env.ts);
  return { plaintext, seq: env.seq, ts: env.ts };
}

export function buildTunnelPairUri(opts: {
  relayUrl: string;
  roomId: string;
  key: string;
  expiresAt?: string;
}): string {
  const params = new URLSearchParams({
    relay: opts.relayUrl.replace(/\/+$/, ""),
    room: opts.roomId,
    key: opts.key,
  });
  if (opts.expiresAt) params.set("exp", opts.expiresAt);
  return `relay://pair?${params.toString()}`;
}
