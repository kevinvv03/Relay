import { antigravityModelArgs } from "./antigravitySidecar.js";
import { execFileSync, spawnSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { getAgentManifest } from "./adapters/manifests.js";
import { claudeApp, inspectClaude, isClaude, verifyClaude } from "./nativeClaude.js";
import { checkAgentCompatibility } from "./compatibility.js";
import { nowIso, validText, withDb, withTx, type Data } from "./db.js";
import { logInfo } from "./logger.js";
import { disconnectAntigravity } from "./antigravityAuto.js";
import { bindConversation, inspectAntigravityDesktop } from "./nativeAntigravity.js";
import {
  defaultCodexSocket,
  findBinary,
  inspectCodexDesktop,
  startCodexDaemon,
} from "./nativeCodex.js";
import {
  inspectDeepseekDesktop,
  probeDeepseekCli,
  resolveDeepseekBinary,
  runDeepseekTurn,
} from "./nativeDeepseek.js";
import {
  inspectZcodeDesktop,
  probeZcodeCli,
  resolveZcodeInvocation,
  runZcodeTurn,
  zcodeModelHint,
} from "./nativeZcode.js";
import {
  normalizeProviderBaseUrl,
  validProviderUrl,
  PROVIDER_PRESETS,
  type ApiProtocol,
} from "./providerPresets.js";
import {
  fetchProviderModels,
  probeProviderConnection,
} from "./transports/httpSse.js";
import { parseAcpCommand, probeAcpEndpoint } from "./transports/acp.js";

const responseTests = new Set(["zcode_cli", "zcode_desktop", "deepseek_cli", "deepseek_desktop"]);

const VALID_KINDS = new Set([
  "codex_desktop",
  "codex_cli",
  "claude_cli",
  "claude_desktop",
  "antigravity_desktop",
  "antigravity_cli",
  "zcode_desktop",
  "zcode_cli",
  "deepseek_desktop",
  "deepseek_cli",
  "acp_stdio",
  "openai_compat",
]);

const VALID_PROTOCOLS = new Set<ApiProtocol>([
  "openai_chat",
  "anthropic_messages",
]);

const iconCache = new Map<string, string>();

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function extractAppIconDataUrl(appPath: string): string {
  if (!existsSync(appPath)) return "";
  const directPng = join(appPath, "Contents/Resources/icon.png");
  if (existsSync(directPng)) {
    try {
      const st = statSync(directPng);
      const cacheKey = `${directPng}:${st.mtimeMs}:${st.size}`;
      if (iconCache.has(cacheKey)) return iconCache.get(cacheKey) ?? "";
      // Check stat bounds and PNG magic header before reading into memory.
      if (st.isFile() && st.size > 8 && st.size <= 512 * 1024) {
        const buf = readFileSync(directPng);
        if (buf.subarray(0, 8).equals(PNG_MAGIC)) {
          // Downscale larger icons to 64x64 so IPC payloads stay compact.
          if (st.size > 24 * 1024) {
            const dir = mkdtempSync(join(tmpdir(), "relay-icon-"));
            try {
              const out = join(dir, "icon.png");
              spawnSync("sips", ["-s", "format", "png", "-z", "64", "64", directPng, "--out", out], {
                stdio: ["ignore", "ignore", "ignore"],
                timeout: 5000,
              });
              if (existsSync(out)) {
                const resizedUrl = `data:image/png;base64,${readFileSync(out).toString("base64")}`;
                iconCache.set(cacheKey, resizedUrl);
                return resizedUrl;
              }
            } finally {
              rmSync(dir, { recursive: true, force: true });
            }
          }
          const url = `data:image/png;base64,${buf.toString("base64")}`;
          iconCache.set(cacheKey, url);
          return url;
        }
      }
    } catch {
      /* fall through to icns extraction */
    }
  }
  if (iconCache.has(appPath)) return iconCache.get(appPath) ?? "";
  try {
    const plist = join(appPath, "Contents/Info.plist");
    let iconName = execFileSync("defaults", ["read", plist, "CFBundleIconFile"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    if (!iconName) {
      iconCache.set(appPath, "");
      return "";
    }
    if (!iconName.endsWith(".icns")) iconName += ".icns";
    const icns = join(appPath, "Contents/Resources", iconName);
    if (!existsSync(icns)) {
      iconCache.set(appPath, "");
      return "";
    }
    const dir = mkdtempSync(join(tmpdir(), "relay-icon-"));
    try {
      const out = join(dir, "icon.png");
      spawnSync("sips", ["-s", "format", "png", "-z", "64", "64", icns, "--out", out], {
        stdio: ["ignore", "ignore", "ignore"],
        timeout: 5000,
      });
      if (!existsSync(out)) {
        iconCache.set(appPath, "");
        return "";
      }
      const url = `data:image/png;base64,${readFileSync(out).toString("base64")}`;
      iconCache.set(appPath, url);
      return url;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    iconCache.set(appPath, "");
    return "";
  }
}

export function iconForKind(kind: string): string {
  if (isClaude(kind)) {
    const app = claudeApp();
    return app ? extractAppIconDataUrl(app) : "";
  }
  const candidates =
    kind === "codex_desktop" || kind === "codex_cli"
      ? [
          "/Applications/ChatGPT.app",
          "/Applications/Codex.app",
          join(homedir(), "Applications/ChatGPT.app"),
        ]
      : kind === "antigravity_desktop" || kind === "antigravity_cli"
        ? ["/Applications/Antigravity.app", join(homedir(), "Applications/Antigravity.app")]
        : kind === "zcode_desktop" || kind === "zcode_cli"
          ? ["/Applications/ZCode.app", join(homedir(), "Applications/ZCode.app")]
          : kind === "deepseek_desktop" || kind === "deepseek_cli"
            ? [
                "/Applications/DeepSeek Harness.app",
                join(homedir(), "Applications/DeepSeek Harness.app"),
              ]
            : [];
  for (const app of candidates) {
    if (existsSync(app)) return extractAppIconDataUrl(app);
  }
  return "";
}

function probeCodexCli(binary: string): { status: string; detail: string } {
  const ver = spawnSync(binary, ["--version"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 8000,
  });
  const verLine = (ver.stdout || ver.stderr || "codex").trim().split("\n")[0] ?? "codex";
  if (ver.status !== 0) return { status: "unavailable", detail: `无法运行：${verLine}` };
  const login = spawnSync(binary, ["login", "status"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 8000,
  });
  const loginOut = `${login.stdout ?? ""} ${login.stderr ?? ""}`.trim();
  if (login.status === 0 && loginOut.toLowerCase().includes("logged in")) {
    return { status: "available", detail: `${verLine} · ${loginOut}` };
  }
  return { status: "needs_login", detail: `${verLine} · 请执行 codex login` };
}

function probeAgyCli(binary: string): { status: string; detail: string } {
  const ver = spawnSync(binary, ["--version"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 8000,
  });
  const verLine = (ver.stdout || ver.stderr || "agy").trim().split("\n")[0] ?? "agy";
  if (ver.status !== 0) return { status: "unavailable", detail: `无法运行：${verLine}` };
  return { status: "available", detail: `${verLine} · 已检测到 agy` };
}

export async function detectLocalAgents(dataDir: string): Promise<Data[]> {
  const cxInfo = await inspectCodexDesktop();
  const codexBin = findBinary("codex");
  const cxCli = codexBin
    ? probeCodexCli(codexBin)
    : { status: "unavailable", detail: "未在 PATH 找到 codex" };
  const agInfo = await inspectAntigravityDesktop(dataDir);
  const agyBin = findBinary("agy");
  const agyCli = agyBin
    ? probeAgyCli(agyBin)
    : { status: "unavailable", detail: "未在 PATH 找到 agy" };
  const zcInfo = inspectZcodeDesktop();
  const zcBin = findBinary("zcode");
  const zcCli = zcBin
    ? probeZcodeCli(zcBin)
    : { status: "unavailable", detail: "未在 PATH 找到 zcode" };
  const dsInfo = inspectDeepseekDesktop();
  const dshBin = findBinary("dsh");
  const dsCli = dshBin
    ? probeDeepseekCli(dshBin)
    : { status: "unavailable", detail: "未在 PATH 找到 dsh" };

  return [
    ...(["claude_desktop", "claude_cli"] as const).map(kind => {
      const manifest = getAgentManifest(kind);
      const probe = inspectClaude(kind);
      return { kind, ...probe, name: manifest.label, model: "", mode: manifest.mode,
        capabilities: manifest.capabilities, iconDataUrl: iconForKind(kind),
        compatibility: checkAgentCompatibility(kind, probe.detail) };
    }),
    {
      kind: "codex_desktop",
      mode: "native",
      name: "Codex 原生应用",
      endpoint: cxInfo.endpoint,
      model: "",
      status: cxInfo.status,
      detail: cxInfo.detail,
      found: cxInfo.status === "available" || Boolean((cxInfo.diagnostics as Data)?.appInstalled),
      iconDataUrl: iconForKind("codex_desktop"),
      diagnostics: cxInfo.diagnostics,
      capabilities: getAgentManifest("codex_desktop").capabilities,
      compatibility: checkAgentCompatibility("codex_desktop", String(cxInfo.detail ?? "")),
    },
    {
      kind: "codex_cli",
      mode: "cli",
      name: "Codex CLI",
      endpoint: codexBin ?? "codex",
      model: "",
      status: cxCli.status,
      detail: cxCli.detail,
      found: Boolean(codexBin),
      iconDataUrl: iconForKind("codex_cli"),
      capabilities: getAgentManifest("codex_cli").capabilities,
      compatibility: checkAgentCompatibility("codex_cli", cxCli.detail),
    },
    {
      kind: "antigravity_desktop",
      mode: "native",
      name: "Antigravity 原生应用",
      endpoint: agInfo.endpoint,
      model: "",
      status: agInfo.status,
      detail: agInfo.detail,
      found: agInfo.status === "available" || Boolean((agInfo.diagnostics as Data)?.appInstalled),
      iconDataUrl: iconForKind("antigravity_desktop"),
      diagnostics: agInfo.diagnostics,
      capabilities: getAgentManifest("antigravity_desktop").capabilities,
      compatibility: checkAgentCompatibility("antigravity_desktop", String(agInfo.detail ?? "")),
    },
    {
      kind: "antigravity_cli",
      mode: "cli",
      name: "Antigravity CLI",
      endpoint: agyBin ?? "agy",
      model: "",
      status: agyCli.status,
      detail: agyCli.detail,
      found: Boolean(agyBin),
      iconDataUrl: iconForKind("antigravity_cli"),
      capabilities: getAgentManifest("antigravity_cli").capabilities,
      compatibility: checkAgentCompatibility("antigravity_cli", agyCli.detail),
    },
    {
      kind: "zcode_desktop",
      mode: "native",
      name: "ZCode 原生应用",
      endpoint: String(zcInfo.endpoint),
      model: "",
      status: zcInfo.status === "available" ? "detected" : String(zcInfo.status),
      detail: String(zcInfo.detail),
      found: Boolean((zcInfo.diagnostics as Data)?.appInstalled),
      iconDataUrl: iconForKind("zcode_desktop"),
      diagnostics: zcInfo.diagnostics,
      capabilities: getAgentManifest("zcode_desktop").capabilities,
      compatibility: checkAgentCompatibility(
        "zcode_desktop",
        String((zcInfo.diagnostics as Data)?.appVersion ?? ""),
      ),
    },
    {
      kind: "zcode_cli",
      mode: "cli",
      name: "ZCode CLI",
      endpoint: zcBin ?? "zcode",
      model: "",
      status: zcCli.status === "available" ? "detected" : zcCli.status,
      detail: zcCli.detail,
      found: Boolean(zcBin),
      iconDataUrl: iconForKind("zcode_cli"),
      capabilities: getAgentManifest("zcode_cli").capabilities,
      compatibility: checkAgentCompatibility("zcode_cli", zcCli.detail),
    },
    {
      kind: "deepseek_desktop",
      mode: "native",
      name: "DeepSeek Harness 原生应用",
      endpoint: String(dsInfo.endpoint),
      model: "",
      status: dsInfo.status === "available" ? "detected" : String(dsInfo.status),
      detail: String(dsInfo.detail),
      found: Boolean((dsInfo.diagnostics as Data)?.appInstalled),
      iconDataUrl: iconForKind("deepseek_desktop"),
      diagnostics: dsInfo.diagnostics,
      capabilities: getAgentManifest("deepseek_desktop").capabilities,
      compatibility: checkAgentCompatibility(
        "deepseek_desktop",
        String((dsInfo.diagnostics as Data)?.appVersion ?? ""),
      ),
    },
    {
      kind: "deepseek_cli",
      mode: "cli",
      name: "DeepSeek Harness CLI",
      endpoint: dshBin ?? "dsh",
      model: "",
      status: dsCli.status === "available" ? "detected" : dsCli.status,
      detail: dsCli.detail,
      found: Boolean(dshBin),
      iconDataUrl: iconForKind("deepseek_cli"),
      capabilities: getAgentManifest("deepseek_cli").capabilities,
      compatibility: checkAgentCompatibility("deepseek_cli", dsCli.detail),
    },
  ];
}

function parseModelsJson(raw: string | undefined, fallbackModel: string): string[] {
  const out = new Set<string>();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string" && item.trim()) out.add(item.trim());
        }
      }
    } catch {
      /* ignore corrupt models_json */
    }
  }
  if (fallbackModel.trim()) out.add(fallbackModel.trim());
  return Array.from(out);
}

