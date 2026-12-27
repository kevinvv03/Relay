import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";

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

export interface ReviewSnapshot {
  digest: string;
  diff: string;
  base: string;
  sections?: string[];
  scope?: number[];
}

export function selectSections(version: ReviewSnapshot, raw:unknown): ReviewSnapshot {
  if (raw === undefined) return version;
  const sections = version.sections ?? [];
  if (!Array.isArray(raw) || !raw.length || new Set(raw).size !== raw.length ||
    raw.some(i=>!Number.isSafeInteger(i) || i<0 || i>=sections.length)) throw new Error("请选择有效的审查片段");
  if (raw.length === sections.length) return version;
  const scope = [...raw].sort((a,b)=>a-b);
  return {base:version.base,digest:hash(JSON.stringify([version.digest,scope])),scope,
    sections:scope.map(i=>sections[i]),
    diff:scope.map(i=>sections[i]).join("\n")};
}
export function snapshot(dir: string, base = baseline(dir)): ReviewSnapshot {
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
    if (diff.length > 64000) break;
  }
  if (!diff.trim()) throw new Error("没有可审查的差异");
  if (diff.length > 64000 || /GIT binary patch|\0|\uFFFD|^Subproject commit |^[-+]Subproject commit /m.test(diff))
    throw new Error("差异过大或包含非文本内容，请分批审查");
  if (/-----BEGIN [\w ]*PRIVATE KEY-----|(?:sk-|ghp_)[A-Za-z0-9_-]{20,}/.test(diff))
    throw new Error("差异可能包含密钥，请脱敏后再提交");
  const state = JSON.stringify([...before]);
  if (state !== JSON.stringify([...contentMap(dir)])) throw new Error("读取时工作区已变化");
  return {base, diff, sections, digest:hash(JSON.stringify([base,state,diff]))};
}

export function assertVersion(dir: string, expected: ReviewSnapshot) {
  if (selectSections(snapshot(dir, expected.base),expected.scope).digest !== expected.digest)
    throw new Error("工作区版本已变化，请交还重审");
}

export function resolvedAll(previous: string[], resolved: unknown, ids?:string[]) {
  if (!previous.length) return true;
  if (!Array.isArray(resolved) || resolved.length !== previous.length) return false;
  return previous.every((_, i) => resolved.some(item =>
    item?.id === (ids?.[i] ?? "B" + (i + 1)) && typeof item.evidence === "string" && item.evidence.trim().length > 0));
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
    const evidence = match.length===1 && typeof match[0]?.evidence==="string" ? match[0].evidence.trim() : "";
    return evidence ? {...finding,closed:{version,reviewer,evidence}} : finding;
  });
  for (const text of blocking) {
    if (!ledger.some(f=>!f.closed && f.text===text))
      ledger.push({id:"B"+(ledger.length+1),text,opened:version});
  }
  return ledger;
}
