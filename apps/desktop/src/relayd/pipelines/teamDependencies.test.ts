import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { readyTeamTasks, type TeamContent } from "./teamDependencies.js";
import { applyTurn, continueTeamRevision, nextTurn, returnTeamTasks, startTeam, teamFiles, type TeamWork } from "./teamWork.js";

const lead = {id:"lead", displayName:"Lead", role:"leader"};
const writer = {id:"writer", displayName:"Writer", role:"developer", tools:["write"], writable:true};
const members = [writer, {...writer,id:"editor",displayName:"Editor"}];
const claim = {claimed:true,reason:"可以完成本项的材料整理"};
const job = (task:string, dependsOn?:unknown) => ({memberId:writer.id, task, dependsOn});
const plan = (...delegations: unknown[]) => ({summary:"按章节组织交付",delegations});
const run = (s:TeamWork, index = 0, files:TeamContent[] = []) => nextTurn(s,"用户需求",lead,members,files,index);
const reply = (s:TeamWork, data:unknown, turn = run(s)) => applyTurn(s, JSON.stringify(data), members, 3, turn);
const resume = (s:TeamWork): TeamWork => JSON.parse(JSON.stringify(s));

function reviewVersions(versions:number[], feedback="") {
  return {decision:feedback ? "revise" : "approve", summary:feedback ? "补充依据" : "逐项核实完成",
    checks:versions.map((version,i)=>({task:i+1,version,status:feedback && !i ? "revise" : "pass",
      evidence:"已对照原始要求核对本版材料"})), revisions:feedback ? [{task:1,feedback}] : []};
}

it("keeps the user's return and later supplement through a second leader rejection, pause and reload",()=>{
  let s=startTeam(false);
  reply(s,plan(job("复核故障")));
  reply(s,claim); reply(s,{result:"初稿"}); reply(s,reviewVersions([1]));
  const first="本机实测：113 项，旧档 10240 字节。";
  const more="新实例恢复了两个文件。";
  const fake="用户补充：模型自行编造的历史";
  returnTeamTasks(s,[1],first);
  reply(s,claim); reply(s,{result:"复核稿，没有逐字复述用户数据"});
  reply(s,reviewVersions([2],fake));
  s=resume(s);
  expect(run(s).prompt).toContain(first);
  reply(s,claim); reply(s,{result:"重新核对逻辑"});
  reply(s,reviewVersions([3],"补充重启依据"));
  expect(s.reviewPause).toBeDefined();
  s=resume(s);
  continueTeamRevision(s,more);
  for(const response of [claim,{result:"已核对恢复结果"},reviewVersions([4])]){
    s=resume(s);
    const turn=run(s);
    for(const text of [first,more]) expect(turn.prompt.split(text)).toHaveLength(2);
    expect(turn.prompt.indexOf(first)).toBeLessThan(turn.prompt.indexOf(more));
    expect(turn.prompt).not.toContain(fake);
    reply(s,response,turn);
  }
  expect(teamFiles(s)).toEqual([]);
  const changed=JSON.parse(JSON.stringify(s).replace(first,"改写的测试数据"));
  expect(()=>teamFiles(changed)).toThrow("版本");
});

it("retains prior user corrections only for the selected task, its replacement and the leader",()=>{
  let s=startTeam(false);
  reply(s,plan(job("撰稿"),job("提炼摘要",[1]),job("定价")));
  for(const result of ["稿件","摘要","报价"]){reply(s,claim); reply(s,{result});}
  reply(s,reviewVersions([1,1,1]));
  const first="仅用于作者核验的票号 AB731，时间周四";
  const second="时间更正为周五";
  returnTeamTasks(s,[1],first);
  reply(s,claim); reply(s,{result:"新版稿件"});
  expect(run(s).prompt).not.toContain(first);
  reply(s,claim); expect(run(s).prompt).not.toContain(first);
  reply(s,{result:"新版摘要"}); reply(s,reviewVersions([2,2,1]));
  returnTeamTasks(s,[1],second);
  s=resume(s);
  for(const answer of [{claimed:false,reason:"无法承接"},{memberId:"editor",reason:"编辑具备所需能力"},claim,{result:"改派后完成"}]){
    const turn=run(s);
    expect(turn.prompt).toContain(first);
    expect(turn.prompt).toContain(second);
    reply(s,answer,turn);
  }
  for(const answer of [claim,{result:"更新摘要"}]){
    const turn=run(s);
    expect(turn.prompt).not.toContain(first);
    expect(turn.prompt).not.toContain(second);
    reply(s,answer,turn);
  }
  expect(run(s).prompt).toContain(first);
  expect(run(s).prompt).toContain(second);
  reply(s,reviewVersions([3,3,1]));
  expect(teamFiles(s)).toEqual([]);
});