function rowToAgent(r: {
  id: string;
  name: string;
  kind: string;
  endpoint: string;
  model: string;
  protocol?: string;
  models_json?: string;
  has_secret: number;
  status: string;
  detail: string;
  checked_at: string;
  created_at: string;
}): Data {
  const protocol = VALID_PROTOCOLS.has(r.protocol as ApiProtocol)
    ? (r.protocol as ApiProtocol)
    : "openai_chat";
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    endpoint: r.endpoint,
    model: r.model,
    protocol,
    models: parseModelsJson(r.models_json, r.model),
    hasSecret: Boolean(r.has_secret),
    status: r.status,
    detail: r.detail,
    checkedAt: r.checked_at,
    createdAt: r.created_at,
    iconDataUrl: iconForKind(r.kind),
  };
}

export function listAgents(dataDir: string): Data[] {
  return withDb(dataDir, (db) => {
    const rows = db
      .prepare(
        `SELECT id, name, kind, endpoint, model, protocol, models_json, has_secret, status, detail, checked_at, created_at
         FROM agent_connections ORDER BY created_at ASC`,
      )
      .all() as Array<Parameters<typeof rowToAgent>[0]>;
    return rows.map(rowToAgent);
  });
}

export async function saveAgent(dataDir: string, params: Data): Promise<Data> {
  const kind = String(params.kind ?? "").trim();
  if (!VALID_KINDS.has(kind)) throw new Error("不支持的 Agent 类型");
  const name = validText(params.name, 120).trim();
  let endpoint = String(params.endpoint ?? "").trim();
  const protocol: ApiProtocol = VALID_PROTOCOLS.has(params.protocol as ApiProtocol)
    ? (params.protocol as ApiProtocol)
    : "openai_chat";
  let model = String(params.model ?? "").trim().slice(0, 160);
  const modelsInput = Array.isArray(params.models)
    ? Array.from(
        new Set(
          params.models
            .map((m) => String(m ?? "").trim().slice(0, 160))
            .filter(Boolean),
        ),
      )
    : [];
  if (!model && modelsInput.length > 0) model = modelsInput[0]!;
  if (model && !modelsInput.includes(model)) modelsInput.unshift(model);
  const modelsJson = JSON.stringify(modelsInput);

  const id = String(params.id ?? "").trim() || randomUUID().replaceAll("-", "");
  let status = "unverified";
  let detail = "已保存配置，请点击测试验证";

  if (kind === "openai_compat") {
    if (!validProviderUrl(endpoint)) {
      throw new Error("API 地址必须以 http:// 或 https:// 开头，并包含有效主机名");
    }
    const normalized = normalizeProviderBaseUrl(endpoint, protocol);
    endpoint = normalized.locked ? `${normalized.baseUrl}#` : normalized.baseUrl;
    if (!model) throw new Error("请填写至少一个模型名称");
  } else if (isClaude(kind)) {
    ({ endpoint, status, detail } = inspectClaude(kind, endpoint || "claude"));
  } else if (kind === "codex_desktop") {
    const info = await inspectCodexDesktop(endpoint || defaultCodexSocket());
    endpoint = String(info.endpoint);
    status = String(info.status);
    detail = String(info.detail);
  } else if (kind === "antigravity_desktop") {
    antigravityModelArgs(model);
    const info = await inspectAntigravityDesktop(dataDir);
    endpoint = endpoint || String(info.endpoint);
    status = String(info.status);
    detail = String(info.detail);
  } else if (kind === "codex_cli") {
    const bin = findBinary(endpoint || "codex");
    if (bin) {
      endpoint = bin;
      ({ status, detail } = probeCodexCli(bin));
    } else {
      status = "unavailable";
      detail = `未找到 ${endpoint || "codex"}`;
    }
  } else if (kind === "zcode_desktop") {
    const info = inspectZcodeDesktop(endpoint || undefined);
    endpoint = String(info.endpoint);
    status = String(info.status);
    detail = String(info.detail);
  } else if (kind === "zcode_cli") {
    const raw = endpoint || "zcode";
    const inv = resolveZcodeInvocation(raw);
    if (inv) {
      endpoint = inv.resolvedEndpoint;
      ({ status, detail } = probeZcodeCli(endpoint));
    } else {
      status = "unavailable";
      detail = `未找到合法的 ZCode CLI：${raw}`;
    }
  } else if (kind === "deepseek_desktop") {
    const info = inspectDeepseekDesktop(endpoint || undefined);
    endpoint = String(info.endpoint);
    status = String(info.status);
    detail = String(info.detail);
  } else if (kind === "deepseek_cli") {
    const raw = endpoint || "dsh";
    const bin = resolveDeepseekBinary(raw);
    if (bin) {
      endpoint = bin;
      ({ status, detail } = probeDeepseekCli(endpoint));
    } else {
      status = "unavailable";
      detail = `未找到合法的 DeepSeek Harness CLI（dsh）：${raw}`;
    }
  } else if (kind === "acp_stdio") {
    if (!parseAcpCommand(endpoint)) {
      status = "unavailable";
      detail = `请填写合法的 ACP 启动命令（如 opencode acp）`;
    } else {
      const probe = await probeAcpEndpoint(endpoint);
      status = probe.status;
      detail = probe.detail;
    }
  } else {
    const bin = findBinary(endpoint || "agy");
    if (bin) {
      endpoint = bin;
      ({ status, detail } = probeAgyCli(bin));
    } else {
      status = "unavailable";
      detail = `未找到 ${endpoint || "agy"}`;
    }
  }

  if (responseTests.has(kind) && status === "available") status = "detected";
  const now = nowIso();
  return withTx(dataDir, (db) => {
    const existing = db
      .prepare("SELECT created_at, has_secret, kind, endpoint, model, protocol FROM agent_connections WHERE id = ?")
      .get(id);
    const hasSecret =
      "hasSecret" in params ? (params.hasSecret ? 1 : 0) : (existing?.has_secret ?? 0);
    if (existing && (existing.kind !== kind || existing.endpoint !== endpoint ||
        existing.model !== model || existing.protocol !== protocol || "hasSecret" in params)) {
      db.prepare(`UPDATE groups SET scope_revision=NULL, revision = revision + 1 WHERE id IN
        (SELECT group_id FROM group_members WHERE agent_id = ?)`).run(id);
      db.prepare("UPDATE group_members SET session_id = '' WHERE agent_id = ?").run(id);
      if (isClaude(kind) || isClaude(String(existing.kind))) {
        db.prepare("DELETE FROM direct_bindings WHERE id IN (SELECT id FROM direct_threads WHERE agent_id=?)").run(id);
      }
    }
    db.prepare(
      `INSERT INTO agent_connections
       (id, name, kind, endpoint, model, protocol, models_json, has_secret, status, detail, checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         kind = excluded.kind,
         endpoint = excluded.endpoint,
         model = excluded.model,
         protocol = excluded.protocol,
         models_json = excluded.models_json,
         has_secret = excluded.has_secret,
         status = excluded.status,
         detail = excluded.detail,
         checked_at = excluded.checked_at`,
    ).run(
      id,
      name,
      kind,
      endpoint,
      model,
      protocol,
      modelsJson,
      hasSecret,
      status,
      detail,
      now,
      existing?.created_at ?? now,
    );
    const saved = db
      .prepare(
        `SELECT id, name, kind, endpoint, model, protocol, models_json, has_secret, status, detail, checked_at, created_at
         FROM agent_connections WHERE id = ?`,
      )
      .get(id) as Parameters<typeof rowToAgent>[0];
    return rowToAgent(saved);
  });
}

