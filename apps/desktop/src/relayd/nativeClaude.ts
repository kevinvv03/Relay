import { execFile, spawn, spawnSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { AgentRunResult } from "./adapters/types.js";
import type { InputRecorder } from "./agentInput.js";
import { findBinary } from "./nativeCodex.js";

export type ClaudeKind = "claude_cli" | "claude_desktop";
export function isClaude(kind: string): kind is ClaudeKind {
  return kind === "claude_cli" || kind === "claude_desktop";
}

const requiredFlags = ["--safe-mode", "--tools", "--no-session-persistence",
  "--session-id", "--resume", "--strict-mcp-config", "--disable-slash-commands"];
const sessionPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const execute = promisify(execFile);
const failure = (error: string): AgentRunResult => ({ ok: false, reply: "", error });

export function claudeApp(): string | undefined {
  return ["/Applications/Claude.app", join(homedir(), "Applications/Claude.app")]
    .find(path => existsSync(join(path, "Contents/MacOS/Claude")));
}

function cliPath(path: string) {
  if (path === "claude") return findBinary(path);
  // findBinary falls back to PATH by basename. Never substitute a custom endpoint.
  return isAbsolute(path) && findBinary(path) === path ? path : null;
}

function cliEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

export function inspectClaude(kind: ClaudeKind, path = "claude") {
  const bin = cliPath(path);
  const app = kind === "claude_desktop" ? claudeApp() : undefined;
  const endpoint = bin ?? path;
  const found = kind === "claude_desktop" ? Boolean(app) : Boolean(bin);
  const unavailable = (detail: string) => ({ status: "unavailable", detail, endpoint, found });
  if (kind === "claude_desktop" && !app) return unavailable("未找到 Claude.app，请先安装桌面应用");
  if (!bin) return unavailable("自动对话需要 Claude Code，请安装或填写 CLI 的绝对路径");
  const probe = (arg: string) => spawnSync(bin, [arg], {
    env: cliEnv(), timeout: 4000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  });
  const version = probe("--version");
  const number = version.stdout?.match(/^(\d+\.\d+\.\d+)\b.*Claude Code/i)?.[1];
  if (version.status !== 0 || !number) return unavailable("无法识别 Claude Code，请检查 CLI 路径");
  const help = probe("--help");
  if (help.status !== 0 || !requiredFlags.every(flag => help.stdout?.includes(flag))) {
    return unavailable("Claude Code 缺少隔离或会话参数，请更新 CLI");
  }
  const mode = !app ? "尚未调用模型" : help.stdout.includes("--desktop")
    ? "可移交桌面 Code，需订阅账号" : "桌面 Code 中用 /resume 接续";
  return { status: "detected", detail: "Claude Code " + number + " · " + mode, endpoint, found };
}

function diagnostic(raw: string) {
  if (/authentication_failed|not logged in|invalid api key|unauthorized|please run .*login|401\b/i.test(raw))
    return "请在终端登录 Claude Code（claude auth login）或检查其服务商凭据";
  if (/rate_limit|usage limit|billing_error|quota|credit balance|429\b/i.test(raw))
    return "Claude Code 额度不足或请求受限，请检查账户和配额";
  if (/session .*not found|no conversation found|session .*in use/i.test(raw))
    return "Claude Code 会话不可用，请结束占用或创建新对话";
  if (/unknown option|invalid option/i.test(raw)) return "Claude Code 不支持所需参数，请更新 CLI";
  if (/model_not_found|model .*not found/i.test(raw)) return "请检查 Claude Code 所选模型";
  return "Claude Code 未返回有效结果，请检查 CLI 登录、网络和所选模型";
}

// Only use the final result envelope. Do not persist stderr, tool output or raw provider errors.
function decode(stdout: string, stderr: string, code: number | null, expected: string): AgentRunResult {
  let result;
  try { result = JSON.parse(stdout); }
  catch { return failure(diagnostic(stderr)); }
  if (code !== 0 || result?.type !== "result" || result.subtype !== "success" || result.is_error !== false)
    return failure(diagnostic(stdout + stderr));
  if (expected && result.session_id !== expected) return failure("Claude Code 返回的会话与本次请求不符");
  if (result.stop_reason === "max_tokens" || result.permission_denials?.length)
    return failure("Claude Code 未完成任务，请检查输出长度和工具权限");
  if (typeof result.result !== "string" || !result.result.trim()) return failure("Claude Code 未返回文本");
  return { ok: true, reply: result.result.trim(), error: "", sessionId: expected || undefined };
}

type Turn = {
  kind: ClaudeKind; endpoint: string; workspacePath: string;
  prompt: string; systemPrompt?: string; model?: string;
  write?: boolean; ephemeral?: boolean; sessionId?: string;
  signal: AbortSignal; maxTimeoutMs?: number; onInput?: InputRecorder;
};

export async function runClaudeTurn(opts: Turn): Promise<AgentRunResult & { unconfirmed?: boolean }> {
  if (opts.signal.aborted) return failure("任务已取消");
  if (opts.kind === "claude_desktop" && !claudeApp()) return failure("未找到 Claude.app");
  const bin = cliPath(opts.endpoint);
  if (!bin) return failure("未找到 Claude Code CLI");
  if (!isAbsolute(opts.workspacePath)) return failure("Claude Code 需要独立工作目录");
  const resume = !opts.ephemeral && opts.sessionId;
  if (resume && !sessionPattern.test(resume)) return failure("Claude Code 会话标识无效");
  const session = opts.ephemeral ? "" : resume || randomUUID();
  const args = [
    "--print", "--output-format", "json", "--safe-mode", "--setting-sources", "user",
    "--disable-slash-commands", "--strict-mcp-config", "--disallowedTools", "mcp__*",
    "--tools", opts.write ? "Read,Glob,Grep,Edit,Write" : "",
    "--permission-mode", opts.write ? "acceptEdits" : "dontAsk",
    ...(session ? [resume ? "--resume" : "--session-id", session] : ["--no-session-persistence"]),
  ];
  if (opts.model) {
    if (opts.model.startsWith("-") || opts.model.includes("\0")) return failure("Claude Code 模型名称无效");
    args.push("--model", opts.model);
  }
  const input = [opts.systemPrompt, opts.prompt].filter(Boolean).join("\n\n");
  opts.onInput?.({model:opts.model, resumed:Boolean(resume), messages:[{role:"user",content:input}]});
  return new Promise(resolve => {
    const child = spawn(bin, args, {
      cwd: opts.workspacePath, env: cliEnv(), stdio: "pipe", detached: true,
    });
    let stdout = "", stderr = "", stopped = "";
    let killTimer: NodeJS.Timeout | undefined;
    function kill(signal: NodeJS.Signals) {
      if (!child.pid) return;
      try { process.kill(-child.pid, signal); }
      catch { child.kill(signal); }
    }
    function stop(reason: string) {
      if (stopped) return;
      stopped = reason;
      kill("SIGTERM");
      killTimer = setTimeout(() => kill("SIGKILL"), 1500);
    }
    const abort = () => stop("任务已取消");
    opts.signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => stop("Claude Code 超时，请稍后重试"), opts.maxTimeoutMs ?? 900_000);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (stopped) return;
      stdout += chunk;
      if (stdout.length > 2_097_152) stop("Claude Code 输出超过上限");
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-8192);
    });
    child.on("error", () => stop("无法启动 Claude Code"));
    child.once("close", code => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      opts.signal.removeEventListener("abort", abort);
      const result = stopped ? failure(stopped) : decode(stdout, stderr, code, session);
      if (opts.write && child.pid && (stopped || code === null)) {
        resolve({ ...result, unconfirmed: true });
      } else resolve(result);
    });
    child.stdin.on("error", () => { /* The exit status carries the error. */ });
    child.stdin.end(input);
  });
}

