import { describe, expect, it } from "vitest";
import {
  DEFAULT_APPEARANCE,
  normalizeAppearance,
  resolveEffectiveTheme,
} from "./appearance";

describe("appearance settings", () => {
  it("normalizes valid and invalid appearance payloads safely", () => {
    expect(normalizeAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(normalizeAppearance({ theme: "dark", accent: "emerald" })).toEqual({
      theme: "dark",
      accent: "emerald",
    });
    expect(normalizeAppearance({ theme: "invalid", accent: "neon" })).toEqual(
      DEFAULT_APPEARANCE,
    );
  });

  it("resolves system theme against prefers-color-scheme", () => {
    expect(resolveEffectiveTheme("light", true)).toBe("light");
    expect(resolveEffectiveTheme("dark", false)).toBe("dark");
    expect(resolveEffectiveTheme("system", true)).toBe("dark");
    expect(resolveEffectiveTheme("system", false)).toBe("light");
  });
});
