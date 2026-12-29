import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { AgentRunResult } from "./adapters/types.js";
import type { InputRecorder } from "./agentInput.js";
import type { Data } from "./db.js";
import { findBinary, readPlistVersion } from "./nativeCodex.js";
import { runAcpSession } from "./transports/acp.js";

const DEFAULT_IDLE_TIMEOUT_MS = 180_000;
const DEFAULT_MAX_TIMEOUT_MS = 900_000;
const MAX_STREAM_BUFFER_BYTES = 2 * 1024 * 1024;
const ACP_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SAFE_DSH_SESSION_RE = /^session-[A-Za-z0-9_-]{4,128}$/;
// Only match explicit session header lines to avoid poisoning sessionId from prose/code.
const EXPLICIT_SESSION_LINE_RE =
  /(?:^|\n)\s*(?:session[_\s-]?id|resumed\s+session)\s*[:=]\s*(session-[A-Za-z0-9_-]{4,128})\b/im;

function appendTail(current: string, chunk: string, limit = MAX_STREAM_BUFFER_BYTES): string {
  const next = current + chunk;
  return next.length > limit ? next.slice(next.length - limit) : next;
}

function buildSanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Never leak relayd's own ELECTRON_RUN_AS_NODE=1 into external dsh launcher.
  delete env.ELECTRON_RUN_AS_NODE;
  const rawNoProxy = env.NO_PROXY || env.no_proxy || "";
  const entries = rawNoProxy
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const host of ["127.0.0.1", "localhost"]) {
    if (!entries.includes(host)) entries.push(host);
  }
  const noProxy = entries.join(",");
  env.NO_PROXY = noProxy;
  env.no_proxy = noProxy;
  return env;
}

function killProcessGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (!proc.pid) return;
  try {
    process.kill(-proc.pid, signal);
  } catch {
    try {
      proc.kill(signal);
    } catch {
      /* process already exited */
    }
  }
}

function isExecutableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function extractDeepseekSessionId(output: string): string {
  const m = output.match(EXPLICIT_SESSION_LINE_RE);
  return m?.[1] && SAFE_DSH_SESSION_RE.test(m[1]) ? m[1] : "";
}

export function findDeepseekApp(): { path: string | null; version: string } {
  for (const candidate of [
    "/Applications/DeepSeek Harness.app",
    join(homedir(), "Applications/DeepSeek Harness.app"),
  ]) {
    if (existsSync(candidate)) {
      return { path: candidate, version: readPlistVersion(candidate) };
    }
  }
  return { path: null, version: "" };
}

export function resolveDeepseekEmbeddedCli(appPath: string | null): string | null {
  if (!appPath) return null;
  const clean = appPath.replace(/\/+$/, "");
  const launcher = join(clean, "Contents/Resources/runtime/cli/bin/dsh");
  return isExecutableFile(launcher) ? launcher : null;
}

export function resolveDeepseekBinary(endpoint: string): string | null {
  const target = endpoint.trim().replace(/\/+$/, "");
  if (!target || target.startsWith("-")) return null;
  if (target.endsWith(".app")) {
    return resolveDeepseekEmbeddedCli(target);
  }
  if (isAbsolute(target)) {
    return isExecutableFile(target) ? target : null;
  }
  const found = findBinary(target);
  return found && isExecutableFile(found) ? found : null;
}

export function probeDeepseekCli(endpoint: string): { status: string; detail: string } {
  const bin = resolveDeepseekBinary(endpoint);
  if (!bin) {
    return { status: "unavailable", detail: `未找到 DeepSeek Harness CLI（dsh）：${endpoint}` };
  }
  const res = spawnSync(bin, ["--version"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 8000,
    env: buildSanitizedEnv(),
  });
  if (res.error) {
    return { status: "unavailable", detail: `无法运行：${res.error.message}` };
  }
  const line = (res.stdout || res.stderr || "").trim().split("\n")[0] ?? "";
  if (res.status !== 0) {
    return { status: "unavailable", detail: `无法运行：${line || `退出码 ${res.status}`}` };
  }
  return {
    status: "available",
    detail: `dsh ${line || "unknown"} · 已检测到，尚未调用模型`,
  };
}

