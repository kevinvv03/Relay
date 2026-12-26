import { expect, it, vi } from "vitest";
import { collectReview } from "./reviewClient.js";
import { reviewServer } from "./reviewMcp.js";

const source = "a".repeat(32);
const other = "b".repeat(32);
const args = { requestId: "work-1", requirement: "check this change" };
const rpc = (method: string, id?: number, params?: object) =>
  JSON.stringify({ jsonrpc: "2.0", method, id, params });
const call = (id: number, threadId = source, input: object = args) =>
  rpc("tools/call", id, { name: "request_review", _meta: { threadId }, arguments: input });

async function setup(collect: typeof collectReview) {
  const write = vi.fn<(message: object) => Promise<void>>().mockResolvedValue(undefined);
  const server = reviewServer(write, collect);
  await server.receive(rpc("initialize", 0, {protocolVersion:"2025-06-18"}));
  expect(write).toHaveBeenCalledWith(expect.objectContaining({
    result:expect.objectContaining({protocolVersion:"2025-06-18"}),
  }));
  write.mockClear();
  return { ...server, write };
}

it("advertises one tool and rejects missing origin, extra authority and arbitrary RPC", async () => {
  const collect = vi.fn(async () => {});
  const { receive, write } = await setup(collect);
  await receive(rpc("tools/list", 1));
  expect(write).toHaveBeenLastCalledWith(expect.objectContaining({
    result: { tools: [expect.objectContaining({ name:"request_review" })] },
  }));
  for (const line of [call(2, ""), call(3, source, { ...args, workspace:"other" }),
    call(4, source, { ...args, threadId:other }), call(5, source, { ...args, requirement:" " }),
    rpc("review.approve", 6), rpc("tools/call", 7, {name:"review.ack", arguments:args}), "{"]) {
    await receive(line);
    expect(write).toHaveBeenLastCalledWith(expect.objectContaining({error:expect.anything()}));
  }
  expect(collect).not.toHaveBeenCalled();
});

it("keeps requests scoped to the host thread, acknowledges after output and deduplicates retries", async () => {
  const received = new Set<string>();
  const events: string[] = [];
  const { receive, write } = await setup((s, key, requirement, deliver, signal) =>
    collectReview(s, key, requirement, async (text, failed) => {
      events.push("write");
      await deliver(text, failed);
    }, signal, async (method, params) => {
      const p = params as { token:string; workspace?:string };
      events.push(method);
      if (method === "review.ack") received.add(p.token);
      else expect(p.workspace).toBe(process.cwd());
      return {id:"task", state:received.has(p.token) ? "delivered" : "done", report:"scope verified"};
    }));
  await receive(call(1));
  await receive(call(2));
  await receive(call(3, other));
  expect(events).toEqual(["review.request","write","review.ack","review.request","write","review.request","write","review.ack"]);
  expect(received.size).toBe(2);
  expect(write.mock.calls.map(([msg]) => msg)).toEqual(["scope verified", "Already delivered", "scope verified"].map((text, i) =>
    ({ jsonrpc:"2.0", id:i+1, result:{ content:[{type:"text",text}], isError:false } })));
});

it("cancels polling without acknowledging and allows the original source to reconnect", async () => {
  const pending = Promise.withResolvers<{id:string;state:string;report:string}>();
  const backend = vi.fn(() => pending.promise);
  const { receive, write } = await setup((s, key, requirement, deliver, signal) =>
    collectReview(s, key, requirement, deliver, signal, backend));
  const first = receive(call(1));
  await receive(call(2));
  expect(backend).toHaveBeenCalledTimes(1);
  await receive(rpc("notifications/cancelled", undefined, {requestId:1}));
  pending.resolve({id:"review",state:"done",report:"recovered"});
  await first;
  expect(write).toHaveBeenCalledTimes(1);
  expect(backend).toHaveBeenCalledTimes(1);
  await receive(call(3));
  expect(backend).toHaveBeenCalledTimes(3);
  expect(write).toHaveBeenLastCalledWith(expect.objectContaining({id:3,result:expect.objectContaining({
    content:[{type:"text",text:"recovered"}],
  })}));
});

it("never acknowledges a receipt when the source output fails", async () => {
  const backend = vi.fn(async () => ({ id:"task", state:"done", report:"ready" }));
  await expect(collectReview(source, "work", "review", async () => {
    throw new Error("output closed");
  }, undefined, backend)).rejects.toThrow("output closed");
  expect(backend).toHaveBeenCalledTimes(1);
});
