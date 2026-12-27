import {codexArguments} from "./chat.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, vi, afterEach } from "vitest";
import { CodexWsClient, runCodexDesktopTurn } from "./nativeCodex.js";
import { openDatabase, closeDatabase, type Data } from "./db.js";
import { createGroup, updateGroup } from "./groups.js";
import {
  createDirectThread,
  sendDirectMessage,
  clearDirectThread,
} from "./direct.js";
import { callOpenAiCompatibleStream } from "./transports/httpSse.js";
import { runAcpSession } from "./transports/acp.js";
import { RELAY_VERSION } from "./version.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) {
    closeDatabase(d);
    rmSync(d, { recursive: true, force: true });
  }
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "turn-"));
  dirs.push(dir);
  openDatabase(dir).exec(
    "INSERT INTO agent_connections(id,name,kind,endpoint,model,has_secret,status,detail,checked_at,created_at) VALUES('a','fixture','codex_desktop','local','model',0,'available','','','')",
  );
  return dir;
}
function transport() {
  const calls: { method: string; params: Data }[] = [];
  vi.spyOn(CodexWsClient, "connect").mockImplementation(
    async (_socket, _timeout, emit) =>
      ({
        close() {},
        async rpc(method: string, params: Data) {
          calls.push({ method, params });
          if (method === "turn/start") {
            for (const id of ["old", "current"])
              emit?.({
                method: "turn/completed",
                params: {
                  threadId: "thread",
                  turn: {
                    id,
                    status: "completed",
                    items: [{ type: "agentMessage", text: id }],
                  },
                },
              });
            return { turn: { id: "current" } };
          }
          return { thread: { id: "thread" } };
        },
      }) as unknown as CodexWsClient,
  );
  return calls;
}
it("binds early events to the requested turn and carries explicit resume settings", async () => {
  const dir = setup(),
    calls = transport();
  const onInput = vi.fn();
  const res = await runCodexDesktopTurn({
    onInput,
    socketPath: "local",
    workspacePath: dir,
    prompt: "input",
    outputSchema:{type:"object"},
    threadId: "thread",
    threadTitle: "",
    readOnly: true,
    ephemeral: false,
    signal: new AbortController().signal,
  });
  expect(res.reply).toBe("current");
  expect(calls.find(c=>c.method==="turn/start")?.params.outputSchema).toEqual({type:"object"});
  expect(calls[0].params).not.toHaveProperty("developerInstructions");
  expect(onInput.mock.calls).toEqual([[{resumed:true,messages:[
    {role:"user",content:"input"},{role:"schema",content:'{"type":"object"}'},
  ]}]]);
  expect(calls[0].params).toMatchObject({
    cwd: dir,
    sandbox: "read-only",
    threadId: "thread",
  });
});
it.each([true,false])("records the exact Codex instructions and image count for ephemeral=%s", async ephemeral => {
  const workspacePath = setup(), calls = transport(), onInput = vi.fn();
  const res = await runCodexDesktopTurn({
    socketPath:"local", workspacePath, readOnly:true, threadId:"thread", threadTitle:"private title",
    signal:new AbortController().signal, model:"example", onInput,
    ephemeral, systemPrompt:" first\nrole ", prompt:"check\nthis", images:["data:image/png;base64,AA=="],
  });
  expect(res.ok).toBe(true);
  expect(calls[0].method).toBe(ephemeral ? "thread/start" : "thread/resume");
  expect(onInput.mock.calls).toEqual([[{model:"example", resumed:!ephemeral, messages:[
    {role:"developer", content:calls[0].params.developerInstructions},
    {role:"user", content:"check\nthis", imageCount:1},
  ]}]]);
});
it("resumes one direct conversation with model and image, then drops binding on clear", async () => {
  const dir = setup(),
    calls = transport();
  const { id } = createDirectThread(dir, {
    agentId: "a",
    systemPrompt: "policy",
    model: "example",
  });
  for (const msg of ["one", "two", "three"]) {
    if (msg === "three") clearDirectThread(dir, { id });
    sendDirectMessage(dir, {
      threadId: id,
      content: msg,
      images: ["data:image/png;base64,AA=="],
    });
    await vi.waitFor(() =>
      expect(
        openDatabase(dir)
          .prepare(
            "SELECT status FROM direct_messages ORDER BY rowid DESC LIMIT 1",
          )
          .get()?.status,
      ).toBe("succeeded"),
    );
  }
  expect(
    calls
      .filter((c) => ["thread/start", "thread/resume"].includes(c.method))
      .map((c) => c.method),
  ).toEqual(["thread/start", "thread/resume", "thread/start"]);
  expect(calls[0].params).toMatchObject({
    model: "example",
    developerInstructions: "policy",
  });
  expect(
    calls.find((c) => c.method === "turn/start")?.params.input,
  ).toMatchObject([{ text: "one" }, { type: "image" }]);
});
it("forgets existing bindings after a workspace change", () => {
  const dir = setup();
  const g = createGroup(dir, {
    name: "one",
    members: [
      { agentId: "a", displayName: "A", role: "developer", sessionId: "old" },
    ],
  });
  const changed = updateGroup(dir, { ...g, workspacePath: dir });
  expect((changed.members as Data[])[0].sessionId).toBe("");
});
it.each(["end_turn", "max_tokens", "cancelled", "refusal"])(
  "isolates ACP replay and handles %s",
  async (reason) => {
    const script = `
 const rl=require("node:readline").createInterface({input:process.stdin});
 const send=data=>console.log(JSON.stringify({jsonrpc:"2.0",...data}));
 rl.on("line",line=>{
  const {method,id,params}=JSON.parse(line);
  if(method==="initialize" && params.clientInfo.version!==process.argv[2])process.exit(1);
  if(method==="initialize")return send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
  if(!id)return;
  for(const sessionId of ["other","active"])send({method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:method}}}});
  send({id,result:{stopReason:process.argv[1]}});
 });`;
    const r = await runAcpSession({
      command: process.execPath,
      args: ["-e", script, reason, RELAY_VERSION],
      prompt: "test",
      sessionId: "active",
      signal: new AbortController().signal,
      timeoutMs: 4000,
    });
    expect(r.reply).toBe("session/prompt");
    expect(r.ok).toBe(reason === "end_turn");
  },
);
it.each(["openai_chat", "anthropic_messages"] as const)(
  "rejects incomplete %s streams without losing partial output",
  async (protocol) => {
    const open = protocol === "openai_chat";
    for (const reason of ["", "length", "stop"]) {
      const data = open
        ? {
            choices: [
              { delta: { content: "piece" }, finish_reason: reason || null },
            ],
          }
        : { type: "content_block_delta", delta: { text: "piece" } };
      const stream = [
        data,
        ...(!open && reason
          ? [
              {
                type: "message_delta",
                delta: {
                  stop_reason: reason === "stop" ? "end_turn" : "max_tokens",
                },
              },
              { type: "message_stop" },
            ]
          : []),
      ];
      vi.stubGlobal(
        "fetch",
        async () =>
          new Response(
            stream.map((x) => "data: " + JSON.stringify(x) + "\n\n").join(""),
            { headers: { "Content-Type": "text/event-stream" } },
          ),
      );
      const r = await callOpenAiCompatibleStream({
        protocol,
        endpoint: "http://localhost:12345",
        apiKey: "",
        model: "test",
        prompt: "fixture",
        signal: new AbortController().signal,
      });
      expect(r.reply).toBe("piece");
      expect(r.ok).toBe(reason === "stop");
    }
  },
);

