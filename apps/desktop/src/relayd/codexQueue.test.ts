import { afterEach, expect, it, vi } from "vitest";
import type { Data } from "./db.js";
import { CodexWsClient } from "./nativeCodex.js";
import { deliverCodexMessage } from "./codexQueue.js";

afterEach(() => vi.restoreAllMocks());

function setup(change?: (method: string, answer: Data, index: number) => void) {
  const controller = new AbortController();
  const calls: string[] = [];
  const old = { id: "old", status: "completed" };
  const entry = { id: "receipt", clientUserMessageId: "request",
    input: [{type:"text",text:"hello\n\n[Relay request]"}] };
  const thread = { id: "main", cwd: process.cwd(), turns: [old] as Data[] };
  const rpc = vi.fn(async (method: string, params: Data) => {
    calls.push(method);
    const answer: Data = {};
    if (method === "thread/read") answer.thread = thread;
    if (method === "thread/queue/list") answer.data = [];
    if (method === "thread/queue/add") {
      expect(params).toEqual({threadId:"main",clientUserMessageId:"request",input:entry.input});
      answer.queuedSubmission = entry;
      thread.turns = [old,{id:"new",status:"completed",items:[
        {type:"userMessage",content:entry.input,clientId:"request"},
        {type:"agentMessage",text:"done"},
      ]}];
    }
    change?.(method,answer,calls.filter(v => v === method).length);
    return answer;
  });
  vi.spyOn(CodexWsClient, "connect").mockResolvedValue({rpc, close() {}} as unknown as CodexWsClient);
  const options = {threadId:"main", socketPath:"local", messageId:"request", workspace:process.cwd(),
    text:"hello", beforeSend:vi.fn(), onInput:vi.fn(), signal:controller.signal, timeoutMs:4000};
  return { options, calls, rpc, entry, thread, controller };
}
it("observes one correlated turn after a transient interrupted read without taking ownership", async () => {
  const t = setup((method, _, index) => {
    if (method === "thread/read" && index > 1)
      t.thread.turns[1].status = index === 2 ? "interrupted" : "completed";
  });
  expect(await deliverCodexMessage(t.options)).toMatchObject({ok:true, reply:"done"});
  expect(t.options.beforeSend).toHaveBeenCalledOnce();
  expect(t.options.onInput).toHaveBeenCalledExactlyOnceWith({
    resumed:true, messages:[{role:"user",content:t.entry.input[0].text}],
  });
  expect(t.calls).toEqual(["thread/read","thread/queue/list","thread/queue/add",
    "thread/read","thread/queue/list","thread/read","thread/queue/list"]);
});
it.each(["cwd","busy","pending","replaced"])("blocks %s before dispatch", async fault => {
  const t = setup((method, answer) => {
    if (fault === "pending" && method === "thread/queue/list") answer.data = [t.entry];
  });
  if (fault === "cwd") t.thread.cwd = "/";
  if (fault === "busy") t.thread.turns[0].status = "inProgress";
  if (fault === "replaced") t.options.beforeSend.mockImplementation(() => {throw Error("changed");});
  expect(await deliverCodexMessage(t.options)).toMatchObject({ok:false,unconfirmed:false});
  expect(t.calls).not.toContain("thread/queue/add");
  expect(t.options.onInput).not.toHaveBeenCalled();
});
it.each(["lost","receipt","takeover","input","clientId","queue","timeout"])("never replays or accepts %s", async fault => {
  const t = setup((method, answer, index) => {
    if (method === "thread/queue/add") {
      if (fault === "lost") throw Error("lost");
      if (fault === "receipt") answer.queuedSubmission = {...t.entry,clientUserMessageId:"other"};
      if (fault === "takeover") t.thread.turns.push({id:"third"});
      const [user] = t.thread.turns[1].items as Data[];
      if (fault === "input") user.content = [{type:"text",text:"hello"}];
      if (fault === "clientId") user.clientId = "other";
    }
    if (fault === "queue" && method === "thread/queue/list" && index > 1)
      answer.data = [{...t.entry,id:"other"}];
  });
  if (fault === "timeout") t.options.timeoutMs = 0;
  expect(await deliverCodexMessage(t.options)).toMatchObject({ok:false,unconfirmed:true});
  expect(t.calls.filter(v=>v==="thread/queue/add")).toHaveLength(1);
  expect(t.calls).not.toContain("thread/queue/delete");
  expect(t.calls).not.toContain("turn/interrupt");
});
it("only withdraws its own pending receipt on cancellation", async () => {
  const t = setup((method, answer, index) => {
    if (method === "thread/queue/add") t.controller.abort();
    if (method === "thread/queue/list" && index > 1) answer.data = [{id:"someone"},t.entry];
  });
  expect(await deliverCodexMessage(t.options)).toMatchObject({ok:false,unconfirmed:true});
  expect(t.rpc).toHaveBeenCalledWith("thread/queue/delete",{threadId:"main",queuedSubmissionId:"receipt"},10000);
  expect(t.calls).not.toContain("turn/interrupt");
});

it("requires consumption even when a matching completed turn is visible", async () => {
  let lists = 0;
  const t = setup((method, page, index) => {
    if (method !== "thread/queue/list") return;
    lists++;
    if (index === 2) page.data = [t.entry];
    if (index === 3) t.controller.abort();
  });
  const result = await deliverCodexMessage(t.options);
  expect(lists).toBeGreaterThanOrEqual(3);
  expect(result).toMatchObject({ok:false,unconfirmed:true});
  expect(t.calls).not.toContain("turn/interrupt");
});

it("accepts persisted text without clientId only when the full dispatch marker matches", async () => {
  const t = setup(method => {
    if (method !== "thread/queue/add") return;
    const [user] = t.thread.turns[1].items as Data[];
    delete user.clientId;
  });
  expect(await deliverCodexMessage(t.options)).toMatchObject({ok:true,reply:"done"});
});

it("shows a pending desktop receipt until consumption without sending again", async () => {
  const onDelta = vi.fn();
  let delivered: Data;
  const t = setup((method, answer, index) => {
    if (method === "thread/queue/add") delivered = t.thread.turns.pop()!;
    if (method === "thread/queue/list" && (index === 2 || index === 3))
      answer.data = [t.entry];
    if (method === "thread/read" && index === 4) t.thread.turns.push(delivered);
  });
  expect(await deliverCodexMessage({...t.options, onDelta})).toMatchObject({ok:true, reply:"done"});
  expect(onDelta.mock.calls).toEqual([
    [expect.stringContaining("打开原会话")],
    [expect.stringContaining("正在等待 Codex 回复")],
  ]);
  expect(t.calls.filter(method => method === "thread/queue/add")).toHaveLength(1);
});
