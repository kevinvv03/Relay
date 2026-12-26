import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import { join } from "node:path";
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