it("keeps a shared note intact when shortening and records it once for the leader",()=>{
  const s=startTeam(false);
  const staff=[{...writer,resultMaxChars:4},members[1]];
  const next=()=>nextTurn(s,"整理资料",lead,staff);
  const submit=(data:unknown)=>applyTurn(s,JSON.stringify(data),staff,3,next());
  submit(plan(job("日期"),job("地点")));
  for(const result of ["周五","大厅"]){submit(claim); submit({result});}
  submit(reviewVersions([1,1]));
  const note='请核对 "12:00"。\n仍用原地。';
  const selected=[1,2];
  returnTeamTasks(s,selected,note);
  selected.pop();
  const readNotes=()=>JSON.parse(next().prompt.split("\n").find(line=>line.startsWith('[{"round"'))!);
  const entry={round:2,source:"退回",text:note};
  submit(claim); submit({result:"周五中午十二点"});
  expect(next().correcting).toBe(true);
  expect(readNotes()).toEqual([entry]);
  submit({result:"中午"});
  expect(readNotes()).toEqual([entry]);
  submit(claim); submit({result:"大厅"});
  expect(readNotes()).toEqual([{...entry,tasks:[1,2]}]);
  submit(reviewVersions([2,2],"补充具体日期"));
  submit(claim); submit({result:"周五午"});
  submit(reviewVersions([3,2],"请核对日期"));
  continueTeamRevision(s,"");
  expect(readNotes()).toEqual([entry]);
});

it("holds a long result until one verified rewrite, without forwarding or truncating it",()=>{
  const s=startTeam(false);
  const staff=[{...writer,resultMaxChars:4},members[1]];
  const next=()=>nextTurn(s,"写通知",lead,staff);
  const submit=(data:unknown,turn=next())=>applyTurn(s,JSON.stringify(data),staff,3,turn);
  expect(next().prompt).toContain('"resultMaxChars":4');
  submit(plan(job("日期"),{...job("通知",[1]),memberId:"editor"}));
  expect(next().prompt).toContain('"resultMaxChars":4');
  submit(claim);
  const work=next();
  expect(work.prompt).toContain("不超过 4 字");
  expect(work.prompt).not.toContain("12000");
  const long="周五截止，内容不应直接传递";
  expect(submit({result:long})).toContain("超出");
  expect(readyTeamTasks(s).map(item=>item.task)).toEqual([1]);
  const fix=nextTurn(resume(s),"写通知",lead,staff);
  expect(fix).toMatchObject({task:1,memberId:"writer",correcting:true});
  expect(fix.prompt).toContain(long);
  expect(fix.prompt).toContain("超出 " + (Array.from(long).length-4) + " 字");
  expect(fix.prompt).not.toContain("建议写到");
  expect(()=>submit({result:"旧回复"},work)).toThrow();
  expect(()=>submit({claimed:false,reason:"改派"})).toThrow();
  expect(()=>submit({result:long})).toThrow("4 字");
  const stale=resume(s);
  stale.drafts[1].result="外部更改";
  expect(()=>nextTurn(stale,"写通知",lead,staff)).toThrow("变化");
  expect(()=>nextTurn(s,"写通知",lead,members)).toThrow("变化");
  const short="周五止\u{1F4C5}";
  expect(submit({result:short},fix)).toContain("任务 1 · v1");
  expect(next().prompt).not.toContain(short);
  submit(claim);
  expect(next().prompt).toContain(short);
  expect(next().prompt).not.toContain("按 Unicode 码点");
  expect(next().prompt).not.toContain(long);
  submit({result:"周五截止，已写入通知"});
  expect(next().prompt).toContain(short);
  expect(next().prompt).not.toContain(long);
});

