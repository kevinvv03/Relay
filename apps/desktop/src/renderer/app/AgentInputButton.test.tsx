import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentInputButton, InputDetails, inputText } from "./AgentInputButton";
import type { AgentInput } from "./model";

const input: AgentInput = {
  agentKind: "antigravity_desktop",
  model: "test-model",
  resumed: true,
  redacted: true,
  messages: [
    { role: "system", content: "  first\n", imageCount: 0 },
    { role: "developer", content: "[REDACTED]", imageCount: 0 },
    { role: "user", content: "", imageCount: 2 },
    { role: "assistant", content: "<img src=x> [link](https://example.org)", imageCount: 0 },
    { role: "user", content: "x".repeat(170_000) + " end\n ", imageCount: 0 },
    { role: "schema", content: "{}", imageCount: 0 },
  ],
};

it("leaves inputs unloaded and conversation identifiers out of trigger markup", () => {
  for (const kind of ["group", "direct"] as const) {
    const html = renderToStaticMarkup(<AgentInputButton kind={kind} ownerId="owner-1" messageId="msg-1" />);
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain("查看输入");
    expect(html).not.toMatch(/owner-1|msg-1|<dialog/);
  }
});

it("shows ordered, complete, inert input text with explicit capture limits", () => {
  const html = renderToStaticMarkup(<InputDetails input={input} />);
  expect([...html.matchAll(/data-role="(\w+)"/g)].map(match => match[1]))
    .toEqual(["system", "developer", "user", "assistant", "user", "schema"]);
  expect(html).not.toMatch(/<img|<a /);
  expect(html).toContain("&lt;img src=x&gt;");
  expect(html).toContain(input.messages[4].content);
  for (const text of ["Antigravity", "test-model", "续聊", "已脱敏", "不含应用自行添加的历史", "分享前请检查敏感信息", "图片 2 张", "[REDACTED]"]) {
    expect(html).toContain(text);
  }
  expect(inputText(input)).toEqual([
    "【系统指令】\n  first\n",
    "【开发者指令】\n[REDACTED]",
    "【用户输入 · 图片 2 张】\n",
    "【助手回复】\n<img src=x> [link](https://example.org)",
    "【用户输入】\n" + input.messages[4].content,
    "【输出格式约束】\n{}",
  ].join("\n\n"));
});

it("distinguishes unavailable records from inputs without redactions", () => {
  for (const empty of [null, { ...input, messages: [] }]) {
    const html = renderToStaticMarkup(<InputDetails input={empty} />);
    expect(html).toContain("没有可用的输入记录");
    expect(html).not.toContain("test-model");
  }
  const fresh = { ...input, agentKind: "unknown", resumed: false, redacted: false };
  const html = renderToStaticMarkup(<InputDetails input={fresh} />);
  expect(html).toContain("未脱敏");
  expect(html).not.toContain("续聊");
});
