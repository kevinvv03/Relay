import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { teamDelivery } from "../mentions.js";
import { buildLeaderPlanPrompt, parseLeaderPlan } from "./team.js";
import { beforeWriting, planFiles, writtenFiles, verifiedFiles } from "./teamFiles.js";
import { applyTurn, nextTurn, startTeam } from "./teamWork.js";

const lead = {id:"m_lead", displayName:"Alice", role:"architect"};
const dev = {id:"m_dev", displayName:"Jack", role:"developer", writable:true};
const reviewer = {id:"m_rev", displayName:"Eric", role:"code_reviewer"};
const specialists = [dev, reviewer];
const members = [...specialists, lead];
const plan = {summary:"Plan", delegations:[
  {memberId:"m_dev", task:"Build"}, {memberId:"Eric", task:"Outline"},
]};
const checks = [{task:1, evidence:"Build verified"}, {task:2, evidence:"Outline verified"}];
const approval = {decision:"approve", checks, summary:"Verified", revisions:[]};
const apply = (s: ReturnType<typeof startTeam>, response: unknown) =>
  applyTurn(s, JSON.stringify(response), specialists, 3);

describe("delegated team work", () => {
  it("selects the same named or default leader in the preview and dispatch", () => {
    for (const body of ["@Eric 直接分工", "/分工 @Eric 任务 @Jack", "> @Jack\n交给 @Eric 分工", "/分工 @Eric 大家有什么意见"])
      expect(teamDelivery(body, members).targets).toEqual([reviewer]);
    for (const body of ["请规划", "/分工 大家怎么看", "请说明 \x60@Jack\x60 的意思"])
      expect(teamDelivery(body, members).targets).toEqual([lead]);
    for (const body of ["/分工 @Missing @Jack task", "@Eric2 task @Eric", "/分工 @Eric"])
      expect(teamDelivery(body, members).error).toBeTruthy();
    expect(teamDelivery("task", [lead]).error).toBeTruthy();
  });

  it("resolves exact names or ids, excludes the leader and rejects invalid work before dispatch", () => {
    const prompt = buildLeaderPlanPrompt("需求", lead, specialists, false);
    expect(prompt).toContain("m_dev");
    expect(prompt).not.toContain("m_lead");
    const parsed = parseLeaderPlan(plan, specialists, false);
    expect(parsed.delegations.map(d => d.memberId)).toEqual(["m_dev","m_rev"]);
    const task = plan.delegations[0];
    for (const delegations of [[], Array(7).fill(task), [{...task, memberId:"missing"}],
      [{...task, memberId:lead.id}], [{...task, memberId:reviewer.id, files:["report.md"]}],
      [{...task, files:["x","x"]}], [{...task, files:["A.md","a.md"]}],
      [{...task, files:["Résumé.txt","résumé.txt".normalize("NFD")]}], [{...task, files:"foo"}]]) {
      expect(() => apply(startTeam(false), {...plan, delegations})).toThrow();
    }
  });

  it("requires a complete claim and exhaustive numbered evidence on every review", () => {
    const s = startTeam(false);
    apply(s, plan);
    for (const draft of [{claimed:false, result:"done"}, {claimed:true, result:" "},
      {claimed:true, result:"x".repeat(12001)}, {result:"done"}])
      expect(() => apply(s, draft)).toThrow();
    for (const result of ["first\n\n  text", "second"]) apply(s, {claimed:true, result});
    expect(nextTurn(s,"需求",lead,specialists).prompt).toContain("first\\n\\n  text");
    const [a,b] = checks;
    for (const invalid of [undefined, [a], [a,a], [a,{...b,task:3}], [a,{...b,evidence:" "}]]) {
      expect(() => apply(s,{...approval, checks:invalid})).toThrow();
      expect(s.approved).toBeUndefined();
    }
    const revise = {...approval,decision:"revise",revisions:[{task:2,feedback:"Fix"}]};
    for (let i=1;i<=3;i++) {
      if (i === 3) expect(() => apply(s, revise)).toThrow("上限");
      else {
        apply(s, revise);
        expect(nextTurn(s,"需求",lead,specialists).memberId).toEqual(reviewer.id);
        apply(s, {claimed:true, result:"v" + (i + 1)});
      }
    }
    expect(s.approved).toBeUndefined();
  });

  it("verifies only assigned, changed regular text files beneath the workspace", () => {
    const root = mkdtempSync(join(tmpdir(),"relay-team-files-"));
    try {
      const dir = join(root,"project");
      mkdirSync(dir);
      symlinkSync(root,join(dir,"escape"));
      for (const path of ["../x","/absolute.txt","./x","escape/x","foo/.env","foo/id_rsa","private.key"])
        expect(() => beforeWriting(dir,[path])).toThrow();
      const before = beforeWriting(dir,["报告.md"]);
      expect(() => writtenFiles(dir,before)).toThrow();
      const file = join(dir,"报告.md");
      writeFileSync(file,"结果\n");
      expect(() => planFiles(dir,["报告.md"],"修改其他稿件",null)).toThrow("明确写出");
      expect(planFiles(dir,["报告.md"],"请改 报告.md。",null)).toHaveLength(1);
      expect(() => planFiles(dir,["报告.md"],"改 报告.md",new Map([["报告.md","untracked"]]))).toThrow("未跟踪");
      const output = writtenFiles(dir,before);
      expect(verifiedFiles(dir,output)).toEqual([{path:"报告.md",content:"结果\n"}]);
      expect(() => writtenFiles(dir,beforeWriting(dir,["报告.md"]))).toThrow();
      writeFileSync(file,"变化\n");
      expect(() => verifiedFiles(dir,output)).toThrow("变化");
      writeFileSync(file,"binary\0bytes");
      expect(() => writtenFiles(dir,before)).toThrow();
      writeFileSync(file,"x".repeat(64_001));
      expect(() => writtenFiles(dir,before)).toThrow();
    } finally {
      rmSync(root,{recursive:true,force:true});
    }
  });
});
