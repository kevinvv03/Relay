import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { createRequire } from "node:module";

// Exercise the same CommonJS output loaded by the Electron entry point.
const { credentialAccess, guardDiagnosticPipe }: typeof import("./processIO.cjs") =
  createRequire(import.meta.url)("../../dist/main/processIO.cjs");

it("handles repeated broken diagnostic pipes but never swallows other stream failures", () => {
  const stream = new PassThrough();
  guardDiagnosticPipe(stream);
  for (let i=0; i<2; i++)
    stream.emit("error", Object.assign(new Error("broken pipe"), { code:"EPIPE" }));
  const full = Object.assign(new Error("disk full"), {code:"ENOSPC"});
  expect(() => stream.emit("error",full)).toThrow(full);
  expect(() => new PassThrough().emit("error",new Error("unrelated"))).toThrow("unrelated");
});

function vault() {
  return {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async () => Buffer.from("opaque")),
    decryptStringAsync: vi.fn(async () => ({result:"synthetic",shouldReEncrypt:false})),
  };
}

it("reads existing encrypted values solely for the requested agents", async () => {
  const storage = vault();
  const data: Record<string,string> = { other: "unrelated" };
  const access = credentialAccess(storage, () => data);
  expect(await access.load(["unknown"])).toEqual({});
  expect(storage.isAsyncEncryptionAvailable).not.toHaveBeenCalled();
  data.one = await access.seal("synthetic");
  expect(data.one).toBe(Buffer.from("opaque").toString("base64"));
  expect(await access.load(["one","one"])).toEqual({one:"synthetic"});
  expect(storage.decryptStringAsync).toHaveBeenCalledExactlyOnceWith(Buffer.from("opaque"));
});

it("rejects unavailable storage before encrypting or persisting anything", async () => {
  const storage = vault();
  storage.isAsyncEncryptionAvailable.mockResolvedValue(false);
  const access = credentialAccess(storage, () => ({}));
  await expect(access.seal("synthetic")).rejects.toThrow("不可用");
  expect(storage.encryptStringAsync).not.toHaveBeenCalled();
});

it("rejects a delayed save, permits a retry and never commits the late result", async () => {
  const storage = vault();
  const late = Promise.withResolvers<Buffer>();
  storage.encryptStringAsync.mockReturnValueOnce(late.promise);
  const values: string[] = [];
  const access = credentialAccess(storage, () => ({}), 20);
  const save = () => access.mutate("one", async () => values.push(await access.seal("synthetic")));
  const pending = save();
  await expect(save()).rejects.toThrow("正在更新");
  await expect(pending).rejects.toThrow("未响应");
  await save();
  late.resolve(Buffer.from("late"));
  await new Promise(resolve=>setImmediate(resolve));
  expect(values).toEqual([Buffer.from("opaque").toString("base64")]);
});

it("discards decrypted data if the connection changed during the read", async () => {
  const storage = vault();
  const delayed = Promise.withResolvers<{result:string;shouldReEncrypt:boolean}>();
  storage.decryptStringAsync.mockReturnValueOnce(delayed.promise);
  const access = credentialAccess(storage, () => ({one:"YQ=="}));
  const read = access.load(["one"]);
  await access.mutate("one", async () => {});
  delayed.resolve({result:"synthetic",shouldReEncrypt:false});
  await expect(read).rejects.toThrow("已更新");
});