export async function verifyClaude(kind: ClaudeKind, endpoint: string, model: string) {
  const workspacePath = mkdtempSync(join(tmpdir(), "relay-claude-"));
  try {
    const marker = String(randomInt(100_000_000, 1_000_000_000));
    const result = await runClaudeTurn({
      kind, endpoint, workspacePath, model, ephemeral: true,
      prompt: "Reply with only this number, no extra text or formatting. " + marker,
      signal: new AbortController().signal, maxTimeoutMs: 60_000,
    });
    if (!result.ok) return { status: "error", detail: result.error };
    if (result.reply !== marker) return { status: "error", detail: "回复与验证要求不一致，请重试" };
    return { status: "available", detail: kind === "claude_desktop"
      ? "Claude Code 已响应，桌面接续需在对话中操作" : "已收到 Claude Code 的测试回复" };
  } finally {
    rmSync(workspacePath, { recursive: true, force: true });
  }
}

// Desktop is interactive only. Never pass a prompt to --desktop or use --continue.
export function desktopCommand(cli: string, app: string, session: string, help: string) {
  return help.includes("--desktop")
    ? { bin: cli, args: ["--desktop", "--resume", session], manual: false }
    : { bin: "/usr/bin/open", args: [app], manual: true };
}

export async function openClaudeDesktop(endpoint: string, session: string, cwd: string) {
  const bin = cliPath(endpoint);
  const app = claudeApp();
  if (!app || !bin || !sessionPattern.test(session)) throw Error("请检查 Claude 桌面应用、CLI 与会话状态");
  const options = { cwd, env: cliEnv(), timeout: 8000 };
  const help = await execute(bin, ["--help"], options).catch(() => null);
  if (!help) throw Error("无法运行 Claude Code");
  const command = desktopCommand(bin, app, session, help.stdout);
  const result = await execute(command.bin, command.args, options).catch(() => null);
  if (!result) throw Error(command.manual ? "无法打开 Claude.app" : "无法移交，请确认 Claude 订阅登录和会话状态");
  return command.manual ? { manual: true, session } : { manual: false };
}