it("reports the actual mixed-script overrun but still accepts the full authorized length",()=>{
  const s=startTeam(false);
  const staff=[{...writer,resultMaxChars:350}];
  const next=()=>nextTurn(s,"分析原因",lead,staff);
  const submit=(data:unknown)=>applyTurn(s,JSON.stringify(data),staff,3,next());
  submit(plan(job("分析原因")));
  submit(claim);
  expect(next().prompt).toContain("按 Unicode 码点");
  const body="文".repeat(373)+"API \n\u{1f4c5}";
  submit({result:body});
  const correction=nextTurn(resume(s),"分析原因",lead,staff);
  expect(correction.prompt).toContain("原稿 379 字，超出 29 字");
  expect(correction.prompt).toContain("建议写到 245 字左右");
  expect(correction.prompt).toContain("不超过 350 字");
  expect(correction.prompt).toContain(JSON.stringify(body));
  const exact="文".repeat(349)+"\u{1f4c5}";
  expect(()=>submit({result:exact+"!"})).toThrow("350 字");
  submit({result:exact});
  expect(next().kind).toBe("team_synthesize");
  expect(s.drafts[1].result).toBe(exact);
});

it("rejects malformed dependency graphs before claiming any work", () => {
  const s = startTeam(false);
  expect(run(s).prompt).toContain("dependsOn");
  for (const bad of [null, "2", {}, ["2"], [0], [-1], [1], [2,2], [2.1], [4]]) {
    expect(() => reply(s,plan(job("A",bad), job("B"), job("C")))).toThrow("依赖");
  }
  expect(() => reply(s,plan(job("A",[2]),job("B",[3]),job("C",[1])))).toThrow("循环依赖");
  expect(s.plan).toBeUndefined();
  expect(s.pending).toHaveLength(0);
});

it("resumes independent old checkpoints without dependency or revision metadata", () => {
  const s = startTeam(false);
  reply(s,plan(job("通知"),job("指引")));
  reply(s,claim);
  reply(s,{result:"预告日期"});
  delete s.plan!.delegations[0].dependsOn;
  delete s.drafts[1].inputs;
  delete s.drafts[1].version;
  const restored = resume(s);
  reply(restored,claim);
  reply(restored,{result:"指引内容"});
  expect(run(restored).inputs?.map(v => v.version)).toEqual([1,1]);
});

it("allows approved independent checkpoints predating version tracking", () => {
  const s = startTeam(false);
  reply(s,plan(job("通知")));
  reply(s,claim);
  reply(s,{result:"预告日期"});
  const checks = [{task:1,version:1,status:"pass",evidence:"日期与活动安排一致"}];
  reply(s,{decision:"approve",checks,summary:"日期正确",revisions:[]});
  delete s.plan!.delegations[0].dependsOn;
  delete s.drafts[1].inputs;
  delete s.drafts[1].version;
  delete s.approved!.inputs;
  expect(teamFiles(resume(s))).toEqual([]);
});