export function removeAgent(dataDir: string, params: Data): Data {
  const id = validText(params.id, 128).trim();
  withTx(dataDir, (db) => {
    const used = db
      .prepare("SELECT count(*) AS cnt FROM group_members WHERE agent_id = ?")
      .get(id) as { cnt: number };
    if (used.cnt > 0) {
      throw new Error(`该 Agent 正被 ${used.cnt} 个群成员使用，请先解除绑定`);
    }
    const usedDm = db
      .prepare("SELECT count(*) AS cnt FROM direct_threads WHERE agent_id = ?")
      .get(id) as { cnt: number };
    if (usedDm.cnt > 0) {
      throw new Error(`该 Agent 正被 ${usedDm.cnt} 个私聊会话使用，请先删除对应私聊`);
    }
    const removingHost = db.prepare(
      "SELECT 1 FROM agent_connections WHERE id=? AND kind='antigravity_desktop'",
    ).get(id);
    if (removingHost && !db.prepare(
      "SELECT 1 FROM agent_connections WHERE id<>? AND kind='antigravity_desktop'",
    ).get(id)) disconnectAntigravity(dataDir);
    const info = db.prepare("DELETE FROM agent_connections WHERE id = ?").run(id);
    if (info.changes === 0) throw new Error("找不到该 Agent 连接");
  });
  return { removed: true, id };
}

