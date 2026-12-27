// A single workspace-bound Codex tool. Only Relay desktop can approve a review.
import { createInterface } from "node:readline";
import { collectReview } from "./reviewClient.js";

const tool = {
  name: "request_review",
  description: "Submit a review request to the local Relay desktop over IPC. Relay checks the current workspace against any configured version pin. Only desktop-approved Git changes go to the reviewer. Retry with the same requestId and requirement.",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["requestId", "requirement"],
    properties: {
      requestId: { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" },
      requirement: { type: "string", minLength: 1, maxLength: 8000 },
    },
  },
};

type Id = number | string;
type Write = (message: object) => Promise<void>;
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function reviewServer(write: Write, collect = collectReview) {
  const pending = new Map<Id, AbortController>();
  const requests = new Set<string>();
  let initialized = false;
  const error = (id: Id | null, code: number, message: string) =>
    write({ jsonrpc: "2.0", id, error: { code, message } });

  async function receive(line: string) {
    let msg: unknown;
    try { msg = JSON.parse(line); }
    catch { return error(null, -32700, "Invalid JSON"); }
    if (!record(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string")
      return error(null, -32600, "Invalid request");
    const {id, method, params} = msg;
    if (id === undefined) {
      if (method === "notifications/cancelled" && record(params))
        pending.get(params.requestId as Id)?.abort();
      return;
    }
    if (typeof id !== "number" && typeof id !== "string") return error(null, -32600, "Invalid id");
    const reply = (result: object) => write({ jsonrpc: "2.0", id, result });
    if (method === "initialize") {
      initialized = true;
      const version = record(params) ? params.protocolVersion : undefined;
      return reply({
        protocolVersion: version === "2025-11-25" ? version : "2025-06-18",
        capabilities: { tools: {} }, serverInfo: { name: "relay-review", version: "1.0.0" },
      });
    }
    if (method === "ping") return reply({});
    if (!["tools/list","tools/call"].includes(method)) return error(id, -32601, "Method not found");
    if (!initialized) return error(id, -32600, "Initialize first");
    if (method === "tools/list") return reply({ tools: [tool] });
    if (!record(params) || params.name !== tool.name || !record(params.arguments) || !record(params._meta))
      return error(id, -32602, "Expected a Codex review request");
    // The host supplies threadId outside the model-controlled arguments.
    const source = params._meta.threadId;
    const {requestId, requirement} = params.arguments;
    if (typeof source !== "string" || source.length < 24 || source.length > 128 ||
        Object.keys(params.arguments).length !== 2 ||
        typeof requestId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId) ||
        typeof requirement !== "string" || !requirement.trim() || Buffer.byteLength(requirement) > 8000)
      return error(id, -32602, "Invalid source, requestId or requirement");
    const key = JSON.stringify([source, requestId]);
    if (pending.has(id) || requests.has(key)) return error(id, -32600, "Review already pending");
    const controller = new AbortController();
    pending.set(id, controller);
    requests.add(key);
    let replied = false;
    try {
      await collect(source, requestId, requirement, async (text, isError) => {
        controller.signal.throwIfAborted();
        await reply({ content: [{ type:"text", text }], isError });
        replied = true;
      }, controller.signal);
    } catch {
      if (!controller.signal.aborted && !replied)
        await reply({ content: [{ type:"text", text:"Review unavailable. Check Relay desktop, the Git root and current changes, then retry with the same requestId." }], isError:true });
    } finally {
      pending.delete(id);
      requests.delete(key);
    }
  }
  return { receive, close: () => { for (const call of pending.values()) call.abort(); } };
}

if (import.meta.main) {
  const server = reviewServer(message => new Promise<void>((resolve, reject) => {
    process.stdout.write(JSON.stringify(message) + "\n", err => err ? reject(err) : resolve());
  }));
  const input = createInterface({input:process.stdin});
  input.on("line", line => { void server.receive(line).catch(() => input.close()); });
  input.once("close", server.close);
}
