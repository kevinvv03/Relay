import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { runZcodeAppServer, ZCODE_DESKTOP_MODEL_HINT } from "./zcodeAppServer.js";
import type { AgentRunResult } from "./adapters/types.js";
import type { InputRecorder } from "./agentInput.js";
import type { Data } from "./db.js";
import { findBinary, readPlistVersion } from "./nativeCodex.js";

const DEFAULT_IDLE_TIMEOUT_MS = 180_000;
const DEFAULT_MAX_TIMEOUT_MS = 900_000;
const MAX_STREAM_BUFFER_BYTES = 2 * 1024 * 1024;
const SAFE_ZCODE_SESSION_RE = /^sess_[A-Za-z0-9_-]{4,128}$/;
// Only match explicit session header lines to avoid poisoning sessionId from model prose/code.
const EXPLICIT_SESSION_LINE_RE =
  /(?:^|\n)\s*(?:session[_\s-]?id|resumed\s+session)\s*[:=]\s*(sess_[A-Za-z0-9_-]{4,128})\b/im;

function appendTail(current: string, chunk: string, limit = MAX_STREAM_BUFFER_BYTES): string {
  const next = current + chunk;
  return next.length > limit ? next.slice(next.length - limit) : next;
}

function buildSanitizedEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Never leak relayd's own ELECTRON_RUN_AS_NODE=1 into unrelated child CLI processes.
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
  if (extra) Object.assign(env, extra);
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

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function zcodeModelHint(endpoint: string) {
  const desktop = /\.app(?:\/Contents\/Resources\/glm\/zcode\.cjs)?\/?$/.test(endpoint.trim());
  return desktop
    ? ZCODE_DESKTOP_MODEL_HINT
    : "CLI 未选模型。请在 ZCode 终端使用 /model 选择模型后重试";
}

export function extractZcodeSessionId(output: string): string {
  const m = output.match(EXPLICIT_SESSION_LINE_RE);
  return m?.[1] && SAFE_ZCODE_SESSION_RE.test(m[1]) ? m[1] : "";
}

export function findZcodeApp(): { path: string | null; version: string } {
  for (const candidate of [
    "/Applications/ZCode.app",
    join(homedir(), "Applications/ZCode.app"),
  ]) {
    if (existsSync(candidate)) {
      return { path: candidate, version: readPlistVersion(candidate) };
    }
  }
  return { path: null, version: "" };
}

