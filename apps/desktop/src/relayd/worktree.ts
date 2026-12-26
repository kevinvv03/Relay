import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export interface RunWorktree {
  runId: string;
  repoRoot: string;
  worktreePath: string;
  branchName: string;
}

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function assertSafeId(value: string, label: string): void {
  if (!SAFE_ID_RE.test(value)) {
    throw new Error(`非法的 ${label} 标识`);
  }
}

export function isGitRepository(dir: string): boolean {
  if (!dir || !existsSync(dir)) return false;
  try {
    if (!statSync(dir).isDirectory()) return false;
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Create an isolated git worktree and branch (`relay/<runId>`) for a single run
 * so concurrent or failed agent edits never corrupt the user's primary checkout.
 */
export function createRunWorktree(opts: {
  dataDir: string;
  repoPath: string;
  runId: string;
  baseRef?: string;
}): RunWorktree {
  assertSafeId(opts.runId, "runId");
  if (!isGitRepository(opts.repoPath)) {
    throw new Error("目标目录不是有效的 Git 仓库，无法创建 worktree 隔离环境");
  }
  const repoRoot = realpathSync(resolve(opts.repoPath));
  const worktreesRoot = join(resolve(opts.dataDir), "worktrees");
  mkdirSync(worktreesRoot, { recursive: true, mode: 0o700 });
  const worktreePath = join(worktreesRoot, opts.runId);
  const branchName = `relay/${opts.runId}`;
  const baseRef = opts.baseRef?.trim() || "HEAD";

  execFileSync(
    "git",
    ["worktree", "add", "-b", branchName, worktreePath, baseRef],
    {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 15_000,
    },
  );

  return {
    runId: opts.runId,
    repoRoot,
    worktreePath: realpathSync(worktreePath),
    branchName,
  };
}

export function diffRunWorktree(wt: RunWorktree): string {
  if (!existsSync(wt.worktreePath)) return "";
  return execFileSync("git", ["diff", "HEAD"], {
    cwd: wt.worktreePath,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 10_000,
  });
}

export function removeRunWorktree(wt: RunWorktree, deleteBranch = true): void {
  if (existsSync(wt.worktreePath)) {
    try {
      execFileSync("git", ["worktree", "remove", "--force", wt.worktreePath], {
        cwd: wt.repoRoot,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10_000,
      });
    } catch {
      rmSync(wt.worktreePath, { recursive: true, force: true });
      try {
        execFileSync("git", ["worktree", "prune"], {
          cwd: wt.repoRoot,
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 5_000,
        });
      } catch {
        /* best effort prune */
      }
    }
  }
  if (deleteBranch) {
    try {
      execFileSync("git", ["branch", "-D", wt.branchName], {
        cwd: wt.repoRoot,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 5_000,
      });
    } catch {
      /* branch may already be merged or removed */
    }
  }
}