// A version check is enough to add a connection. Only an explicit test runs
// the model. Do not put its raw output or local diagnostics in the database.
async function verifyResponse(kind: string, endpoint: string) {
  const workspacePath = mkdtempSync(join(tmpdir(), "relay-probe-"));
  const marker = String(randomInt(100_000_000, 1_000_000_000));
  // A cold desktop host loads its own system instructions before inference.
  // Keep this budget below the IPC deadline, including the version probe.
  const budget = 60_000;
  const options = {
    workspacePath, endpoint,
    prompt: "Connection test. Do not use tools. Reply only with this number, " +
      "without any other text or formatting:\n\n" + marker,
    signal: AbortSignal.timeout(budget),
    maxTimeoutMs: budget,
  };
  try {
    const result = kind.startsWith("zcode_")
      ? await runZcodeTurn({ ...options, desktop: kind === "zcode_desktop", noTools: true, readOnly: true })
      : await runDeepseekTurn({ ...options, desktop: kind === "deepseek_desktop", readOnly: true });
    if (options.signal.aborted)
      return { status: "error", detail: "模型测试超过 60 秒，请稍后重试" };
    if (result.ok && result.reply.trim() === marker)
      return { status: "available", detail: kind.endsWith("_desktop") ? "已收到桌面引擎的测试回复" : "已收到模型的测试回复" };
    if (result.ok && result.reply.trim())
      return { status: "error", detail: "回复内容与测试要求不一致，请重试或检查所选模型" };
    const detail = result.error?.startsWith("ZCode 尚未选择模型") ? zcodeModelHint(endpoint)
      : kind === "deepseek_desktop" || kind === "zcode_desktop" ? result.error
      : result.error?.startsWith("DeepSeek Harness 缺少模型凭据") ? "请为独立终端配置模型凭据"
      : "未收到预期回复，请在应用中检查模型、网络和授权";
    return { status: "error", detail };
  } finally {
    rmSync(workspacePath, { recursive: true, force: true });
  }
}

