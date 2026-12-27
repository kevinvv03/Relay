import type { GroupMessage, GroupRun } from "./model";

// Approval of a no-change report never acts as test evidence for a patch.
export function reviewState(run: Pick<GroupRun,
  "mode" | "reportOutcome" | "latestVerdict" | "version" | "state" | "takeover" | "test"
>) {
  const waiting = run.state === "awaiting_accept" && !run.takeover;
  const approved = run.latestVerdict === "approved";
  if (run.mode === "repair_review" && run.reportOutcome) {
    const outcome = run.reportOutcome;
    const canAccept = waiting && approved && !!run.version &&
      (outcome === "investigation" || outcome === "no_change_needed");
    const label = outcome === "repair_incomplete" ? "修复未完成" :
      outcome === "needs_info" ? "证据不足" :
      !canAccept ? "报告待核对" :
      outcome === "investigation" ? "调查完成，待验收报告" : "无需修改，待验收报告";
    return { report: true, canAccept, label: waiting ? label : undefined };
  }
  const tested = run.test?.status === "passed" || run.test?.status === "waived";
  const canAccept = waiting && (run.mode === "team" || (approved && (run.mode !== "repair_review" || tested)));
  const label = run.latestVerdict === "changes_required" ? "需返修" :
    run.latestVerdict === "needs_info" ? "待补充" :
    run.mode === "repair_review" && waiting && approved ?
      ({passed:"待验收", waived:"免测，待验收", failed:"测试失败", error:"环境故障，待处理", not_run:"待验证"})[run.test?.status ?? "not_run"] :
      undefined;
  return { report: false, canAccept, label };
}

export interface MentionRange {
  start: number;
  end: number;
  query: string;
}

export function findMentionQuery(text: string, caret: number): MentionRange | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safeCaret);
  const match = before.match(/(?:^|[\s\u3400-\u9fff、，。,.!！?？:：;；])@([^\s@、，。,.!！?？:：;；]*)$/);
  if (!match) return null;
  const query = match[1] ?? "";
  const atIndex = safeCaret - query.length - 1;
  return { start: atIndex, end: safeCaret, query };
}

export function applyMention(
  text: string,
  range: MentionRange,
  displayName: string,
): { nextText: string; nextCaret: number } {
  const insert = `@${displayName} `;
  const nextText = text.slice(0, range.start) + insert + text.slice(range.end);
  return { nextText, nextCaret: range.start + insert.length };
}

export interface ParsedVerdict {
  verdict: "approved" | "changes_required" | "needs_info";
  summary: string;
  blocking: string[];
  suggestions: string[];
  rawJson: string;
  prose: string;
}

const VERDICT_VALUES = new Set(["approved", "changes_required", "needs_info"]);

function tryExtractVerdictObject(raw: string): Omit<ParsedVerdict, "prose"> | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return null;
    const verdict = typeof obj.verdict === "string" ? obj.verdict : "";
    if (!VERDICT_VALUES.has(verdict)) return null;
    const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
    const toList = (val: unknown): string[] => {
      if (!Array.isArray(val)) return [];
      return val
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object") {
            const rec = item as Record<string, unknown>;
            const msg = rec.message || rec.title || rec.description || rec.issue;
            if (typeof msg === "string") return msg;
            return JSON.stringify(item);
          }
          return String(item);
        })
        .filter(Boolean);
    };
    const blocking = toList(obj.blocking ?? obj.blockers ?? obj.issues);
    const suggestions = toList(obj.suggestions ?? obj.notes ?? obj.improvements);
    return {
      verdict: verdict as ParsedVerdict["verdict"],
      summary,
      blocking,
      suggestions,
      rawJson: trimmed,
    };
  } catch {
    return null;
  }
}

export function parseVerdictMessage(
  content: string,
  hasMsgVerdict = false,
): ParsedVerdict | null {
  if (!hasMsgVerdict) return null;
  // 1. Check standalone raw JSON object
  const direct = tryExtractVerdictObject(content);
  if (direct) {
    return { ...direct, prose: "" };
  }

  // 2. Check fenced ```json block containing an internal verdict payload
  const fenceRe = /```json\s*\n([\s\S]*?)\n```/i;
  const m = content.match(fenceRe);
  if (m && m[1]) {
    const parsed = tryExtractVerdictObject(m[1]);
    if (parsed) {
      const prose = (content.slice(0, m.index) + content.slice((m.index ?? 0) + m[0].length))
        .trim();
      return { ...parsed, prose };
    }
  }
  return null;
}

