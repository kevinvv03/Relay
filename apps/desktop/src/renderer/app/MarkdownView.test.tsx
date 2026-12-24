import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MarkdownView } from "./MarkdownView";

it("renders headings, lists, inline formatting, tables, and fenced code blocks safely", () => {
  const md = [
    "## 方案总结",
    "",
    "请使用 `thread/resume` 复用 **会话**。",
    "",
    "- 第一项",
    "- 第二项",
    "",
    "| 字段 | 含义 |",
    "| --- | --- |",
    "| id | 会话 ID |",
    "",
    "```ts",
    "const x = 1;",
    "```",
  ].join("\n");
  const html = renderToStaticMarkup(<MarkdownView content={md} streaming />);
  expect(html).toContain("方案总结");
  expect(html).toContain("thread/resume");
  expect(html).toContain("<strong>会话</strong>");
  expect(html).toContain("<ul");
  expect(html).toContain("<table");
  expect(html).toContain("const x = 1;");
  expect(html).toContain("md-cursor");
});
