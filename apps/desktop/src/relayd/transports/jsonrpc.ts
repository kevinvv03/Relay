import type { Readable, Writable } from "node:stream";

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown } | string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Reusable line-delimited JSON-RPC 2.0 client for stdio transports
 * (aligned with Phasor's transport-jsonrpc.ts).
 */
export class JsonRpcStreamClient {
  private nextId = 1;
  private buffer = "";
  private closed = false;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly onNotification?: (method: string, params: Record<string, unknown>) => void,
    private readonly onRequest?: (
      method: string,
      params: Record<string, unknown>,
    ) => unknown | Promise<unknown>,
  ) {
    this.input.setEncoding("utf8");
    this.input.on("data", (chunk: string) => this.handleData(chunk));
    this.input.on("end", () => this.failAll(new Error("JSON-RPC stream closed")));
    this.input.on("close", () => this.failAll(new Error("JSON-RPC stream closed")));
    this.input.on("error", (err) => this.failAll(err instanceof Error ? err : new Error(String(err))));
  }

  private handleData(chunk: string): void {
    this.buffer += chunk;
    let nl = this.buffer.indexOf("\n");
    while (nl >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      nl = this.buffer.indexOf("\n");
      if (!line) continue;
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(line) as JsonRpcMessage;
      } catch {
        continue;
      }
      if (
        (typeof msg.id === "number" || typeof msg.id === "string") &&
        typeof msg.method === "string"
      ) {
        const reqId = msg.id;
        const reqMethod = msg.method;
        const reqParams = msg.params ?? {};
        if (!this.onRequest) {
          this.sendError(reqId, -32601, `Method not supported: ${reqMethod}`);
          continue;
        }
        Promise.resolve()
          .then(() => this.onRequest!(reqMethod, reqParams))
          .then((result) => this.sendResult(reqId, result))
          .catch((err: unknown) => {
            const message = err instanceof Error ? err.message : String(err);
            this.sendError(reqId, -32000, message);
          });
      } else if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error !== undefined) {
          const errMsg =
            typeof msg.error === "string"
              ? msg.error
              : msg.error.message || JSON.stringify(msg.error);
          entry.reject(new Error(errMsg));
        } else {
          entry.resolve(msg.result);
        }
      } else if (typeof msg.method === "string" && this.onNotification) {
        this.onNotification(msg.method, msg.params ?? {});
      }
    }
  }

  private sendResult(id: number | string, result: unknown): void {
    if (this.closed) return;
    this.output.write(JSON.stringify({ jsonrpc: "2.0", id, result: result ?? null }) + "\n");
  }

  private sendError(id: number | string, code: number, message: string): void {
    if (this.closed) return;
    this.output.write(
      JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n",
    );
  }

  request(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30_000,
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error("JSON-RPC client is closed"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`JSON-RPC request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      this.output.write(payload);
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    if (this.closed) return;
    this.output.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  private failAll(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  close(): void {
    this.failAll(new Error("JSON-RPC client closed"));
  }
}
