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

export interface ReviewSnapshot { digest: string; diff: string; base: string }
export function snapshot(dir: string, base = baseline(dir)): ReviewSnapshot {
  const before = contentMap(dir);
  const tracked = git(dir, "diff", "--no-ext-diff", "--no-textconv", "--binary", base, "--");
  const other = git(dir, "ls-files", "-o", "--exclude-standard", "-z").split("\0").filter(Boolean);
  const files = git(dir, "diff", "--name-only", "-z", base, "--").split("\0").concat(other);
  if (files.some(f => /(^|\/)(\.env(?:\..*)?|id_rsa|id_ed25519|.*\.(pem|p12|key))$/i.test(f)))
    throw new Error("包含敏感文件，请移出审查范围");
  let diff = tracked;
  for (const file of other) {
    const path = join(dir, file);
    if (!before.has(file) || !lstatSync(path).isFile() || !realpathSync(path).startsWith(realpathSync(dir)+sep))
      throw new Error("未跟踪文件已变化，请重新核对");
    diff += "\n# untracked: " + file + "\n" + readFileSync(path, "utf8");
    if (diff.length > 64000) break;
  }
  if (!diff.trim()) throw new Error("没有可审查的差异");
  if (diff.length > 64000 || /GIT binary patch|\0|\uFFFD|^Subproject commit |^[-+]Subproject commit /m.test(diff))
    throw new Error("差异过大或包含非文本内容，请分批审查");
  if (/-----BEGIN [\w ]*PRIVATE KEY-----|(?:sk-|ghp_)[A-Za-z0-9_-]{20,}/.test(diff))
    throw new Error("差异可能包含密钥，请脱敏后再提交");
  const state = JSON.stringify([...before]);
  if (state !== JSON.stringify([...contentMap(dir)])) throw new Error("读取时工作区已变化");
  return {base, diff, digest:hash(JSON.stringify([base,state,diff]))};
}

export function assertVersion(dir: string, expected: ReviewSnapshot) {
  if (snapshot(dir, expected.base).digest !== expected.digest)
    throw new Error("工作区版本已变化，请交还重审");
}

export function resolvedAll(previous: string[], resolved: unknown) {
  if (!previous.length) return true;
  if (!Array.isArray(resolved) || resolved.length !== previous.length) return false;
  return previous.every((_, i) => resolved.some(item =>
    item?.id === "B" + (i + 1) && typeof item.evidence === "string" && item.evidence.trim().length > 0));
}