export function inspectDeepseekDesktop(customEndpoint?: string): Data {
  const customClean = customEndpoint?.trim().replace(/\/+$/, "") ?? "";
  const { path: appPath, version: defaultVersion } = findDeepseekApp();
  const targetApp = customEndpoint === undefined ? appPath : customClean;
  if (targetApp && (!isAbsolute(targetApp) || !targetApp.endsWith(".app"))) {
    return {status:"unavailable", endpoint:targetApp, detail:"请选择 DeepSeek Harness 桌面应用", diagnostics:{appInstalled:false}};
  }
  const appVersion =
    targetApp && targetApp === appPath
      ? defaultVersion
      : targetApp && existsSync(targetApp)
        ? readPlistVersion(targetApp)
        : "";
  const embeddedCli = resolveDeepseekEmbeddedCli(targetApp);
  const probe = embeddedCli ? spawnSync(embeddedCli, ["--profile", "acp", "--help"], {
    env: buildSanitizedEnv(), timeout: 8000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }) : null;

  const diagnostics: Data = {
    appInstalled: targetApp !== null && existsSync(targetApp),
    appPath: targetApp ?? "",
    appVersion,
    embeddedCliFound: Boolean(embeddedCli),
    embeddedCliPath: embeddedCli ?? "",
  };

  if (!targetApp || !existsSync(targetApp)) {
    return {
      status: "unavailable",
      endpoint: customClean || "/Applications/DeepSeek Harness.app",
      detail: "未检测到 DeepSeek Harness.app",
      diagnostics,
    };
  }
  if (!embeddedCli) {
    return {
      status: "unavailable",
      endpoint: targetApp,
      detail: `检测到 DeepSeek Harness.app (${appVersion || "未知版本"})，但缺少桌面连接组件`,
      diagnostics,
    };
  }
  if (!probe || probe.status !== 0 || !/\bacp\b/i.test(probe.stdout ?? "")) {
    return {
      status: "unavailable",
      endpoint: targetApp,
      detail: "无法启动 DeepSeek Harness 的桌面连接组件，请检查应用是否完整或更新应用",
      diagnostics,
    };
  }
  return {
    status: "available",
    endpoint: targetApp,
    detail: `DeepSeek Harness ${appVersion || ""} · 已检测到桌面应用，尚未调用模型`,
    diagnostics,
  };
}

export function buildDeepseekHeadlessArgs(opts: {
  sessionId?: string;
  useStdin?: boolean;
  prompt?: string;
}): string[] {
  const args = ["headless"];
  if (opts.sessionId && SAFE_DSH_SESSION_RE.test(opts.sessionId.trim())) {
    args.push("--session-id", opts.sessionId.trim());
  }
  if (opts.useStdin) {
    args.push("-");
  } else if (opts.prompt) {
    args.push("--", opts.prompt);
  }
  return args;
}

// The factory ACP route uses an API key. The account catalog only advertises
// models the signed-in user can access. Never retry a failed prompt elsewhere.
function accountModel(options: unknown): string | undefined {
  if (!Array.isArray(options)) return;
  const model = options.find(option => option?.id === "model");
  if (typeof model?.currentValue !== "string" || !Array.isArray(model.options)) return;
  let selection: unknown;
  try { selection = JSON.parse(model.currentValue); } catch { return; }
  if (!Array.isArray(selection) || selection.length !== 2 || selection[0] !== "deepseek-official" ||
      typeof selection[1] !== "string" || !selection[1]) return;
  const account = model.options.find((option: {group?: string}) => option?.group === "deepseek-account");
  const value = JSON.stringify(["deepseek-account", selection[1]]);
  if (Array.isArray(account?.options) && account.options.some((o: { value?: string }) => o?.value === value))
    return value;
}

function harnessGuidance(error: string): string {
  if (/MISSING_CREDENTIAL|INVALID_CREDENTIAL|no API key|ACCOUNT_SIGN_IN_REQUIRED|sign.in required|unauthorized|invalid api key/i.test(error))
    return "请在 DeepSeek Harness 中登录或检查模型授权，确认可以发送消息后重试";
  if (/timed out|超[过时]/i.test(error)) return "DeepSeek Harness 响应超时，请稍后重试";
  return "DeepSeek Harness 未完成对话，请检查应用中的模型和网络后重试";
}

