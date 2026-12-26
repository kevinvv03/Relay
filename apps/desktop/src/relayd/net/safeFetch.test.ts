import { describe, expect, it } from "vitest";
import { assertSafeHttpUrl, isBlockedIp } from "./safeFetch.js";

describe("SSRF safeFetch guards", () => {
  it("blocks metadata, RFC1918 private, link-local, and multicast IPs", () => {
    expect(isBlockedIp("169.254.169.254")).toBe(true);
    expect(isBlockedIp("10.0.0.1")).toBe(true);
    expect(isBlockedIp("172.16.5.4")).toBe(true);
    expect(isBlockedIp("192.168.1.10")).toBe(true);
    expect(isBlockedIp("0.0.0.0")).toBe(true);
    expect(isBlockedIp("fe80::1")).toBe(true);
    expect(isBlockedIp("fc00::1")).toBe(true);
    expect(isBlockedIp("::ffff:169.254.169.254")).toBe(true);
    expect(isBlockedIp("127.0.0.1", false)).toBe(true);
    expect(isBlockedIp("127.0.0.1", true)).toBe(false);
    expect(isBlockedIp("::1", true)).toBe(false);
    expect(isBlockedIp("8.8.8.8")).toBe(false);
  });

  it("validates HTTP/HTTPS URL schemes and loopback opt-in", () => {
    expect(() => assertSafeHttpUrl("file:///etc/passwd")).toThrow();
    expect(() => assertSafeHttpUrl("http://169.254.169.254/latest/meta-data")).toThrow();
    expect(() => assertSafeHttpUrl("http://127.0.0.1:11434/v1")).toThrow();
    expect(assertSafeHttpUrl("http://127.0.0.1:11434/v1", { allowLocalhost: true }).port).toBe(
      "11434",
    );
    expect(assertSafeHttpUrl("https://api.openai.com/v1").hostname).toBe("api.openai.com");
  });
});
