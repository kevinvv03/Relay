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

const REQUEST_TIMEOUT_MS = 60_000;

function buildEndpointUrl(rawBase: string, protocol: ApiProtocol): string {
  const trimmed = rawBase.trim();
  const locked = trimmed.endsWith("#");
  const clean = (locked ? trimmed.slice(0, -1) : trimmed).trim().replace(/\/+$/, "");
  const parsed = new URL(clean);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Base URL 必须以 http:// 或 https:// 开头");
  }
  const hasVersion = /\/v\d+(?:alpha|beta)?(?:\.\d+)?(?:\/|$)/i.test(clean);
  if (protocol === "anthropic_messages") {
    if (/\/messages$/i.test(clean)) return clean;
    return hasVersion || locked ? `${clean}/messages` : `${clean}/v1/messages`;
  }
  if (/\/chat\/completions$/i.test(clean)) return clean;
  return hasVersion || locked ? `${clean}/chat/completions` : `${clean}/v1/chat/completions`;
}

function sanitizeConversationMessages(
  messages: ChatMessageItem[],
  protocol: ApiProtocol,
): Array<{ role: "user" | "assistant"; content: string }> {
  // Drop failed or empty assistant placeholders so retries never poison provider history.
  const valid = messages
    .filter((m) => !m.error && m.content.trim().length > 0)
    .map((m) => ({ role: m.role, content: m.content }));

  if (protocol !== "anthropic_messages") return valid;

  // Anthropic Messages API requires alternating roles starting with user.
  const normalized: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const item of valid) {
    if (normalized.length === 0 && item.role !== "user") continue;
    const prev = normalized[normalized.length - 1];
    if (prev && prev.role === item.role) {
      prev.content = `${prev.content}\n\n${item.content}`;
    } else {
      normalized.push({ ...item });
    }
  }
  return normalized;
}

export async function sendDirectProviderChat(opts: {
  provider: MobileProviderConfig;
  messages: ChatMessageItem[];
  systemPrompt?: string;
}): Promise<{ content: string; reasoning: string }> {
  const url = buildEndpointUrl(opts.provider.baseUrl, opts.provider.protocol);
  const cleanedMessages = sanitizeConversationMessages(opts.messages, opts.provider.protocol);
  if (cleanedMessages.length === 0) {
    throw new Error("没有可发送的有效消息");
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  let body: Record<string, unknown>;

  if (opts.provider.protocol === "anthropic_messages") {
    headers["x-api-key"] = opts.provider.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = {
      model: opts.provider.model,
      max_tokens: 4096,
      stream: false,
      ...(opts.systemPrompt?.trim() ? { system: opts.systemPrompt.trim() } : {}),
      messages: cleanedMessages,
    };
  } else {
    if (opts.provider.apiKey) {
      headers.Authorization = `Bearer ${opts.provider.apiKey}`;
    }
    body = {
      model: opts.provider.model,
      stream: false,
      messages: opts.systemPrompt?.trim()
        ? [{ role: "system", content: opts.systemPrompt.trim() }, ...cleanedMessages]
        : cleanedMessages,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  let rawText = "";
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    rawText = await res.text();
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error("请求超时（60 秒），请重试");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  let json: {
    error?: { message?: string } | string;
    choices?: Array<{
      message?: { content?: string; reasoning_content?: string };
    }>;
    content?: Array<{ type?: string; text?: string; thinking?: string }>;
  } | null = null;
  try {
    json = JSON.parse(rawText);
  } catch {
    json = null;
  }

  if (!res.ok) {
    const errMsg =
      typeof json?.error === "string"
        ? json.error
        : json?.error?.message || rawText.trim().slice(0, 180) || `HTTP ${res.status}`;
    throw new Error(`HTTP ${res.status}: ${errMsg}`);
  }
  if (!json) {
    throw new Error("服务商返回了非 JSON 响应");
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
    return { content: text, reasoning: thinking };
  }

  const choice = json.choices?.[0]?.message;
  return {
    content: choice?.content ?? "",
    reasoning: choice?.reasoning_content ?? "",
  };
}