it("joins forward references in plan order, rejects stale replies and invalidates the downstream closure once", () => {
  let s = startTeam(false);
  const message = reply(s,plan(job("合并",[2,3]), job("核算",[4]), job("解读",[4]), job("统计"), job("地址")));
  expect(message).toContain("等待任务 2、3");
  expect(readyTeamTasks(s).map(i=>i.task)).toEqual([4,5]);
  const [count, location] = [run(s),run(s,1)];
  expect(() => run(s,2)).toThrow("就绪");
  reply(s,claim,location);
  reply(s,claim,count);
  const [raw, address] = [run(s),run(s,1)];
  reply(s,{result:"地址为北校区"},address);
  reply(s,{result:"总计34人"},raw);
  s = resume(s);
  const [calc, note] = [run(s), run(s,1)];
  expect(calc.prompt).toContain("已交付并由系统核对");
  expect(calc.prompt).toContain("认领后执行时系统会自动附上");
  expect(calc.prompt).not.toContain("总计34人");
  reply(s,claim,calc);
  reply(s,claim,note);
  const [first, second] = [run(s),run(s,1)];
  expect(first.prompt).toContain("总计34人");
  expect(first.prompt).not.toContain("北校区");
  expect(first.inputs).toMatchObject([{task:4,version:1}]);
  const stale = resume(s);
  stale.drafts[4].result = "更正数据";
  expect(() => reply(stale,{result:"旧数据"},first)).toThrow("版本");
  reply(s,{result:"解读34人"},second);
  expect(readyTeamTasks(s).map(i=>i.task)).toEqual([2]);
  reply(s,{result:"核算34人"},first);
  reply(s,claim);
  expect(run(s).prompt).toContain("解读34人");
  expect(run(s).prompt).not.toContain("总计34人");
  reply(s,{result:"汇总34人"});
  const review = run(s);
  expect(review.inputs?.map(v=>v.task)).toEqual([1,2,3,4,5]);
  const checks = ["合并包含两项数字","核算与前置数据一致","按人数分组说明","统计引用了旧版人数","地址与原表一致"]
    .map((evidence,i)=>({task:i+1,version:1,status:i === 2 || i === 3 ? "revise" : "pass",evidence}));
  const revise = {decision:"revise",checks,summary:"人数和说明有误",revisions:[
    {task:4,feedback:"按末次报名人数修订"}, {task:3,feedback:"补充统计范围"},
  ]};
  const modified = resume(s);
  modified.drafts[1].result = "未经核验的新版";
  expect(() => reply(modified,revise,review)).toThrow("版本");
  const broken = resume(s);
  broken.drafts[4].version = 2;
  expect(() => run(broken)).toThrow("版本");
  expect(reply(s,revise,review)).toContain("任务 2 · @Writer 任务 4 返修");
  s = resume(s);
  expect(s.pending.map(i=>i.task)).toEqual([1,2,3,4]);
  expect(readyTeamTasks(s).map(i=>i.task)).toEqual([4]);
  expect(() => reply(s,claim,{...calc,round:2})).toThrow("尚未完成");
  reply(s,claim);
  reply(s,{result:"总计43人"});
  expect(() => reply(s,claim,{...calc,round:2})).toThrow("版本");
  expect(run(s,1).prompt).toContain("补充统计范围");
  reply(s,claim);
  expect(run(s).prompt).toContain("总计43人");
  expect(run(s).prompt).not.toContain("核算34人");
  expect(reply(s,{result:"核算43人"})).toContain("v2 · 依据任务 4 v2");
  reply(s,claim);
  reply(s,{result:"解读43人"});
  reply(s,claim);
  expect(run(s).prompt).toContain("核算43人");
  expect(run(s).prompt).toContain("解读43人");
  reply(s,{result:"汇总43人"});
  const final = run(s);
  expect(final.inputs?.map(v=>v.version)).toEqual([2,2,2,2,1]);
  expect(final.prompt).not.toContain("34人");
  expect(final.prompt).toContain("地址为北校区");
  expect(() => reply(s,revise,review)).toThrow("本轮");
  const fixed = checks.map(c=>({...c,version:c.task === 5 ? 1 : 2,status:"pass",
    evidence:c.task === 4 ? "名单已核对共43人" : c.evidence}));
  reply(s,{decision:"approve",checks:fixed,summary:"北校区出席43人",revisions:[]},final);
  expect(s.approved?.content).toContain("北校区出席43人");
  expect(teamFiles(resume(s))).toEqual([]);
  for (const task of [4, 1, 5]) {
    const changed = resume(s);
    changed.drafts[task].result = "旧数据";
    expect(()=>teamFiles(changed)).toThrow("版本");
  }
  const incomplete = resume(s);
  delete incomplete.approved!.inputs;
  expect(()=>teamFiles(incomplete)).toThrow("版本");
});

