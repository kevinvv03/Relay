import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { teamDelivery } from "../mentions.js";
import { buildLeaderPlanPrompt, IncompletePlan, leaderPlanSchema, parseLeaderPlan } from "./team.js";
import { beforeWriting, planFiles, writtenFiles, verifiedFiles } from "./teamFiles.js";
import { applyTurn, continueTeamRevision, nextTurn, startTeam, type TeamWork } from "./teamWork.js";

const lead = {id:"m_lead", displayName:"Alice", role:"architect"};
const dev = {id:"m_dev", displayName:"Jack", role:"developer", writable:true, tools:["read","shell","write"], description:"Builds and tests"};
const reviewer = {id:"m_rev", displayName:"Eric", role:"code_reviewer"};
const specialists = [dev, reviewer];
const members = [...specialists, lead];
const plan = {summary:"Plan", delegations:[
  {memberId:"m_dev", task:"Build"}, {memberId:"Eric", task:"Outline"},
]};
const checks = [{task:1,version:1,status:"pass",evidence:"Build verified"}, {task:2,version:1,status:"pass",evidence:"Outline verified"}];
const approval = {decision:"approve", checks, summary:"Verified", revisions:[]};
const claim = {claimed:true, reason:"Can do this"};
const decline = {claimed:false, reason:"Need specialist knowledge"};
const next = (s: TeamWork, index = 0) => nextTurn(s, "需求", lead, specialists, [], index);
const apply = (s: TeamWork, response: unknown, turn = next(s)) =>
  applyTurn(s, JSON.stringify(response), specialists, 3, turn);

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

  it("advertises the same task and summary limits in the prompt and native schema",()=>{
    const prompt=buildLeaderPlanPrompt("长需求",lead,specialists,false);
    expect(prompt).toContain("summary 不超过 400 字");
    expect(prompt).toContain("task 不超过 800 字");
    expect(prompt).toContain("原始需求");
    const schema=leaderPlanSchema(specialists).properties;
    expect(schema.summary).toMatchObject({minLength:1,maxLength:400});
    expect(schema.delegations.items.properties.task).toMatchObject({minLength:1,maxLength:800});
    const exact={summary:"摘".repeat(400),delegations:[{memberId:dev.id,task:"事".repeat(800)}]};
    expect(parseLeaderPlan(exact,specialists,false).delegations[0].task).toBe(exact.delegations[0].task);
    exact.delegations[0].task="文".repeat(799)+"\u{1F4C5}";
    expect(parseLeaderPlan(exact,specialists,false).delegations[0].task).toBe(exact.delegations[0].task);
  });

  it.each(["",null,23,"  ","bad\u0000text","文".repeat(801)])(
    "returns only the invalid assignment index and constraint for replanning (%#)",task=>{
      const bad={...plan,delegations:[plan.delegations[0],{...plan.delegations[1],task}]};
      expect(()=>parseLeaderPlan(bad,specialists,false)).toThrow(IncompletePlan);
      expect(()=>parseLeaderPlan(bad,specialists,false)).toThrow(/任务 2.*800/);
    });

  it("rejects invalid routing before considering text correction",()=>{
    const long={memberId:dev.id,task:"x".repeat(801)};
    for(const other of [
      {memberId:"unknown",task:"other"},
      {memberId:reviewer.id,task:"other",files:["draft.md"]},
      {memberId:dev.id,task:"other",tools:["unsupported"]},
      {memberId:dev.id,task:"other",dependsOn:[2]},
      {memberId:dev.id,task:"other",files:["draft.md"]},
    ]){
      const invalid={summary:"Plan",delegations:[{...long,files:["draft.md"]},other]};
      expect(()=>parseLeaderPlan(invalid,specialists,false)).toThrow();
      expect(()=>parseLeaderPlan(invalid,specialists,false)).not.toThrow(IncompletePlan);
    }
  });

  it("does not reuse a stale response after asking for a corrected plan",()=>{
    const s=startTeam(false);
    const first=next(s);
    s.planCorrection=true;
    expect(()=>apply(s,plan,first)).toThrow("无效");
    expect(s.plan).toBeUndefined();
    expect(apply(s,plan)).toContain("@Jack");
  });

  it("requires a complete claim and exhaustive numbered evidence on every review", () => {
    const s = startTeam(false);
    apply(s, plan);
    expect(() => apply(s, {claimed:true, result:"too early"})).toThrow();
    apply(s, claim);
    for (const draft of [{claimed:false, result:"done"}, {claimed:true, result:" "},
      {claimed:true, result:"x".repeat(12001)}, {result:"done", claimed:"true"}])
      expect(() => apply(s, draft)).toThrow();
    apply(s, {result:"first\n\n  text"});
    apply(s, claim);
    apply(s, {claimed:true, result:"second"});
    expect(nextTurn(s,"需求",lead,specialists).prompt).toContain("first\\n\\n  text");
    const [a,b] = checks;
    const original = next(s);
    expect(() => apply(s,{...approval,checks:[{...a,evidence:"缺少数据"}]})).toThrow("冲突");
    expect(() => apply(s,{...approval,checks:[{...a,status:undefined},{...b,status:"revise"}]})).toThrow("不一致");
    const partial = structuredClone(s);
    apply(partial,{...approval,decision:"revise",checks:[a],revisions:[{task:2,feedback:"Add examples"}]});
    expect(next(partial).prompt).toContain("上次要求返修的任务：2");
    expect(() => apply(partial,approval)).toThrow("保留原返修要求");
    expect(apply(s,{...approval,checks:[a]},original)).toContain("重新核对");
    expect(() => apply(s,approval,original)).toThrow("失效");
    expect(next(s).prompt).toContain("上次复核信息不完整");
    const changed = structuredClone(s);
    changed.drafts[1].result = "Changed during review";
    expect(() => next(changed)).toThrow("版本");
    for (const invalid of [undefined, [a], [a,a], [a,{...b,task:3}], [a,{...b,evidence:" "}]]) {
      expect(() => apply(s,{...approval, checks:invalid})).toThrow();
      expect(s.approved).toBeUndefined();
    }
    for (const invalid of [
      {...approval, blocking:["unresolved"]}, {...approval,summary:"未通过，仍需补充"},
      {...approval,checks:[{...a,decision:"reject"},b]},
      ...["无","OK.","...","同上"].map(evidence=>({...approval,checks:[{...a,evidence},b]})),
    ]) {
      expect(() => apply(s,invalid)).toThrow();
      expect(s.approved).toBeUndefined();
    }
    for (let i=1;i<=3;i++) {
      const revise = {...approval,decision:"revise",revisions:[{task:2,feedback:"Fix"}],
        checks:[a,{...b,version:i,status:"revise",evidence:"Outline incomplete"}]};
      const turn = next(s);
      apply(s,revise,turn);
      if (i === 3) {
        expect(s.reviewPause?.pending.map(item=>item.task)).toEqual([2]);
        expect(() => next(s)).toThrow("追加");
        expect(() => apply(s,approval,turn)).toThrow();
        const stale = structuredClone(s);
        stale.drafts[1].result = "Changed while paused";
        expect(() => continueTeamRevision(stale,"")).toThrow("版本");
        const restored = structuredClone(s);
        continueTeamRevision(restored,"新的截止日");
        expect(restored.round).toBe(4);
        expect(next(restored).prompt).toContain("新的截止日");
        expect(() => continueTeamRevision(restored,"")).toThrow();
      } else {
        expect(nextTurn(s,"需求",lead,specialists).memberId).toEqual(reviewer.id);
        apply(s, claim);
        apply(s, {claimed:true, result:"v" + (i + 1)});
      }
    }
    expect(s.approved).toBeUndefined();
  });

  function reviewFixture() {
    const s=startTeam(false);
    apply(s,{summary:"分工",delegations:[{memberId:dev.id,task:"核对归档"}]});
    apply(s,claim);
    apply(s,{result:"解析器在写入前校验结束标记，失败则保留原文件"});
    return s;
  }

  it.each([
    "校验器拒绝缺少结束块的归档，保留上一份快照。",
    "未提供必填字段时会拦截请求。",
    "The validator rejects archives with missing data.",
    "复算截断反例成立，数据为 1.5 KiB，只剩头和正文，缺少两个结束块。",
    "故障样本中，提交的表单缺少必填项。",
    "反例明确普通用户使用 GNU tar，目录及 a 可读。读取 b 的错误写入 stderr，stdout 为包含 ./ 和 ./a、缺少 ./b 的非空有效归档。",
    "复现样本包含两个条目。标准输出缺少第二条记录。",
    "故障样本采用旧格式。stderr 提示缺少请求字段。",
    "The counterexample uses two records. The original stdout is missing data.",
    "For the counterexample, the decoded input has missing data.",
    "The test fixture is missing required headers. The parser stops before writing.",
    "逐项检查后未发现需要返修的问题。",
    "Invalid test input was rejected by the parser.",
  ])("clarifies a possible description of rejected input on the same versions: %s",evidence=>{
    const s=reviewFixture();
    const review=next(s);
    const response={...approval,checks:[{...checks[0],evidence}]};
    expect(apply(s,response)).toContain("重新核对");
    expect(s.approved).toBeUndefined();
    const restored=JSON.parse(JSON.stringify(s)) as TeamWork;
    const retry=next(restored);
    expect(retry).toMatchObject({kind:"team_synthesize",memberId:lead.id,correcting:true,inputs:review.inputs});
    expect(retry.prompt).toContain(evidence);
    expect(retry.prompt).toContain("处理的异常");
    for (const prompt of [review.prompt,retry.prompt]) {
      expect(prompt).toContain("反例");
      expect(prompt).toContain("summary");
    }
    expect(()=>apply(s,response,review)).toThrow("失效");
    expect(()=>apply(s,response)).toThrow("冲突");
    const stale=JSON.parse(JSON.stringify(s)) as TeamWork;
    stale.drafts[1].result="新稿";
    expect(()=>next(stale)).toThrow("变化");
    const resolved={...approval,checks:[{...checks[0],evidence:"解析器在写入前检查两个结束块，异常时拒绝覆盖原文件"}]};
    expect(apply(restored,resolved,retry)).toContain("复核通过");
    expect(restored.reviewCorrection).toBeUndefined();
    expect(restored.drafts[1].version).toBe(1);
  });

  it.each([
    "缺少第三组数据",
    "复算反例成立，交付缺少第三组数据。",
    "核对了反例，缺少必要的测试与说明。",
    "分析反例后仍未覆盖真实输入。",
    "反例验证完毕。缺少对应数据。",
    "反例通过；缺少对应数据。",
    "反例通过\n缺少对应数据。",
    "反例使用两条记录。缺少第二条记录。",
    "反例使用两条记录；stdout 缺少第二条记录。",
    "反例使用两条记录。\nstdout 缺少第二条记录。",
    "反例使用两条记录。其余检查通过。stdout 缺少第二条记录。",
    "新的实现使用两条记录。stdout 缺少第二条记录。",
    "反例使用两条记录。修复后的 stdout 缺少第二条记录。",
    "反例使用两条记录。stdout 缺少必要的测试说明。",
    "反例使用两条记录。stdout 缺少第二条记录，报告未提供结论。",
    "反例使用两条记录。stdout 缺少第二条记录，仍存在阻塞。",
    "反例使用两条记录。stdout 正常，缺少第二条记录。",
    "反例使用两条记录。stdout 缺少一条记录，stderr 缺少错误码。",
    "反例使用两条记录。stdout 日志未提供。",
    "反例使用两条记录。stdout 缺少一条记录。缺少回归测试。",
    "The counterexample uses two records. The patched stdout is missing required headers.",
    "The test fixture uses two records. Stdout is missing data but so is the report.",
    "识别缺少字段的请求并且缺少必填项测试。",
    "反例成立，然而报告未提供结论。",
    "The test fixture passes. The submission is missing required data.",
    "A counterexample was checked, but the implementation is missing required headers.",
    "In a counterexample, the request has missing data, the report is missing evidence.",
    "校验器拒绝缺少结束块的归档，但未提供测试。",
    "拒绝缺少字段的输入，交付仍缺少必需的说明。",
    "校验器无法拒绝缺少结束块的归档。",
    "The code rejects missing data but is missing required tests.",
    "校验器拒绝缺少结束块的归档，仍存在阻塞。",
  ])("keeps outstanding requirements blocked: %s",evidence=>{
    const s=reviewFixture();
    expect(()=>apply(s,{...approval,checks:[{...checks[0],evidence}]})).toThrow("冲突");
    expect(s.approved).toBeUndefined();
    expect(s.reviewCorrection).toBeUndefined();
  });

  it.each([
    "未发现需要返修的问题。逐项核验了当前版本。",
    "未通过校验的请求会被拦截，有效请求正常保存。",
    "Invalid test input is rejected. Valid submissions are stored.",
  ])("requires a new review when only the narrative contradicts the checks: %s",summary=>{
    const s=reviewFixture(), initial=next(s);
    const answer={...approval,checks:[checks[0]],summary};
    expect(apply(s,answer)).toContain("重新核对");
    expect(s.approved).toBeUndefined();
    expect(s.reviewCorrection?.disputes).toEqual([{summary:true,evidence:summary}]);
    const resumed=structuredClone(s);
    const retry=next(resumed);
    expect(retry).toMatchObject({correcting:true,inputs:initial.inputs,memberId:lead.id});
    expect(retry.prompt).toContain(summary);
    expect(retry.prompt).toContain("交付摘要");
    expect(()=>apply(s,answer)).toThrow("交付摘要");
    expect(()=>apply(s,{...answer,checks:[]})).toThrow("交付摘要");
    expect(()=>apply(s,{...answer,summary:"完成",checks:[]})).toThrow("版本");
    expect(s.approved).toBeUndefined();
    expect(apply(resumed,{...answer,summary:"两项输入校验已核实"},retry)).toContain("复核通过");
    expect(resumed.drafts[1].version).toBe(1);
    expect(resumed.reviewCorrection).toBeUndefined();
  });

  it("checks the versions and evidence before retrying a summary and accepts a real return",()=>{
    const s=reviewFixture();
    const answer={...approval,checks:[checks[0]],summary:"未发现需返修的问题"};
    expect(()=>apply(s,{...answer,checks:[{...checks[0],version:2}]})).toThrow("版本");
    expect(()=>apply(s,{...answer,checks:[]})).toThrow("交付摘要");
    expect(()=>apply(s,{...answer,checks:[{...checks[0],evidence:"缺少第三份数据"}]})).toThrow("冲突");
    expect(s.reviewCorrection).toBeUndefined();
    const evidence="校验器拒绝缺少字段的输入";
    apply(s,{...answer,checks:[{...checks[0],evidence}]});
    const prompt=next(s).prompt;
    expect(prompt).toContain(evidence);
    expect(prompt).toContain(answer.summary);
    expect(()=>apply(s,answer)).toThrow("交付摘要");
    const revised={decision:"revise",summary:"复核发现实际遗漏",checks:[{...checks[0],status:"revise"}],
      revisions:[{task:1,feedback:"补齐字段"}]};
    expect(apply(s,revised)).toContain("补齐字段");
    expect(s.approved).toBeUndefined();
    expect(s.reviewCorrection).toBeUndefined();
    expect(next(s)).toMatchObject({kind:"team_claim",task:1,memberId:dev.id});
  });

  it.each(["验收未通过。","仍需返修。","存在阻塞，无法交付。","证据不足。","Cannot approve the submission.",
    "最终结论：未通过。","存在阻塞。","需要返修。","Rejected.","Data incomplete. Changes required.",
    "第二项需要返修后再核对。","本版存在阻塞，保持上次决定。","本次未通过。","Changes required for task 2."])(
    "does not retry a direct negative verdict in an approval summary: %s",summary=>{
      const s=reviewFixture();
      expect(()=>apply(s,{...approval,checks:[checks[0]],summary})).toThrow("交付摘要");
      expect(s.approved).toBeUndefined();
      expect(s.reviewCorrection).toBeUndefined();
      expect(()=>apply(s,{...approval,checks:[{...checks[0],evidence:summary}]})).toThrow();
      expect(s.reviewCorrection).toBeUndefined();
    });

  it("never lets ambiguous evidence hide a stale check, a return, or missing information",()=>{
    const s=startTeam(false);
    apply(s,plan);
    for(const result of ["one","two"]) { apply(s,claim); apply(s,{result}); }
    const pass={...checks[0],evidence:"校验器拒绝缺少结束块的归档"};
    expect(()=>apply(s,{...approval,checks:[pass]})).toThrow("冲突");
    expect(()=>apply(s,{...approval,checks:[pass,{...checks[1],version:2}]})).toThrow("版本");
    expect(()=>apply(s,{...approval,checks:[pass,{...checks[1],evidence:"缺少第三组数据"}]})).toThrow("冲突");
    expect(s.reviewCorrection).toBeUndefined();
    const revise={decision:"revise",summary:"补交内容",checks:[pass,{...checks[1],status:"revise"}],
      revisions:[{task:2,feedback:"补齐图片说明"}]};
    expect(apply(s,revise)).toContain("重新核对");
    expect(next(s).prompt).toContain("保留上次要求返修的任务：2");
    expect(()=>apply(s,approval)).toThrow("保留原返修");
    expect(s.approved).toBeUndefined();
  });

  it("binds each check to the submitted version and refuses approval over negative evidence", () => {
    const s = startTeam(false);
    apply(s, {summary:"分工", delegations:[{memberId:dev.id,task:"收集三组数据"}]});
    apply(s, claim);
    apply(s, {result:"仅查到两组数据：甲、乙"});
    const review = next(s);
    expect(review.prompt).toContain('"version":1,"status":"pass"');
    const check = {task:1,version:1,status:"pass",evidence:"数据包括甲和乙"};
    const feedback = {task:1,feedback:"补齐第三组数据"};
    const revise = {...approval,decision:"revise",revisions:[feedback]};
    const incomplete = {...approval,checks:[{task:1,evidence:"数据包括甲和乙"}]};
    expect(apply(s,incomplete)).toContain("重新核对");
    expect(() => apply(s,incomplete)).toThrow("版本");
    for (const invalid of [
      {...approval, checks:[{task:1,evidence:"缺少第三组数据，无法验收，必须补充。"}]},
      {...approval, checks:[{...check,version:2}]}, {...approval, checks:[{...check,version:undefined}]},
      {...approval, checks:[{...check,status:undefined}]}, {...approval, checks:[{...check,status:"revise"}]},
      {...approval, checks:[{...check,status:"approved"}]}, {...revise, checks:[check]},
      {...approval, checks:[check],summary:"两组可用，但验收未通过。"},
      ...["缺少第三组数据","此项无法验收，必须补充。","Data incomplete. Changes required."]
        .map(evidence=>({...approval,checks:[{...check,evidence}]})),
    ]) {
      expect(() => apply(s,invalid)).toThrow();
      expect(s.approved).toBeUndefined();
      expect(s.pending).toHaveLength(0);
    }
    apply(s,{...revise, checks:[{...check,status:"revise",evidence:"缺少第三组数据"}]});
    apply(s,claim);
    apply(s,{result:"甲、乙、丙"});
    const fixed = {...check,version:2,evidence:"三组数据甲、乙、丙已齐全，不存在阻塞，无需返修。No changes required."};
    expect(() => apply(s,{...approval,checks:[check]})).toThrow("版本");
    expect(apply(s,{...approval,checks:[fixed]})).toContain("v2 · 通过 三组数据");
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

describe("independent claims and bounded reassignment", () => {
  const replacement = {memberId:reviewer.id, reason:"Can draft"};
  const single = {summary:"Only one", delegations:[plan.delegations[0]]};

  it("routes using the approved description and exposed tools, keeping raw prompts private", () => {
    const bounded = {...dev, writable:false, tools:["read","write","undeclared"], effectivePrompt:"private instructions"};
    const prompt = buildLeaderPlanPrompt("Brief", lead, [bounded], false);
    expect(prompt).toContain("Builds and tests");
    expect(prompt).toContain('"tools":["read"],"writable":false');
    expect(prompt).not.toContain("private instructions");
    expect(prompt).not.toContain("undeclared");
    const parse = (tools: unknown, slides = false, files: string[] = []) =>
      parseLeaderPlan({summary:"Test",delegations:[{memberId:dev.id,task:"Test",tools,files}]}, [bounded], slides);
    expect(parse(["read"]).delegations[0].tools).toEqual(["read"]);
    for (const tools of ["read", ["shell"], ["read","read"], ["unknown"], [1], null, ["write"]])
      expect(() => parse(tools)).toThrow();
    expect(() => parse(["read"],true)).toThrow();
    expect(() => parse(["write"],false,["deck.md"])).toThrow();
    expect(() => parseLeaderPlan({summary:"Test",delegations:[{memberId:dev.id,task:"Test",files:["deck.md"]}]},
      [{...dev,tools:[]}],false)).toThrow("权限");
  });

  it("resumes each isolated step and never executes the original member after refusal", () => {
    let s = startTeam(false);
    expect(s.profiles).toEqual({});
    apply(s, single);
    const first = next(s);
    expect(first).toMatchObject({kind:"team_claim",memberId:dev.id,task:1});
    expect(first.prompt).toContain("禁止执行任务");
    for (const invalid of [{claimed:"yes",reason:"x"},{claimed:false},{claimed:true,reason:" "},
      {...decline, result:"pretend"},{...claim,pages:[]}]) {
      expect(() => apply(s, invalid)).toThrow();
      expect(next(s)).toEqual(first);
    }
    expect(apply(s, decline)).toContain("拒绝认领任务 1");
    s = JSON.parse(JSON.stringify(s));
    const change = next(s);
    expect(change).toMatchObject({kind:"team_reassign", memberId:lead.id, task:1, replaces:dev.id});
    expect(change.prompt).toContain(decline.reason);
    expect(change.prompt).toContain(reviewer.displayName);
    expect(() => apply(s, claim, first)).toThrow();
    for (const invalid of [{memberId:lead.id}, {memberId:dev.id}, {memberId:"alien"},
      {files:["other"]}, {tools:["shell"]}, {task:2}, {reason:""}]) {
      expect(() => apply(s,{...replacement,...invalid})).toThrow();
      expect(next(s)).toEqual(change);
    }
    expect(apply(s, replacement)).toContain("任务 1 改派给 @Eric");
    s = JSON.parse(JSON.stringify(s));
    expect(next(s)).toMatchObject({kind:"team_claim",memberId:reviewer.id});
    expect(() => apply(s, claim, first)).toThrow();
    expect(() => apply(s, {result:"no claim"})).toThrow();
    expect(apply(s, claim)).toContain("已认领任务 1");
    s = JSON.parse(JSON.stringify(s));
    expect(next(s)).toMatchObject({kind:"team_delegate", memberId:reviewer.id});
    expect(() => apply(s, {...decline, result:"partial"})).toThrow();
    expect(next(s).kind).toBe("team_delegate");
    expect(apply(s, {result:"new submission"})).toContain("已完成任务 1");
    expect(s.round).toBe(1);
    expect(next(s).prompt).toContain('"owner":"Eric"');
    expect(next(s).prompt).not.toContain(decline.reason);
    apply(s, {...approval, checks:[checks[0]]});
    expect(s.approved?.content).toContain("@Eric");
    expect(() => apply(s, claim, first)).toThrow();
  });

  it("binds parallel replies to the dispatched task, actor and phase regardless of arrival order", () => {
    const s = startTeam(false);
    apply(s, plan);
    const [first, second] = [next(s),next(s,1)];
    expect(() => apply(s,claim,{...second,memberId:first.memberId})).toThrow();
    apply(s,claim,second);
    expect(() => apply(s,claim,second)).toThrow();
    apply(s,claim,first);
    const [left,right] = [next(s),next(s,1)];
    apply(s,{result:"Second"},right);
    expect(() => apply(s,{result:"Duplicate"},right)).toThrow();
    apply(s,{result:"First"},left);
    expect(s.drafts[1].result).toBe("First");
    expect(s.drafts[2].result).toBe("Second");
    const review = next(s);
    apply(s,{...approval, decision:"revise", checks:[{...checks[0],status:"revise"},checks[1]],
      revisions:[{task:1,feedback:"Revise first"}]});
    expect(next(s)).toMatchObject({kind:"team_claim",task:1,memberId:dev.id,round:2});
    expect(() => apply(s,claim,first)).toThrow();
    apply(s,claim);
    expect(() => apply(s,{result:"Stale"},left)).toThrow();
    apply(s,{result:"Current"});
    expect(() => apply(s,approval,review)).toThrow();
    expect(s.approved).toBeUndefined();
    apply(s,{...approval,checks:[{...checks[0],version:2},checks[1]]});
    expect(s.approved?.content).toContain("Verified");
  });

  it("reassigns only explicit refusals on text-only work and preserves all exhausted candidates", () => {
    const s = startTeam(false);
    apply(s,single);
    apply(s,claim);
    const original = next(s);
    for (const invalid of [{claimed:false},{claimed:"false",reason:"no"},{...decline,result:"partial"}]) {
      expect(() => apply(s,invalid)).toThrow();
      expect(next(s)).toEqual(original);
    }
    expect(apply(s,decline)).toContain("认领后无法完成");
    expect(next(s).kind).toBe("team_reassign");
    expect(next(s).prompt).toContain(decline.reason);
    expect(() => apply(s,{...replacement,memberId:dev.id})).toThrow("候选成员");
    apply(s,replacement);
    apply(s,claim);
    expect(() => apply(s,{result:"late"},original)).toThrow();
    apply(s,decline);
    expect(() => next(s)).toThrow("无符合条件的替补");
    for (const job of [{tools:["read"]},{files:["draft.md"]}]) {
      const file = startTeam(false);
      apply(file,{...single,delegations:[{...single.delegations[0],...job}]});
      apply(file,claim);
      expect(() => apply(file,decline)).toThrow("未完成");
      expect(next(file).kind).toBe("team_delegate");
    }
  });

  it("renews the original owner's claim on revision and preserves all past refusals", () => {
    const s = startTeam(false);
    apply(s, plan);
    apply(s, claim);
    apply(s, {result:"Original"});
    apply(s, claim);
    apply(s, {result:"Unaffected"});
    const revision = {...approval, decision:"revise", checks:[{...checks[0],status:"revise"},checks[1]],
      revisions:[{task:1,feedback:"Add sources"}]};
    apply(s, revision);
    expect(next(s)).toMatchObject({kind:"team_claim",memberId:dev.id});
    apply(s, decline);
    apply(s, replacement);
    expect(s.round).toBe(2);
    expect(next(s).prompt).toContain("Add sources");
    expect(next(s).prompt).not.toContain("Unaffected");
    apply(s, claim);
    expect(next(s).prompt).toContain("Original");
    expect(apply(s,{result:"Replacement"})).toContain("已修改任务 1");
    expect(next(s).prompt).toContain("Replacement");
    expect(next(s).prompt).toContain('"transfers":[{"version":2,"from":"Jack","outcome":"拒绝认领","to":"Eric"}]');
    expect(next(s).prompt).toContain("Unaffected");
    apply(s, {...revision,checks:[{...revision.checks[0],version:2},checks[1]]});
    expect(next(s)).toMatchObject({kind:"team_claim",memberId:reviewer.id});
    apply(s, decline);
    expect(s.pending[0].declines.map(d=>d.memberId)).toEqual([dev.id,reviewer.id]);
    expect(() => next(s)).toThrow("无符合条件的替补");
    expect(s.approved).toBeUndefined();
  });

  it("rejects stale leader responses after a second refusal and matches exact names", () => {
    const spare = {...reviewer, id:"spare", displayName:"Editor  Two"};
    const third = {...reviewer, id:"third", displayName:"Editor Two"};
    const roster = [...specialists, spare, third];
    const s = startTeam(false);
    const nextHere = () => nextTurn(s,"News",lead,roster);
    const applyHere = (response: unknown, turn = nextHere()) =>
      applyTurn(s,JSON.stringify(response),roster,3,turn);
    applyHere(single);
    applyHere(decline);
    const old = nextHere();
    applyHere({...replacement,memberId:spare.displayName});
    expect(nextHere().memberId).toBe(spare.id);
    applyHere(decline);
    expect(() => applyHere(replacement,old)).toThrow("失效");
    expect(() => applyHere({...replacement,memberId:dev.id})).toThrow("未拒领");
    applyHere(replacement);
    expect(nextHere()).toMatchObject({kind:"team_claim",memberId:reviewer.id});
  });

  it("retains the file baseline and checks tool and write access again before reassigning", () => {
    const other = {...dev,id:"other",displayName:"Other",description:"Edits handbooks"};
    const wrongTools = {...dev,id:"insufficient",displayName:"Writer",tools:["write"]};
    const roster = [...specialists, other, wrongTools];
    const s = startTeam(false);
    const turn = () => nextTurn(s,"Report",lead,roster);
    const file = {path:"report.md",sizeBytes:3,digest:"new"};
    const filePlan = {summary:"Report",delegations:[{...single.delegations[0],tools:["shell"],files:[file.path]}]};
    applyTurn(s,JSON.stringify(filePlan),roster,3,turn());
    s.baseline = [{path:file.path, digest:"before"}];
    const applyHere = (response: unknown) => applyTurn(s,JSON.stringify(response),roster,3,turn());
    expect(() => applyTurn(s,JSON.stringify(claim),roster,3,turn(),[file])).toThrow();
    applyHere(decline);
    expect(turn().prompt).toContain(other.description);
    expect(turn().prompt).not.toContain(wrongTools.id);
    expect(() => applyHere(replacement)).toThrow();
    expect(() => applyHere({...replacement,memberId:wrongTools.id})).toThrow();
    applyHere({...replacement,memberId:other.displayName});
    expect(s.plan?.delegations[0]).toMatchObject({memberId:other.id,files:[file.path],tools:["shell","write"]});
    expect(s.baseline).toEqual([{path:file.path,digest:"before"}]);
    applyHere(claim);
    expect(() => applyHere({result:"no files"})).toThrow();
    expect(() => applyTurn(s,JSON.stringify({result:"Done"}),[...specialists,{...other,writable:false}],3,turn(),[file]))
      .toThrow("权限");
    applyTurn(s,JSON.stringify({result:"Done"}),roster,3,turn(),[file]);
    expect(s.drafts[1].files).toEqual([file]);
    expect(s.round).toBe(1);
  });
});
