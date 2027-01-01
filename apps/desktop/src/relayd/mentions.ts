export const GROUP_MESSAGE_BYTES = 8000;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function authoredText(content: string) {
  let fence = "";
  return content.split(/\r?\n/).filter(line => {
    if (/^\s*>/.test(line)) return false;
    const marker = line.match(/^\s*(\x60{3,}|~{3,})/)?.[1];
    if (marker && !fence) fence = marker;
    else if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
    else return !fence;
    return false;
  }).join("\n").replace(/\x60[^\x60\n]*\x60/g, " ");
}

// Preserve the original fallback order in groups without a designated Leader.
export function defaultTeamLeader<T extends {role?: unknown}>(members: T[]) {
  return members.find(m => m.role === "leader") ?? members.find(m => m.role === "architect") ??
    members.find(m => m.role === "general") ?? members[0];
}

// Resolve once on the authored body so that quoted text, pasted code and
// attachments never decide who receives an invitation.
export function teamDelivery<T extends {id?: unknown; displayName?: unknown; role?: unknown}>(body: string, members: T[]) {
  const text = authoredText(body).trim();
  const invited = parseMentions(body, members);
  if (/^\/会商(?:\s|$)/u.test(text)) {
    // Naming a leader does not authorize contacting unmentioned members.
    const leader = invited[0] ?? defaultTeamLeader(members);
    let topic = text.slice(3);
    const names = invited.map(m=>String(m.displayName)).sort((a,b)=>b.length-a.length);
    for (const name of names) {
      const mention = new RegExp("(?<![a-zA-Z0-9._+-])@" + escapeRegExp(name) + "(?=\\s|$|[，、。,.!！?？:：;；])","gu");
      topic = topic.replace(mention," ");
    }
    const unknown = /(?<![a-zA-Z0-9._+-])@/u.test(topic);
    const targets = unknown || !leader ? [] : invited.length ? invited : [leader,...members.filter(m=>m !== leader)];
    const error = unknown ? "未找到会商成员，请检查 @ 名称" :
      targets.length < 2 ? "会商至少需要两位成员，首位负责汇总" :
      !topic.replace(/[\s，、。,.!！?？:：;；]/gu,"") ? "请填写会商议题" : undefined;
    return {discussion:true, consultation:true, targets, error};
  }
  const explicit = /^\/讨论(?:\s|$)/u.test(text);
  const question = text.replace(/^(?:@[^\s、，,。:：]+[\s、，,。:：]+)+/u, "");
  const collective = /^(?:请|麻烦)?(?:你们|大家|各位|所有人|全体成员|每个人)[，,\s]*(?:请|都|分别|各自|各|轮流|来|一起|也|先|可以)*\s*(?:谈谈|聊聊|说说|分享|发表|怎么看|怎么想|给出|讲讲|评价|讨论一下|觉得|有何|有什么)/u;
  const opinions = /(?:看法|见解|观点|意见|建议|想法|怎么[看想]|觉得|利弊|感受|优缺点)/u;
  const english = /^(?:can |could |would )?(?:each of you|everyone|you all|all of you)[, ]+(?:please )?(?:share|give|tell|weigh in|comment)\b/i;
  const discussion = explicit || (invited.length > 1 && /^(?:请)?(?:一起)?讨论/u.test(question)) || (collective.test(question) && opinions.test(question)) || english.test(question);
  if (!discussion) {
    const request = text.replace(/^\/分工(?:\s+|$)/u, "");
    const firstMention = request.search(/(?<![^\s\u3400-\u9fff、，。,.!！?？:：;；])@(?![^\s、，。,.!！?？:：;；]+\/)/);
    if (firstMention !== -1) {
      const rest = request.slice(firstMention);
      const name = "@" + String(invited[0]?.displayName);
      if (!invited.length || !rest.startsWith(name) || !/^(?:[\s、，。,.!！?？:：;；]|$)/u.test(rest.slice(name.length)))
        return {discussion:false, targets:[], error:"未找到负责人，请检查首个 @ 名称"};
      if (!firstMention && !rest.slice(name.length).replace(/^[\s、，。,.!！?？:：;；]+/u, ""))
        return {discussion:false, targets:[], error:"请填写分工要求"};
    }
    if (members.length < 2) return {discussion:false, targets:[], error:"请先为负责人添加其他团队成员"};
    const leader = invited[0] ?? defaultTeamLeader(members);
    return {discussion:false, targets:[leader]};
  }
  // An unresolved addressee must not accidentally broaden the audience.
  const unknown = unknownMention(body, members);
  return { discussion: true, targets: unknown ? [] : invited.length ? invited : members };
}

