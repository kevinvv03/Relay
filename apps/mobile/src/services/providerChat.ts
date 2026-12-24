import type { ApiProtocol, ChatMessageItem, MobileProviderConfig } from "../types";

export const MOBILE_PROVIDER_PRESETS: Array<{
  id: string;
  label: string;
  protocol: ApiProtocol;
  baseUrl: string;
  defaultModel: string;
}> = [
  {
    id: "deepseek",
    label: "DeepSeek",
    protocol: "openai_chat",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
  },
  {
    id: "openai",
    label: "OpenAI",
    protocol: "openai_chat",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1-mini",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    protocol: "anthropic_messages",
    baseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-4-20250514",
  },
  {
    id: "gemini",
    label: "Gemini",
    protocol: "openai_chat",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
  },
  {
    id: "moonshot",
    label: "Kimi",
    protocol: "openai_chat",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "moonshot-v1-8k",
  },
  {
    id: "qwen",
    label: "通义千问",
    protocol: "openai_chat",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    protocol: "openai_chat",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-4.1-mini",
  },
];

function buildEndpointUrl(rawBase: string, protocol: ApiProtocol): string {
  const clean = rawBase.trim().replace(/#$/, "").replace(/\/+$/, "");
  const hasVersion = /\/v\d+(?:alpha|beta)?(?:\.\d+)?(?:\/|$)/i.test(clean);
  if (protocol === "anthropic_messages") {
    if (/\/messages$/i.test(clean)) return clean;
    return hasVersion ? `${clean}/messages` : `${clean}/v1/messages`;
  }
  if (/\/chat\/completions$/i.test(clean)) return clean;
  return hasVersion ? `${clean}/chat/completions` : `${clean}/v1/chat/completions`;
}

export async function sendDirectProviderChat(opts: {
  provider: MobileProviderConfig;
  messages: ChatMessageItem[];
  onDelta?: (content: string, reasoning: string) => void;
}): Promise<{ content: string; reasoning: string }> {
  const url = buildEndpointUrl(opts.provider.baseUrl, opts.provider.protocol);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  let body: Record<string, unknown>;

  if (opts.provider.protocol === "anthropic_messages") {
    headers["x-api-key"] = opts.provider.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = {
      model: opts.provider.model,
      max_tokens: 2048,
      stream: false,
      messages: opts.messages.map((m) => ({ role: m.role, content: m.content })),
    };
  } else {
    if (opts.provider.apiKey) {
      headers.Authorization = `Bearer ${opts.provider.apiKey}`;
    }
    body = {
      model: opts.provider.model,
      stream: false,
      messages: opts.messages.map((m) => ({ role: m.role, content: m.content })),
    };
  }

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as {
    error?: { message?: string } | string;
    choices?: Array<{
      message?: { content?: string; reasoning_content?: string };
    }>;
    content?: Array<{ type?: string; text?: string; thinking?: string }>;
  };

  if (!res.ok) {
    const errMsg =
      typeof json.error === "string"
        ? json.error
        : json.error?.message || `HTTP ${res.status}`;
    throw new Error(errMsg);
  }

  if (opts.provider.protocol === "anthropic_messages") {
    const text = (json.content ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("");
    const thinking = (json.content ?? [])
      .filter((c) => c.type === "thinking")
      .map((c) => c.thinking ?? "")
      .join("");
    opts.onDelta?.(text, thinking);
    return { content: text, reasoning: thinking };
  }

  const choice = json.choices?.[0]?.message;
  const content = choice?.content ?? "";
  const reasoning = choice?.reasoning_content ?? "";
  opts.onDelta?.(content, reasoning);
  return { content, reasoning };
}
