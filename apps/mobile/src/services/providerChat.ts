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
    defaultModel: "deepseek-flash",
  },
  {
    id: "custom",
    label: "自定义 API",
    protocol: "openai_chat",
    baseUrl: "",
    defaultModel: "",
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
    defaultModel: "claude-sonnet-4-6",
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

export function buildEndpointUrl(rawBase: string, protocol: ApiProtocol): string {
  const trimmed = rawBase.trim();
  const locked = trimmed.endsWith("#");
  const clean = (locked ? trimmed.slice(0, -1) : trimmed).trim().replace(/\/+$/, "");
  let parsed:URL;
  try { parsed = new URL(clean); } catch {
    throw new Error("请填写有效的 HTTPS 服务地址");
  }
  if (!/^https:\/\//i.test(clean) || parsed.protocol !== "https:" || !parsed.hostname ||
      parsed.username || parsed.password || /[\\?#\s]/.test(clean)) {
    throw new Error("请使用不含账号、参数和片段的 HTTPS 服务地址");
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
  // An unanswered question is not implicit permission to include it in a later request.
  const valid: Array<{role:"user"|"assistant";content:string}> = [];
  for (let i=0;i<messages.length;i++) {
    const user = messages[i]!;
    if (user.role !== "user" || !user.content.trim() || user.error) continue;
    const answer = messages[i+1];
    if (i === messages.length-1) valid.push({role:"user",content:user.content});
    else if (answer?.role==="assistant" && answer.content.trim() && !answer.error) {
      valid.push({role:"user",content:user.content},{role:"assistant",content:answer.content});
    }
  }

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
  signal?: AbortSignal;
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
  const cancel = () => controller.abort();
  if (opts.signal?.aborted) throw new Error("已取消");
  opts.signal?.addEventListener("abort",cancel);
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  let rawText = "";
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    rawText = await res.text();
  } catch {
    if (opts.signal?.aborted) throw new Error("已取消");
    if (controller.signal.aborted) {
      throw new Error("请求超时（60 秒），请重试");
    }
    throw new Error(typeof document === "undefined"
      ? "无法连接服务商，请检查网络和 HTTPS 地址"
      : "无法连接服务商，请检查网络或该服务是否允许浏览器跨域访问");
  } finally {
    opts.signal?.removeEventListener("abort",cancel);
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
    // Provider errors can echo headers, prompts and account identifiers.
    const hint = res.status === 401 || res.status === 403 ? "请核对密钥和模型权限"
      : res.status === 429 ? "请稍后再试，或检查服务商额度"
      : "请核对服务地址与模型名称";
    throw new Error(`请求失败（HTTP ${res.status}），${hint}`);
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
    if (!text.trim()) throw new Error("没有收到有效回复");
    return { content: text.trim(), reasoning: thinking.trim() };
  }

  const choice = json.choices?.[0]?.message;
  if (typeof choice?.content !== "string" || !choice.content.trim()) throw new Error("没有收到有效回复");
  return {
    content: choice.content.trim(),
    reasoning: typeof choice.reasoning_content === "string" ? choice.reasoning_content.trim() : "",
  };
}