// Inspect only tokens that can address a member. Ignore emails, code,
// quotations and @scope/package references.
export function unknownMention(content: string, members: {displayName?: unknown}[]) {
  const names = members.map(m => String(m.displayName ?? "")).filter(Boolean);
  const text = authoredText(content);
  for (const hit of text.matchAll(/(?<![^\s\u3400-\u9fff、，。,.!！?？:：;；])@([^\s、，。,.!！?？:：;；]+)/gu)) {
    const rest = text.slice(hit.index + 1);
    if (!hit[1].includes("/") && !names.some(name =>
      rest.startsWith(name) && /^(?:[\s、，。,.!！?？:：;；]|$)/u.test(rest.slice(name.length))))
      return "@" + hit[1];
  }
  return "";
}

export function parseMentions<T extends {id?: unknown; displayName?: unknown}>(content: string, members: T[]): T[] {
  content = authoredText(content);
  const positions = new Map<T, number>();
  const ordered = [...members].sort(
    (a, b) => String(b.displayName ?? "").length - String(a.displayName ?? "").length,
  );
  const matched: T[] = [];
  const seen = new Set<string>();
  const occupied: Array<[number, number]> = [];
  for (const member of ordered) {
    const name = String(member.displayName ?? "");
    if (!name) continue;
    const re = new RegExp(`(?<![^\\s\\u3400-\\u9fff、，。,.!！?？:：;；])@${escapeRegExp(name)}(?=\\s|$|[、，。,.!！?？:：;；])`, "g");
    for (const m of content.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (occupied.some(([s, e]) => !(end <= s || start >= e))) continue;
      occupied.push([start, end]);
      const id = String(member.id ?? "");
      if (!seen.has(id)) {
        seen.add(id);
        positions.set(member, start);
        matched.push(member);
      }
    }
  }
  return matched.sort((a, b) => positions.get(a)! - positions.get(b)!);
}

// Only an explicit authored command opts into the checked presentation workflow.
// Require the named leader immediately after the command, even if other members
// are mentioned later in the brief.
export function presentationRequest<T extends {id?: unknown; displayName?: unknown}>(body: string, members: T[]) {
  const text = authoredText(body).trim();
  const command = text.match(/^\/ppt(?:\s+|$)/iu);
  if (!command) return null;
  const rest = text.slice(command[0].length);
  const leader = parseMentions(rest, members)[0];
  const name = "@" + String(leader?.displayName);
  const topic = rest.slice(name.length);
  if (!leader || !rest.startsWith(name) || !/^(?:[\s、，。,.!！?？:：;；]|$)/u.test(topic))
    return { error: "请在 /PPT 后先 @ 一位负责人" };
  if (members.length < 2) return { error: "请先为负责人添加其他团队成员" };
  if (!topic.replace(/^[\s、，。,.!！?？:：;；]+/u, ""))
    return { error: "请填写演示主题与要求" };
  return { leader };
}

type Recipient = {displayName?:unknown; role?:unknown; structuredVerdict?:unknown};

export function reviewer(member:Recipient) {
  return ["code_reviewer","reviewer","design_reviewer"].includes(String(member.role)) || Boolean(member.structuredVerdict);
}

// An exclusion narrows an independent edit request. Its own verb and words
// in quoted material must never turn an inquiry into a repair.
function hasEditInstruction(text: string) {
  return text.split(/[\n,，。！!；;：:、]/u).some(part => {
    const clause = part.trim().replace(/^(?:@\S+\s+)+/u, "");
    return /^(?:请|麻烦)?(?:帮我)?(?:先|直接|实际)?(?:(?:只|仅)?(?:修复|修正|返修|改成|修改|改动)|(?:只|仅)改(?!动))(?!建议|方案|思路|计划|方法|原因)/u.test(clause)
      || /^(?:please\s+)?(?:only\s+)?(?:fix|repair|patch|edit|modify|change)\b(?!\s+(?:plan|proposal|ideas?|options?)\b)/iu.test(clause);
  });
}

// Only strip complete format constraints. Leave unknown restrictions in
// place so a broader write ban can still narrow the entire request.
const zhFormat = "(?:存储|恢复|归档|快照|文件|数据|输入|输出|传输|序列化)";
const zhFormatConstraint = new RegExp(
  `(?:不要|禁止|不得|请勿|不能)(?:修改|改动|更改|改变|改)(?:现有|原有)?${zhFormat}(?:[或和与]${zhFormat})?格式` +
  "(?=\\s*(?:[,，。.!！；;、\\n]|$))", "gu",
);
const enFormat = "(?:storage|restore|recovery|archive|snapshot|file|data|input|output|wire|serialization)";
const enFormatConstraint = new RegExp(
  `\\bdo not (?:modify|change) (?:the )?(?:existing )?${enFormat}(?: (?:or|and) ${enFormat})? formats?` +
  "(?=\\s*(?:[,.!;\\n]|$))", "giu",
);