export function resolveZcodeEmbeddedCli(appPath: string | null): string | null {
  if (!appPath || !isAbsolute(appPath) || !/\.app\/*$/.test(appPath)) return null;
  const clean = appPath.replace(/\/+$/, "");
  const script = join(clean, "Contents/Resources/glm/zcode.cjs");
  return isRegularFile(script) ? script : null;
}

export function resolveZcodeInvocation(endpoint: string): {
  command: string;
  baseArgs: string[];
  envExtra?: Record<string, string>;
  resolvedEndpoint: string;
} | null {
  const target = endpoint.trim().replace(/\/+$/, "");
  if (!target || target.startsWith("-")) return null;

  // Accept .app bundle (resolving its embedded Contents/Resources/glm/zcode.cjs).
  if (target.endsWith(".app")) {
    const scriptPath = resolveZcodeEmbeddedCli(target);
    if (!scriptPath) return null;
    const nodeBin = findBinary("node");
    const provider = join(target,"Contents/Resources/config/provider/zcode-builtin.json");
    const envExtra: Record<string,string> = {};
    if (!process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE?.trim() && isRegularFile(provider)) {
      envExtra.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = provider;
    }
    if (nodeBin) {
      return { command: nodeBin, baseArgs: [scriptPath], resolvedEndpoint: target, envExtra };
    }
    return {
      command: process.execPath,
      baseArgs: [scriptPath],
      envExtra: { ...envExtra, ELECTRON_RUN_AS_NODE: "1" },
      resolvedEndpoint: target,
    };
  }

  // Only allow direct JS script execution for explicit absolute paths named zcode.cjs/zcode.js.
  if (target.endsWith(".cjs") || target.endsWith(".js")) {
    if (!isAbsolute(target)) return null;
    const resolved = resolve(target);
    const lower = resolved.toLowerCase();
    if (
      !lower.endsWith("/zcode.cjs") &&
      !lower.endsWith("/zcode.js")
    ) {
      return null;
    }
    if (!isRegularFile(resolved)) return null;
    const nodeBin = findBinary("node");
    if (nodeBin) {
      return { command: nodeBin, baseArgs: [resolved], resolvedEndpoint: resolved };
    }
    return {
      command: process.execPath,
      baseArgs: [resolved],
      envExtra: { ELECTRON_RUN_AS_NODE: "1" },
      resolvedEndpoint: resolved,
    };
  }

  const bin = isAbsolute(target) ? (isExecutableFile(target) ? target : null) : findBinary(target);
  if (!bin || !isExecutableFile(bin)) return null;
  return { command: bin, baseArgs: [], resolvedEndpoint: bin };
}

export function probeZcodeCli(endpoint: string): { status: string; detail: string } {
  const inv = resolveZcodeInvocation(endpoint);
  if (!inv) {
    return { status: "unavailable", detail: `未找到 ZCode CLI：${endpoint}` };
  }
  const res = spawnSync(inv.command, [...inv.baseArgs, "--version"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 8000,
    env: buildSanitizedEnv(inv.envExtra),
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
    detail: `zcode ${line || "unknown"} · 已检测到，尚未调用模型`,
  };
}

export function inspectZcodeDesktop(customEndpoint?: string): Data {
  // Never silently replace a malformed user-supplied endpoint with the system app.
  const endpoint = customEndpoint === undefined
    ? findZcodeApp().path ?? "/Applications/ZCode.app"
    : customEndpoint.trim().replace(/\/+$/, "");
  const installed = isAbsolute(endpoint) && endpoint.endsWith(".app") && existsSync(endpoint);
  const appVersion = installed ? readPlistVersion(endpoint) : "";
  const script = installed ? resolveZcodeEmbeddedCli(endpoint) : null;
  const diagnostics = {
    appInstalled: installed, appPath: endpoint, appVersion,
    embeddedCliFound: Boolean(script), embeddedCliPath: script ?? "",
  };
  const result = (status: string, detail: string) => ({ status, detail, endpoint, diagnostics });
  if (!installed) return result("unavailable", "请指定本机 ZCode.app 的完整应用路径");
  if (!script) return result("unavailable", "ZCode.app 缺少内置桌面引擎，请检查应用安装");
  if (probeZcodeCli(endpoint).status !== "available")
    return result("unavailable", "无法启动 ZCode 桌面引擎，请检查应用安装和运行环境");
  return result("available", `ZCode.app ${appVersion} · 已检测到桌面引擎，尚未调用模型`);
}

export function buildZcodeCommandArgs(opts: {
  prompt: string;
  cwd?: string;
  readOnly?: boolean;
  sessionId?: string;
}): string[] {
  // Neutralize leading '-' so CLI option parsers never interpret prompt text as flags.
  const safePrompt = opts.prompt.startsWith("-") ? ` ${opts.prompt}` : opts.prompt;
  const args = ["-p", safePrompt, "--no-color", "--surface", "desktop"];
  args.push("--mode", opts.readOnly ? "plan" : "edit");
  if (opts.cwd && opts.cwd.trim() && !opts.cwd.trim().startsWith("-")) {
    args.push("--cwd", opts.cwd.trim());
  }
  if (opts.sessionId && SAFE_ZCODE_SESSION_RE.test(opts.sessionId.trim())) {
    args.push("--resume", opts.sessionId.trim());
  }
  return args;
}

export function runZcodeTurn(opts: {
  desktop?: boolean;
  noTools?: boolean;
  endpoint: string;
  workspacePath?: string;
  prompt: string;
  systemPrompt?: string;
  readOnly?: boolean;
  sessionId?: string;
  signal: AbortSignal;
  idleTimeoutMs?: number;
  maxTimeoutMs?: number;
  timeoutMs?: number;
  onSpawn?: (proc: ChildProcess | undefined) => void;
  onDelta?: (text: string) => void;
  onInput?: InputRecorder;
}): Promise<AgentRunResult> {
  if (opts.signal.aborted) {
    return Promise.resolve({ ok: false, reply: "", error: "任务已取消" });
  }
  if (opts.desktop) {
    const endpoint = opts.endpoint.trim().replace(/\/+$/, "");
    const inv = resolveZcodeEmbeddedCli(endpoint) && resolveZcodeInvocation(endpoint);
    const cwd = opts.workspacePath;
    if (!inv || !cwd || !isAbsolute(cwd) || !existsSync(cwd)) {
      return Promise.resolve({ ok: false, reply: "", error: inv
        ? "ZCode 桌面引擎需要有效的工作目录" : "未找到可用的 ZCode.app 桌面引擎" });
    }
    return runZcodeAppServer({
      ...opts, cwd, command: inv.command, args: inv.baseArgs,
      env: buildSanitizedEnv(inv.envExtra), killProcessGroup,
      idleMs: opts.idleTimeoutMs ?? opts.timeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
      maxMs: opts.maxTimeoutMs ?? DEFAULT_MAX_TIMEOUT_MS,
    });
  }
  const inv = resolveZcodeInvocation(opts.endpoint);
  if (!inv) {
    return Promise.resolve({
      ok: false,
      reply: "",
      error: `未找到合法的 ZCode 可执行入口：${opts.endpoint}`,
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
    opts.sessionId && SAFE_ZCODE_SESSION_RE.test(opts.sessionId.trim())
      ? opts.sessionId.trim()
      : "";
  const args = [
    ...inv.baseArgs,
    ...buildZcodeCommandArgs({
      prompt: combinedPrompt,
      cwd,
      readOnly: opts.readOnly,
      sessionId: safeSession || undefined,
    }),
  ];
  // -p includes the protective space for flag-like prompts.
  opts.onInput?.({resumed:Boolean(safeSession), messages:[{role:"user",content:args[args.indexOf("-p")+1]}]});

  const idleMs = opts.idleTimeoutMs ?? opts.timeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const maxMs = opts.maxTimeoutMs ?? Math.max(idleMs, DEFAULT_MAX_TIMEOUT_MS);

  return new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOutReason = "";
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const child = spawn(inv.command, args, {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: buildSanitizedEnv(inv.envExtra),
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
        scheduleKill(`ZCode 空闲超过 ${Math.round(idleMs / 1000)} 秒无输出，已终止`);
      }, idleMs);
      idleTimer.unref();
    };
    resetIdleTimer();

    const maxTimer = setTimeout(() => {
      scheduleKill(`ZCode 执行超过总时长上限 ${Math.round(maxMs / 1000)} 秒，已终止`);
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
        error: `启动 ZCode 失败：${err.message}`,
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
      const detectedSession = extractZcodeSessionId(stderr) || extractZcodeSessionId(stdout);
      if (code === 0 && reply) {
        return finish({
          ok: true,
          reply,
          error: "",
          sessionId: detectedSession || safeSession || undefined,
        });
      }
      if (stderr.includes("Select a model before sending a message")) {
        return finish({ok:false,reply,error:"ZCode 尚未选择模型。"+zcodeModelHint(opts.endpoint)});
      }
      const errDetail = stderr.trim().split("\n").slice(-5).join("\n");
      return finish({
        ok: false,
        reply,
        error: errDetail || (code === 0 ? "ZCode 未返回有效文本结果" : `ZCode 退出码 ${code}`),
      });
    });
  });
}
