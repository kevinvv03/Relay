import { assertSafeHttpUrl } from "../net/safeFetch.js";
import type { InputRecorder } from "../agentInput.js";
import {
  buildAnthropicMessagesUrl,
  buildChatCompletionsUrl,
  buildModelsUrl,
  type ApiProtocol,
} from "../providerPresets.js";

export interface ChatTurnMessage {
  role: "system" | "user" | "assistant";
  content: string;
  images?: string[];
}

export interface HttpSseChatOptions {
  endpoint: string;
  protocol?: ApiProtocol;
  model: string;
  apiKey: string;
  prompt?: string;
  systemPrompt?: string;
  images?: string[];
  messages?: ChatTurnMessage[];
  temperature?: number;
  maxTokens?: number;
  signal: AbortSignal;
  onDelta?: (fullText: string, fullReasoning?: string) => void;
  onInput?: InputRecorder;
  onResponse?: (status:number)=>void;
  redirect?: RequestRedirect;
  idleTimeoutMs?: number;
  maxRetries?: number;
}

export interface HttpSseResult {
  ok: boolean;
  reply: string;
  reasoning?: string;
  error: string;
}

export interface ProviderProbeResult {
  status: "available" | "needs_login" | "unavailable" | "error";
  detail: string;
  models: string[];
  steps: Array<{
    name: "models" | "chat";
    ok: boolean;
    detail: string;
  }>;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function extractRequestId(headers: Headers): string {
  const raw =
    headers.get("x-request-id") ||
    headers.get("request-id") ||
    headers.get("openai-request-id") ||
    "";
  return raw.trim().slice(0, 48);
}

function formatUpstreamError(
  status: number,
  rawText: string,
  headers?: Headers,
): string {
  let msg = rawText.trim().slice(0, 260);
  try {
    const parsed = JSON.parse(rawText) as {
      error?: { message?: unknown; code?: unknown; type?: unknown } | string;
      message?: unknown;
    };
    if (typeof parsed.error === "string") {
      msg = parsed.error.slice(0, 260);
    } else if (parsed.error && typeof parsed.error === "object") {
      const code = parsed.error.code ?? parsed.error.type ?? "";
      const body =
        typeof parsed.error.message === "string" ? parsed.error.message : "";
      msg = [code, body].filter(Boolean).join(": ").slice(0, 260) || msg;
    } else if (typeof parsed.message === "string") {
      msg = parsed.message.slice(0, 260);
    }
  } catch {
    /* keep raw slice */
  }
  const reqId = headers ? extractRequestId(headers) : "";
  return `HTTP ${status}：${msg || "请求失败"}${reqId ? ` (request_id=${reqId})` : ""}`;
}

async function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

const DATA_IMAGE_PARTS_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i;

type WireMessage = {
  role: ChatTurnMessage["role"];
  content: string | Array<Record<string, unknown>>;
};

// Both protocols may discard attachments. Project only the parts actually
// serialized, without passing the request or image data to the recorder.
function inputMessages(messages: WireMessage[], system?: string) {
  const result: Parameters<InputRecorder>[0]["messages"] = [];
  if (system) result.push({role:"system",content:system});
  for (const {role,content} of messages) {
    if (typeof content === "string") {
      result.push({role,content});
    } else {
      const text = content.find(part=>part.type==="text")?.text;
      const imageCount = content.filter(part=>part.type==="image" || part.type==="image_url").length;
      result.push({role,content:typeof text === "string" ? text : "",imageCount});
    }
  }
  return result;
}

function serializeOpenAiMessages(messages: ChatTurnMessage[]): WireMessage[] {
  return messages.map((m) => {
    const imgs = (m.images ?? []).filter((u) => DATA_IMAGE_PARTS_RE.test(u));
    if (m.role !== "user" || imgs.length === 0) {
      return { role: m.role, content: m.content };
    }
    const parts: Array<Record<string, unknown>> = [];
    if (m.content) parts.push({ type: "text", text: m.content });
    for (const url of imgs) {
      parts.push({ type: "image_url", image_url: { url } });
    }
    return { role: m.role, content: parts };
  });
}

function serializeAnthropicMessages(messages: ChatTurnMessage[]): WireMessage[] {
  return messages
    .filter((m) => m.role !== "system")
    .map((m) => {
      const imgs = (m.images ?? []).filter((u) => DATA_IMAGE_PARTS_RE.test(u));
      if (m.role !== "user" || imgs.length === 0) {
        return { role: m.role, content: m.content };
      }
      const parts: Array<Record<string, unknown>> = [];
      for (const url of imgs) {
        const match = url.match(DATA_IMAGE_PARTS_RE);
        if (!match) continue;
        parts.push({
          type: "image",
          source: {
            type: "base64",
            media_type: match[1]!.toLowerCase(),
            data: match[2]!,
          },
        });
      }
      if (m.content) parts.push({ type: "text", text: m.content });
      return { role: m.role, content: parts };
    });
}

function buildMessages(opts: HttpSseChatOptions): ChatTurnMessage[] {
  if (opts.messages && opts.messages.length > 0) {
    return opts.messages;
  }
  const out: ChatTurnMessage[] = [];
  if (opts.systemPrompt?.trim()) {
    out.push({ role: "system", content: opts.systemPrompt });
  }
  out.push({
    role: "user",
    content: opts.prompt ?? "",
    ...(opts.images && opts.images.length > 0 ? { images: opts.images } : {}),
  });
  return out;
}

/**
 * Unified OpenAI-compatible & Anthropic-compatible HTTP + SSE streaming transport.
 * Single source of truth for group chat, direct chat, model fetching, and probes:
 * - Smart Base URL normalization (no duplicate `/v1` or `//`).
 * - Multi-turn `messages[]` support.
 * - DeepSeek `reasoning_content` extraction.
 * - HTTP 200 SSE embedded `{"error": ...}` detection.
 * - Bounded pre-first-token retry on 429 / 5xx / network glitches.
 */
export async function callOpenAiCompatibleStream(
  opts: HttpSseChatOptions,
): Promise<HttpSseResult> {
  if (opts.protocol === "anthropic_messages") {
    return callAnthropicMessagesStream(opts);
  }

  const idleTimeoutMs = opts.idleTimeoutMs ?? 90_000;
  const maxRetries = opts.maxRetries ?? 2;
  const url = buildChatCompletionsUrl(opts.endpoint);
  try {
    assertSafeHttpUrl(url, { allowLocalhost: true });
  } catch (err) {
    return {
      ok: false,
      reply: "",
      error: err instanceof Error ? err.message : "不安全的端点地址",
    };
  }
  const messages = buildMessages(opts);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    let timedOut = false;
    let emittedDelta = false;
    let partialReply = "";
    let partialReasoning = "";
    const onParentAbort = () => controller.abort();
    opts.signal.addEventListener("abort", onParentAbort, { once: true });
    let timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, idleTimeoutMs);
    const bumpTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, idleTimeoutMs);
    };
    try {
      const serialized = serializeOpenAiMessages(messages);
      const payload: Record<string, unknown> = {
        model: opts.model,
        stream: Boolean(opts.onDelta),
        messages: serialized,
      };
      if (typeof opts.temperature === "number") {
        payload.temperature = opts.temperature;
      } else {
        payload.temperature = 0.2;
      }
      if (typeof opts.maxTokens === "number" && opts.maxTokens > 0) {
        payload.max_tokens = opts.maxTokens;
      }

      if (attempt === 0) opts.onInput?.({model:opts.model, messages:inputMessages(serialized)});
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        redirect: opts.redirect,
        signal: controller.signal,
      });
      opts.onResponse?.(res.status);
      const contentType = res.headers.get("content-type") ?? "";
      if (!res.ok) {
        const rawText = await res.text();
        if (isRetryableStatus(res.status) && attempt < maxRetries && !opts.signal.aborted) {
          await sleepWithAbort(400 * 2 ** attempt, opts.signal);
          continue;
        }
        return {
          ok: false,
          reply: "",
          error: formatUpstreamError(res.status, rawText, res.headers),
        };
      }
      if (contentType.includes("text/event-stream") && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let finished = false;
        let full = "";
        let reasoning = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bumpTimer();
          buf += decoder.decode(value, { stream: true });
          let nl = buf.indexOf("\n");
          while (nl >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            nl = buf.indexOf("\n");
            if (!line.startsWith("data:")) continue;
            const dataPayload = line.slice(5).trim();
            if (!dataPayload) continue;
            if (dataPayload === "[DONE]") { finished = true; continue; }
            try {
              const chunk = JSON.parse(dataPayload) as {
                error?: { message?: unknown; code?: unknown } | string;
                choices?: Array<{
                  finish_reason?: string;
                  delta?: { content?: unknown; reasoning_content?: unknown };
                }>;
              };
              if (chunk.error) {
                const errText =
                  typeof chunk.error === "string"
                    ? chunk.error
                    : String(chunk.error.message ?? chunk.error.code ?? "上游流错误");
                return {
                  ok: false,
                  reply: full.trim(),
                  reasoning: reasoning.trim() || undefined,
                  error: `上游流式错误：${errText.slice(0, 260)}`,
                };
              }
              const delta = chunk.choices?.[0]?.delta;
              const reasonPiece = delta?.reasoning_content;
              const piece = delta?.content;
              let changed = false;
              if (typeof reasonPiece === "string" && reasonPiece) {
                reasoning += reasonPiece;
                changed = true;
              }
              if (typeof piece === "string" && piece) {
                full += piece;
                changed = true;
              }
              const reason = chunk.choices?.[0]?.finish_reason;
              if (reason && reason !== "stop")
                return {ok:false, reply:full.trim(), error:"模型未正常完成："+reason};
              if (reason === "stop") finished = true;
              if (changed) {
                emittedDelta = true;
                partialReply = full;
                partialReasoning = reasoning;
                opts.onDelta?.(full, reasoning);
              }
            } catch {
              /* ignore malformed sse chunk */
            }
          }
        }
        if (!finished) return {ok:false, reply:full.trim(), error:"响应流提前结束，内容不完整"};
        if (!full.trim()) {
          return {
            ok: false,
            reply: "",
            reasoning: reasoning.trim() || undefined,
            error: "API 流式响应缺少有效内容",
          };
        }
        return {
          ok: true,
          reply: full.trim(),
          reasoning: reasoning.trim() || undefined,
          error: "",
        };
      }
      const rawText = await res.text();
      const body = JSON.parse(rawText) as {
        error?: { message?: unknown } | string;
        choices?: Array<{
          finish_reason?: string;
          message?: { content?: unknown; reasoning_content?: unknown };
        }>;
      };
      if (body.error) {
        return {
          ok: false,
          reply: "",
          error: formatUpstreamError(res.status, rawText, res.headers),
        };
      }
      const msg = body.choices?.[0]?.message;
      const content = String(msg?.content ?? "").trim();
      const reason = body.choices?.[0]?.finish_reason;
      if (reason && reason !== "stop") return {ok:false,reply:content,error:"模型未正常完成："+reason};
      const reasoning = String(msg?.reasoning_content ?? "").trim();
      if (!content) {
        return { ok: false, reply: "", error: "API 响应缺少有效内容" };
      }
      return {
        ok: true,
        reply: content,
        reasoning: reasoning || undefined,
        error: "",
      };
    } catch (err) {
      if (opts.signal.aborted) {
        return {
          ok: false,
          reply: partialReply.trim(),
          reasoning: partialReasoning.trim() || undefined,
          error: "任务已被用户终止",
        };
      }
      if (timedOut) {
        return {
          ok: false,
          reply: partialReply.trim(),
          reasoning: partialReasoning.trim() || undefined,
          error: "API 流式响应空闲超时",
        };
      }
      if (emittedDelta) {
        return {
          ok: false,
          reply: partialReply.trim(),
          reasoning: partialReasoning.trim() || undefined,
          error: `流式响应中断：${err instanceof Error ? err.message : String(err)}`,
        };
      }
      if (attempt < maxRetries) {
        await sleepWithAbort(400 * 2 ** attempt, opts.signal);
        continue;
      }
      return {
        ok: false,
        reply: "",
        error: `API 请求失败：${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timer);
      opts.signal.removeEventListener("abort", onParentAbort);
    }
  }
  return { ok: false, reply: "", error: "API 请求重试耗尽" };
}

export async function callAnthropicMessagesStream(
  opts: HttpSseChatOptions,
): Promise<HttpSseResult> {
  const idleTimeoutMs = opts.idleTimeoutMs ?? 90_000;
  const maxRetries = opts.maxRetries ?? 2;
  const url = buildAnthropicMessagesUrl(opts.endpoint);
  try {
    assertSafeHttpUrl(url, { allowLocalhost: true });
  } catch (err) {
    return {
      ok: false,
      reply: "",
      error: err instanceof Error ? err.message : "不安全的端点地址",
    };
  }
  const allMessages = buildMessages(opts);
  const systemText = allMessages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n")
    .trim();
  const chatMessages = serializeAnthropicMessages(allMessages);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "anthropic-version": "2023-06-01",
  };
  if (opts.apiKey) headers["x-api-key"] = opts.apiKey;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    let timedOut = false;
    let emittedDelta = false;
    let partialReply = "";
    let partialReasoning = "";
    const onParentAbort = () => controller.abort();
    opts.signal.addEventListener("abort", onParentAbort, { once: true });
    let timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, idleTimeoutMs);
    const bumpTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, idleTimeoutMs);
    };
    try {
      const payload: Record<string, unknown> = {
        model: opts.model,
        max_tokens: opts.maxTokens && opts.maxTokens > 0 ? opts.maxTokens : 4096,
        stream: Boolean(opts.onDelta),
        messages: chatMessages,
      };
      if (systemText) payload.system = systemText;
      if (typeof opts.temperature === "number") {
        payload.temperature = opts.temperature;
      }

      if (attempt === 0) opts.onInput?.({model:opts.model, messages:inputMessages(chatMessages,systemText)});
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        redirect: opts.redirect,
        signal: controller.signal,
      });
      opts.onResponse?.(res.status);
      const contentType = res.headers.get("content-type") ?? "";
      if (!res.ok) {
        const rawText = await res.text();
        if (isRetryableStatus(res.status) && attempt < maxRetries && !opts.signal.aborted) {
          await sleepWithAbort(400 * 2 ** attempt, opts.signal);
          continue;
        }
        return {
          ok: false,
          reply: "",
          error: formatUpstreamError(res.status, rawText, res.headers),
        };
      }
      if (contentType.includes("text/event-stream") && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let finished = false;
        let full = "";
        let reasoning = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bumpTimer();
          buf += decoder.decode(value, { stream: true });
          let nl = buf.indexOf("\n");
          while (nl >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            nl = buf.indexOf("\n");
            if (!line.startsWith("data:")) continue;
            const dataPayload = line.slice(5).trim();
            if (!dataPayload) continue;
            try {
              const ev = JSON.parse(dataPayload) as {
                type?: string;
                error?: { message?: unknown };
                delta?: { stop_reason?: string; type?: string; text?: unknown; thinking?: unknown };
              };
              if (ev.type === "error" || ev.error) {
                return {
                  ok: false,
                  reply: full.trim(),
                  reasoning: reasoning.trim() || undefined,
                  error: `上游流式错误：${String(ev.error?.message ?? "未知错误").slice(0, 260)}`,
                };
              }
              if (ev.type === "message_stop") finished = true;
              const reason = ev.delta?.stop_reason;
              if (reason && !["end_turn","stop_sequence"].includes(reason))
                return {ok:false,reply:full.trim(),error:"模型未正常完成："+reason};
              if (ev.type === "content_block_delta" && ev.delta) {
                if (typeof ev.delta.thinking === "string" && ev.delta.thinking) {
                  reasoning += ev.delta.thinking;
                  emittedDelta = true;
                  partialReasoning = reasoning;
                  opts.onDelta?.(full, reasoning);
                } else if (typeof ev.delta.text === "string" && ev.delta.text) {
                  full += ev.delta.text;
                  emittedDelta = true;
                  partialReply = full;
                  opts.onDelta?.(full, reasoning);
                }
              }
            } catch {
              /* ignore malformed chunk */
            }
          }
        }
        if (!finished) return {ok:false, reply:full.trim(), error:"响应流提前结束，内容不完整"};
        if (!full.trim()) {
          return { ok: false, reply: "", error: "Anthropic 流式响应缺少有效内容" };
        }
        return {
          ok: true,
          reply: full.trim(),
          reasoning: reasoning.trim() || undefined,
          error: "",
        };
      }
      const rawText = await res.text();
      const body = JSON.parse(rawText) as {
        stop_reason?: string;
        content?: Array<{ type?: string; text?: unknown; thinking?: unknown }>;
      };
      const textParts: string[] = [];
      const thinkingParts: string[] = [];
      for (const block of body.content ?? []) {
        if (block.type === "text" && typeof block.text === "string") {
          textParts.push(block.text);
        } else if (block.type === "thinking" && typeof block.thinking === "string") {
          thinkingParts.push(block.thinking);
        }
      }
      const content = textParts.join("").trim();
      if (body.stop_reason && !["end_turn","stop_sequence"].includes(body.stop_reason))
        return {ok:false,reply:content,error:"模型未正常完成："+body.stop_reason};
      if (!content) {
        return { ok: false, reply: "", error: "Anthropic 响应缺少有效内容" };
      }
      return {
        ok: true,
        reply: content,
        reasoning: thinkingParts.join("").trim() || undefined,
        error: "",
      };
    } catch (err) {
      if (opts.signal.aborted) {
        return {
          ok: false,
          reply: partialReply.trim(),
          reasoning: partialReasoning.trim() || undefined,
          error: "任务已被用户终止",
        };
      }
      if (timedOut) {
        return {
          ok: false,
          reply: partialReply.trim(),
          reasoning: partialReasoning.trim() || undefined,
          error: "API 流式响应空闲超时",
        };
      }
      if (emittedDelta) {
        return {
          ok: false,
          reply: partialReply.trim(),
          reasoning: partialReasoning.trim() || undefined,
          error: `流式响应中断：${err instanceof Error ? err.message : String(err)}`,
        };
      }
      if (attempt < maxRetries) {
        await sleepWithAbort(400 * 2 ** attempt, opts.signal);
        continue;
      }
      return {
        ok: false,
        reply: "",
        error: `API 请求失败：${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timer);
      opts.signal.removeEventListener("abort", onParentAbort);
    }
  }
  return { ok: false, reply: "", error: "API 请求重试耗尽" };
}