it("preserves dependencies, prior refusals and slide order when reassigning a downstream task", () => {
  const s = startTeam(true);
  const pages = (title:string) => ({pages:[{title,points:["活动日程"]}]});
  reply(s,plan(job("概述",[2]),job("日程")));
  reply(s,claim);
  reply(s,pages("研讨会时间表"));
  const refused = run(s);
  reply(s,{claimed:false,reason:"缺少材料编辑经验"});
  expect(run(s).inputs).toEqual(refused.inputs);
  reply(s,{memberId:"editor",reason:"负责编辑内容"});
  expect(() => reply(s,claim,refused)).toThrow("已变更");
  expect(run(s)).toMatchObject({memberId:"editor",task:1,inputs:refused.inputs});
  reply(s,claim);
  expect(run(s).prompt).toContain("研讨会时间表");
  reply(s,pages("讨论会概览"));
  expect(s.drafts[1].declines[0].memberId).toBe(writer.id);
  const checks = [{task:1,version:1,status:"pass",evidence:"概述覆盖全部议程"},{task:2,version:1,status:"pass",evidence:"日程与活动日期一致"}];
  reply(s,{decision:"approve",checks,summary:"两页内容一致",title:"研讨会介绍",revisions:[]});
  expect(s.approved?.presentation?.pages.map(p=>p.title)).toEqual(["讨论会概览","研讨会时间表"]);
});

it("allows unchanged outputs only with fresh inputs and a reason bound into the next leader review", () => {
  const s = startTeam(false);
  const doc = {path:"guide.md",content:"活动地址为北区"};
  const file = {path:doc.path,digest:createHash("sha256").update(doc.content).digest("hex"),sizeBytes:Buffer.byteLength(doc.content)};
  const submit = (s:TeamWork, reason?:string, output = file) =>
    applyTurn(s,JSON.stringify({result:"指南已核实",unchangedReason:reason}),members,3,run(s),[output]);
  reply(s,plan(job("核对场次"),{...job("写地点指南",[1]),files:[file.path]}));
  reply(s,claim);
  reply(s,{result:"周一在北区"});
  reply(s,claim);
  submit(s);
  const checks = ["周一在北区","地址为北区"].map((evidence,i)=>({task:i+1,version:1,status:"pass",evidence}));
  const approval = {decision:"approve",checks,summary:"北区活动",revisions:[]};
  reply(s,approval,run(s,0,[doc]));
  const reason = "新版只改为周二，地点仍为北区，指南只记录地点";
  for (const direct of [false,true]) {
    const work = resume(s);
    returnTeamTasks(work,direct ? [1,2] : [1],"活动改周二");
    reply(work,claim);
    reply(work,{result:"周二在北区"});
    reply(work,claim);
    expect(run(work).prompt).toContain("周二在北区");
    if (direct) {
      expect(run(work).prompt).not.toContain("unchangedReason");
      expect(() => submit(work)).toThrow("未更新");
      expect(() => submit(work,reason)).toThrow();
      continue;
    }
    expect(run(work).prompt).toContain(file.digest);
    for (const invalid of [undefined,"","无变化","ok"]) expect(() => submit(work,invalid)).toThrow();
    expect(() => submit(work,reason,{...file,digest:"changed"})).toThrow("文件已变化");
    expect(submit(work,reason)).toContain("沿用原文件");
    const review = run(work,0,[doc]);
    expect(review.prompt).toContain(file.digest);
    expect(review.prompt).toContain(reason);
    expect(review.inputs?.map(input=>input.version)).toEqual([2,2]);
    expect(() => reply(work,approval,review)).toThrow("版本");
    reply(work,{...approval,checks:checks.map(c=>({...c,version:2,evidence:"核验新版北区地点"}))},review);
    expect(teamFiles(work)).toEqual([file]);
    work.drafts[2].unchangedReason = "篡改理由";
    expect(() => teamFiles(work)).toThrow("版本");
  }
});

