import { MODE_OPTIONS, CollaborationModeSelector } from "./CollaborationModeSelector";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { App } from "./App";

it("renders the group-chat-focused initial state without a desktop bridge", () => {
  const html = renderToStaticMarkup(<App />);
  expect(html).toMatch(/<h1><button[^>]*aria-label="返回首页"[^>]*aria-current="page"[^>]*>.*?Relay/);
  expect(html).toContain('aria-keyshortcuts="Meta+Shift+H Control+Shift+H"');
  expect(html).toContain("新建群聊");
  expect(html).toContain("今天想和谁协作？");
  expect(html).toContain("后台未连接");
  expect(html).not.toContain("副本整理");
});

it("keeps wire modes stable and explains write and read scope", () => {
  expect(MODE_OPTIONS.map(m=>[m.id,m.label])).toEqual([
    ["chat","对话"],["review_once","仅审查"],["repair_review","修复与复审"],["team","团队协作"],
  ]);
  for (const m of MODE_OPTIONS) {
    const html = renderToStaticMarkup(<CollaborationModeSelector value={m.id} onChange={()=>{}} />);
    expect(html).toContain(m.label);
    expect(html).toContain(m.desc);
    expect(html).toContain('aria-haspopup="listbox"');
  }
});
