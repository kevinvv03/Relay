import { PassThrough } from "node:stream";
import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { checkAgentCompatibility, extractVersionToken } from "../compatibility.js";
import { callOpenAiCompatibleStream } from "./httpSse.js";
import { JsonRpcStreamClient } from "./jsonrpc.js";

describe("relayd transports & compatibility matrix", () => {
  it("handles JSON-RPC 2.0 requests and notifications over stdio streams", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const notifications: Array<{ method: string; params: Record<string, unknown> }> = [];

    output.on("data", (chunk: Buffer) => {
      const msg = JSON.parse(chunk.toString().trim()) as { id?: number; method?: string };
      if (msg.id && msg.method === "ping") {
        input.write(JSON.stringify({ jsonrpc: "2.0", method: "progress", params: { pct: 50 } }) + "\n");
        input.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }) + "\n");
      }
    });

    const client = new JsonRpcStreamClient(input, output, (method, params) => {
      notifications.push({ method, params });
    });
    const res = await client.request("ping", {}, 2000);
    expect(res).toEqual({ ok: true });
    expect(notifications).toEqual([{ method: "progress", params: { pct: 50 } }]);
    client.close();
  });

  it("streams SSE deltas and falls back cleanly to plain JSON", async () => {
    let mode: "sse" | "json" = "sse";
    const srv = createServer((_req, res) => {
      if (mode === "sse") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"content":"Relay"}}]}\n\n');
        res.end("data: [DONE]\n\n");
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "Plain OK" } }] }));
      }
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    try {
      const deltas: string[] = [];
      const sseRes = await callOpenAiCompatibleStream({
        endpoint: `http://127.0.0.1:${port}`,
        model: "m",
        apiKey: "",
        prompt: "hi",
        systemPrompt: "sys",
        signal: new AbortController().signal,
        onDelta: (t) => deltas.push(t),
      });
      expect(sseRes).toEqual({ ok: true, reply: "Hello Relay", error: "" });
      expect(deltas).toEqual(["Hello ", "Hello Relay"]);

      mode = "json";
      const jsonRes = await callOpenAiCompatibleStream({
        endpoint: `http://127.0.0.1:${port}`,
        model: "m",
        apiKey: "",
        prompt: "hi",
        systemPrompt: "sys",
        signal: new AbortController().signal,
      });
      expect(jsonRes).toEqual({ ok: true, reply: "Plain OK", error: "" });
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("checks exact agent version against compatibility matrix", () => {
    expect(extractVersionToken("codex-cli 0.179.0 · Logged in")).toBe("0.179.0");
    expect(checkAgentCompatibility("codex_desktop", "0.180.0").level).toBe("verified");
    expect(checkAgentCompatibility("antigravity_desktop", "Antigravity 2.42.0").level).toBe("observed");
    expect(checkAgentCompatibility("codex_desktop", "9.99.0").level).toBe("unverified");
  });
});