it("requires an explicit file recheck, fresh evidence and a concrete explanation",()=>{
  const s=startTeam(false);
  const doc={path:"note.md",content:"周五截止"};
  const file={path:doc.path,digest:createHash("sha256").update(doc.content).digest("hex"),sizeBytes:Buffer.byteLength(doc.content)};
  reply(s,plan({...job("日期"),files:[doc.path]},job("检查日期",[1])));
  reply(s,claim);
  applyTurn(s,JSON.stringify({result:"已填写日期"}),members,3,run(s),[file]);
  reply(s,claim);
  reply(s,{result:"日期无误"},run(s,0,[doc]));
  const review=run(s,0,[doc]);
  const revise={decision:"revise",summary:"请补证",
    checks:[{task:1,version:1,status:"revise",evidence:"请补充引文"},
      {task:2,version:1,status:"pass",evidence:"检查了周五的日期"}]};
  const ask=(task:number,evidenceOnly:unknown)=>reply(s,{...revise,revisions:[{task,feedback:"补充引文",evidenceOnly}]},review);
  expect(()=>ask(2,true)).toThrow("文件任务");
  expect(()=>ask(1,"yes")).toThrow("标记");
  ask(1,true);
  reply(s,claim);
  const turn=run(s);
  expect(turn.prompt).toContain("补交新的可核实依据");
  const submit=(result:string,unchangedReason?:string)=>applyTurn(s,JSON.stringify({result,unchangedReason}),members,3,turn,[file]);
  const updated="首行原文为周五截止";
  const reason="首行已有截止日期，无需重写";
  expect(()=>submit("已填写日期",reason)).toThrow("新的验证依据");
  expect(()=>submit(updated)).toThrow();
  expect(()=>submit(updated,"无变化")).toThrow("为何");
  expect(submit(updated,reason)).toContain("沿用原文件");
  reply(s,claim);
  expect(run(s,0,[doc]).prompt).toContain(updated);
  expect(run(s,0,[doc]).prompt).toContain("任务 1 v2");
  expect(s.approved).toBeUndefined();
});

it("hands off a large verified file separately from the author's response", () => {
  const s = startTeam(false);
  const file = {path:"notes.md", content:"part-".repeat(3600) + "final line"};
  const digest = createHash("sha256").update(file.content).digest("hex");
  expect(run(s).prompt).toContain("自动附上");
  reply(s,plan({...job("修改文件"),files:[file.path]},job("核对说明",[1])));
  reply(s,claim);
  const edit = run(s);
  expect(edit.prompt).toContain("无需抄写文件全文");
  expect(edit.prompt).toContain("未验证项");
  expect(edit.prompt).toContain("用户明确要求在答复中附原文");
  expect(edit.prompt).not.toContain("完整交付正文");
  applyTurn(s,JSON.stringify({result:"修改最后一行，待独立核对"}),members,3,edit,[
    {path:file.path,digest,sizeBytes:Buffer.byteLength(file.content)},
  ]);
  expect(run(s,0,[file]).prompt).not.toContain(file.content);
  reply(s,claim);
  const read = run(s,0,[file]);
  expect(read.prompt).toContain("以 files 中的 content 为准");
  expect(read.prompt.split(file.content)).toHaveLength(2);
  expect(read.prompt).toContain("完整交付正文");
  expect(read.prompt).not.toContain("无需抄写文件全文");
  reply(s,{result:"核实最后一行"},read);
  const review = run(s,0,[file]);
  expect(review.prompt).toContain("以 files 中的 content 为准");
  expect(review.prompt.split(file.content)).toHaveLength(2);
  expect(review.prompt).toContain("无需抄写文件全文");
  expect(review.prompt).toContain("用户要求的文字成果");
  reply(s,{decision:"revise",checks:[
    {task:1,version:1,status:"revise",evidence:"末行缺少日期"},
    {task:2,version:1,status:"pass",evidence:"已核实末行文字"},
  ],summary:"缺少日期",revisions:[{task:1,feedback:"补上日期"}]},review);
  reply(s,claim);
  expect(run(s).prompt).toContain("无需抄写文件全文");
  expect(run(s).prompt).toContain("补上日期");
});