export async function runDeepseekTurn(opts: {
  desktop?: boolean;
  readOnly?: boolean;
  endpoint: string;
  workspacePath?: string;
  prompt: string;
  systemPrompt?: string;
  sessionId?: string;
  signal: AbortSignal;
  idleTimeoutMs?: number;
  maxTimeoutMs?: number;
  timeoutMs?: number;
  onSpawn?: (proc: ChildProcess | undefined) => void;
  onDelta?: (text: string) => void;
  onInput?: InputRecorder;
}): Promise<AgentRunResult & {promptTimedOut?:true}> {
  if (opts.signal.aborted) {
    return Promise.resolve({ ok: false, reply: "", error: "任务已取消" });
  }
  const target = opts.endpoint.trim().replace(/\/+$/, "");
  const bin = opts.desktop
    ? (isAbsolute(target) && target.endsWith(".app") ? resolveDeepseekEmbeddedCli(target) : null)
    : resolveDeepseekBinary(target);
  if (!bin) {
    return Promise.resolve({
      ok: false,
      reply: "",
      error: opts.desktop ? "未找到 DeepSeek Harness 桌面应用" : `未找到合法的 DeepSeek Harness CLI（dsh）：${opts.endpoint}`,
    });
  }
  const combinedPrompt = opts.systemPrompt?.trim()
    ? `${opts.systemPrompt.trim()}\n\n${opts.prompt}`
    : opts.prompt;
  const cwd =
    opts.workspacePath && existsSync(opts.workspacePath)
      ? opts.workspacePath
      : undefined;
  const safeSession =
    opts.sessionId && (opts.desktop ? ACP_ID : SAFE_DSH_SESSION_RE).test(opts.sessionId.trim())
      ? opts.sessionId.trim()
      : "";
  if (opts.desktop) {
    if (!cwd || !isAbsolute(cwd)) return {ok:false,reply:"",error:"请检查会话的工作目录"};
    if (opts.sessionId && !safeSession) return {ok:false,reply:"",error:"无法继续该应用会话"};
    const result = await runAcpSession({
      command: bin, args: ["--profile", "acp"], cwd,
      prompt: combinedPrompt, sessionId: safeSession, signal: opts.signal,
      onSpawn: opts.onSpawn, onDelta: opts.onDelta, onInput: opts.onInput,
      idleTimeoutMs: opts.idleTimeoutMs, maxTimeoutMs: opts.maxTimeoutMs, timeoutMs: opts.timeoutMs,
      // The host enforces its sandbox. No role may auto-approve escalation.
      readOnly: true,
      profile: {
        env: { DSH_PERMISSION_MODE: opts.readOnly === false ? "workspace-write" : "read-only" },
        sessionId: ACP_ID,
        selectModel: accountModel,
      },
    });
    if (!result.ok || !result.reply) return {
      ok: false, reply: "", error: opts.signal.aborted ? "任务已取消" : harnessGuidance(result.error),
      unconfirmed: opts.readOnly === false && result.unconfirmed,
      ...(result.promptTimedOut && opts.readOnly && !safeSession && !opts.signal.aborted
        ? {promptTimedOut:true} : {}),
    };
    return { ok:true, reply:result.reply, error:"", sessionId:result.sessionId };
  }
  const args = buildDeepseekHeadlessArgs({
    sessionId: safeSession || undefined,
    useStdin: true,
  });
  opts.onInput?.({resumed:Boolean(safeSession), messages:[{role:"user",content:combinedPrompt}]});

  const idleMs = opts.idleTimeoutMs ?? opts.timeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const maxMs = opts.maxTimeoutMs ?? Math.max(idleMs, DEFAULT_MAX_TIMEOUT_MS);

  return new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOutReason = "";
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const child = spawn(bin, args, {
      cwd,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: buildSanitizedEnv(),
    });
    opts.onSpawn?.(child);

    const scheduleKill = (reason?: string) => {
      if (reason && !timedOutReason) timedOutReason = reason;
      killProcessGroup(child, "SIGTERM");
      if (!killTimer) {
        killTimer = setTimeout(() => {
          killProcessGroup(child, "SIGKILL");
        }, 1500);
        killTimer.unref();
      }
    };

    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        scheduleKill(`DeepSeek Harness 空闲超过 ${Math.round(idleMs / 1000)} 秒无输出，已终止`);
      }, idleMs);
      idleTimer.unref();
    };
    resetIdleTimer();

    const maxTimer = setTimeout(() => {
      scheduleKill(
        `DeepSeek Harness 执行超过总时长上限 ${Math.round(maxMs / 1000)} 秒，已终止`,
      );
    }, maxMs);
    maxTimer.unref();

    const onAbort = () => scheduleKill();
    opts.signal.addEventListener("abort", onAbort, { once: true });

    const finish = (result: AgentRunResult) => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(maxTimer);
      if (killTimer) clearTimeout(killTimer);
      opts.signal.removeEventListener("abort", onAbort);
      opts.onSpawn?.(undefined);
      resolvePromise(result);
    };

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      resetIdleTimer();
      stdout = appendTail(stdout, chunk);
      // Pass cumulative stdout to match chat.ts / direct.ts replacement delta contract.
      opts.onDelta?.(stdout);
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      resetIdleTimer();
      stderr = appendTail(stderr, chunk);
    });

    child.on("error", (err) => {
      finish({
        ok: false,
        reply: stdout.trim(),
        error: `启动 DeepSeek Harness 失败：${err.message}`,
      });
    });

    child.on("close", (code) => {
      if (opts.signal.aborted) {
        return finish({ ok: false, reply: stdout.trim(), error: "任务已取消" });
      }
      if (timedOutReason) {
        return finish({ ok: false, reply: stdout.trim(), error: timedOutReason });
      }
      const reply = stdout.trim();
      const detectedSession =
        extractDeepseekSessionId(stderr) || extractDeepseekSessionId(stdout);
      if (code === 0 && reply) {
        return finish({
          ok: true,
          reply,
          error: "",
          sessionId: detectedSession || safeSession || undefined,
        });
      }
      if (stderr.includes("MISSING_CREDENTIAL")) {
        return finish({ok:false,reply,error:"DeepSeek Harness 缺少模型凭据，请在宿主的模型设置中检查授权。"});
      }
      const errDetail = stderr.trim().split("\n").slice(-5).join("\n");
      return finish({
        ok: false,
        reply,
        error:
          errDetail ||
          (code === 0
            ? "DeepSeek Harness 未返回有效文本结果"
            : `DeepSeek Harness 退出码 ${code}`),
      });
    });

    child.stdin?.on("error", () => undefined);
    child.stdin?.end(combinedPrompt, "utf8");
  });
}
