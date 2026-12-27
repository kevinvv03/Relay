import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { AgentsPanel } from "./AgentsPanel";
import { changeAntigravity } from "./AntigravityAction";
import { ConnectionOptions, watchAntigravity } from "./AntigravitySetup";
import type { AntigravityConnection } from "./model";

const choices = [
  {
    id: "relay-1234567890abcdef-1234567890abcdef",
    name: "Relay · 安装版私聊",
    installed: true,
    ready: false,
  },
  {
    id: "relay-abcdef1234567890-abcdef1234567890",
    name: "Relay · 测试私聊",
    installed: false,
    ready: true,
  },
];
const waiting = { ready: false, name: choices[0].name, detail: "请在 Automations 中确认" };
const connected = { ...waiting, ready: true, detail: "连接成功" };

function options(result: AntigravityConnection, timedOut = false) {
  return renderToStaticMarkup(
    <ConnectionOptions
      disabled={false}
      timedOut={timedOut}
      scope={{ ...result, workspace: "" }}
      choose={vi.fn()}
      retry={vi.fn()}
    />,
  );
}

it("offers one explicit action with scope information, no separate add or technical details", () => {
  const host = {
    kind: "antigravity_desktop" as const,
    name: "Antigravity",
    endpoint: "/Applications/Antigravity.app",
    model: "",
    status: "available" as const,
    detail: "Sidecar " + choices[0].id + " · Automations",
    found: true,
  };
  const props = { onDetect: vi.fn(), onSave: vi.fn(), onTest: vi.fn(), onRemove: vi.fn(), busy: false };
  const agent = { ...host, id:"ag", hasSecret:false, createdAt:"", checkedAt:"" };
  for (const agents of [[],[agent]]) {
    const html = renderToStaticMarkup(<AgentsPanel {...props} agents={agents}
      entry={agents.length ? undefined : "detect"} detected={[host]} />);
    expect(html).toContain("连接 Antigravity");
    expect(html).toContain("私聊");
    expect(html).toContain("群内所选项目");
    expect(html).toContain("修复工作树");
    expect(html).not.toMatch(/>接入<|>断开自动管理<|设置私聊连接|设置项目连接|Automations|Sidecar|relay-1234|Applications/);
  }
  const active = renderToStaticMarkup(<AgentsPanel {...props} agents={[agent]}
    detected={[{...host, diagnostics:{automatic:true, directConnected:true}}]} />);
  expect(active).toContain(">断开自动管理<");
  expect(active).toContain(">重新连接<");
  expect(active).toContain("按需恢复已撤销的项目授权");
  expect(active).not.toContain("连接 Antigravity");
  const revoked = renderToStaticMarkup(<AgentsPanel {...props} agents={[agent]}
    detected={[{...host, diagnostics:{automatic:true, directConnected:false}}]} />);
  expect(revoked).toContain(">连接 Antigravity<");
  expect(revoked).toContain(">断开自动管理<");
  expect(props.onSave).not.toHaveBeenCalled();
  expect(props.onTest).not.toHaveBeenCalled();
});

