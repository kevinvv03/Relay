import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

export type PipelineKind = "chat" | "goal" | "team" | "sop";
export type ArtifactKind = "git_diff" | "file" | "command_check" | "summary";

export interface PipelineArtifact {
  kind: ArtifactKind;
  label: string;
  path?: string;
  sizeBytes?: number;
  preview?: string;
}

const MAX_ARTIFACT_PREVIEW_CHARS = 12_000;
const MAX_SUMMARY_CHARS = 2_000;
const MAX_FILES_PER_STEP = 12;

// Extract explicit relative or absolute file mentions with common deliverable extensions
// without executing any commands or reading outside the workspace root.
const FILE_MENTION_RE =
  /(?:^|[\s`"'( [])((?:\.{0,2}\/)?[A-Za-z0-9._\-/]+\.(?:md|txt|json|yaml|yml|toml|py|ts|tsx|js|jsx|mjs|cjs|go|rs|java|sql|css|html|svg|png|jpg|jpeg|pdf|pptx|docx|xlsx|csv))(?=$|[\s`"'),.;:!?\]])/g;

function safeWorkspaceFile(workspacePath: string, candidate: string): PipelineArtifact | null {
  if (!workspacePath || !existsSync(workspacePath)) return null;
  try {
    const rootReal = realpathSync(resolve(workspacePath));
    const full = isAbsolute(candidate) ? resolve(candidate) : resolve(rootReal, candidate);
    if (!existsSync(full)) return null;
    const fullReal = realpathSync(full);
    const rel = relative(rootReal, fullReal);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
    const st = statSync(fullReal);
    if (!st.isFile()) return null;
    return {
      kind: "file",
      label: rel,
      path: rel,
      sizeBytes: st.size,
    };
  } catch {
    return null;
  }
}

/**
 * Collect compact, verifiable artifacts from a pipeline step.
 * Works for both Git code tasks (diff + changed files) and non-Git tasks
 * (documents, PPTX, reports, summaries).
 */
export function collectWorkspaceArtifacts(opts: {
  workspacePath: string;
  diffText?: string;
  replyText?: string;
  maxSummaryChars?: number;
}): PipelineArtifact[] {
  const artifacts: PipelineArtifact[] = [];
  const diff = (opts.diffText ?? "").trim();
  if (diff) {
    artifacts.push({
      kind: "git_diff",
      label: "git diff 快照",
      sizeBytes: Buffer.byteLength(diff, "utf8"),
      preview:
        diff.length > MAX_ARTIFACT_PREVIEW_CHARS
          ? `${diff.slice(0, MAX_ARTIFACT_PREVIEW_CHARS)}\n…（差异已截断，共 ${diff.length} 字符）`
          : diff,
    });
  }

  const seenPaths = new Set<string>();
  const scanSources: Array<{ text: string; stripGitPrefix: boolean }> = [
    { text: diff, stripGitPrefix: true },
    { text: opts.replyText ?? "", stripGitPrefix: false },
  ];
  for (const src of scanSources) {
    if (!src.text) continue;
    for (const match of src.text.matchAll(FILE_MENTION_RE)) {
      let rawPath = match[1]?.trim();
      if (!rawPath) continue;
      if (src.stripGitPrefix && /^[ab]\//.test(rawPath)) {
        rawPath = rawPath.slice(2);
      }
      if (seenPaths.has(rawPath)) continue;
      const fileArtifact = safeWorkspaceFile(opts.workspacePath, rawPath);
      if (fileArtifact?.path && !seenPaths.has(fileArtifact.path)) {
        seenPaths.add(fileArtifact.path);
        artifacts.push(fileArtifact);
        if (seenPaths.size >= MAX_FILES_PER_STEP) break;
      }
    }
    if (seenPaths.size >= MAX_FILES_PER_STEP) break;
  }

  const reply = (opts.replyText ?? "").trim();
  if (reply) {
    const limit = opts.maxSummaryChars ?? MAX_SUMMARY_CHARS;
    artifacts.push({
      kind: "summary",
      label: "执行摘要",
      sizeBytes: Buffer.byteLength(reply, "utf8"),
      preview:
        reply.length > limit
          ? `${reply.slice(0, limit)}\n…（摘要已截断，共 ${reply.length} 字符）`
          : reply,
    });
  }

  return artifacts;
}

export function formatArtifactsForPrompt(artifacts: PipelineArtifact[]): string {
  if (artifacts.length === 0) return "（无交付产物）";
  const sections: string[] = [];
  const fileItems = artifacts.filter((a) => a.kind === "file");
  if (fileItems.length > 0) {
    sections.push(
      `产出/涉及文件：\n${fileItems
        .map((f) => `- ${f.path ?? f.label}${typeof f.sizeBytes === "number" ? ` (${f.sizeBytes} B)` : ""}`)
        .join("\n")}`,
    );
  }
  for (const item of artifacts) {
    if (item.kind === "git_diff" && item.preview) {
      sections.push(`代码差异快照：\n${item.preview}`);
    } else if (item.kind === "command_check" && item.preview) {
      sections.push(`校验输出（${item.label}）：\n${item.preview}`);
    } else if (item.kind === "summary" && item.preview) {
      sections.push(`成员交付说明（仅供参考，请以实际文件与校验结果为准）：\n${item.preview}`);
    }
  }
  return sections.join("\n\n") || "（无交付产物）";
}

/**
 * AgentScope GoalPipeline-style feedback reminder wrapper.
 * Wraps verifier refusals concisely alongside the immutable original requirement
 * so the executor retries against exact blocking items without dragging old prose.
 */
export function buildFeedbackReminder(opts: {
  requirement: string;
  round: number;
  blocking: string[];
}): string {
  const items = opts.blocking.map((item) => item.trim()).filter(Boolean);
  if (items.length === 0) {
    return `用户需求：\n${opts.requirement}`;
  }
  return (
    `原始需求：\n${opts.requirement}\n\n` +
    `[system-reminder] 第 ${opts.round - 1} 轮独立审查未通过，请逐项修复以下阻塞问题并重新验证：\n` +
    items.map((item, idx) => `${idx + 1}. ${item}`).join("\n")
  );
}

export function safeParseArtifacts(raw: string | undefined): PipelineArtifact[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PipelineArtifact =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as PipelineArtifact).kind === "string" &&
        typeof (item as PipelineArtifact).label === "string",
    );
  } catch {
    return [];
  }
}

export function serializeArtifacts(artifacts: PipelineArtifact[]): string {
  try {
    return JSON.stringify(artifacts);
  } catch {
    return "[]";
  }
}
