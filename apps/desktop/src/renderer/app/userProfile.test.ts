import { describe, expect, it } from "vitest";
import {
  DEFAULT_USER_PROFILE,
  isValidAvatarUrl,
  sanitizeDisplayName,
} from "./userProfile";

describe("userProfile validation", () => {
  it("sanitizes colons and trims display names", () => {
    expect(sanitizeDisplayName("  Alice: 测试：名  ")).toBe("Alice 测试名");
    expect(sanitizeDisplayName("：::")).toBe("");
    expect(sanitizeDisplayName("a".repeat(50)).length).toBe(32);
  });

  it("allows presets and compact raster base64 data URLs only", () => {
    expect(isValidAvatarUrl(DEFAULT_USER_PROFILE.avatarUrl)).toBe(true);
    expect(isValidAvatarUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(isValidAvatarUrl("data:image/webp;base64,UklGRg==")).toBe(true);

    expect(isValidAvatarUrl("javascript:alert(1)")).toBe(false);
    expect(isValidAvatarUrl("file:///etc/passwd")).toBe(false);
    expect(isValidAvatarUrl("https://evil.example/a.png")).toBe(false);
    expect(isValidAvatarUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBe(false);
    expect(isValidAvatarUrl(`data:image/png;base64,${"A".repeat(300_000)}`)).toBe(false);
  });
});
