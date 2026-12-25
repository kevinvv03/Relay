import type { ReactNode } from "react";

export type ProviderBrandId =
  | "deepseek"
  | "openai"
  | "anthropic"
  | "gemini"
  | "moonshot"
  | "qwen"
  | "openrouter"
  | "ollama";

export function resolveProviderBrand(
  endpoint?: string,
  name?: string,
): ProviderBrandId | null {
  const rawEndpoint = (endpoint ?? "").trim().replace(/#$/, "");
  if (rawEndpoint) {
    try {
      const parsed = new URL(rawEndpoint);
      const host = parsed.hostname.toLowerCase();
      const port = parsed.port;
      if (host === "api.deepseek.com" || host.endsWith(".deepseek.com")) return "deepseek";
      if (host === "api.openai.com" || host.endsWith(".openai.com")) return "openai";
      if (host === "api.anthropic.com" || host.endsWith(".anthropic.com")) return "anthropic";
      if (host === "generativelanguage.googleapis.com") return "gemini";
      if (host === "api.moonshot.cn" || host.endsWith(".moonshot.cn") || host.endsWith(".moonshot.ai")) {
        return "moonshot";
      }
      if (host === "dashscope.aliyuncs.com" || host.endsWith(".aliyuncs.com")) return "qwen";
      if (host === "openrouter.ai" || host.endsWith(".openrouter.ai")) return "openrouter";
      if (port === "11434" || host.endsWith(".ollama.com")) return "ollama";
    } catch {
      /* not a full URL — fall through to name matching */
    }
  }
  const n = (name ?? "").toLowerCase();
  if (n.includes("deepseek")) return "deepseek";
  if (n.includes("anthropic") || n.includes("claude")) return "anthropic";
  if (n.includes("gemini")) return "gemini";
  if (n.includes("moonshot") || n.includes("kimi")) return "moonshot";
  if (n.includes("qwen") || n.includes("通义") || n.includes("dashscope")) return "qwen";
  if (n.includes("openrouter")) return "openrouter";
  if (n.includes("ollama")) return "ollama";
  if (n.includes("openai")) return "openai";
  return null;
}

const BRAND_STYLE: Record<ProviderBrandId, { bg: string; fg: string; label: string }> = {
  deepseek: { bg: "#e8efff", fg: "#2563eb", label: "DeepSeek" },
  openai: { bg: "#18181b", fg: "#ffffff", label: "OpenAI" },
  anthropic: { bg: "#fbeee6", fg: "#c2613b", label: "Anthropic" },
  gemini: { bg: "#e9efff", fg: "#4f46e5", label: "Gemini" },
  moonshot: { bg: "#1f2430", fg: "#e5e7eb", label: "Kimi" },
  qwen: { bg: "#efeafe", fg: "#6d28d9", label: "Qwen" },
  openrouter: { bg: "#eef2ff", fg: "#4338ca", label: "OpenRouter" },
  ollama: { bg: "#f3f4f6", fg: "#111827", label: "Ollama" },
};

function BrandSvg({ id, size }: { id: ProviderBrandId; size: number }): ReactNode {
  switch (id) {
    case "deepseek":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M19.8 7.6c-.8-.3-1.4.2-1.8.8-.5.8-.9 1.5-1.6 1.9-.6-.8-1.5-1.5-2.7-1.8-2.4-.7-5 .1-6.9 1.8-.3-1.2-1.2-2.2-2.4-2.5-.5-.1-.9.3-.7.8.4 1 .3 2.1-.2 3-.8 1.5-.9 3.4-.2 5 1 2.2 3.3 3.7 5.9 3.8 3.6.2 6.8-1.8 8.1-4.8.7-.1 1.4-.4 1.9-.9.6-.6 1.1-1.6 1.3-2.9.2-1.4.2-3.7-.7-4.2zm-7.5 8.8c-2 0-3.6-1.3-3.6-3s1.6-3 3.6-3c1.6 0 3 .9 3.4 2.2-.8.3-1.5.8-1.9 1.5-.4-.1-.9.1-1.1.5-.1.3-.2 1-.4 1.8z" />
        </svg>
      );
    case "openai":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3a4.5 4.5 0 0 1 4.1 2.6A4.5 4.5 0 0 1 20 11.2a4.5 4.5 0 0 1-1.9 5.8 4.5 4.5 0 0 1-6.1 4 4.5 4.5 0 0 1-6.1-4A4.5 4.5 0 0 1 4 11.2a4.5 4.5 0 0 1 3.9-5.6A4.5 4.5 0 0 1 12 3z" />
          <circle cx="12" cy="12" r="2.2" />
        </svg>
      );
    case "anthropic":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 19 11.5 5h1L18 19" />
          <path d="M8.5 14h7" />
        </svg>
      );
    case "gemini":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 2.5c.8 5 4.5 8.7 9.5 9.5-5 .8-8.7 4.5-9.5 9.5-.8-5-4.5-8.7-9.5-9.5 5-.8 8.7-4.5 9.5-9.5z" />
        </svg>
      );
    case "moonshot":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M14.5 3.5a8.5 8.5 0 1 0 6 14.5A7 7 0 0 1 14.5 3.5z" />
        </svg>
      );
    case "qwen":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" aria-hidden="true">
          <polygon points="12 3 20 7.5 20 16.5 12 21 4 16.5 4 7.5" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
    case "openrouter":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 12h7l4-5h5" />
          <path d="M11 12l4 5h5" />
          <path d="m18 5 2 2-2 2" />
          <path d="m18 15 2 2-2 2" />
        </svg>
      );
    case "ollama":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 10V6.5a1.5 1.5 0 0 1 3 0V9h2V6.5a1.5 1.5 0 0 1 3 0V10" />
          <rect x="6" y="9.5" width="12" height="10" rx="5" />
          <circle cx="10" cy="14" r="0.8" fill="currentColor" />
          <circle cx="14" cy="14" r="0.8" fill="currentColor" />
        </svg>
      );
  }
}

export function ProviderBrandAvatar({
  endpoint,
  name,
  size = 34,
}: {
  endpoint?: string;
  name?: string;
  size?: number;
}) {
  const brand = resolveProviderBrand(endpoint, name);
  if (!brand) return null;
  const meta = BRAND_STYLE[brand];
  return (
    <span
      className="provider-brand-icon"
      style={{
        width: size,
        height: size,
        backgroundColor: meta.bg,
        color: meta.fg,
      }}
      title={meta.label}
      aria-label={meta.label}
    >
      <BrandSvg id={brand} size={Math.round(size * 0.56)} />
    </span>
  );
}
