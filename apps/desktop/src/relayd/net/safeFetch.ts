import { isIP } from "node:net";

/**
 * Pure SSRF validation helpers aligned with OWASP SSRF Prevention guidelines.
 * Blocks cloud metadata, link-local, RFC1918 private, unspecified, and multicast
 * IP ranges. Loopback is allowed only when `allowLocalhost` is explicitly true
 * (e.g. local Ollama / self-hosted presets).
 */
export function isBlockedIp(ip: string, allowLocalhost = false): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const version = isIP(clean);
  if (version === 4) {
    const parts = clean.split(".").map((n) => Number.parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a = 0, b = 0] = parts;
    if (a === 0) return true; // 0.0.0.0/8 unspecified
    if (a === 127) return !allowLocalhost; // loopback
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 10) return true; // RFC1918
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (version === 6) {
    if (clean === "::" || clean === "0:0:0:0:0:0:0:0") return true;
    if (clean === "::1" || clean === "0:0:0:0:0:0:0:1") return !allowLocalhost;
    if (clean.startsWith("fe8") || clean.startsWith("fe9") || clean.startsWith("fea") || clean.startsWith("feb")) {
      return true; // fe80::/10 link-local
    }
    if (clean.startsWith("fc") || clean.startsWith("fd")) return true; // fc00::/7 ULA
    if (clean.startsWith("ff")) return true; // multicast
    if (clean.startsWith("::ffff:")) {
      return isBlockedIp(clean.slice(7), allowLocalhost);
    }
    return false;
  }
  return true;
}

export function assertSafeHttpUrl(
  rawUrl: string,
  opts: { allowLocalhost?: boolean } = {},
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("无效的 HTTP/HTTPS URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("仅允许 http:// 或 https:// 协议");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "localhost" && !opts.allowLocalhost) {
    throw new Error("禁止访问本机地址（请显式启用本地模型模式）");
  }
  if (isIP(hostname.replace(/^\[|\]$/g, "")) && isBlockedIp(hostname, opts.allowLocalhost)) {
    throw new Error(`禁止访问受限或内网 IP 地址：${hostname}`);
  }
  return parsed;
}
