import { validText, withDb, type Data } from "./db.js";
import { getGroup } from "./groups.js";

// Only active message text is searchable. Never match a withdrawn user's raw
// content, even though a marker for that same row still exists in the feed.
const visible = `group_id=? AND NOT EXISTS (
  SELECT 1 FROM turn_revisions t WHERE t.kind='group' AND t.message_id=group_messages.id
)`;
const fields = "rowid AS cursor,id,member_name AS memberName,sender_kind AS senderKind,created_at AS createdAt";
const match = "(instr(lower(content),lower(?))>0 OR instr(lower(member_name),lower(?))>0)";
const PAGE = 30;

export function searchGroup(dir:string, params:Data) {
  const groupId=validText(params.groupId,128).trim();
  getGroup(dir,{id:groupId});
  const query=params.anchor && params.query==="" ? "" : validText(params.query,512).trim();
  if (!query && !params.anchor) throw Error("请输入关键词");
  return withDb(dir,db=>{
    if (params.anchor) {
      const id=validText(params.anchor,128);
      const target=db.prepare(`SELECT rowid AS cursor FROM group_messages WHERE ${visible} AND id=? AND ${match}`)
        .get(groupId,id,query,query);
      if (!target) throw Error("消息已变更，请重新搜索");
      const part=(older:boolean)=>db.prepare(`SELECT ${fields},content FROM group_messages WHERE ${visible}
        AND rowid ${older ? "<" : ">="} ? ORDER BY rowid ${older ? "DESC" : "ASC"} LIMIT ?`)
        .all(groupId,target.cursor,older?6:7);
      return {messages:[...part(true).reverse(),...part(false)],hasMore:false};
    }
    const before=typeof params.before==="number" && Number.isSafeInteger(params.before) && params.before>0
      ? params.before : Number.MAX_SAFE_INTEGER;
    const messages=db.prepare(`SELECT ${fields},
      substr(content,max(1,instr(lower(content),lower(?))-50),180) AS content
      FROM group_messages WHERE ${visible} AND rowid<? AND ${match} ORDER BY rowid DESC LIMIT ?`)
      .all(query,groupId,before,query,query,PAGE+1);
    const hasMore=messages.length>PAGE;
    if (hasMore) messages.pop();
    return {messages,hasMore};
  });
}