// A role may append structured feedback even in an ordinary conversation.
// Only a completed review with a matching persisted decision earns a badge.
export function messageVerdict(msg: GroupMessage, body = msg.content) {
  if (msg.senderKind !== "agent" || msg.status !== "succeeded" || !msg.verdict) return null;
  const parsed = parseVerdictMessage(body, true);
  if (!parsed || parsed.verdict !== msg.verdict) return null;
  return { ...parsed, independent: msg.mode === "review_once" || msg.mode === "repair_review" };
}

export interface ReplyQuote {
  sender: string;
  snippet: string;
  body: string;
  messageId?: string;
}

export function formatQuotePrefix(sender: string, content: string): string {
  const clean = content.replace(/\s+/g, " ").trim().slice(0, 80);
  return `> @${sender}：${clean}\n\n`;
}

export function parseReplyQuote(content: string): ReplyQuote | null {
  const m = content.match(/^>\s*@?([^：\n:]{1,40})[：:]\s*([^\n]+)\n+(.*)$/s);
  if (!m) return null;
  return {
    sender: (m[1] ?? "").trim(),
    snippet: (m[2] ?? "").trim(),
    body: (m[3] ?? "").trim(),
  };
}

export interface ChatArtifact {
  id: string;
  messageId: string;
  title: string;
  kind: "markdown" | "diff" | "code" | "presentation";
  presentation?: GroupMessage["presentation"];
  version: string;
  sizeBytes: number;
  content: string;
  authorName: string;
  createdAt: string;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function extractMessageArtifacts(
  msg: GroupMessage,
): ChatArtifact[] {
  const artifacts: ChatArtifact[] = [];
  const round = msg.deliveryRound ? "第 " + msg.deliveryRound + " 轮 · " : "";

  if (msg.presentation) {
    const { title, pages } = msg.presentation;
    const fileName = title.replace(/\.pptx$/iu, "").replace(/[^a-zA-Z0-9._一-龥-]+/gu, "_")
      .replace(/^[-_.]+|[-_.]+$/gu, "") || "Presentation";
    const outline = pages.map((page, index) =>
      "## " + (index + 2) + ". " + page.title + "\n" + page.points.map(p => "- " + p).join("\n"));
    const content = ["# " + title, ...outline].join("\n\n");
    return [{
      id: msg.id + "-pptx", messageId: msg.id, title: fileName + ".pptx", kind: "presentation",
      presentation: msg.presentation, version: round + (pages.length + 1) + " 页",
      sizeBytes: byteLength(content), content, authorName: msg.memberName, createdAt: msg.createdAt,
    }];
  }

  if (msg.diffText && msg.diffText.trim()) {
    const fileMatch = msg.diffText.match(/^(?:\+\+\+|diff --git a\/[\S]+ b\/)\s*(?:b\/)?([^\s]+)/m);
    const untracked = msg.diffText.match(/^# untracked: "([^"]+)"/m);
    const title = untracked?.[1] ? untracked[1].split("/").pop() + ".diff" : fileMatch?.[1]
      ? `${fileMatch[1].split("/").pop()}.diff`
      : `变更补丁.diff`;
    artifacts.push({
      id: (msg.runId || msg.id) + ":" + (msg.patchId || msg.id),
      messageId: msg.id,
      title,
      kind: "diff",
      version: round + (msg.patchId || msg.id).slice(0, 8),
      sizeBytes: byteLength(msg.diffText),
      content: msg.diffText,
      authorName: msg.memberName,
      createdAt: msg.createdAt,
    });
  }

  // A repair discussion without a patch carries the participants' evidence.
  // Keep it readable inline and out of the list of delivered files.
  if (msg.mode === "repair_review" && !msg.diffText?.trim()) return artifacts;

  // Long markdown deliverables (over 900 chars or >= 2 headings and over 500 chars)
  const headingCount = (msg.content.match(/^#{1,3}\s+/gm) || []).length;
  const isLongMarkdown =
    msg.senderKind === "agent" &&
    !messageVerdict(msg) &&
    (msg.content.length > 900 || (headingCount >= 2 && msg.content.length > 500));

  if (isLongMarkdown) {
    const hMatch = msg.content.match(/^#{1,3}\s+([^\n]+)/m);
    const rawTitle = (hMatch?.[1] || `${msg.memberName || "交付"}文档`)
      .replace(/[*`#]/g, "")
      .trim()
      .slice(0, 32);
    const title = rawTitle.endsWith(".md") ? rawTitle : `${rawTitle}.md`;
    artifacts.push({
      id: `${msg.id}-doc`,
      messageId: msg.id,
      title,
      kind: "markdown",
      version: round + msg.id.slice(0, 8),
      sizeBytes: byteLength(msg.content),
      content: msg.content,
      authorName: msg.memberName,
      createdAt: msg.createdAt,
    });
  }

  return artifacts;
}

export function extractShortConclusion(content: string): string {
  const lines = content
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("```") && !l.startsWith("|"));
  const first = lines[0] || "";
  if (first.length > 140) return `${first.slice(0, 140)}…`;
  return first;
}

export function formatTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatRelativeDateTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const time = formatTime(iso);
  if (sameDay) return time;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return `昨天 ${time}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

export function formatDateDivider(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const time = formatTime(iso);
  if (sameDay) return `今天 ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return `昨天 ${time}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
}

export function shouldShowDateDivider(prev?: GroupMessage, curr?: GroupMessage): boolean {
  if (!curr) return false;
  if (!prev) return true;
  const a = new Date(prev.createdAt).getTime();
  const b = new Date(curr.createdAt).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  return b - a > 15 * 60 * 1000;
}

export function shouldCollapseMessage(prev?: GroupMessage, curr?: GroupMessage): boolean {
  if (!prev || !curr) return false;
  if (prev.senderKind === "system" || curr.senderKind === "system") return false;
  if (prev.senderKind !== curr.senderKind) return false;
  if (curr.senderKind === "agent" && prev.memberId !== curr.memberId) return false;
  if (curr.verdict || prev.verdict) return false;
  const a = new Date(prev.createdAt).getTime();
  const b = new Date(curr.createdAt).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  return b - a < 5 * 60 * 1000;
}

export function formatMessageSnippet(msg: GroupMessage): string {
  const quote = parseReplyQuote(msg.content);
  const body = quote ? quote.body : msg.content;
  const verdict = messageVerdict(msg, body);
  if (verdict?.independent) {
    const label =
      verdict.verdict === "approved"
        ? "审查通过"
        : verdict.verdict === "changes_required"
          ? "需修改"
          : "待补充";
    return verdict.summary ? `${label}：${verdict.summary}` : label;
  }
  const raw = verdict ? verdict.prose || verdict.summary || "角色回复" : body;
  return raw.replace(/[#*`>]/g, "").replace(/\s+/g, " ").trim().slice(0, 48);
}

export function hashString(input: string): number {
  // FNV-1a 32-bit hash for even bucket distribution across short IDs
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function collectArtifacts(messages: GroupMessage[]) {
  const unique = new Map<string, ChatArtifact>();
  for (const message of messages) {
    for (const artifact of extractMessageArtifacts(message)) {
      const existing = unique.get(artifact.id);
      if (!existing) unique.set(artifact.id, artifact);
      else if (artifact.authorName && !existing.authorName.split("、").includes(artifact.authorName))
        existing.authorName += "、" + artifact.authorName;
    }
  }
  return [...unique.values()];
}

export function groupMessageText(
  input: string, replyTarget: {sender: string; snippet: string} | null,
  attachments: {name:string; content:string}[],
) {
  const parts: string[] = [];
  if (replyTarget) {
    parts.push(formatQuotePrefix(replyTarget.sender, replyTarget.snippet));
  }
  if (input.trim()) {
    parts.push(input.trim());
  }
  for (const att of attachments) {
    const ext = att.name.split(".").pop() || "txt";
    parts.push(`\n\n附件：\`${att.name}\`\n\`\`\`${ext}\n${att.content}\n\`\`\``);
  }
  return parts.join("").trim();
}