it("saves only after readiness and refreshes existing connections without adding duplicates", async () => {
  const ok = {ready:true, automatic:true, detail:"连接成功"};
  const pending = {ready:false, automatic:true, detail:"请先登录"};
  const connectAntigravity = vi.fn().mockResolvedValueOnce(pending).mockResolvedValue(ok);
  const disconnectAntigravity = vi.fn().mockResolvedValue({ready:false, automatic:false, detail:"已断开"});
  vi.stubGlobal("window",{relay:{connectAntigravity,disconnectAntigravity}});
  const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const refresh = vi.fn();
  try {
    const connect = () => changeAntigravity(false, undefined, save, refresh);
    expect((await connect()).error).toBe("请先登录");
    expect(save).not.toHaveBeenCalled();
    expect((await connect()).error).toContain("保存失败");
    expect((await connect()).error).toBe("");
    expect(save).toHaveBeenCalledTimes(2);
    expect(refresh).not.toHaveBeenCalled();
    await changeAntigravity(false, "saved", undefined, refresh);
    expect(connectAntigravity).toHaveBeenCalledTimes(4);
    const result = await changeAntigravity(true, "saved", save, refresh);
    expect(result.automatic).toBe(false);
    expect(disconnectAntigravity).toHaveBeenCalledOnce();
    expect(refresh.mock.calls).toEqual([["saved"],["saved"]]);
    expect(save).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps controls available when disconnecting fails without revealing host paths", async () => {
  const failure = {ready:true, automatic:true, detail:"连接配置 /private/example/settings.json 无法写入"};
  const disconnectAntigravity = vi.fn().mockResolvedValue(failure);
  vi.stubGlobal("window", { relay: { disconnectAntigravity } });
  const refresh = vi.fn();
  try {
    const result = await changeAntigravity(true, "saved", undefined, refresh);
    expect(result.automatic).toBe(true);
    expect(result.error).toContain("重试");
    expect(result.error).not.toMatch(/private|settings/);
    expect(refresh).toHaveBeenCalledWith("saved");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("offers unready installed connections as an explicit choice and keeps the internal IDs out of the view", () => {
  const html = options({ ready: false, detail: "请选择连接", choices });
  expect(html).toContain("标准安装版 · 12345678 · 尚未连接");
  expect(html).toContain("其他配置 · abcdef12 · 已就绪");
  expect(html).toContain("创建独立连接");
  expect(html).not.toContain("<details");
  for (const item of choices) {
    expect(html).not.toContain(item.id);
    expect(html).toContain("复用 " + item.name);
  }
});

it("distinguishes legacy connections with identical names in both visible labels and button names", () => {
  const name = "Relay · 私聊 · fc1c14";
  const twins = choices.map((item) => ({ ...item, name, installed: true }));
  const html = options({ ready: false, detail: "选择连接", choices: twins });
  for (const short of ["12345678", "abcdef12"]) {
    expect(html).toContain('aria-label="复用 ' + name + " · 标准安装版 · " + short + '"');
    expect(html).toContain("<p>标准安装版 · " + short + " · ");
  }
  const active = options({ ...connected, name, selected: twins[1].id, choices: twins });
  expect(active).toContain("已选择复用 · 标准安装版 · abcdef12 · " + name);
  expect(active).toContain('aria-label="' + name + ' · 标准安装版 · abcdef12"');
  expect(active).not.toContain(twins[1].id);
  const updated = options({
    ready: false,
    detail: "请选择",
    choices: [{ ...twins[0], name: "Relay · 私聊 · 12345678-fc1c14" }],
  });
  expect(updated).not.toContain("标准安装版 · 12345678");
});

it("offers independent recovery for a missing selection and read-only retry after a timeout", () => {
  const selected = choices[0].id;
  const missing = options({ selected, ready: false, detail: selected + " 已失效" });
  expect(missing).toContain("切回独立连接");
  expect(missing).not.toContain(selected);
  expect(missing).not.toContain("重新检查");
  const timeout = options({ ...waiting, selected, choices }, true);
  expect(timeout).toContain("检查超时");
  expect(timeout).toContain("重新检查");
  expect(timeout).toContain("其他可复用连接（1）");
  expect(timeout).not.toContain("复用 " + choices[0].name);
  expect(options(connected)).not.toContain("独立连接</button>");
});

afterEach(() => vi.useRealTimers());

it("checks on focus, retries transient errors and stops after readiness", async () => {
  vi.useFakeTimers();
  const focus = new EventTarget();
  const check = vi
    .fn()
    .mockRejectedValueOnce(new Error("busy"))
    .mockResolvedValueOnce(waiting)
    .mockResolvedValue(connected);
  const report = vi.fn(),
    timeout = vi.fn();
  watchAntigravity(focus, check, report, timeout);
  focus.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(2000);
  expect(report).toHaveBeenCalledWith(waiting);
  focus.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(120000);
  focus.dispatchEvent(new Event("focus"));
  expect(report).toHaveBeenLastCalledWith(connected);
  expect(check).toHaveBeenCalledTimes(3);
  expect(timeout).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["switch", "timeout"])(
  "ignores overlapping focus events and late checks after %s",
  async (action) => {
    vi.useFakeTimers();
    const focus = new EventTarget();
    let release!: (result: AntigravityConnection) => void;
    const check = vi.fn(
      () =>
        new Promise<AntigravityConnection>((resolve) => {
          release = resolve;
        }),
    );
    const report = vi.fn(),
      timeout = vi.fn();
    const stop = watchAntigravity(focus, check, report, timeout);
    await vi.advanceTimersByTimeAsync(1500);
    focus.dispatchEvent(new Event("focus"));
    if (action === "switch") stop();
    await vi.advanceTimersByTimeAsync(120000);
    release(connected);
    await vi.advanceTimersByTimeAsync(1);
    focus.dispatchEvent(new Event("focus"));
    expect(timeout).toHaveBeenCalledTimes(action === "timeout" ? 1 : 0);
    expect(check).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  },
);
