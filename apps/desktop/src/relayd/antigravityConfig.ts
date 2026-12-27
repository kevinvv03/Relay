import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, unlinkSync, writeFileSync, type Stats,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { digest } from "./antigravitySidecar.js";

const valid = (id: string) => typeof id === "string" && /^relay-[0-9a-f]{16}-[0-9a-f]{16}$/.test(id);
const invalid = () => new Error("无法安全更新 Antigravity 配置，请检查文件格式与访问权限");
const limit = 8 * 1024 * 1024;
const alreadyExists = (err: unknown) => (err as NodeJS.ErrnoException).code === "EEXIST";
const sameFile = (a: Stats, b?: Stats) => a.dev === b?.dev && a.ino === b.ino;

// Check each directory before descending. The host creates 0755 directories.
function configDir(create: boolean) {
  const home = join(homedir(), ".");
  if (!isAbsolute(home) || home === "/") throw invalid();
  const dir = join(home, ".gemini/config");
  for (const path of [home, join(home, ".gemini"), dir]) {
    let info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) {
      if (path === home) throw invalid();
      if (!create) return;
      try {
        mkdirSync(path, { mode: 0o700 });
      } catch (err) {
        if (!alreadyExists(err)) throw err;
      }
      info = lstatSync(path);
    }
    if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o022) throw invalid();
  }
  return dir;
}

function snapshot(file: string, editing: boolean) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile()) throw invalid();
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !sameFile(info, stat) || !stat.isFile() || stat.uid !== process.getuid?.() ||
      stat.nlink !== 1 || stat.size > limit ||
      stat.mode & (editing ? 0o077 : 0o022) || (editing && !(stat.mode & 0o200))
    ) throw invalid();
    return { stat, text: new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(fd)) };
  } finally {
    closeSync(fd);
  }
}

type RecordValue = Record<string, unknown>;
function object(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) throw invalid();
  return value as RecordValue;
}

function parse(text: string, ids: string[]) {
  // Node 24 exposes numeric source tokens. Keep even unknown 64-bit identifiers
  // exact and reject duplicate keys instead of silently dropping a host field.
  let keys = 0;
  const config = object(JSON.parse(text, (_key: string, value: unknown, ctx?: { source?: string }) => {
    if (typeof value === "number" && ctx?.source)
      return (JSON as JSON & { rawJSON(token: string): unknown }).rawJSON(ctx.source);
    if (value && typeof value === "object" && !Array.isArray(value)) keys += Object.keys(value).length;
    return value;
  }));
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|:/g)) if (token === ":") keys--;
  if (keys !== 0) throw invalid();
  if (config.sidecars === undefined) config.sidecars = {};
  const sidecars = object(config.sidecars);
  for (const id of ids) {
    if (sidecars[id] === undefined) continue;
    const entry = object(sidecars[id]);
    if (
      (entry.enabled !== undefined && typeof entry.enabled !== "boolean") ||
      (entry.projectId !== undefined && typeof entry.projectId !== "string")
    ) throw invalid();
  }
  return { config, sidecars: sidecars as Record<string, RecordValue> };
}

// The host caches its resolved permissions after first launch. Do not reuse
// a registration if this cache points elsewhere or grants additional tools.
function checkScope(id: string, entry?: RecordValue) {
  if (entry?.resolvedPermissions === undefined) return;
  const resolved = object(entry.resolvedPermissions);
  const uris = resolved.workspaceUris ?? [];
  if (!Array.isArray(uris) || uris.length > 1 ||
      (uris.length === 1 && (typeof uris[0] !== "string" || !uris[0])) ||
      !id.endsWith("-" + digest(uris[0] ?? ""))) throw invalid();
  for (const [name, value] of Object.entries(resolved)) {
    if (name !== "workspaceUris" && !(Array.isArray(value) && value.length === 0)) throw invalid();
  }
}

export function readActivation(id: string): { state: "enabled" | "disabled" | "unknown"; key?: string } {
  try {
    if (!valid(id)) return { state: "unknown" };
    const dir = configDir(false);
    const source = dir ? snapshot(join(dir, "config.json"), false) : undefined;
    const entry = source && parse(source.text, [id]).sidecars[id];
    checkScope(id, entry);
    if (!entry || entry.enabled !== true) return { state: "disabled" };
    return { state: "enabled", key: id + "-" + digest(String(entry.projectId ?? "")) };
  } catch {
    return { state: "unknown" };
  }
}

// The exclusive staging name serializes Relay profiles. Antigravity does not
// share that lock, so reread the original immediately before publication.
function publish(dir: string, source: ReturnType<typeof snapshot>, text: string) {
  if (Buffer.byteLength(text) > limit) throw invalid();
  const file = join(dir, "config.json");
  const staged = join(dir, ".relay-config.pending");
  let fd: number;
  try {
    fd = openSync(staged, "wx", 0o600);
  } catch (err) {
    if (!alreadyExists(err)) throw err;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    return false;
  }
  const own = fstatSync(fd);
  let renamed = false;
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
    if (configDir(false) !== dir) throw invalid();
    const written = snapshot(staged, true);
    if (!written || !sameFile(own, written.stat) || written.text !== text) throw invalid();
    if (source) {
      const now = snapshot(file, true);
      if (!now) throw invalid();
      if (!sameFile(source.stat, now.stat) || now.text !== source.text) return false;
      renameSync(staged, file);
      renamed = true;
    } else {
      try {
        linkSync(staged, file);
      } catch (err) {
        if (!alreadyExists(err)) throw err;
        return false;
      }
    }
    return true;
  } finally {
    closeSync(fd);
    if (!renamed && sameFile(own, lstatSync(staged, { throwIfNoEntry: false }))) unlinkSync(staged);
  }
}

// Caller verifies ownership of the exact registration. Never claim a grant
// enabled by the host or another Relay instance, including during a retry.
export function setEnabled(ids: string[], enabled: boolean): string[] {
  if (!ids.length) return [];
  let pending = [...new Set(ids)];
  if (!pending.every(valid) || typeof enabled !== "boolean") throw invalid();
  const initial = new Map<string, unknown>();
  try {
    for (let attempt = 0; attempt < 8; attempt++) {
      const dir = configDir(enabled);
      if (!dir) return [];
      const source = snapshot(join(dir, "config.json"), true);
      if (!source && !enabled) return [];
      const { config, sidecars } = parse(source?.text ?? "{}", pending);
      if (enabled) for (const id of pending) checkScope(id, sidecars[id]);
      pending = pending.filter((id) => (sidecars[id]?.enabled === true) !== enabled);
      if (!pending.length) return [];
      for (const id of pending) {
        const before = sidecars[id]?.enabled;
        if (attempt && before !== initial.get(id)) throw invalid();
        initial.set(id, before);
        (sidecars[id] ??= {}).enabled = enabled;
      }
      if (publish(dir, source, JSON.stringify(config, null, 2) + "\n")) return pending;
    }
  } catch {
    // Do not expose config values, IPC details or local paths to the renderer.
    throw invalid();
  }
  throw new Error("Antigravity 配置正在更新，请稍后重试");
}
