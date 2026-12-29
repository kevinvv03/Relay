import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodexCliStreamState } from "./adapters/codexCliParser.js";
import { saveAgent } from "./agents.js";
import { checkAgentCompatibility } from "./compatibility.js";
import { closeDatabase, openDatabase, type Data } from "./db.js";
import {
  clearDirectThread,
  createDirectThread,
  directDispatch,
  getDirectState,
  listDirectThreads,
  recoverStaleDirectRuns,
  regenerateDirectMessage,
  removeDirectThread,
  sendDirectMessage,
  updateDirectThread,
} from "./direct.js";
import {
  buildAnthropicMessagesUrl,
  buildChatCompletionsUrl,
  buildModelsUrl,
} from "./providerPresets.js";
import {
  callOpenAiCompatibleStream,
  fetchProviderModels,
  probeProviderConnection,
} from "./transports/httpSse.js";

const tmpDirs: string[] = [];
function makeTmpDir() {
  const dir = mkdtempSync(join(tmpdir(), "relay-direct-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) {
    const dir = tmpDirs.pop()!;
    closeDatabase(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("providerPresets URL normalization", () => {
  it("normalizes OpenAI, DeepSeek, custom relays, and # lock", () => {
    expect(buildChatCompletionsUrl("https://api.deepseek.com")).toBe(
      "https://api.deepseek.com/v1/chat/completions",
    );
    expect(buildChatCompletionsUrl("https://api.deepseek.com/v1/")).toBe(
      "https://api.deepseek.com/v1/chat/completions",
    );
    expect(buildChatCompletionsUrl("https://relay.example.com/api/v3")).toBe(
      "https://relay.example.com/api/v3/chat/completions",
    );
    expect(buildChatCompletionsUrl("https://relay.example.com/custom#")).toBe(
      "https://relay.example.com/custom/chat/completions",
    );
    expect(
      buildChatCompletionsUrl("https://relay.example.com/full/chat/completions"),
    ).toBe("https://relay.example.com/full/chat/completions");
    expect(buildModelsUrl("https://api.deepseek.com/v1/")).toBe(
      "https://api.deepseek.com/v1/models",
    );
    expect(buildAnthropicMessagesUrl("https://api.anthropic.com")).toBe(
      "https://api.anthropic.com/v1/messages",
    );
  });
});

describe("compatibility & codexCliParser resilience", () => {
  it("matches semver minor family as observed instead of brittle unverified", () => {
    const matrix = {
      codex_desktop: [{ version: "0.180.0", level: "verified" as const }],
    };
    expect(checkAgentCompatibility("codex_desktop", "0.180.0", matrix).level).toBe(
      "verified",
    );
    expect(checkAgentCompatibility("codex_desktop", "0.180.4", matrix).level).toBe(
      "observed",
    );
    expect(checkAgentCompatibility("codex_desktop", "0.181.0", matrix).level).toBe(
      "unverified",
    );
  });

  it("tracks unknown Codex CLI event and item types without storing content", () => {
    const state = new CodexCliStreamState();
    state.pushChunk(
      '{"type":"future.event","secret":"never-store"}\n' +
        '{"type":"item.completed","item":{"type":"future_item","text":"x"}}\n',
    );
    expect(state.unknownEventTypes).toEqual([
      "event:future.event",
      "item:future_item",
    ]);
  });
});

it("pages a long private thread, refreshes only a changed stream and drops stale pages",()=>{
  const dir=makeTmpDir();
  const db=openDatabase(dir);
  db.prepare(`INSERT INTO agent_connections (id,name,kind,endpoint,model,status,detail,checked_at,created_at)
    VALUES ('a','test','openai_compat','','model','available','','','')`).run();
  const threadId=String(createDirectThread(dir,{agentId:"a"}).id);
  const other=String(createDirectThread(dir,{agentId:"a"}).id);
  const insert=db.prepare(`INSERT INTO direct_messages
    (id,thread_id,role,content,reasoning,status,images_json,created_at,updated_at)
    VALUES (?,?,'assistant',?,'reason',?,?,?,?)`);
  db.exec("BEGIN");
  for(let i=0;i<2000;i++)
    insert.run("id"+i,threadId,"answer "+i,i===1999?"running":"succeeded",
      i===1950?JSON.stringify(["data:image/png;base64,"+"a".repeat(160000)]):"[]","0","0");
  insert.run("elsewhere",other,"not shared","running","[]","0","0");
  db.exec("COMMIT");
  const get=(page:Data={})=>directDispatch(dir,"direct.state",{threadId,...page});
  const first=get();
  const items=first.messages as Data[];
  expect(items).toHaveLength(60);
  expect(items[0].id).toBe("id1940");
  expect(first.hasOlder).toBe(true);
  const prior=get({before:items[0].cursor,limit:10}).messages as Data[];
  expect(prior.map(m=>m.id)).toEqual(Array.from({length:10},(_,i)=>"id"+(1930+i)));
  expect(get({metadataOnly:true})).not.toHaveProperty("messages");
  const params={after:items.at(-1)!.cursor,runningId:"id1999",runningAt:"0",historyRevision:first.historyRevision};
  expect(get(params).messages).toEqual([]);
  db.prepare("UPDATE direct_messages SET content='done', status='succeeded',updated_at='1' WHERE id='id1999'").run();
  const change=get(params);
  expect(change.messages).toMatchObject([{id:"id1999",content:"done"}]);
  expect(JSON.stringify(change).length).toBeLessThan(JSON.stringify(first).length/20);
  expect(get({...params,runningId:"elsewhere"}).messages).toEqual([]);
  insert.run("extra1",threadId,"prior","succeeded","[]","0","0");
  insert.run("extra2",threadId,"older","succeeded","[]","0","0");
  db.exec("INSERT INTO direct_alternates VALUES ('extra1','id1998'),('extra2','id1997'),('elsewhere','id1998')");
  const page=get().messages as Data[];
  expect(page.find(m=>m.id==="id1998")?.alternates).toMatchObject([{id:"extra1"}]);
  expect(page.find(m=>m.id==="id1997")?.alternates).toMatchObject([{id:"extra2"}]);
  clearDirectThread(dir,{id:threadId});
  insert.run("fresh",threadId,"fresh","succeeded","[]","0","0");
  expect(get(params)).toMatchObject({messages:[{id:"fresh"}],hasOlder:false});
  expect(get(params).historyRevision).not.toBe(first.historyRevision);
});

describe("multi-provider transport & direct chat", () => {
  it("streams DeepSeek reasoning_content, detects HTTP 200 SSE error, retries 503, and fetches models", async () => {
    let attempts = 0;
    const server = createServer((req, res) => {
      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ data: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }] }),
        );
        return;
      }
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        attempts++;
        if (attempts === 1) {
          res.writeHead(503, {
            "Content-Type": "application/json",
            "x-request-id": "req-503",
          });
          res.end(JSON.stringify({ error: { message: "temporary overload" } }));
          return;
        }
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body) as { messages?: Array<{ content: string }> };
          if (parsed.messages?.some((m) => m.content === "TRIGGER_SSE_ERR")) {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ error: { message: "quota exceeded" } })}\n\n`);
            res.end();
            return;
          }
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(
            `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "先分析" } }] })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ choices: [{ delta: { content: "你好！" } }] })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
        });
        return;
      }
      if (req.url === "/v1/messages" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({ type: "content_block_delta", delta: { thinking: "think..." } })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({ type: "content_block_delta", delta: { text: "Claude OK" } })}\n\n`,
        );
        res.write('data: {"type":"message_stop"}\n\n');
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const models = await fetchProviderModels({ endpoint: base, apiKey: "k" });
      expect(models.ok).toBe(true);
      expect(models.models).toEqual(["deepseek-chat", "deepseek-reasoner"]);

      const probe = await probeProviderConnection({
        endpoint: base,
        model: "deepseek-chat",
        apiKey: "k",
      });
      expect(probe.status).toBe("available");
      expect(probe.steps[0]?.name).toBe("models");

      const ctrl = new AbortController();
      const deltas: string[] = [];
      const stream = await callOpenAiCompatibleStream({
        endpoint: base,
        model: "deepseek-reasoner",
        apiKey: "k",
        messages: [{ role: "user", content: "hi" }],
        signal: ctrl.signal,
        onDelta: (t) => deltas.push(t),
      });
      expect(stream.ok).toBe(true);
      expect(stream.reply).toBe("你好！");
      expect(stream.reasoning).toBe("先分析");
      expect(attempts).toBe(2);

      const sseErr = await callOpenAiCompatibleStream({
        endpoint: base,
        model: "deepseek-chat",
        apiKey: "k",
        messages: [{ role: "user", content: "TRIGGER_SSE_ERR" }],
        signal: ctrl.signal,
        onDelta: () => undefined,
      });
      expect(sseErr.ok).toBe(false);
      expect(sseErr.error).toContain("quota exceeded");

      const claude = await callOpenAiCompatibleStream({
        endpoint: base,
        protocol: "anthropic_messages",
        model: "claude-sonnet-4",
        apiKey: "k",
        messages: [{ role: "user", content: "hi" }],
        signal: ctrl.signal,
        onDelta: () => undefined,
      });
      expect(claude.ok).toBe(true);
      expect(claude.reply).toBe("Claude OK");
      expect(claude.reasoning).toBe("think...");
    } finally {
      server.close();
    }
  });

  it("supports direct thread CRUD, streaming, regenerate, clear, and stale recovery", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "思考中" } }] })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "DM 回复成功" } }] })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const dataDir = makeTmpDir();

    try {
      const agent = await saveAgent(dataDir, {
        name: "DeepSeek",
        kind: "openai_compat",
        protocol: "openai_chat",
        endpoint: `http://127.0.0.1:${port}/v1`,
        model: "deepseek-chat",
        models: ["deepseek-chat", "deepseek-reasoner"],
      });
      const thread = createDirectThread(dataDir, {
        agentId: String(agent.id),
        model: "deepseek-chat",
      });
      expect(listDirectThreads(dataDir)).toHaveLength(1);

      sendDirectMessage(dataDir, {
        threadId: String(thread.id),
        content: "你好，测试独立私聊",
        _secret: "test-key",
      });

      const deadline = Date.now() + 5000;
      let state = getDirectState(dataDir, String(thread.id));
      while (state.streaming && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
        state = getDirectState(dataDir, String(thread.id));
      }
      const msgs = state.messages as Array<{ role: string; content: string; reasoning: string; status: string }>;
      expect(msgs.some((m) => m.role === "assistant" && m.content === "DM 回复成功" && m.reasoning === "思考中")).toBe(true);

      const updated = updateDirectThread(dataDir, {
        id: String(thread.id),
        model: "deepseek-reasoner",
        title: "重命名会话",
      });
      expect(updated.title).toBe("重命名会话");
      expect(updated.model).toBe("deepseek-reasoner");

      const secondThread = createDirectThread(dataDir, {
        agentId: String(agent.id),
        model: "deepseek-chat",
        title: "较新会话",
      });
      expect(() =>
        directDispatch(dataDir, "direct.pin", {
          id: String(thread.id),
          pinned: "false",
        }),
      ).toThrow(/布尔/);
      await directDispatch(dataDir, "direct.pin", {
        id: String(thread.id),
        pinned: true,
      });
      const pinnedOrder = listDirectThreads(dataDir);
      expect(pinnedOrder[0]?.id).toBe(thread.id);
      expect(pinnedOrder[0]?.pinned).toBe(true);
      expect(pinnedOrder[1]?.id).toBe(secondThread.id);
      removeDirectThread(dataDir, { id: String(secondThread.id) });

      regenerateDirectMessage(dataDir, {
        threadId: String(thread.id),
        _secret: "test-key",
      });
      let regenState = getDirectState(dataDir, String(thread.id));
      while (regenState.streaming && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
        regenState = getDirectState(dataDir, String(thread.id));
      }
      expect((regenState.messages as unknown[]).length).toBe(2);

      expect(recoverStaleDirectRuns(dataDir)).toBe(0);
      clearDirectThread(dataDir, { id: String(thread.id) });
      expect((getDirectState(dataDir, String(thread.id)).messages as unknown[]).length).toBe(0);
      removeDirectThread(dataDir, { id: String(thread.id) });
      expect(listDirectThreads(dataDir)).toHaveLength(0);
    } finally {
      server.close();
    }
  });
});