export async function testAgent(dataDir: string, params: Data): Promise<Data> {
  const id = validText(params.id, 128).trim();
  const secret = String(params._secret ?? "").trim();
  const row = withDb(dataDir, (db) =>
    db
      .prepare(
        `SELECT id, name, kind, endpoint, model, protocol, models_json, has_secret, status, detail, checked_at, created_at
         FROM agent_connections WHERE id = ?`,
      )
      .get(id),
  ) as Parameters<typeof rowToAgent>[0] | undefined;
  if (!row) throw new Error("找不到该 Agent 连接");

  const protocol: ApiProtocol = VALID_PROTOCOLS.has(row.protocol as ApiProtocol)
    ? (row.protocol as ApiProtocol)
    : "openai_chat";

  let status = "unavailable";
  let detail = "";
  let modelsJson = row.models_json ?? "[]";
  let steps: Array<{ name: string; ok: boolean; detail: string }> | undefined;

  if (isClaude(row.kind)) {
    ({ status, detail } = inspectClaude(row.kind, row.endpoint));
    if (status === "detected" && params.verifyResponse === true)
      ({ status, detail } = await verifyClaude(row.kind, row.endpoint, row.model));
  } else if (row.kind === "codex_desktop") {
    const info = await inspectCodexDesktop(row.endpoint);
    status = String(info.status);
    detail = String(info.detail);
  } else if (row.kind === "antigravity_desktop") {
    const info = await inspectAntigravityDesktop(dataDir);
    status = String(info.status);
    detail = String(info.detail);
  } else if (row.kind === "codex_cli") {
    const bin = findBinary(row.endpoint || "codex");
    ({ status, detail } = bin
      ? probeCodexCli(bin)
      : { status: "unavailable", detail: "未找到 codex" });
  } else if (row.kind === "antigravity_cli") {
    const bin = findBinary(row.endpoint || "agy");
    ({ status, detail } = bin
      ? probeAgyCli(bin)
      : { status: "unavailable", detail: "未找到 agy" });
  } else if (row.kind === "zcode_desktop") {
    const info = inspectZcodeDesktop(row.endpoint);
    status = String(info.status);
    detail = String(info.detail);
  } else if (row.kind === "zcode_cli") {
    ({ status, detail } = probeZcodeCli(row.endpoint || "zcode"));
  } else if (row.kind === "deepseek_desktop") {
    const info = inspectDeepseekDesktop(row.endpoint);
    status = String(info.status);
    detail = String(info.detail);
  } else if (row.kind === "deepseek_cli") {
    ({ status, detail } = probeDeepseekCli(row.endpoint || "dsh"));
  } else if (row.kind === "acp_stdio") {
    const probe = await probeAcpEndpoint(row.endpoint);
    status = probe.status;
    detail = probe.detail;
  } else {
    const probe = await probeProviderConnection({
      endpoint: row.endpoint,
      protocol,
      model: row.model,
      apiKey: secret,
    });
    status = probe.status;
    detail = probe.detail;
    steps = probe.steps;
    if (probe.models.length > 0) {
      const merged = Array.from(
        new Set([
          ...parseModelsJson(row.models_json, row.model),
          ...probe.models,
        ]),
      );
      modelsJson = JSON.stringify(merged);
    }
  }

  if (responseTests.has(row.kind) && status === "available") {
    if (params.verifyResponse === true)
      ({status, detail} = await verifyResponse(row.kind, row.endpoint));
    else status = "detected";
  }

  return withDb(dataDir, (db) => {
    const updatedRow = db.prepare(
      "UPDATE agent_connections SET status = ?, detail = ?, models_json = ?, checked_at = ? WHERE id = ? AND kind = ? AND endpoint = ? AND checked_at = ?",
    ).run(status, detail, modelsJson, nowIso(), id, row.kind, row.endpoint, row.checked_at);
    if (!updatedRow.changes) throw new Error("连接已变更，请重新测试");
    const updated = db
      .prepare(
        `SELECT id, name, kind, endpoint, model, protocol, models_json, has_secret, status, detail, checked_at, created_at
         FROM agent_connections WHERE id = ?`,
      )
      .get(id) as Parameters<typeof rowToAgent>[0];
    const result = rowToAgent(updated);
    if (steps) result.steps = steps;
    return result;
  });
}

