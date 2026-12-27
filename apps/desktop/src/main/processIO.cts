import type { SafeStorage } from "electron";
import type { Writable } from "node:stream";

// The application can outlive a launcher that was reading its diagnostic pipes.
export function guardDiagnosticPipe(stream: Writable) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
}

type Vault = Pick<SafeStorage, "isAsyncEncryptionAvailable" | "encryptStringAsync" | "decryptStringAsync">;

export function credentialAccess(storage: Vault, read: () => Record<string, string>, timeoutMs = 4000) {
  const changing = new Set<string>();
  const revisions = new Map<string, number>();

  async function mutate<T>(id: string, change: () => Promise<T>) {
    if (changing.has(id)) throw new Error("正在更新该连接，请稍后重试");
    changing.add(id);
    revisions.set(id, (revisions.get(id) ?? 0) + 1);
    try { return await change(); }
    finally { changing.delete(id); }
  }

  // Only the caller may persist a successful result. Late vault replies have no side effects.
  async function bounded<T>(operation: () => Promise<T>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("系统安全存储未响应，请检查授权后重试")), timeoutMs);
    });
    try {
      const available = await Promise.race([storage.isAsyncEncryptionAvailable(), deadline]);
      if (!available) throw new Error("系统安全存储不可用，请检查授权后重试");
      return await Promise.race([operation(), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function seal(value: string) {
    const encrypted = await bounded(() => storage.encryptStringAsync(value));
    return encrypted.toString("base64");
  }

  async function load(ids: string[]) {
    const unique = [...new Set(ids)];
    const versions = unique.map(id => revisions.get(id));
    const before = read();
    if (unique.some(id => changing.has(id))) throw new Error("正在更新连接，请稍后重试");
    const values: Record<string, string> = {};
    const keys = unique.filter(id => Object.hasOwn(before, id) && before[id]);
    if (!keys.length) return values;
    const results = await bounded(() => Promise.all(keys.map(id =>
      storage.decryptStringAsync(Buffer.from(before[id], "base64")))));
    const after = read();
    if (unique.some((id, i) => changing.has(id) || revisions.get(id) !== versions[i] || before[id] !== after[id]))
      throw new Error("连接已更新，请重新确认");
    keys.forEach((id, i) => { values[id] = results[i].result; });
    return values;
  }

  return { mutate, seal, load };
}
