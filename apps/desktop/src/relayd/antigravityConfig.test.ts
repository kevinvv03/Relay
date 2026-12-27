import * as fs from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readActivation, setEnabled } from "./antigravityConfig.js";
import { digest } from "./antigravitySidecar.js";

vi.mock("node:fs", async (load) => {
  const actual = await load<typeof fs>();
  return { ...actual, fsyncSync: vi.fn(actual.fsyncSync), linkSync: vi.fn(actual.linkSync) };
});

const chat = "relay-0123456789abcdef-0123456789abcdef";
const project = "relay-0123456789abcdef-fedcba9876543210";
let home: string, dir: string, file: string;
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync("/tmp/relay-ag-"));
  vi.stubEnv("HOME", home);
  dir = join(home, ".gemini/config");
  file = join(dir, "config.json");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

function host(text: string) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o600 });
}
const contents = () => fs.readFileSync(file, "utf8");

it("never creates settings on detection, disable or invalid requests", () => {
  expect(readActivation(chat)).toEqual({ state: "disabled" });
  expect(setEnabled([chat], false)).toEqual([]);
  expect(setEnabled([], true)).toEqual([]);
  for (const id of ["", "other", "../" + chat, chat + "-suffix", chat.toUpperCase()]) {
    expect(readActivation(id)).toEqual({ state: "unknown" });
    expect(() => setEnabled([chat, id], true)).toThrow(/配置/);
  }
  expect(fs.readdirSync(home)).toEqual([]);
  expect(setEnabled([chat, chat], true)).toEqual([chat]);
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(fs.readdirSync(dir)).toEqual(["config.json"]);
  expect(readActivation(chat)).toEqual({ state: "enabled", key: chat + "-" + digest("") });
  expect(setEnabled([chat, project], false)).toEqual([chat]);
  expect(JSON.parse(contents())).toEqual({ sidecars: { [chat]: { enabled: false } } });
});

it("preserves host projects, unknown values and existing grants without claiming them", () => {
  const settings = {
    preferences: { title: 'text: "quoted": value', list: [1, null, false] },
    sidecars: {
      [chat]: { enabled: true, projectId: "dedicated" },
      [project]: { argumentValues: ["value"], projectId: "original" },
      "plugin/other": { enabled: true },
    },
  };
  host(JSON.stringify(settings).replace("[1,", "[9007199254740993,"));
  const inode = fs.statSync(file).ino;
  expect(readActivation(chat)).toEqual({ state: "enabled", key: chat + "-" + digest("dedicated") });
  expect(setEnabled([chat], true)).toEqual([]);
  expect(setEnabled([project], false)).toEqual([]);
  expect(fs.statSync(file).ino).toBe(inode);
  expect(setEnabled([chat, project, project], true)).toEqual([project]);
  expect(fs.statSync(file).ino).not.toBe(inode);
  expect(contents()).toContain("9007199254740993");
  expect(JSON.parse(contents()).sidecars).toEqual({
    ...settings.sidecars, [project]: { ...settings.sidecars[project], enabled: true },
  });
  expect(setEnabled([project], false)).toEqual([project]);
  expect(readActivation(chat).state).toBe("enabled");
  expect(JSON.parse(contents()).sidecars[project]).toEqual({ ...settings.sidecars[project], enabled: false });
});

it.each([
  "{", "[]", "null", '{"sidecars":null}', '{"sidecars":[]}', '{"sidecars":{},"sidecars":{}}',
  '{"sidecars":{"' + chat + '":false}}',
  '{"sidecars":{"' + chat + '":{"enabled":"false"}}}',
  '{"sidecars":{"' + chat + '":{"enabled":false,"enabled":true}}}',
  '{"sidecars":{"' + chat + '":{"projectId":2}}}',
])("leaves malformed settings untouched (%#)", (text) => {
  host(text);
  expect(readActivation(chat).state).toBe("unknown");
  expect(() => setEnabled([project, chat], true)).toThrow(/配置/);
  expect(contents()).toBe(text);
  expect(fs.readdirSync(dir)).toEqual(["config.json"]);
});

it.each(["home", ".gemini", "config", "file", "hard link", "directory access", "file access"])(
  "rejects unsafe %s and does not touch the target",
  (kind) => {
    const original = JSON.stringify({ sidecars: { [chat]: { enabled: true } } });
    host(original);
    const alias = join(home, "alias");
    if (kind === "home") {
      fs.symlinkSync(home, alias);
      vi.stubEnv("HOME", alias);
    } else if (kind === "hard link") fs.linkSync(file, alias);
    else if (kind === "directory access") fs.chmodSync(dir, 0o777);
    else if (kind === "file access") fs.chmodSync(file, 0o666);
    else {
      const path = kind === ".gemini" ? join(home, ".gemini") : kind === "config" ? dir : file;
      fs.renameSync(path, alias);
      fs.symlinkSync(alias, path);
    }
    expect(readActivation(chat).state).toBe("unknown");
    expect(() => setEnabled([chat], false)).toThrow(/配置/);
    expect(contents()).toBe(original);
  },
);

