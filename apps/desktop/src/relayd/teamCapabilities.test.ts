import { it, expect } from "vitest";
import { describeMember } from "./teamRoster.js";
import { BUILTIN_ROLE_MAP } from "./roles.js";
import { capability, parseLeaderPlan } from "./pipelines/team.js";

const context = {project:false, slides:false, remoteReadOnly:false, images:false};
const role = {...BUILTIN_ROLE_MAP.get("developer")!, source:"builtin" as const,
  promptMode:"default" as const, promptText:"", effectivePrompt:"writer"};
const member = (agentKind: string) => ({
  id:"1", displayName:"editor", agentKind, agentStatus:"available",
});

it("takes explicit deliverable limits only from active, unquoted member rules",()=>{
  const info=(effectivePrompt:string,slides=false)=>capability(describeMember(member("codex_cli"),
    {...role,promptText:"交付限 1 字。",effectivePrompt},{...context,slides})!,slides);
  const sample="交付限 350 字。\nDeliverable limit: 290 characters.\n仅本人可见的背景。";
  const summary=info(sample);
  expect(summary).toMatchObject({resultMaxChars:290});
  expect(JSON.stringify(summary)).not.toContain("仅本人");
  expect(info("正文不超过 12 字。")).toMatchObject({resultMaxChars:12});
  expect(info(sample,true)).not.toHaveProperty("resultMaxChars");
  for(const rule of ["上次交付限 9 字。","建议每项 10 字","> 交付限 90 字。","\x60交付限 2 字。\x60",
    "交付限 0 字。","交付限 12001 字。","\x60\x60\x60\n交付限 1 字。\n\x60\x60\x60"]) {
    expect(info(rule)).not.toHaveProperty("resultMaxChars");
  }
});

it("uses an empty-workspace grant for Antigravity, never a project or an old chat", () => {
  const m = {...member("antigravity_desktop"), sessionId:"bound"};
  expect(describeMember(m,role,context)).toBeUndefined();
  const granted = {...context, antigravityPrivate:true};
  expect(describeMember(m,role,granted)).toMatchObject({tools:[],writable:false});
  expect(describeMember(m,role,{...granted,project:true})).toMatchObject({tools:[],writable:false});
  for (const key of ["images","remoteReadOnly"])
    expect(describeMember(m,role,{...granted,[key]:true})).toBeUndefined();
  expect(describeMember({...m,agentStatus:"unavailable"},role,granted)).toBeUndefined();
  expect(describeMember(member("antigravity_cli"),role,granted)).toBeUndefined();
});

it("keeps a mixed team inside the capabilities of each host", () => {
  for (const kind of ["deepseek_desktop","zcode_desktop"]) {
    expect(describeMember(member(kind),role,context)).toMatchObject({tools:[],writable:false});
    expect(describeMember(member(kind),role,{...context,project:true})).toMatchObject({tools:[],writable:false});
  }
  for (const kind of ["codex_desktop","codex_cli"]) {
    const m = member(kind);
    expect(describeMember(m,role,context)).toMatchObject({tools:[],writable:false});
    expect(describeMember(m,role,{...context,project:true})).toMatchObject({tools:["read","shell","write"]});
  }
});

it("allows Claude Read only within a scoped write delegation", () => {
  for (const kind of ["claude_cli","claude_desktop"]) {
    const m = member(kind);
    const writer = describeMember(m,role,{...context,project:true})!;
    expect(capability(writer,false)).toMatchObject({readRequiresWrite:true,tools:["read","write"]});
    const plan = (tools:string[], files:string[]) => parseLeaderPlan({
      summary:"Edit",delegations:[{memberId:"1",task:"Edit",tools,files}],
    }, [writer],false);
    expect(plan(["read"],["notes.md"]).delegations[0].tools).toEqual(["read","write"]);
    expect(() => plan(["read"],[])).toThrow("工具");
    expect(() => plan(["shell"],["notes.md"])).toThrow("工具");
    expect(capability(writer,true).tools).toEqual([]);
    expect(describeMember(m,role,{...context,project:true,remoteReadOnly:true})?.tools).toEqual([]);
  }
});
