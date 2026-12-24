import { describe, expect, it } from "vitest";
import { resolveProviderBrand } from "./providerIcons";

describe("resolveProviderBrand", () => {
  it("matches official and common provider endpoints and names", () => {
    expect(resolveProviderBrand("https://api.deepseek.com/v1", "My API")).toBe("deepseek");
    expect(resolveProviderBrand("https://api.openai.com/v1", "GPT")).toBe("openai");
    expect(resolveProviderBrand("https://api.anthropic.com", "Claude")).toBe("anthropic");
    expect(
      resolveProviderBrand("https://generativelanguage.googleapis.com/v1beta/openai", "Relay"),
    ).toBe("gemini");
    expect(resolveProviderBrand("https://api.moonshot.cn/v1", "Kimi")).toBe("moonshot");
    expect(resolveProviderBrand("https://dashscope.aliyuncs.com/compatible-mode/v1", "Qwen")).toBe("qwen");
    expect(resolveProviderBrand("https://openrouter.ai/api/v1", "Router")).toBe("openrouter");
    expect(resolveProviderBrand("http://127.0.0.1:11434/v1", "Local")).toBe("ollama");
  });

  it("returns null for unknown custom relay endpoints", () => {
    expect(resolveProviderBrand("https://relay.example.com/v1", "自建中转")).toBeNull();
  });
});
