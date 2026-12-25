import { gcm } from "@noble/ciphers/aes";

export interface E2eeEnvelope {
  v: 1;
  iv: string;
  ct: string;
  tag: string;
}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

const B64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64URL_ALPHABET[(triple >> 18) & 63]!;
    out += B64URL_ALPHABET[(triple >> 12) & 63]!;
    if (i + 1 < bytes.length) out += B64URL_ALPHABET[(triple >> 6) & 63]!;
    if (i + 2 < bytes.length) out += B64URL_ALPHABET[triple & 63]!;
  }
  return out;
}

function decodeBase64Url(input: string): Uint8Array {
  const clean = input.replace(/=+$/, "");
  if (!/^[A-Za-z0-9_-]*$/.test(clean) || clean.length % 4 === 1) {
    throw new Error("无效的 Base64URL 数据");
  }
  const len = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(len);
  let ptr = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64URL_ALPHABET.indexOf(clean[i]!);
    const c1 = B64URL_ALPHABET.indexOf(clean[i + 1]!);
    const c2 = i + 2 < clean.length ? B64URL_ALPHABET.indexOf(clean[i + 2]!) : 0;
    const c3 = i + 3 < clean.length ? B64URL_ALPHABET.indexOf(clean[i + 3]!) : 0;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (ptr < len) out[ptr++] = (triple >> 16) & 0xff;
    if (ptr < len) out[ptr++] = (triple >> 8) & 0xff;
    if (ptr < len) out[ptr++] = triple & 0xff;
  }
  return out;
}

function getRandomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    cryptoObj.getRandomValues(out);
    return out;
  }
  throw new Error("当前运行环境缺少安全随机数生成器 (crypto.getRandomValues)");
}

function decodeKey(keyB64Url: string): Uint8Array {
  const key = decodeBase64Url(keyB64Url);
  if (key.length !== KEY_BYTES) {
    throw new Error("无效的 E2EE 密钥长度（必须为 32 字节 AES-256 密钥）");
  }
  return key;
}

/**
 * Pure-JS AES-256-GCM envelope encryption/decryption (Hermes, Android, iOS, Web).
 * Wire-compatible with desktop apps/desktop/src/relayd/e2ee.ts.
 */
export function encryptEnvelope(keyB64Url: string, plaintext: string): E2eeEnvelope {
  const key = decodeKey(keyB64Url);
  const iv = getRandomBytes(IV_BYTES);
  const encoded = new TextEncoder().encode(plaintext);
  const sealed = gcm(key, iv).encrypt(encoded);
  const ct = sealed.subarray(0, sealed.length - TAG_BYTES);
  const tag = sealed.subarray(sealed.length - TAG_BYTES);
  return {
    v: 1,
    iv: encodeBase64Url(iv),
    ct: encodeBase64Url(ct),
    tag: encodeBase64Url(tag),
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
  const iv = decodeBase64Url(env.iv);
  const ct = decodeBase64Url(env.ct);
  const tag = decodeBase64Url(env.tag);
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("E2EE 密文 nonce 或认证标签长度非法");
  }
  const combined = new Uint8Array(ct.length + tag.length);
  combined.set(ct, 0);
  combined.set(tag, ct.length);
  const plain = gcm(key, iv).decrypt(combined);
  return new TextDecoder().decode(plain);
}
