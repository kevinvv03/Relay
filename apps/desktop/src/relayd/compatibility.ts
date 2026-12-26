import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentKind, CompatibilityReport, CompatibilityRule } from "./adapters/types.js";

type CompatMatrix = Partial<Record<AgentKind, CompatibilityRule[]>>;

const DEFAULT_MATRIX: CompatMatrix = {
  codex_desktop: [
    {
      version: "0.180.0",
      level: "verified",
      note: "已通过打包版 Relay.app App Server 握手与真实对话 E2E（RELAY_NATIVE_E2E_OK）",
    },
  ],
  codex_cli: [
    {
      version: "0.179.0",
      level: "verified",
      note: "已在隔离 Git 仓库通过修改、测试、只读审查自动交接与验收",
    },
  ],
  antigravity_desktop: [
    {
      version: "2.43.1",
      level: "verified",
      note: "已验证宿主 Sidecar、群聊重启续聊、私聊、隔离工作树编码与 Codex 独审",
    },
    {
      version: "2.42.0",
      level: "observed",
      note: "已观察到宿主提供的 Sidecar agentapi",
    },
  ],
  antigravity_cli: [],
  zcode_desktop: [
    {
      version: "4.1.2",
      level: "observed",
      note: "已在本机检测到 ZCode.app 与内置 zcode.cjs，待执行真实对话闭环验证",
    },
  ],
  zcode_cli: [
    {
      version: "0.18.3",
      level: "observed",
      note: "已验证 --version 与 --help 参数契约，待执行真实对话闭环验证",
    },
  ],
  deepseek_desktop: [
    {
      version: "0.3.0-rc.3",
      level: "observed",
      note: "已在本机检测到 DeepSeek Harness.app (0.3.0-rc.3) 与内置 dsh，待真实对话验证",
    },
  ],
  deepseek_cli: [
    {
      version: "0.3.0-rc.3",
      level: "observed",
      note: "已验证 dsh headless 帮助契约，待执行真实对话闭环验证",
    },
  ],
  acp_stdio: [
    {
      version: "1",
      level: "observed",
      note: "标准 ACP JSON-RPC v1 协议适配器，能力由 initialize 握手动态协商",
    },
  ],
  openai_compat: [],
};

let cachedMatrix: CompatMatrix | null = null;

function loadMatrix(): CompatMatrix {
  if (cachedMatrix) return cachedMatrix;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../../../../config/agent-compatibility.json"),
    resolve(here, "../config/agent-compatibility.json"),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as {
        agents?: CompatMatrix;
      };
      if (parsed.agents && typeof parsed.agents === "object") {
        cachedMatrix = parsed.agents;
        return cachedMatrix;
      }
    } catch {
      /* fall through to defaults */
    }
  }
  cachedMatrix = DEFAULT_MATRIX;
  return cachedMatrix;
}

export function extractVersionToken(raw: string): string {
  const m = raw.match(/\b(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)\b/);
  return m?.[1] ?? "";
}

function majorMinor(version: string): string {
  const core = version.split("-")[0] ?? version;
  const parts = core.split(".");
  if (parts.length < 2) return "";
  return `${parts[0]}.${parts[1]}`;
}

export function checkAgentCompatibility(
  kind: AgentKind,
  rawVersion: string,
  matrix: CompatMatrix = loadMatrix(),
): CompatibilityReport {
  const detectedVersion =
    extractVersionToken(rawVersion) ||
    (kind === "acp_stdio" ? rawVersion.match(/\b(?:v)?(\d+)\b/i)?.[1] ?? "" : "");
  const rules = matrix[kind] ?? [];
  if (detectedVersion) {
    const exact = rules.find((r) => r.version === detectedVersion);
    if (exact) {
      return {
        kind,
        detectedVersion,
        level: exact.level,
        note: exact.note,
      };
    }
    // Semver minor-family fallback: avoid false alarm on patch releases
    const mm = majorMinor(detectedVersion);
    const sameMinor = mm
      ? rules.find(
          (r) =>
            (r.level === "verified" || r.level === "observed") &&
            majorMinor(r.version) === mm,
        )
      : undefined;
    if (sameMinor) {
      return {
        kind,
        detectedVersion,
        level: "observed",
        note: `同主次版本已${sameMinor.level === "verified" ? "验证" : "观测"}（${sameMinor.version} → ${detectedVersion}），建议运行一次测试确认`,
      };
    }
  }
  return {
    kind,
    detectedVersion,
    level: "unverified",
    note: detectedVersion
      ? `版本 ${detectedVersion} 尚未进入兼容矩阵，建议先测试连接`
      : "未识别精确版本号",
  };
}
