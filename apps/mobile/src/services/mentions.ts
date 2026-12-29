// Older Hermes builds cannot use lookbehind. Keep the same token boundaries as
// the desktop parser, which verifies the IDs again before dispatch.
export function mentionedMembers<T extends {displayName:string}>(text:string,members:T[]):T[] {
  let fence = "";
  const body = text.split(/\r?\n/).filter(line=>{
    if (/^\s*>/.test(line)) return false;
    const token = line.match(/^\s*(\x60{3,}|~{3,})/)?.[1];
    if (token && !fence) fence = token;
    else if (token?.startsWith(fence) && token === line.trim()) fence = "";
    else return !fence;
    return false;
  }).join("\n").replace(/\x60[^\x60\n]*\x60/g," ");
  const ordered = members.filter(m=>m.displayName).sort((a,b)=>b.displayName.length-a.displayName.length);
  const result = new Set<T>();
  for (let i=body.indexOf("@"); i!==-1; i=body.indexOf("@",i+1)) {
    if (i && !/[\s\u3400-\u9fff、，。,.!！?？:：;；]/u.test(body[i-1])) continue;
    const member = ordered.find(m=>body.startsWith(m.displayName,i+1) &&
      /^(?:[\s、，。,.!！?？:：;；]|$)/u.test(body.slice(i+1+m.displayName.length)));
    if (member) {
      result.add(member);
      i+=member.displayName.length;
    }
  }
  return [...result];
}
