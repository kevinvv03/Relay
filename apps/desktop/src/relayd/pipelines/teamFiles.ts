import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export interface TeamFile {
  path: string;
  sizeBytes: number;
  digest: string;
}

const MAX_BYTES = 64_000;

// Only the changed, preassigned deliverables are review inputs. Never follow a
// path mentioned in a worker's reply or send the rest of the workspace diff.
function readOutput(workspace: string, path: string) {
  if (!workspace || ["#head","#index"].includes(path) || isAbsolute(path) || /[\\:\p{Cc}]/u.test(path) ||
      path.split("/").some(p => !p || p.startsWith(".") || /^(?:id_rsa|id_ed25519|.+\.(pem|p12|key))$/i.test(p)))
    throw Error("请使用工作区内的非敏感相对路径");
  let file = realpathSync(workspace);
  for (const part of path.split("/")) {
    file = join(file, part);
    if (lstatSync(file, {throwIfNoEntry:false})?.isSymbolicLink())
      throw Error("文件交付不支持符号链接");
  }
  const stat = lstatSync(file, {throwIfNoEntry:false});
  if (!stat) return undefined;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES || realpathSync(file) !== file)
    throw Error("无法核验交付文件，请检查文件类型、大小和路径");
  const data = readFileSync(file);
  const content = data.toString("utf8");
  if (/\0|\uFFFD|-----BEGIN [\w ]*PRIVATE KEY-----|(?:sk-|ghp_)[A-Za-z0-9_-]{20,}/.test(content))
    throw Error("文件可能包含密钥或非文本内容，请检查后重新发起");
  const revision = {path, sizeBytes:data.length, digest:createHash("sha256").update(data).digest("hex")};
  return {revision, content};
}

export function beforeWriting(workspace: string, paths: string[]) {
  return paths.map(path => ({path, digest:readOutput(workspace, path)?.revision.digest}));
}

export type FileBaseline = ReturnType<typeof beforeWriting>;

// A missing snapshot is only expected in a plain document directory. Don't
// downgrade a Git worktree with unreadable, oversized or unsupported changes.
export function checkFileScope(workspace: string, snapshot: Map<string, string> | null) {
  if (snapshot) return;
  const git = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd:workspace, stdio:"ignore", timeout:10000,
  });
  if (git.status === 0 || git.status === null || existsSync(join(workspace, ".git")))
    throw Error("无法完整获取 Git 工作区快照，请先核对后再发起文件任务");
}

export function planFiles(
  workspace: string, paths: string[], body: string, snapshot: Map<string, string> | null, withMaterials = false,
) {
  if (!paths.length) return [];
  checkFileScope(workspace, snapshot);
  const baseline = beforeWriting(workspace, paths);
  for (const {path,digest} of baseline) {
    if (snapshot?.has(path)) throw Error("分工涉及未提交或未跟踪文件，请先核对：" + path);
    // Context may suggest filenames. Only today's authored brief authorizes
    // a path; even a new file must be named when using historical material.
    if (withMaterials || digest) {
      const escaped = path.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&");
      const named = new RegExp("(?:^|[\\s\x60'\"“‘(（:：,，])" + escaped + "(?=$|[\\s\x60'\"”’）)。，,])", "u");
      if (!named.test(body))
        throw Error((withMaterials ? "附带群决策或交付原件时，请在当前正文中明确写出文件相对路径：" :
          "修改已有文件前，请在需求中明确写出相对路径：") + path);
    }
  }
  if (snapshot) {
    checkStagedFiles(workspace, paths);
    const existing = baseline.filter(f => f.digest).map(f => f.path);
    if (existing.length && spawnSync("git", ["--literal-pathspecs", "ls-files", "--error-unmatch", "--", ...existing],
      { cwd:workspace, stdio:"ignore", timeout:10000 }).status !== 0)
      throw Error("不能覆盖未跟踪或被忽略的文件");
  }
  return baseline;
}

// A staged deletion has no worktree digest. Check every assigned path,
// including missing files, both at planning and after a claim or a pause.
export function checkStagedFiles(workspace: string, paths: string[]) {
  if (paths.length && spawnSync("git",
    ["--literal-pathspecs", "diff", "--cached", "--quiet", "HEAD", "--", ...paths],
    { cwd:workspace, stdio:"ignore", timeout:10000 }).status !== 0)
    throw Error("不能修改存在暂存变更或无法核验的文件");
}

// A dependency-only recheck may retain every file. The task reducer also
// verifies the prior digests, updated inputs and the worker's justification.
export function writtenFiles(workspace: string, before: FileBaseline, revision: boolean | "dependency" = false): TeamFile[] {
  const files = before.map(({path, digest}) => {
    const output = readOutput(workspace, path);
    if (!output?.content.trim() || (!revision && output.revision.digest === digest))
      throw Error("未检测到应交付的文件改动：" + path);
    return output.revision;
  });
  if (revision === true && files.length && files.every((f,i) => f.digest === before[i].digest))
    throw Error("返修未更新任何交付文件");
  return files;
}

export function verifiedFiles(workspace: string, files: TeamFile[]) {
  if (files.reduce((size,file) => size + file.sizeBytes, 0) > MAX_BYTES)
    throw Error("交付文件总量超过 64 KB，请分批核验");
  return files.map(file => {
    const output = readOutput(workspace, file.path);
    if (!output || output.revision.digest !== file.digest)
      throw Error("交付文件已变化，请核对后重新发起：" + file.path);
    return {path:file.path, content:output.content};
  });
}
