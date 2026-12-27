import { expect, it } from "vitest";
import { groupCopyDraft } from "./groupCopy";
import type { Group } from "./model";

const source: Group = {
  id:"source", revision:4, pinned:true, createdAt:"", name:"周报", workspacePath:"project", description:"每周五",
  members:[{
    id:"existing", sessionId:"prior-session", agentId:"agent", displayName:"主编", role:"custom_editor",
    promptMode:"inherit_append", promptText:"核对来源", roleSource:"custom", agentKind:"antigravity_desktop",
    sortOrder:0, createdAt:"", agentName:"编辑", agentModel:"", agentStatus:"available", agentDetail:"",
  }],
};

it("copies only editable settings, keeping the role reference and no binding", () => {
  const draft = groupCopyDraft(source, ["周报", "周报 副本", "周报 副本 2"]);
  expect(draft).toEqual({
    name:"周报 副本 3", description:"每周五", workspacePath:"project",
    members:[{displayName:"主编", role:"custom_editor", agentId:"agent", promptMode:"inherit_append", promptText:"核对来源"}],
  });
  draft.members[0].displayName = "副主编";
  expect(source.members[0].displayName).toBe("主编");
});

it("reserves space for the suffix at the UTF-8 name limit, including on collisions", () => {
  expect(groupCopyDraft({...source, name:"群".repeat(40)}, []).name).toBe("群".repeat(37) + " 副本");
  const long = {...source, name:"🟢".repeat(30)};
  const first = groupCopyDraft(long, []).name;
  expect(first).toBe("🟢".repeat(28) + " 副本");
  const next = groupCopyDraft(long, [first]).name;
  expect(next).toBe("🟢".repeat(27) + " 副本 2");
  expect(new TextEncoder().encode(next).length).toBeLessThanOrEqual(120);
});