it.each(["openai_chat","anthropic_messages"] as const)(
  "records the serialized %s role order and filtered image counts once across retries",
  async protocol => {
    const open = protocol === "openai_chat";
    const onInput = vi.fn();
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("",{status:503}))
      .mockResolvedValueOnce(Response.json(open ?
        {choices:[{message:{content:"done",reasoning_content:"not input"}}]} :
        {content:[{type:"thinking",thinking:"not input"},{type:"text",text:"done"}]}));
    vi.stubGlobal("fetch",fetch);
    const image = "data:image/png;base64,AA==";
    const result = await callOpenAiCompatibleStream({
      protocol, endpoint:"http://localhost:12345", apiKey:"fixture-credential", model:"fixture-model",
      prompt:"ignored", systemPrompt:"unused", images:[image], onInput, signal:new AbortController().signal,
      messages:[
        {role:"system",content:"  first",images:[image]},
        {role:"user",content:"  earlier ",images:[image,"not an image",image]},
        {role:"assistant",content:"answer",images:[image]},
        {role:"system",content:"second  "},
        {role:"user",content:"",images:[image]},
      ],
    });
    expect(result.ok).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    const payload = JSON.parse(fetch.mock.calls[0][1].body);
    expect(payload.messages.map((m:Data)=>m.role)).toEqual(open ?
      ["system","user","assistant","system","user"] : ["user","assistant","user"]);
    expect(onInput.mock.calls).toEqual([[{model:"fixture-model",messages:[
      {role:"system",content:open ? "  first" : "first\n\nsecond"},
      {role:"user",content:"  earlier ",imageCount:2},
      {role:"assistant",content:"answer"},
      ...(open ? [{role:"system",content:"second  "}] : []),
      {role:"user",content:"",imageCount:1},
    ]}]]);
  },
);

it("puts sandbox and model on exec before resume",()=>{
  const args=codexArguments({readOnly:true, ephemeral:false, workspacePath:"",systemPrompt:"test",prompt:"test"},"fixture","output","owned");
  expect(args.indexOf("--sandbox")).toBeLessThan(args.indexOf("resume"));
  expect(args.slice(-3,-1)).toEqual(["resume","owned"]);
});
