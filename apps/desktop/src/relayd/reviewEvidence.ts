import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { maskAgentInput } from "./agentInput.js";

function git(cwd: string, ...args: string[]) {
  if (!cwd) throw new Error("请先绑定 Git 工作区");
  return execFileSync("git", args, {
    cwd, encoding: "utf8", timeout: 10000, maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function baseline(dir: string) {
  if (!dir || realpathSync(git(dir, "rev-parse", "--show-toplevel").trim()) !== realpathSync(dir))
    throw new Error("请绑定 Git 仓库根目录");
  return git(dir, "rev-parse", "--verify", "HEAD").trim();
}

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export function contentMap(dir: string) {
  const root = realpathSync(dir);
  const result = new Map<string, string>();
  result.set("#head", baseline(dir));
  result.set("#index", hash(git(dir, "ls-files", "-s", "-z")));
  const files = git(dir, "ls-files", "-m", "-d", "-o", "--exclude-standard", "-z");
  for (const file of new Set(files.split("\0").filter(Boolean))) {
    const path = join(root, file);
    const stat = lstatSync(path, {throwIfNoEntry:false});
    if (!stat) { result.set(file, "deleted"); continue; }
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024 || !realpathSync(path).startsWith(root + sep))
      throw new Error("存在无法完整核验的文件，请缩小审查范围");
    result.set(file, stat.mode + ":" + hash(readFileSync(path)));
  }
  return result;
}

export class NoReviewDiff extends Error {}

export interface ReviewSnapshot {
  digest: string;
  diff: string;
  base: string;
  sections?: string[];
  scope?: number[];
  oversized?: number[];
  report?: string;
  reportContext?: string;
}

export function selectSections(version: ReviewSnapshot, raw:unknown): ReviewSnapshot {
  if (raw === undefined) {
    if (version.oversized) throw Error("差异过大，请先选择片段分批审查");
    return version;
  }
  const sections = version.sections ?? [];
  if (!Array.isArray(raw) || !raw.length || new Set(raw).size !== raw.length ||
    raw.some(i=>!Number.isSafeInteger(i) || i<0 || i>=sections.length)) throw new Error("请选择有效的审查片段");
  if (raw.some(i=>version.oversized?.includes(i))) throw Error("单个片段超过上限，请拆分后审查");
  if (raw.length === sections.length && !version.oversized) return version;
  if (raw.reduce((n,i)=>n + sections[i].length + 1, -1) > 64000 || raw.length === sections.length)
    throw Error("所选差异过大，请分批审查");
  const scope = [...raw].sort((a,b)=>a-b);
  return {base:version.base,digest:hash(JSON.stringify([version.digest,scope])),scope,
    sections:scope.map(i=>sections[i]),
    diff:scope.map(i=>sections[i]).join("\n")};
}

export function snapshot(dir: string, base = baseline(dir)): ReviewSnapshot {
  return buildSnapshot(dir, base);
}

// A preview can omit oversized bodies, but its digest covers the entire
// working copy. It may never be used for execution without selectSections.
export function previewSnapshot(dir:string,base=baseline(dir)) {
  return buildSnapshot(dir,base,undefined,true);
}

export function snapshotDelivery(dir: string, base: string, report: string, context?: string): ReviewSnapshot {
  return buildSnapshot(dir, base, {report, context});
}

function stableState(dir: string, before: Map<string, string>) {
  const state = JSON.stringify([...before]);
  if (state !== JSON.stringify([...contentMap(dir)])) throw new Error("读取时工作区已变化");
  return state;
}

const secretPattern = /-----BEGIN [\w ]*PRIVATE KEY-----|(?:sk-|ghp_)[A-Za-z0-9_-]{20,}/;

function reportSnapshot(
  dir: string, base: string, before: Map<string, string>, report: string, context?: string,
): ReviewSnapshot {
  if (typeof report !== "string" || !/[^\s\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(report))
    throw new Error("没有可审查的差异，开发者报告为空");
  if (report.length > 64000) throw new Error("开发者报告过长，请缩短至 64000 字符以内");
  if (/\0|\uFFFD|\p{Cs}/u.test(report)) throw new Error("开发者报告包含非文本内容，请提供完整文本");
  if (secretPattern.test(report) || maskAgentInput(report) !== report)
    throw new Error("开发者报告可能包含密钥或敏感内容，请脱敏后重新提交");
  if (context !== undefined && (typeof context !== "string" || !context.trim()))
    throw new Error("报告版本绑定无效，请重新核对");

  // A net-empty diff can hide staged edits undone only in the worktree, a
  // different commit with the same tree, or paths excluded from Git's checks.
  const state = stableState(dir, before);
  if (before.get("#head") !== base || before.size !== 2 ||
      git(dir, "--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none") ||
      git(dir, "ls-files", "-v", "-z").split("\0").some(item => item && !item.startsWith("H ")))
    throw new Error("无法确认工作区和暂存区仍为原始版本，请核对后重审");
  const digest = hash(JSON.stringify(["report", base, state, report, context]));
  return {base, diff:"", report, digest, ...(context === undefined ? {} : {reportContext:context})};
}

function buildSnapshot(dir: string, base: string, delivery?: {report:string; context?:string}, preview=false): ReviewSnapshot {
  const before = contentMap(dir);
  const tracked = git(dir, "diff", "--no-ext-diff", "--no-textconv", "--binary", base, "--");
  const other = git(dir, "ls-files", "-o", "--exclude-standard", "-z").split("\0").filter(Boolean);
  const files = git(dir, "diff", "--name-only", "-z", base, "--").split("\0").concat(other);
  if (files.some(f => /(^|\/)(\.env(?:\..*)?|id_rsa|id_ed25519|.*\.(pem|p12|key))$/i.test(f)))
    throw new Error("包含敏感文件，请移出审查范围");
  const sections = tracked.split(/(?=^diff --git )/m).filter(Boolean).flatMap(file => {
    const [header,...hunks] = file.split(/(?=^@@ -\d)/m);
    return hunks.length ? hunks.map(hunk=>header+hunk) : [file];
  });
  let diff = tracked;
  for (const file of other) {
    const path = join(dir, file);
    if (!before.has(file) || !lstatSync(path).isFile() || !realpathSync(path).startsWith(realpathSync(dir)+sep))
      throw new Error("未跟踪文件已变化，请重新核对");
    const section = "\n# untracked: " + JSON.stringify(file) + "\n" + readFileSync(path, "utf8");
    sections.push(section);
    diff += section;
    if ((!preview && diff.length > 64000) || diff.length > 8 * 1024 * 1024) throw Error("差异过大，请分批审查");
  }
  if (!diff && delivery) return reportSnapshot(dir, base, before, delivery.report, delivery.context);
  if (!diff.trim()) throw new NoReviewDiff("没有可审查的差异");
  if ((!preview && diff.length > 64000) || /GIT binary patch|\0|\uFFFD|^Subproject commit |^[-+]Subproject commit /m.test(diff))
    throw new Error("差异过大或包含非文本内容，请分批审查");
  if (secretPattern.test(diff))
    throw new Error("差异可能包含密钥，请脱敏后再提交");
  const state = stableState(dir, before);
  const digest = hash(JSON.stringify([base,state,diff]));
  if (preview && diff.length > 64000) {
    const oversized:number[] = [];
    const choices = sections.map((part,index)=>{
      if (part.length <= 64000) return part;
      oversized.push(index);
      return part.trimStart().split("\n",1)[0].slice(0,260) + " · " + part.length + " 字符，需拆分";
    });
    return {base,digest,sections:choices,oversized,diff:""};
  }
  return {base,diff,sections,digest};
}

export function assertVersion(dir: string, expected: ReviewSnapshot) {
  if (expected.report !== undefined || expected.reportContext !== undefined) {
    if (typeof expected.report !== "string" || expected.diff !== "" ||
        typeof expected.base !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(expected.base) ||
        expected.scope !== undefined || expected.sections !== undefined)
      throw new Error("报告版本无效，请交还重审");
    const current = snapshotDelivery(dir, expected.base, expected.report, expected.reportContext);
    if (current.report !== expected.report || current.digest !== expected.digest)
      throw new Error("工作区或报告版本已变化，请交还重审");
    return;
  }
  const current = selectSections(previewSnapshot(dir, expected.base), expected.scope);
  if (current.digest !== expected.digest || current.diff !== expected.diff)
    throw new Error("工作区版本已变化，请交还重审");
}

function placeholder(words: string) {
  return /^(?:同意|不同意|无|无证据|同上|待定|暂无|待补充|已解决|已修复|已验证|验证通过|没有问题|不适用)$/u.test(words) ||
    /^(?:已?(?:完成|通过|免测)|失败|断言失败|测试通过|测试失败)$/u.test(words) ||
    /^(?:具体依据|具体处理方式和验证方法|本版文件位置核对结果或撤回原因)$/u.test(words) ||
    /^(?:yes|no|ok|na|none|todo|tbd|null|unknown|fixed|resolved|verified|pass(?:ed)?|fail(?:ed)?|waived|done|approved)$/iu.test(words);
}

// Count visible letters and numbers before compatibility normalization. A
// symbol such as ™ expands to letters, and some invisible fillers are letters.
export function hasReviewEvidence(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2000) return false;
  const visible = value.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "");
  const plain = visible.normalize("NFKC").replace(/\s/gu, "");
  const original = visible.replace(/[^\p{L}\p{N}]/gu, "");
  return plain.length >= 4 && Array.from(original).length >= 2 &&
    !placeholder(original.normalize("NFKC")) && !placeholder(plain.replace(/[^\p{L}\p{N}]/gu, ""));
}

export function resolvedAll(previous: string[], resolved: unknown, ids?:string[]) {
  if (!previous.length && resolved === undefined) return true;
  if (!Array.isArray(resolved) || resolved.length !== previous.length) return false;
  return previous.every((_, i) => resolved.some(item =>
    item?.id === (ids?.[i] ?? "B" + (i + 1)) && hasReviewEvidence(item.evidence)));
}

export const reviewSchema = {
  type:"object", additionalProperties:false,
  required:["verdict","summary","blocking","resolved"],
  properties:{
    verdict:{type:"string",enum:["approved","changes_required","needs_info"]},
    summary:{type:"string"},
    blocking:{type:"array",items:{type:"string",description:"阻塞项，包含文件位置、影响及证据"}},
    resolved:{type:"array",items:{
      type:"object",additionalProperties:false,required:["id","evidence"],
      properties:{id:{type:"string"},evidence:{type:"string"}},
    }},
  },
};

export interface Finding {
  id:string;
  text:string;
  opened:string;
  closed?:{version:string;reviewer:string;evidence:string};
}

export function reconcileFindings(
  previous:Finding[], version:string, reviewer:string, blocking:string[], resolved:unknown,
):Finding[] {
  const ledger = previous.map(finding=>{
    if (finding.closed || blocking.includes(finding.text) || !Array.isArray(resolved)) return finding;
    const match = resolved.filter(item=>item?.id===finding.id);
    const evidence = match.length===1 && hasReviewEvidence(match[0]?.evidence) ? match[0].evidence.trim() : "";
    return evidence ? {...finding,closed:{version,reviewer,evidence}} : finding;
  });
  for (const text of blocking) {
    if (!ledger.some(f=>!f.closed && f.text===text))
      ledger.push({id:"B"+(ledger.length+1),text,opened:version});
  }
  return ledger;
}
