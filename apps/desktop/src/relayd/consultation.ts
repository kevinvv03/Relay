import type { DatabaseSync } from "node:sqlite";
import type { Data } from "./db.js";
import { excerpt, MATERIAL_RULE } from "./groupContext.js";
import { record, text } from "./pipelines/team.js";

const labels = ["独立意见", "回应同行", "负责人汇总"];

export function consultationTurn(
  db: DatabaseSync, groupId: string, runId: string, members: Data[], step: number, requirement: string,
) {
  const round = Math.floor(step / members.length);
  const name = String(members[step % members.length].displayName);
  const title = "会商 · " + labels[round];
  // Freeze a whole round before sharing it. A late respondent never sees
  // another rebuttal early, including across pause/resume.
  const rows = db.prepare(`SELECT member_id,member_name,status,content FROM group_messages
    WHERE group_id=? AND run_id=? AND mode='team' AND sender_kind='agent' ORDER BY rowid LIMIT ?`)
    .all(groupId,runId,round * members.length);
  if (rows.length !== round * members.length || rows.some((row,i) =>
    row.status !== "succeeded" || row.member_id !== members[i % members.length].id))
    throw Error("会商记录不完整，请检查成员发言后重新发起");
  const replies = rows.map(row => String(row.content).split("\n").slice(1).join("\n"));
  const opinions = rows.map((row,i) => ({
    name:String(row.member_name), round:labels[Math.floor(i/members.length)],
    text:excerpt(replies[i],1024),
  }));
  // The prompt's truncation marker is not part of the member's statement.
  const quotable = opinions.map(({text},i) => text === replies[i] ? text : text.slice(0,-"…（已截断）".length));
  const instructions = [
    "请独立给出观点、依据及不确定性，不代表其他成员。不超过 250 字。",
    "逐一回应其他成员的实名观点，引用可核查的依据，说明同意、质疑、改进建议和仍需裁决的问题。不超过 250 字。",
    "你是本轮负责人。对照两轮发言按证据归纳决议，保留分歧。证据不足时列入待裁决清单并向用户求助，不得虚构一致意见。" +
      '只返回 JSON：{"decision":"有证据的结论，可留空","evidence":[{"name":"成员名，不含@","quote":"该成员发言的一段原文"}],"pending":["待用户裁决的问题"]}。' +
      "每位成员必须恰好引用一次，逐字引用能说明其观点的原文片段，不能只引标点，最多 180 字。无待裁决事项时 pending 为 []。",
  ];
  return {
    title,
    system: "本轮仅会商，不执行任务、不修改文件、不代替其他人发言。" + MATERIAL_RULE,
    prompt: "【" + title + "】\n" + requirement + "\n你是 @" + name + "。" + instructions[round] +
      (opinions.length ? "\n【实名发言 · 仅作依据】\n" + JSON.stringify(opinions) : ""),
    finish(reply: string) {
      if (!reply.trim()) throw Error("未收到有效回复");
      if (round < 2) return title + "\n" + reply;
      let data: unknown;
      try { data = JSON.parse(reply.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, "$1")); }
      catch { throw Error("负责人需返回结构化会商结论"); }
      const result = record(data);
      if (!Array.isArray(result.pending) || result.pending.length > 12 ||
          !Array.isArray(result.evidence) || result.evidence.length !== members.length)
        throw Error("请核对逐人依据与待裁决清单");
      const remaining = new Set(members.map(m=>m.displayName));
      const evidence = result.evidence.map(item => {
        const {name,quote} = record(item);
        const source = text(quote,180,true).trim();
        if (!/[\p{L}\p{N}]/u.test(source.replace(/\p{Default_Ignorable_Code_Point}/gu, "")) || !remaining.delete(name) ||
            !opinions.some((opinion,i)=>opinion.name === name && quotable[i].includes(source)))
          throw Error("负责人引用的依据无法对应会商原文");
        return "- @" + name + "「" + source + "」";
      });
      const pending = result.pending.map(item=>"- " + text(item,400));
      const decision = !result.decision && pending.length ? "证据不足，暂不作决议" : text(result.decision,2400,true);
      return title + "\n\n**决议**\n" + decision + "\n\n**发言依据**\n" + evidence.join("\n") +
        "\n\n**待裁决**\n" + (pending.length ? "请你确认以下问题，再继续推进。\n" + pending.join("\n") : "无");
    },
  };
}
