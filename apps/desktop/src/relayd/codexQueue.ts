import { realpathSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import type { InputRecorder } from "./agentInput.js";
import type { Data } from "./db.js";
import { CodexWsClient } from "./nativeCodex.js";

interface Delivery {
  socketPath: string;
  workspace: string;
  threadId: string;
  messageId: string;
  text: string;
  signal: AbortSignal;
  beforeSend: () => void;
  timeoutMs: number;
  onInput?: InputRecorder;
  onDelta?: (text: string) => void;
}

function matchesInput(input: unknown, text: string) {
  return Array.isArray(input) && input.length === 1 &&
    input[0]?.type === "text" && input[0].text === text;
}

// Only an explicit local, user-authored desktop message may use the owner's permissions.
// A persisted turn may have lost clientId, so bind the visible text to this dispatch too.
export async function deliverCodexMessage(opts: Delivery) {
  const { threadId, messageId, signal } = opts;
  const text = opts.text + "\n\n[Relay " + messageId + "]";
  let client: CodexWsClient | undefined;
  let attempted = false;
  let receipt = "";
  const rpc = (method: string, params: Data = {}) =>
    client!.rpc(method, { threadId, ...params }, 10000);
  const read = async () => {
    const { thread } = await rpc("thread/read", { includeTurns: true }) as { thread: Data };
    if (thread?.id !== threadId || thread.ephemeral || typeof thread.cwd !== "string" ||
        realpathSync(thread.cwd) !== realpathSync(opts.workspace) || !Array.isArray(thread.turns))
      throw Error("Codex 会话或项目已变化，请重新绑定");
    return thread.turns as Data[];
  };
  const queue = async () => {
    const page = await rpc("thread/queue/list");
    if (!Array.isArray(page.data) || page.nextCursor) throw Error("无法确认 Codex 队列");
    return page.data as Data[];
  };
  const ours = (item: Data) =>
    item.clientUserMessageId === messageId && matchesInput(item.input, text);
  try {
    signal.throwIfAborted();
    client = await CodexWsClient.connect(opts.socketPath, 10000);
    const initial = await read();
    const last = initial.at(-1);
    if (!last?.id || last.status !== "completed" || (await queue()).length)
      throw Error("请等待 Codex 原会话完成当前轮次并清空队列");
    signal.throwIfAborted();
    opts.beforeSend();
    opts.onInput?.({resumed:true, messages:[{role:"user",content:text}]});
    attempted = true;
    const { queuedSubmission } = await rpc("thread/queue/add", {
      clientUserMessageId: messageId, input: [{ type: "text", text }],
    }) as { queuedSubmission: Data };
    if (!queuedSubmission || typeof queuedSubmission.id !== "string" ||
        !queuedSubmission.id || !ours(queuedSubmission)) throw Error("Codex 队列回执不匹配");
    receipt = queuedSubmission.id;
    const deadline = Date.now() + opts.timeoutMs;
    let observed: unknown;
    let waitingForDesktop = false;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const turns = await read();
      if (turns[initial.length - 1]?.id !== last.id || turns.length > initial.length + 1)
        throw Error("Codex 原会话已被接管");
      const turn = turns[initial.length];
      const pending = await queue();
      signal.throwIfAborted();
      if (pending.some(i => i.id !== receipt || !ours(i)))
        throw Error("Codex 原会话出现其他排队消息");
      if (!turn && pending.length && !waitingForDesktop) {
        waitingForDesktop = true;
        opts.onDelta?.("消息已排队。请在 Codex 桌面打开原会话，无需重复发送。");
      } else if (!pending.length && waitingForDesktop) {
        waitingForDesktop = false;
        opts.onDelta?.("消息已离开队列，正在等待 Codex 回复…");
      }
      if (turn) {
        if (!turn.id || (observed && observed !== turn.id) || !Array.isArray(turn.items))
          throw Error("Codex 轮次已变化");
        observed = turn.id;
        const users = turn.items.filter(i => i.type === "userMessage");
        if (users.length > 1 || (users.length && (
            (users[0].clientId && users[0].clientId !== messageId) ||
            !matchesInput(users[0].content, text)))) throw Error("Codex 已收到其他输入");
        // The desktop may briefly expose an interrupted snapshot while still streaming.
        if (users.length === 1 && !pending.length && turn.status === "completed") {
          const reply = turn.items.filter(i => i.type === "agentMessage" && i.phase !== "commentary").at(-1)?.text;
          if (typeof reply === "string" && reply.trim())
            return { ok: true, reply, error: "", unconfirmed: false };
        }
        if (users.length === 1 && !pending.length && turn.status === "failed") {
          attempted = false;
          throw Error("Codex 桌面执行失败");
        }
      }
      await wait(650, undefined, { signal });
    }
    throw Error("等待 Codex 桌面回复超时");
  } catch (error) {
    if (receipt && attempted) {
      try {
        const entry = (await queue()).find(i => i.id === receipt && ours(i));
        if (entry) await rpc("thread/queue/delete", { queuedSubmissionId: receipt });
      } catch {
        // Delivery may already have happened. Never interrupt the desktop's current turn.
      }
    }
    const reason = signal.aborted ? "已停止等待" : error instanceof Error ? error.message : "Codex 连接异常";
    return { ok: false, reply: "", error: reason, unconfirmed: attempted };
  } finally {
    client?.close();
  }
}
