import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { presentationRequest } from "../../relayd/mentions";
import { GroupEditor } from "./GroupModal";
import { MessageComposer, teamCommandDraft, appendSnippet } from "./MessageComposer";
import type { GroupMember } from "./model";

const editor: GroupMember = {
  id: "editor", displayName: "主编", role: "general", agentId: "a", sortOrder: 0,
  createdAt: "", agentName: "本机", agentKind: "codex_desktop", agentModel: "", agentStatus: "available", agentDetail: "",
};
const coordinator = {...editor, id: "lead", displayName: "协调员", role: "leader", sortOrder: 1};
const members = [editor, coordinator];

function preview(input: string) {
  return renderToStaticMarkup(
    <MessageComposer groupId="g" members={members} input={input} mode="team" sending={false}
      isRunning={false} replyTarget={null} textareaRef={{current: null}} onInputChange={() => undefined}
      onModeChange={() => undefined} onClearReply={() => undefined} onSend={async () => undefined}
      onStop={() => undefined} onNotify={() => undefined} />,
  );
}

it("uses the same default leader in the group editor and team preview until explicitly changed", () => {
  const html = renderToStaticMarkup(
    <GroupEditor initial={{id: "g", name: "协作", members, workspacePath: "", description: "", revision: 1, createdAt: ""}}
      agents={[]} busy={false} onPickWorkspace={async () => ""} onManageAgents={() => undefined}
      onSubmit={async () => undefined} onCancel={() => undefined} />,
  );
  expect(html).toContain('value="leader"');
  expect(html).toContain("团队分工默认由 @协调员 负责");
  expect(preview("/分工 制作月报")).toContain("@协调员 分工并逐项复核");
  expect(preview("/分工 @主编 制作月报")).toContain("@主编 分工并逐项复核");
});

it("prefills an explicit presentation leader without relaxing manual commands or hiding the picker in old groups", () => {
  const draft = teamCommandDraft("/分工 制作月报", "/PPT", members);
  expect(draft).toEqual({next: "/PPT @协调员 制作月报", range: null});
  expect(presentationRequest(draft.next, members)?.leader).toEqual(coordinator);
  expect(preview(draft.next)).toContain("PPT · @协调员 分工复核");
  expect(preview("/PPT 制作月报")).toContain("请在 /PPT 后先 @ 一位负责人");
  expect(teamCommandDraft("@主编 牵头", "/PPT", members).next).toBe("/PPT @主编 牵头");
  expect(teamCommandDraft("请 @主编 牵头", "/PPT", members).next).toBe("/PPT @主编 请 @主编 牵头");
  const previous = [editor, {...coordinator, role: "architect"}];
  expect(teamCommandDraft("月报", "/PPT", previous)).toEqual({
    next: "/PPT @月报", range: {start: 5, end: 6, query: ""},
  });
});

it("keeps explicit consultation distinct from independent opinions and assignment commands",()=>{
  expect(preview("/会商 发布风险")).toContain("由 @协调员 汇总");
  expect(preview("/会商 @主编 @协调员 发布时间")).toContain("由 @主编 汇总");
  expect(preview("/会商 @协调员 发布时间")).toContain("会商至少需要两位成员");
  expect(preview("/讨论 先独立回答")).toContain("逐一发言 · @主编、@协调员");
  expect(teamCommandDraft("/会商 预算","/PPT",members).next).toBe("/PPT @协调员 预算");
  expect(teamCommandDraft("/讨论 预算","/会商",members).next).toBe("/会商 预算");
});

it("retains both same-name attachments and identifies restricted workers in the preview",()=>{
  const first = {id:"1",name:"index.ts",size:1,content:"A"};
  const second = {...first,id:"2",content:"B"};
  expect(appendSnippet([first],second)).toMatchObject([{name:"index.ts",content:"A"},{name:"index.ts (2)",content:"B"}]);
  expect(preview("/分工 @协调员 @主编 研究")).toContain("仅限");
});
