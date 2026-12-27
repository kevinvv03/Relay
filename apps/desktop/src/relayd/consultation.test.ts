import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { consultationTurn } from "./consultation.js";

function summary(first = "先验票。") {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE group_messages(group_id,run_id,mode,sender_kind,member_id,member_name,status,content)");
    const members = [{id:"a",displayName:"A"}, {id:"b",displayName:"B"}];
    const insert = db.prepare("INSERT INTO group_messages VALUES ('g','r','team','agent',?,?,'succeeded',?)");
    for (const [i, message] of [first, "先贴海报。", "入口需要值守。", "先发布指引。"].entries()) {
      const member = members[i % members.length];
      insert.run(member.id,member.displayName,"会商\n"+message);
    }
    return consultationTurn(db,"g","r",members,4,"先做什么？").finish;
  } finally {
    db.close();
  }
}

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