it("hands off only declared, hash-verified text files and keeps write guards during revision", () => {
  const s = startTeam(false);
  const source = {path:"report.md",content:"最新原始数据"};
  const other = {path:"other.md",content:"独立工作成果"};
  const files = [source,other];
  const write = (f:TeamContent) => {
    const digest = createHash("sha256").update(f.content).digest("hex");
    applyTurn(s,JSON.stringify({result:"完成写入"}),members,3,run(s),[
      {path:f.path,digest,sizeBytes:Buffer.byteLength(f.content)},
    ]);
  };
  reply(s,plan({...job("统计"),files:[source.path]}, {...job("附注"),files:[other.path]}, job("分析",[1])));
  reply(s,claim);
  write(source);
  reply(s,claim);
  write(other);
  reply(s,claim);
  expect(() => run(s)).toThrow("文件缺失");
  expect(() => run(s,0,[{...source,content:"改过的文件"}])).toThrow("版本");
  expect(run(s,0,files).prompt).toContain(source.content);
  expect(run(s,0,files).prompt).not.toContain(other.content);
  reply(s,{result:"据统计分析"},run(s,0,files));
  const checks = ["统计少了末日数据","附注包含活动说明","分析引用了原始数据"]
    .map((evidence,i)=>({task:i+1,version:1,status:i === 0 ? "revise" : "pass",evidence}));
  reply(s,{decision:"revise",checks,summary:"统计需修订",revisions:[{task:1,feedback:"补全最后一日"}]},run(s,0,files));
  expect(teamFiles(s).map(f=>f.path)).toEqual(files.map(f=>f.path));
  expect(readyTeamTasks(s).map(i=>i.task)).toEqual([1]);
  reply(s,claim);
  write({...source,content:"更新统计"});
  reply(s,claim);
  expect(() => run(s,0,files)).toThrow("版本");
  expect(run(s,0,[{...source,content:"更新统计"}]).prompt).toContain("更新统计");
});

it("keeps versioned assignment evidence in lead review only, even after restoring a checkpoint", () => {
  let s=startTeam(false);
  reply(s,plan(job("Draft"),job("Proof",[1])));
  reply(s,claim);
  const reason="Unavailable today - internal";
  reply(s,{claimed:false,reason});
  expect(run(s).prompt).toContain(reason);
  reply(s,{memberId:"editor",reason:"Private dispatch rationale"});
  expect(run(s).prompt).not.toContain(reason);
  reply(s,claim);
  reply(s,{result:"Notice"});
  reply(s,claim);
  const execution=run(s).prompt;
  expect(execution).toContain("Notice");
  expect(execution).not.toContain("transfers");
  expect(execution).not.toContain(reason);
  reply(s,{result:"Reviewed"});
  s=resume(s);
  const audit=run(s);
  expect(audit.prompt).toContain('"transfers":[{"version":1,"from":"Writer","outcome":"认领后退出","to":"Editor"}]');
  expect(audit.prompt).not.toContain(reason);
  expect(audit.prompt).not.toContain("Private dispatch rationale");
  const approved={decision:"approve",summary:"Draft checked",revisions:[],checks:[1,2].map(task=>({
    task,version:1,status:"pass",evidence:"Notice and proof checked",
  }))};
  reply(s,approved,audit);
  const legacy=resume(s);
  delete legacy.drafts[1].declines[0].transfer;
  expect(()=>teamFiles(legacy)).toThrow("版本已变化");
  returnTeamTasks(s,[1],"Add date");
  reply(s,claim);
  reply(s,{result:"Notice with date"});
  reply(s,claim);
  reply(s,{result:"Date checked"});
  expect(run(s).prompt).toContain('"transfers":[{"version":1,"from":"Writer","outcome":"认领后退出","to":"Editor"}]');
  expect(run(s).prompt).not.toContain(reason);
});

it("preserves the ordered transfer chain and does not invent old checkpoint evidence", () => {
  const s=startTeam(false);
  const pool=[...members,{...writer,id:"backup",displayName:"Backup"}];
  const turn=()=>nextTurn(s,"task",lead,pool);
  const submit=(data:unknown)=>applyTurn(s,JSON.stringify(data),pool,3,turn());
  submit(plan(job("Notice")));
  submit({claimed:false,reason:"Cannot claim"});
  submit({memberId:"editor",reason:"Can help"});
  submit(claim);
  submit({claimed:false,reason:"Unable to execute"});
  submit({memberId:"backup",reason:"Available"});
  submit(claim);
  submit({result:"Done"});
  const review=turn();
  expect(review.prompt).toContain('"transfers":[{"version":1,"from":"Writer","outcome":"拒绝认领","to":"Editor"},' +
    '{"version":1,"from":"Editor","outcome":"认领后退出","to":"Backup"}]');
  expect(review.prompt).not.toContain("Cannot claim");
  expect(review.prompt).not.toContain("Unable to execute");
  for (const record of s.drafts[1].declines) delete record.transfer;
  expect(turn().prompt).not.toContain('"transfers"');
  expect(turn().inputs).not.toEqual(review.inputs);
});
