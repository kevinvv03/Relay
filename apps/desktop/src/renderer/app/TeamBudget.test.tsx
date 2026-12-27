import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import * as drafts from "./drafts";
import { GroupChat } from "./GroupChat";
import type { GroupMember } from "./model";

const author: GroupMember = {
  id:"editor",displayName:"主编",role:"general",agentId:"a",sortOrder:0,
  createdAt:"",agentName:"本机",agentKind:"",agentModel:"",agentStatus:"available",agentDetail:"",
};
const members = [author,{...author,id:"lead",displayName:"协调员",role:"leader",sortOrder:1}];
const group = {id:"g",name:"协作",members,workspacePath:"",description:"",revision:1,createdAt:""};

it("offers a per-draft call cap only for delegated work and resets it after sending", () => {
  const draft = drafts.createDraft();
  const mock = vi.spyOn(drafts,"useDraft").mockImplementation(()=>({draft,snapshot:draft.read()}));
  const preview = () => renderToStaticMarkup(
    <GroupChat group={group} busy={false} onEdit={()=>undefined} onManageAgents={()=>undefined} onNotify={()=>undefined}/>,
  );
  try {
    expect(preview()).not.toContain("团队调用上限");
    draft.setter("mode")("team");
    draft.setter("input")("/讨论 @协调员 活动安排");
    expect(preview()).not.toContain("团队调用上限");
    draft.setter("input")("/分工 @协调员 活动安排");
    expect(preview()).toContain('value="48" selected=""');
    draft.setter("input")("/PPT @协调员 活动安排");
    draft.setter("teamCallLimit")(8);
    expect(preview()).toContain('value="8" selected=""');
    draft.sent(draft.read());
    expect(preview()).toContain('value="48" selected=""');
  } finally {mock.mockRestore();}
});
