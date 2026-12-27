import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import { basename, join } from "node:path";
import { prepareSidecar, sidecarPath } from "./antigravitySidecar.js";

vi.mock("node:fs", async (load) => {
  const actual = await load<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: vi.fn(actual.writeFileSync),
    linkSync: vi.fn(actual.linkSync),
  };
});

const dirs: string[] = [];
function setup() {
  const home = fs.mkdtempSync("/tmp/rma-");
  dirs.push(home);
  vi.stubEnv("HOME", home);
  const dir = sidecarPath(home, "");
  return { dir, path: join(dir, "sidecar.json"), prepare: () => prepareSidecar(home, "") };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it("never exposes an empty manifest, even if the write is interrupted", async () => {
  const { dir, path, prepare } = setup();
  const actual = await vi.importActual<typeof fs>("node:fs");
  let visible = false;
  vi.mocked(fs.writeFileSync).mockImplementationOnce((target, _data, options) => {
    // Stop a real write between opening the file and producing any bytes.
    actual.writeFileSync(target, "", options);
    visible = actual.existsSync(path);
    throw new Error("interrupted write");
  });
  expect(prepare).toThrow("interrupted write");
  expect(visible).toBe(false);
  expect(fs.readdirSync(dir)).toEqual([]);
  const result = prepare();
  expect(JSON.parse(fs.readFileSync(path, "utf8")).display_name).toBe(result.name);
  expect(fs.statSync(path).mode & 0o777).toBe(0o600);
  expect(fs.readdirSync(dir)).toEqual(["sidecar.json"]);
});

it.each([true, false])("preserves a competing manifest (identical = %s)", async (identical) => {
  const { dir, path, prepare } = setup();
  const actual = await vi.importActual<typeof fs>("node:fs");
  let competing = "";
  vi.mocked(fs.linkSync).mockImplementationOnce((staged, target) => {
    const text = actual.readFileSync(staged, "utf8");
    expect(JSON.parse(text).args.at(-1)).toBe("-");
    expect(actual.existsSync(path)).toBe(false);
    competing = identical ? text : '{"display_name":"user-managed"}';
    actual.writeFileSync(path, competing, { flag: "wx", mode: 0o600 });
    actual.linkSync(staged, target);
  });
  if (identical) expect(prepare().name).toContain("私聊");
  else expect(prepare).toThrow(/清单已变更/);
  expect(fs.readFileSync(path, "utf8")).toBe(competing);
  expect(fs.readdirSync(dir)).toEqual(["sidecar.json"]);
});

it("distinguishes private and project registrations across profiles without renaming either ID", () => {
  const { dir, prepare } = setup();
  const home = process.env.HOME!;
  const profile = join(home, "second");
  const project = join(home, "docs");
  const other = join(home, "another", "docs");
  fs.mkdirSync(other, { recursive: true });
  fs.mkdirSync(project);
  fs.mkdirSync(profile);
  const first = prepare();
  const second = prepareSidecar(profile, "");
  const labels = [
    first.name, second.name,
    prepareSidecar(home, project).name, prepareSidecar(profile, project).name,
    prepareSidecar(home, other).name,
  ];
  expect(new Set(labels).size).toBe(labels.length);
  expect(first.name).toContain("私聊");
  expect(sidecarPath(home, "")).toBe(dir);
  expect(prepare()).toEqual(first);
  const alias = join(home, "alias");
  fs.symlinkSync(profile, alias);
  expect(prepareSidecar(alias, "")).toEqual(second);
  expect(sidecarPath(alias, project)).toBe(sidecarPath(profile, project));
});

it("preserves authorization and changes only an original legacy title on explicit setup", async () => {
  const { dir, path, prepare } = setup();
  const { inspectScope } = await import("./antigravityConnections.js");
  const home = process.env.HOME!;
  const current = prepare();
  const contents = fs.readFileSync(path, "utf8");
  const old = "Relay · 私聊 · " + dir.slice(-6);
  const legacy = contents.replace(current.name, old);
  fs.writeFileSync(path, legacy);
  const config = join(dir, "..", "..", "config.json");
  const original = JSON.stringify({ sidecars: {
    [basename(dir)]: { enabled: true, projectId: "stable" },
  } });
  fs.writeFileSync(config, original);
  expect(await inspectScope(home, "", true)).toMatchObject({ready: false, state: "waiting", name: old});
  expect(fs.readFileSync(path, "utf8")).toBe(legacy);
  expect(await inspectScope(home, "", false)).toMatchObject({ready: false, name: current.name});
  expect(fs.readFileSync(path, "utf8")).toBe(contents);
  expect(fs.readFileSync(config, "utf8")).toBe(original);
  const changed = legacy.replace(old, "custom");
  fs.writeFileSync(path, changed);
  expect(prepare).toThrow(/清单已变更/);
  expect(fs.readFileSync(path, "utf8")).toBe(changed);
});

it("keeps an intervening edit when migrating a legacy title", async () => {
  const { dir, path, prepare } = setup();
  const { name } = prepare();
  const actual = await vi.importActual<typeof fs>("node:fs");
  const legacy = fs.readFileSync(path, "utf8").replace(name, "Relay · 私聊 · " + dir.slice(-6));
  fs.writeFileSync(path, legacy);
  vi.mocked(fs.writeFileSync).mockImplementationOnce((target, data, options) => {
    actual.writeFileSync(target, data, options);
    actual.writeFileSync(path, "changed");
  });
  expect(prepare).toThrow(/清单已变更/);
  expect(fs.readFileSync(path, "utf8")).toBe("changed");
  expect(fs.readdirSync(dir)).toEqual(["sidecar.json"]);
});