export async function agentDispatch(
  dataDir: string,
  method: string,
  params: Data,
): Promise<Data> {
  if (method === "agent.presets") {
    return { presets: PROVIDER_PRESETS };
  }
  if (method === "agent.fetchModels") {
    const endpoint = validText(params.endpoint, 512).trim();
    const protocol: ApiProtocol = VALID_PROTOCOLS.has(params.protocol as ApiProtocol)
      ? (params.protocol as ApiProtocol)
      : "openai_chat";
    const apiKey = String(params.apiKey ?? params._secret ?? "").trim();
    return await fetchProviderModels({ endpoint, protocol, apiKey });
  }
  if (method === "agent.detect") {
    const detected = await detectLocalAgents(dataDir);
    logInfo(
      "agent.detect",
      {
        summary: detected.map((d) => ({
          kind: d.kind,
          status: d.status,
          compatibility: (d.compatibility as Data | undefined)?.level,
        })),
      },
      dataDir,
    );
    return { detected };
  }
  if (method === "agent.list") return { agents: listAgents(dataDir) };
  if (method === "agent.save") return { agent: await saveAgent(dataDir, params) };
  if (method === "agent.remove") return removeAgent(dataDir, params);
  if (method === "agent.test") {
    const agent = await testAgent(dataDir, params);
    logInfo(
      "agent.test",
      { id: agent.id, kind: agent.kind, status: agent.status, detail: agent.detail },
      dataDir,
    );
    return { agent };
  }
  if (method === "agent.startCodexDaemon") return { probe: await startCodexDaemon() };
  if (method === "agent.bindAntigravitySession") {
    return {
      binding: await bindConversation(
        dataDir,
        String(params.conversationId ?? ""),
        String(params.workspacePath ?? ""),
      ),
    };
  }
  throw new Error("不支持的 Agent 操作");
}