export async function fetchProviderModels(opts: {
  endpoint: string;
  protocol?: ApiProtocol;
  apiKey: string;
  timeoutMs?: number;
}): Promise<{ ok: boolean; models: string[]; status?: number; error: string }> {
  const protocol = opts.protocol ?? "openai_chat";
  const url = buildModelsUrl(opts.endpoint, protocol);
  try {
    assertSafeHttpUrl(url, { allowLocalhost: true });
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: err instanceof Error ? err.message : "不安全的端点地址",
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 12_000);
  try {
    const headers: Record<string, string> = {};
    if (protocol === "anthropic_messages") {
      headers["anthropic-version"] = "2023-06-01";
      if (opts.apiKey) headers["x-api-key"] = opts.apiKey;
    } else if (opts.apiKey) {
      headers.Authorization = `Bearer ${opts.apiKey}`;
    }
    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    const rawText = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        models: [],
        status: res.status,
        error: formatUpstreamError(res.status, rawText, res.headers),
      };
    }
    const parsed = JSON.parse(rawText) as {
      data?: Array<{ id?: unknown }>;
      models?: Array<{ id?: unknown; name?: unknown }>;
    };
    const ids = new Set<string>();
    for (const item of parsed.data ?? []) {
      if (typeof item?.id === "string" && item.id.trim()) ids.add(item.id.trim());
    }
    for (const item of parsed.models ?? []) {
      const candidate =
        typeof item?.id === "string"
          ? item.id
          : typeof item?.name === "string"
            ? item.name
            : "";
      if (candidate.trim()) ids.add(candidate.trim());
    }
    return { ok: true, models: Array.from(ids).sort(), status: res.status, error: "" };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: `拉取模型失败：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Layered self-test probe (Doctor):
 * Step 1: GET /models (fast, zero token cost)
 * Step 2: Fallback minimal chat echo only if /models fails with non-auth error or model check is requested
 */
export async function probeProviderConnection(opts: {
  endpoint: string;
  protocol?: ApiProtocol;
  model: string;
  apiKey: string;
}): Promise<ProviderProbeResult> {
  const steps: ProviderProbeResult["steps"] = [];
  const modelsRes = await fetchProviderModels({
    endpoint: opts.endpoint,
    protocol: opts.protocol,
    apiKey: opts.apiKey,
    timeoutMs: 12_000,
  });

  if (modelsRes.ok) {
    steps.push({
      name: "models",
      ok: true,
      detail: `已拉取 ${modelsRes.models.length} 个模型`,
    });
    return {
      status: "available",
      detail: `连通正常 · 检测到 ${modelsRes.models.length} 个模型`,
      models: modelsRes.models,
      steps,
    };
  }

  steps.push({
    name: "models",
    ok: false,
    detail: modelsRes.error,
  });

  if (modelsRes.status === 401 || modelsRes.status === 403) {
    return {
      status: "needs_login",
      detail: modelsRes.error,
      models: [],
      steps,
    };
  }

  // Some custom relays disable /models — fallback to minimal chat echo
  if (!opts.model.trim()) {
    return {
      status: "error",
      detail: modelsRes.error,
      models: [],
      steps,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const chatRes = await callOpenAiCompatibleStream({
      endpoint: opts.endpoint,
      protocol: opts.protocol,
      model: opts.model,
      apiKey: opts.apiKey,
      prompt: "Reply with OK only.",
      maxTokens: 32,
      temperature: 0,
      maxRetries: 0,
      signal: controller.signal,
    });
    if (chatRes.ok) {
      steps.push({
        name: "chat",
        ok: true,
        detail: `${opts.model} 响应正常`,
      });
      return {
        status: "available",
        detail: `连通正常（${opts.model} 回声通过）`,
        models: [],
        steps,
      };
    }
    steps.push({ name: "chat", ok: false, detail: chatRes.error });
    const isAuth = /HTTP 401|HTTP 403/.test(chatRes.error);
    return {
      status: isAuth ? "needs_login" : "error",
      detail: chatRes.error,
      models: [],
      steps,
    };
  } finally {
    clearTimeout(timer);
  }
}
