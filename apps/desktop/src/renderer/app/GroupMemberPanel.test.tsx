import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { GroupMemberPanel } from "./GroupMemberPanel";
import type { GroupMember } from "./model";

function details(overrides: Partial<GroupMember>, workspacePath = "") {
  const member: GroupMember = {
    id:"dev", displayName:"Dev", role:"developer", roleAccessMode:"workspace_write",
    agentId:"a", sortOrder:1, createdAt:"", agentName:"Agent", agentKind:"antigravity_desktop",
    agentModel:"", agentStatus:"available", agentDetail:"", ...overrides,
  };
  const noop = () => undefined;
  return renderToStaticMarkup(<GroupMemberPanel
    group={{id:"team", name:"Team", description:"", revision:1, createdAt:"", workspacePath, members:[member]}}
    activeRun={null} artifacts={[]} selectedMember={member}
    onSelectMember={noop} onMentionMember={noop} onEditGroup={noop}
    onPreviewArtifact={noop} onDownloadArtifact={noop}
  />);
}

it("distinguishes an ordinary binding from isolated turns without displaying the session ID", () => {
  const connected = details({sessionId:"private-session"}, "/project");
  expect(connected).toContain("单独 @ 此成员时会尝试续用原会话");
  expect(connected).toContain("修复工作树和独立审查不沿用普通对话");
  expect(connected).not.toContain("private-session");
  expect(details({})).toContain("尚未绑定应用会话");
});

it("does not promise native resumption for read-only Antigravity or API history", () => {
  const reader = {roleAccessMode:"read_only" as const, sessionId:"older-binding"};
  expect(details(reader)).toContain("无项目的只读对话每轮新开会话");
  expect(details(reader, "/project")).toContain("无法保证项目只读");
  expect(details({agentKind:"openai_compat"})).toContain("由 Relay 提供上下文");
});
