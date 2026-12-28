import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Data } from "./db.js";

export const clippedContent = (step:Data) =>
  Array.isArray(step.truncated_fields) && step.truncated_fields.includes("content");

// The optional verbose log also contains unrelated fields and earlier turns.
// Match only the completed tail of this conversation. Never return a raw row.
function matchingContent(short:Data, full:Data) {
  const shown=short.content, text=full.content;
  if (typeof shown!=="string" || typeof text!=="string" || clippedContent(full)) return;
  if (!clippedContent(short)) return shown===text ? text : undefined;
  const cuts=[...shown.matchAll(/\n<truncated ([1-9]\d*) bytes>\n/g)];
  if (cuts.length!==1) return;
  const cut=cuts[0];
  const prefix=shown.slice(0,cut.index);
  const suffix=shown.slice(cut.index + cut[0].length);
  if (prefix && suffix && text.startsWith(prefix) && text.endsWith(suffix) &&
      Buffer.byteLength(text)===Buffer.byteLength(prefix)+Number(cut[1])+Buffer.byteLength(suffix))
    return text;
}

const limit=8*1024*1024;
function tailOf(path:string, count:number) {
  const folder=dirname(path);
  if (realpathSync.native(folder)!==folder) return;
  const file=openSync(join(folder,"transcript_full.jsonl"),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=fstatSync(file);
    if (!stat.isFile() || stat.nlink!==1 || !stat.size) return;
    const offset=Math.max(0,stat.size-limit);
    const bytes=Buffer.alloc(stat.size-offset);
    if (readSync(file,bytes,0,bytes.length,offset)!==bytes.length ||
        bytes.at(-1)!==10 || fstatSync(file).size!==stat.size) return;
    let end=bytes.length-1;
    const rows:Data[]=[];
    for (let i=0;i<count;i++) {
      const start=bytes.lastIndexOf(10,end-1)+1;
      if (start===0 && (offset || i!==count-1)) return;
      const line=bytes.toString("utf8",start,end);
      if (line.includes("\uFFFD")) return;
      const {type,step_index,status,created_at,source,content,truncated_fields,tool_calls}=JSON.parse(line);
      rows.push({type,step_index,status,created_at,source,content,truncated_fields,tool_calls});
      end=start-1;
    }
    return rows.reverse();
  } finally { closeSync(file); }
}

export function completeTurn(path:string, steps:Data[]) {
  try {
    const pos=steps.findIndex(step=>step.type==="USER_INPUT");
    if (pos<0) return;
    const turn=steps.slice(pos);
    const rows=tailOf(path,turn.length);
    if (!rows || rows[0].source!=="USER_EXPLICIT" || rows[0].status!=="DONE") return;
    const last=rows.at(-1)!;
    if (last.type!=="PLANNER_RESPONSE" || last.source!=="MODEL" || last.status!=="DONE" ||
        (last.tool_calls!==undefined && (!Array.isArray(last.tool_calls) || last.tool_calls.length))) return;
    for (const [i,step] of turn.entries()) {
      if (!Number.isSafeInteger(step.step_index) || Number(step.step_index)<0 ||
          (i>0 && (step.type==="USER_INPUT" || Number(step.step_index)<=Number(turn[i-1].step_index))) ||
          typeof step.created_at!=="string" || !step.created_at ||
          ["step_index","type","status","source","created_at"].some(key=>step[key]!==rows[i][key])) return;
    }
    const input=matchingContent(turn[0],rows[0]);
    const reply=matchingContent(turn.at(-1)!,last)?.trim();
    if (input && reply) return {input,reply};
  } catch {
    // Missing, incomplete or unreadable optional evidence cannot authorize a turn.
  }
}