it("does not activate a changed host workspace or additional permissions", () => {
  const uri = "file:///example";
  const id = "relay-0123456789abcdef-" + digest(uri);
  for (const resolvedPermissions of [
    { workspaceUris: ["file:///elsewhere"] }, { workspaceUris: [uri, uri] },
    { workspaceUris: [uri], accessGrants: ["extra"] },
  ]) {
    host(JSON.stringify({ sidecars: { [id]: { enabled: false, resolvedPermissions } } }));
    const original = contents();
    expect(() => setEnabled([id], true)).toThrow();
    expect(readActivation(id).state).toBe("unknown");
    expect(contents()).toBe(original);
  }
  host(JSON.stringify({ sidecars: { [id]: { resolvedPermissions: { workspaceUris: [uri] } } } }));
  expect(setEnabled([id], true)).toEqual([id]);
});

it("can check a legacy read-only configuration without replacing it", () => {
  host(JSON.stringify({ sidecars: { [chat]: { enabled: true } } }));
  fs.chmodSync(file, 0o444);
  expect(readActivation(chat).state).toBe("enabled");
  expect(() => setEnabled([chat], false)).toThrow(/配置/);
  expect(fs.statSync(file).mode & 0o777).toBe(0o444);
});

it("merges concurrent host edits and only claims its own changes", () => {
  host("{}");
  const update = { sidecars: { [chat]: { enabled: true, projectId: "host" } }, theme: "blue" };
  vi.mocked(fs.fsyncSync).mockImplementationOnce(() => host(JSON.stringify(update)));
  expect(setEnabled([chat, project], true)).toEqual([project]);
  expect(JSON.parse(contents())).toEqual({
    ...update, sidecars: { ...update.sidecars, [project]: { enabled: true } },
  });
  expect(fs.readdirSync(dir)).toEqual(["config.json"]);
});

it("does not replace a competing creator with the first staged file", async () => {
  const actual = await vi.importActual<typeof fs>("node:fs");
  const update = JSON.stringify({ sidecars: { [chat]: { enabled: true, projectId: "host" } } });
  vi.mocked(fs.linkSync).mockImplementationOnce((src, dest) => {
    host(update);
    actual.linkSync(src, dest);
  });
  expect(setEnabled([chat], true)).toEqual([]);
  expect(contents()).toBe(update);
  expect(fs.readdirSync(dir)).toEqual(["config.json"]);
});

it("does not overwrite a concurrent explicit revocation", () => {
  host("{}");
  const update = JSON.stringify({ sidecars: { [chat]: { enabled: false } } });
  vi.mocked(fs.fsyncSync).mockImplementationOnce(() => host(update));
  expect(() => setEnabled([chat], true)).toThrow();
  expect(contents()).toBe(update);
});

it("leaves the original intact and removes only its own stage on an interrupted write", () => {
  host("{}");
  vi.mocked(fs.fsyncSync).mockImplementationOnce(() => { throw Error("local private details"); });
  expect(() => setEnabled([chat], true)).toThrow(/^无法安全更新 Antigravity 配置/);
  expect(contents()).toBe("{}");
  expect(fs.readdirSync(dir)).toEqual(["config.json"]);
});

it("rejects changes to staged bytes before publication", () => {
  host("{}");
  vi.mocked(fs.fsyncSync).mockImplementationOnce(() => {
    fs.writeFileSync(join(dir, ".relay-config.pending"), '{"unrelated":true}');
  });
  expect(() => setEnabled([chat], true)).toThrow(/配置/);
  expect(contents()).toBe("{}");
  expect(fs.readdirSync(dir)).toEqual(["config.json"]);
});

it("does not recreate a file removed during an update", () => {
  host("{}");
  vi.mocked(fs.fsyncSync).mockImplementationOnce(() => fs.unlinkSync(file));
  expect(() => setEnabled([chat], true)).toThrow(/配置/);
  expect(fs.readdirSync(dir)).toEqual([]);
});

it("bounds retries while another profile owns the stage", () => {
  host("{}");
  const peer = join(dir, ".relay-config.pending");
  fs.writeFileSync(peer, "busy", { mode: 0o600 });
  expect(() => setEnabled([chat], true)).toThrow(/稍后重试/);
  expect(contents()).toBe("{}");
  expect(fs.readFileSync(peer, "utf8")).toBe("busy");
});
