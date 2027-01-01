import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { consultationTurn } from "./consultation.js";

function summaryTurn(first = "先验票。", firstName="A") {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE group_messages(group_id,run_id,mode,sender_kind,member_id,member_name,status,content)");
    const members = [{id:"a",displayName:"A"}, {id:"b",displayName:"B"}];
    const insert = db.prepare("INSERT INTO group_messages VALUES ('g','r','team','agent',?,?,'succeeded',?)");
    for (const [i, message] of [first, "先贴海报。", "入口需要值守。", "先发布指引。"].entries()) {
      const member = members[i % members.length];
      insert.run(member.id,i===0?firstName:member.displayName,"会商\n"+message);
    }
    return consultationTurn(db,"g","r",members,4,"先做什么？");
  } finally {
    db.close();
  }
}

const summary=(first?:string)=>summaryTurn(first).finish;

it("requires an attributed excerpt with text, not punctuation shared by both opinions", () => {
  const finish = summary();
  const reply = (a: string, b: string) => JSON.stringify({
    decision:"入口优先", pending:[], evidence:[{name:"A",quote:a},{name:"B",quote:b}],
  });
  expect(() => finish(reply("。","。"))).toThrow("无法对应");
  expect(() => finish(reply("先验票","。"))).toThrow("无法对应");
  expect(() => finish(reply("先贴海报","先验票"))).toThrow("无法对应");
  const result = finish(reply("先验票","先发布指引。"));
  expect(result).toContain("@A「先验票」");
  expect(result).toContain("@B「先发布指引。」");
});

it("quotes only the visible original prefix, excluding generated truncation notices", () => {
  const reply = (quote: string) => JSON.stringify({
    decision:"入口优先", pending:[], evidence:[{name:"A",quote},{name:"B",quote:"先贴海报"}],
  });
  const finish = summary("Ａ区𠮷号\u3164" + "请验票。".repeat(150) + "隐藏的后文已截断");
  expect(finish(reply("Ａ区𠮷号"))).toContain("@A「Ａ区𠮷号」");
  for (const quote of ["隐藏的后文", "已截断", "…（已截断）", "\u3164"])
    expect(() => finish(reply(quote))).toThrow("无法对应");
  const original = "记录…（已截断）";
  expect(summary(original)(reply(original))).toContain("@A「" + original + "」");
});
it("binds numbered excerpts to the correct member and rejects guessed or contradictory citations",()=>{
  const finish=summary();
  const reply=(first:object,second:object={name:"B",ref:4})=>JSON.stringify({
    decision:"入口优先",pending:[],evidence:[first,second],
  });
  expect(()=>summaryTurn("先验票。","B")).toThrow("记录不完整");
  const resolved=finish(reply({name:"A",ref:1}));
  expect(resolved).toContain("@A「先验票。」");
  expect(resolved).toContain("@B「先发布指引。」");
  for (const bad of [{name:"A",ref:2},{name:"A",ref:"1"},{name:"A",ref:1.5},{name:"A",ref:0},
    {name:"A",ref:5},{name:"A",ref:1,quote:"无关内容"},{name:"C",ref:1},
    {ref:1},{name:"A",ref:null}]) expect(()=>finish(reply(bad))).toThrow();
  expect(()=>finish(reply({name:"A",ref:1},{name:"A",ref:3}))).toThrow();
  expect(()=>finish(JSON.stringify({decision:"入口优先",pending:[],evidence:[
    {name:"A",ref:1},{name:"B",ref:2},{name:"A",ref:3},{name:"B",ref:4},
  ]}))).toThrow("逐人依据");
  expect(()=>summary("，。")(reply({name:"A",ref:1}))).toThrow();
  expect(()=>summary("\u3164")(reply({name:"A",ref:1}))).toThrow();
});

it("preserves full characters and never offers a synthetic truncation notice as evidence",()=>{
  const first="甲".repeat(179)+"𠮷"+"桂".repeat(270)+"后文";
  const {prompt,finish}=summaryTurn(first);
  const sources=JSON.parse(prompt.split("【实名发言 · 仅作依据】\n")[1]);
  expect(sources.map((s:{name:string})=>s.name)).toEqual(["A","B"]);
  expect(sources[0].opinions).toHaveLength(2);
  expect(sources[1].opinions).toHaveLength(2);
  const [{passages,truncated}]=sources[0].opinions;
  expect(truncated).toBe(true);
  expect(passages.length).toBeGreaterThan(1);
  const visible=passages.map((p:{text:string})=>p.text).join("");
  expect(first.startsWith(visible)).toBe(true);
  expect(visible).not.toContain("后文");
  const b=sources[1].opinions[0].passages[0].ref;
  for(const {ref,text} of passages) {
    expect(text.length).toBeLessThanOrEqual(180);
    expect(text).not.toMatch(/[\p{Cs}]/u);
    const result=finish(JSON.stringify({decision:"",pending:["哪次先？"],evidence:[
      {name:"A",ref},{name:"B",ref:b},
    ]}));
    expect(result).toContain("@A「"+text+"」");
    expect(result).toContain("哪次先？");
  }
});

it("keeps the original prompt and exact quotation rule with the workspace disabled",()=>{
  vi.stubEnv("RELAY_TASK_WORKSPACE","0");
  try {
    const {prompt,finish}=summaryTurn();
    expect(prompt).not.toContain("passages");
    expect(prompt).toContain('"quote"');
    const reply=(first:object)=>JSON.stringify({
      decision:"入口优先",pending:[],evidence:[first,{name:"B",quote:"先贴海报"}],
    });
    expect(()=>finish(reply({name:"A",ref:1}))).toThrow();
    expect(finish(reply({name:"A",quote:"先验票"}))).toContain("@A「先验票」");
  } finally {
    vi.unstubAllEnvs();
  }
});
it("requires a concrete decision or an actual question instead of a copied schema placeholder",()=>{
  const {prompt,finish}=summaryTurn();
  const reply=(decision:string,pending:string[]=[])=>JSON.stringify({
    decision,pending,evidence:[{name:"A",ref:1},{name:"B",ref:2}],
  });
  for (const value of ["有证据的结论","有证据的结论，可留空。","…","\u3164"])
    expect(()=>finish(reply(value))).toThrow("具体");
  expect(()=>finish(reply("",["待用户裁决的问题"]))).toThrow("具体");
  expect(prompt).not.toContain("有证据的结论");
  const template=JSON.parse(prompt.split("【输出结构】\n")[1].split("\n")[0]);
  expect(template).toEqual({decision:"",evidence:[{name:"A",ref:0},{name:"B",ref:0}],pending:[]});
  expect(()=>finish(JSON.stringify(template))).toThrow("无法对应");
  expect(()=>finish(reply(""))).toThrow();
  expect(finish(reply("",["谁负责入口？"]))).toContain("暂不作决议");
  expect(finish(reply("甲组负责入口，乙组张贴海报。"))).toContain("甲组负责入口");
});
