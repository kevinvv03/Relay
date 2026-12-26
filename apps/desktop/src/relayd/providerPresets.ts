export type ApiProtocol = "openai_chat" | "anthropic_messages";

export interface ProviderPreset {
  id: string;
  label: string;
  protocol: ApiProtocol;
  baseUrl: string;
  defaultModels: string[];
  requiresKey: boolean;
  hint: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    protocol: "openai_chat",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModels: ["deepseek-chat", "deepseek-reasoner"],
    requiresKey: true,
    hint: "官方 DeepSeek API，支持推理思考过程展示",
  },
  {
    id: "openai",
    label: "OpenAI",
    protocol: "openai_chat",
    baseUrl: "https://api.openai.com/v1",
    defaultModels: ["gpt-4.1", "gpt-4.1-mini", "gpt-4o-mini"],
    requiresKey: true,
    hint: "官方 OpenAI API",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    protocol: "anthropic_messages",
    baseUrl: "https://api.anthropic.com",
    defaultModels: ["claude-sonnet-4-20250514", "claude-3-5-haiku-20241022"],
    requiresKey: true,
    hint: "官方 Claude Messages API（x-api-key）",
  },
  {
    id: "gemini",
    label: "Gemini",
    protocol: "openai_chat",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModels: ["gemini-2.5-flash", "gemini-2.5-pro"],
    requiresKey: true,
    hint: "Google Gemini OpenAI 兼容端点",
  },
  {
    id: "moonshot",
    label: "Kimi",
    protocol: "openai_chat",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModels: ["moonshot-v1-8k", "moonshot-v1-32k"],
    requiresKey: true,
    hint: "Moonshot Kimi 官方 API",
  },
  {
    id: "qwen",
    label: "通义千问",
    protocol: "openai_chat",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModels: ["qwen-plus", "qwen-max", "qwen-turbo"],
    requiresKey: true,
    hint: "阿里云 DashScope OpenAI 兼容模式",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    protocol: "openai_chat",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModels: ["openai/gpt-4.1-mini", "deepseek/deepseek-chat"],
    requiresKey: true,
    hint: "多模型聚合网关",
  },
  {
    id: "ollama",
    label: "Ollama",
    protocol: "openai_chat",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModels: ["qwen2.5:7b", "llama3.1:8b"],
    requiresKey: false,
    hint: "本机 Ollama 服务（无需 API Key）",
  },
  {
    id: "custom",
    label: "自定义 API",
    protocol: "openai_chat",
    baseUrl: "https://",
    defaultModels: [],
    requiresKey: true,
    hint: "支持 New API / One API / 自建代理等自定义端点",
  },
];

const VERSION_SEGMENT_RE = /\/v\d+(?:alpha|beta)?(?:\.\d+)?(?:\/|$)/i;
const FULL_OPENAI_CHAT_RE = /\/chat\/completions$/i;
const FULL_ANTHROPIC_MSG_RE = /\/messages$/i;

/**
 * Normalize a user-provided provider Base URL (aligned with Cherry Studio / LobeChat):
 * - Removes trailing slashes and avoids duplicate `/v1` or `//`.
 * - Trailing `#` locks the URL and suppresses automatic `/v1` appending.
 * - Full endpoint paths (`/chat/completions`, `/messages`) are preserved as-is.
 */
export function normalizeProviderBaseUrl(
  rawUrl: string,
  protocol: ApiProtocol = "openai_chat",
): { baseUrl: string; locked: boolean } {
  const trimmed = rawUrl.trim();
  const locked = trimmed.endsWith("#");
  const withoutHash = locked ? trimmed.slice(0, -1).trim() : trimmed;
  const baseUrl = withoutHash.replace(/\/+$/, "");
  if (!baseUrl) return { baseUrl: "", locked };
  if (locked) return { baseUrl, locked: true };
  if (protocol === "anthropic_messages") {
    return { baseUrl, locked: false };
  }
  return { baseUrl, locked: false };
}

export function buildChatCompletionsUrl(rawUrl: string): string {
  const { baseUrl, locked } = normalizeProviderBaseUrl(rawUrl, "openai_chat");
  if (!baseUrl) return "";
  if (FULL_OPENAI_CHAT_RE.test(baseUrl)) return baseUrl;
  if (locked) return `${baseUrl}/chat/completions`;
  if (VERSION_SEGMENT_RE.test(baseUrl)) return `${baseUrl}/chat/completions`;
  return `${baseUrl}/v1/chat/completions`;
}

export function buildModelsUrl(
  rawUrl: string,
  protocol: ApiProtocol = "openai_chat",
): string {
  const { baseUrl, locked } = normalizeProviderBaseUrl(rawUrl, protocol);
  if (!baseUrl) return "";
  if (protocol === "anthropic_messages") {
    const clean = baseUrl.replace(FULL_ANTHROPIC_MSG_RE, "").replace(/\/+$/, "");
    if (VERSION_SEGMENT_RE.test(clean) || locked) return `${clean}/models`;
    return `${clean}/v1/models`;
  }
  const clean = baseUrl.replace(FULL_OPENAI_CHAT_RE, "").replace(/\/+$/, "");
  if (VERSION_SEGMENT_RE.test(clean) || locked) return `${clean}/models`;
  return `${clean}/v1/models`;
}

export function buildAnthropicMessagesUrl(rawUrl: string): string {
  const { baseUrl, locked } = normalizeProviderBaseUrl(rawUrl, "anthropic_messages");
  if (!baseUrl) return "";
  if (FULL_ANTHROPIC_MSG_RE.test(baseUrl)) return baseUrl;
  if (locked || VERSION_SEGMENT_RE.test(baseUrl)) return `${baseUrl}/messages`;
  return `${baseUrl}/v1/messages`;
}

export function validProviderUrl(input: string): boolean {
  const raw = input.trim();
  if (!/^https?:\/\/[^/?#\\\s]/i.test(raw) || /\s/.test(raw)) return false;
  try {
    const url = new URL(raw);
    return Boolean(url.hostname && !url.username && !url.password && !url.hash);
  } catch {
    return false;
  }
}
