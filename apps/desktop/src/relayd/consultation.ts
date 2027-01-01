import type { DatabaseSync } from "node:sqlite";
import type { Data } from "./db.js";
import { excerpt, MATERIAL_RULE } from "./groupContext.js";
import { record, text } from "./pipelines/team.js";

const labels = ["独立意见", "回应同行", "负责人汇总"];

// Keep the exact visible body. Prefer natural boundaries and never split a
// surrogate pair. The leader selects a passage, without regenerating its text.
function passages(body:string) {
  const result:string[]=[];
  while (body.length>180) {
    const slice=body.slice(0,180);
    const end=Array.from(slice.matchAll(/[。！？!?\n]|\.(?=\s)/gu)).at(-1)?.index ?? -1;
    const space=slice.lastIndexOf(" ");
    const size=end>=60 ? end+1 : space>=60 ? space+1 : /[\uD800-\uDBFF]$/.test(slice) ? 179 : 180;
    result.push(body.slice(0,size));
    body=body.slice(size);
  }
  if (body.length) result.push(body);
  return result;
}

// Some providers echo the old field descriptions as a valid-looking
// decision. Never display those strings as a conclusion or an open question.
function decisionText(value:unknown, max:number, multiline=false) {
  const content=text(value,max,multiline);
  const plain=content.replace(/[\s\p{P}\p{Default_Ignorable_Code_Point}]/gu,"");
  if (!/[\p{L}\p{N}]/u.test(plain) || /^(?:有证据的结论(?:可留空)?|待用户裁决的问题)$/u.test(plain))
    throw Error("请写明具体结论或需要裁决的问题");
  return content;
}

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
    row.status !== "succeeded" || row.member_id !== members[i % members.length].id ||
    row.member_name !== members[i % members.length].displayName))
    throw Error("会商记录不完整，请检查成员发言后重新发起");
  const replies = rows.map(row => String(row.content).split("\n").slice(1).join("\n"));
  const opinions = rows.map((row,i) => ({
    name:String(row.member_name), round:labels[Math.floor(i/members.length)],
    text:excerpt(replies[i],1024),
  }));
  // The prompt's truncation marker is not part of the member's statement.
  const quotable = opinions.map(({text},i) => text === replies[i] ? text : text.slice(0,-"…（已截断）".length));
  // References exist only for the current, complete pair of rounds. There
  // is no lookup against another task, a mutable profile or reply text.
  const numbered = round===2 && process.env.RELAY_TASK_WORKSPACE!=="0";
  const citations:{name:string;value:string}[]=[];
  const statements=numbered ? opinions.map(({name,round,text},i)=>({
    round,truncated:text!==quotable[i],
    passages:passages(quotable[i]).map(value=>{
      const ref=citations.push({name,value});
      return {ref,text:value};
    }),
  })) : [];
  // The leader must choose once per person, not once per turn.
  const sources=numbered ? members.map(({displayName},i)=>({
    name: displayName, opinions:[statements[i],statements[i+members.length]],
  })) : opinions;
  const instructions = [
    "请独立给出观点、依据及不确定性，不代表其他成员。不超过 250 字。",
    "逐一回应其他成员的实名观点，引用可核查的依据，说明同意、质疑、改进建议和仍需裁决的问题。不超过 250 字。",
    "你是本轮负责人。对照两轮发言按证据归纳决议，保留分歧。证据不足时列入待裁决清单并向用户求助，不得虚构一致意见。" +
      (numbered ?
        "只返回以下结构的 JSON。decision 用一句话直接回答原问题，给出判断及关键事实。无法下结论时留空并在 pending 数组列出具体问题，无争议时 pending 为 []。" +
        `共 ${members.length} 位成员，evidence 必须恰好有 ${members.length} 项。保留每人的 name，从该成员两轮 opinions 中只选一段最能代表其观点的原文。` +
        "把每个 ref 的 0 换成所选段落的整数编号。不要复制或改写引文。\n【输出结构】\n" +
        JSON.stringify({decision:"",evidence:members.map(m=>({name:m.displayName,ref:0})),pending:[]}) :
        '只返回 JSON：{"decision":"有证据的结论，可留空","evidence":[{"name":"成员名，不含@","quote":"该成员发言的一段原文"}],"pending":["待用户裁决的问题"]}。' +
        "每位成员必须恰好引用一次，逐字引用能说明其观点的原文片段，不能只引标点，最多 180 字。无待裁决事项时 pending 为 []。"),
  ];
  return {
    title,
    system: "本轮仅会商，不执行任务、不修改文件、不代替其他人发言。" + MATERIAL_RULE,
    prompt: "【" + title + "】\n" + requirement + "\n你是 @" + name + "。" + instructions[round] +
      (opinions.length ? "\n【实名发言 · 仅作依据】\n" + JSON.stringify(sources) : ""),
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
        const evidenceRow = record(item);
        const {name,ref,quote} = evidenceRow;
        let selected = quote;
        if ("ref" in evidenceRow) {
          const chosen=typeof ref==="number" && Number.isSafeInteger(ref) && ref>0 ? citations[ref-1] : undefined;
          if ("quote" in evidenceRow || !chosen || chosen.name!==name)
            throw Error("负责人引用的依据无法对应会商原文");
          selected=chosen.value;
        }
        const source = text(selected,180,true).trim();
        if (!/[\p{L}\p{N}]/u.test(source.replace(/\p{Default_Ignorable_Code_Point}/gu, "")) || !remaining.delete(name) ||
            !opinions.some((opinion,i)=>opinion.name === name && quotable[i].includes(source)))
          throw Error("负责人引用的依据无法对应会商原文");
        return "- @" + name + "「" + source + "」";
      });
      const pending = result.pending.map(item=>"- " + decisionText(item,400));
      const decision = !result.decision && pending.length ? "证据不足，暂不作决议" : decisionText(result.decision,2400,true);
      return title + "\n\n**决议**\n" + decision + "\n\n**发言依据**\n" + evidence.join("\n") +
        "\n\n**待裁决**\n" + (pending.length ? "请你确认以下问题，再继续推进。\n" + pending.join("\n") : "无");
    },
  };
}