export function asksReadOnly(body:string,repair=false) {
  let intent = authoredText(body);
  const scoped = intent
    .replace(zhFormatConstraint, " ")
    .replace(enFormatConstraint, " ")
    .replace(/(?:不要|禁止|不得|请勿)(?:修改|改动|更改)(?:其[他它]|无关)(?:文件|模块|代码|目录)(?=\s*(?:[,，。.!！；;、\n]|$))/gu," ")
    .replace(/\bdo not (?:edit|modify|change) (?:other|unrelated) files(?=\s*(?:[,.!;\n]|$))/giu," ");
  if (scoped !== intent) {
    if (!hasEditInstruction(scoped)) return true;
    intent = scoped;
  }
  // Only the repair pipeline has separate read-only review stages.
  if (repair && /修正|修复|返修|修改|改成|\b(?:fix|repair|patch)\b/iu.test(intent)) {
    intent = intent
      .replace(/(?:审查者|评审者|审查员|评审员|复核者)(?:保持|以)?只读/gu," ")
      .replace(/(?:(?:双方|两人|开发者和审查者)(?:共同|先)?只读(?:核验|复核|核对)(?:方案|阻塞项|修改计划)|(?:阻塞核验|复核|审查|复审)(?:时|阶段)(?:保持|仅)?只读)/gu," ")
      .replace(/\bread[- ]only (?:reviewer|verification phase)\b/giu," ");
  }
  return /只读|(?:只|仅)(?:需|做|进行)?(?:调查|排查|分析|确认|定位|检查|解释|讨论|审查)|(?:不要|先别|禁止|不允许|不得|无需|不能|勿)(?:直接|进行|做|任何|对项目)?(?:修改|改动|更改|写入|修复|改|动代码)|\b(?:read[- ]only|do not (?:edit|modify|change|write|fix)|investigate only)\b/iu.test(intent);
}

// A generic read-only flag is insufficient. The adapter must also support
// starting a fresh review thread without access to the writer's session.
export function supportsReview(kind: string) {
  return ["codex_desktop","codex_cli","claude_cli","claude_desktop","openai_compat"].includes(kind);
}

export function supportsRepair(kind: string) {
  return ["codex_desktop","codex_cli","claude_cli","claude_desktop","antigravity_desktop"].includes(kind);
}

// Same recipient calculation for the send preview and the persisted execution.
// A reviewer-only request never authorizes adding a writer.
export function reviewPlan<T extends Recipient>(mode:string, members:T[], invited:T[], body:string) {
  const repair = mode === "repair_review";
  const dev = (m:T) => m.role === "developer";
  const writers = invited.filter(dev);
  const reviewers = invited.filter(reviewer);
  const invalid = invited.some(m => !reviewer(m) && !(repair && dev(m)));
  if (invalid) return {error:repair ? "修复与复审请点名开发者或独立审查者" : "仅审查请点名独立审查者", targets:[]};
  if (repair && ((reviewers.length && !writers.length) || asksReadOnly(body,true))) {
    const targets = invited.length ? invited : members.filter(dev).slice(0,1);
    return targets.length ? {targets, inquiry:true} : {targets:[],error:"请先 @ 要调查的成员"};
  }
  if (writers.length > 1 || reviewers.length > 1)
    return {error:"本轮限一位开发者和一位审查者，多人讨论请使用会商",targets:[]};
  const check = reviewers[0] ?? (repair ? members.find(m => m.role === "code_reviewer" || m.role === "reviewer") : undefined) ??
    members.find(reviewer);
  if (!check) return {error:"请先配置独立审查者",targets:[]};
  if (!repair) return {targets:[check]};
  const writer = writers[0] ?? members.find(dev);
  return writer ? {targets:[writer, check]} : {error:"请配置有写入权限的开发者和独立审查者", targets:[]};
}

// A single mention selects the lead. Naming additional members makes the
// list exhaustive, including for profiles, claim retries and reassignment.
export function teamPool<T extends Recipient & {id?:unknown;agentKind?:unknown;agentStatus?:unknown}>(
  body:string, members:T[], images:boolean, remote=false,
) {
  const invited = parseMentions(body,members);
  const limited = invited.length > 1;
  const pool = limited ? invited : members;
  const eligible = pool.filter(m=>{
    const kind = String(m.agentKind);
    if (m.agentStatus && !["available","detected","unverified"].includes(String(m.agentStatus))) return false;
    if (images && !["openai_compat","codex_desktop"].includes(kind)) return false;
    return ["codex_cli","codex_desktop","claude_cli","claude_desktop","openai_compat"].includes(kind) ||
      (!remote && textOnlyApp(kind));
  });
  return {limited,eligible,excluded:pool.filter(m=>!eligible.includes(m))};
}

export function textOnlyApp(kind:unknown) {
  return ["antigravity_desktop","deepseek_desktop","zcode_desktop"].includes(String(kind));
}
