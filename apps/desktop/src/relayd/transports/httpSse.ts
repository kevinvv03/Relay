export interface HttpSseChatOptions {
  endpoint: string;
  model: string;
  apiKey: string;
  prompt: string;
  systemPrompt: string;
  signal: AbortSignal;
  onDelta?: (fullText: string) => void;
  idleTimeoutMs?: number;
}

export interface HttpSseResult {
  ok: boolean;
  reply: string;
  error: string;
}

/**
 * Reusable OpenAI-compatible HTTP + SSE streaming transport with idle timeout
 * reset and automatic fallback to plain JSON responses.
 */
export async function callOpenAiCompatibleStream(
  opts: HttpSseChatOptions,
): Promise<HttpSseResult> {
  const idleTimeoutMs = opts.idleTimeoutMs ?? 90_000;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  opts.signal.addEventListener("abort", onParentAbort, { once: true });
  let timer = setTimeout(() => controller.abort(), idleTimeoutMs);
  const bumpTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), idleTimeoutMs);
  };
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
    const res = await fetch(
      `${opts.endpoint.replace(/\/+$/, "")}/chat/completions`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: opts.model,
          stream: Boolean(opts.onDelta),
          messages: [
            { role: "system", content: opts.systemPrompt },
            { role: "user", content: opts.prompt },
          ],
          temperature: 0.2,
        }),
        signal: controller.signal,
      },
    );
    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok) {
      const rawText = await res.text();
      return {
        ok: false,
        reply: "",
        error: `HTTP ${res.status}：${rawText.slice(0, 300)}`,
      };
    }
    if (contentType.includes("text/event-stream") && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let full = "";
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
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const chunk = JSON.parse(payload) as {
              choices?: Array<{ delta?: { content?: unknown } }>;
            };
            const piece = chunk.choices?.[0]?.delta?.content;
            if (typeof piece === "string" && piece) {
              full += piece;
              opts.onDelta?.(full);
            }
          } catch {
            /* ignore malformed sse chunk */
          }
        }
      }
      if (!full.trim()) {
        return { ok: false, reply: "", error: "API 流式响应缺少有效内容" };
      }
      return { ok: true, reply: full.trim(), error: "" };
    }
    const rawText = await res.text();
    const body = JSON.parse(rawText) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = String(body.choices?.[0]?.message?.content ?? "").trim();
    if (!content) {
      return { ok: false, reply: "", error: "API 响应缺少有效内容" };
    }
    return { ok: true, reply: content, error: "" };
  } catch (err) {
    if (opts.signal.aborted) {
      return { ok: false, reply: "", error: "任务已被用户终止" };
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
