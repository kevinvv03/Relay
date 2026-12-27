import type {
  AgentAdapterManifest,
  AgentKind,
  McpServerSpec,
} from "./types.js";

const claudeCapabilities = {
  streaming: false, resume: true, cancel: true, readOnlySandbox: true,
  ephemeralReview: true, mcp: false, acp: false,
};

/**
 * Declarative adapter capability manifests (aligned with harness-mix & Phasor).
 * Relay never fabricates capabilities not declared here or confirmed at handshake.
 */
export const AGENT_MANIFESTS: Record<AgentKind, AgentAdapterManifest> = {
  codex_desktop: {
    kind: "codex_desktop",
    label: "Codex 原生应用",
    mode: "native",
    protocol: "codex-app-server-jsonrpc",
    capabilities: {
      streaming: true,
      resume: true,
      cancel: true,
      readOnlySandbox: true,
      ephemeralReview: true,
      mcp: true,
      acp: false,
    },
  },
  codex_cli: {
    kind: "codex_cli",
    label: "Codex CLI",
    mode: "cli",
    protocol: "codex-exec-jsonl",
    capabilities: {
      streaming: true,
      resume: true,
      cancel: true,
      readOnlySandbox: true,
      ephemeralReview: true,
      mcp: true,
      acp: false,
    },
  },
  claude_cli: {
    kind: "claude_cli",
    label: "Claude Code CLI",
    mode: "cli",
    protocol: "claude-code-print-json",
    capabilities: claudeCapabilities,
  },
  claude_desktop: {
    kind: "claude_desktop",
    label: "Claude 桌面应用（通过 Claude Code）",
    mode: "native",
    protocol: "claude-code-print-json-desktop-handoff",
    capabilities: claudeCapabilities,
  },
  antigravity_desktop: {
    kind: "antigravity_desktop",
    label: "Antigravity 原生应用",
    mode: "native",
    protocol: "antigravity-sidecar-agentapi",
    capabilities: {
      streaming: false,
      resume: true,
      cancel: true,
      readOnlySandbox: false,
      ephemeralReview: false,
      mcp: false,
      acp: false,
    },
  },
  antigravity_cli: {
    kind: "antigravity_cli",
    label: "Antigravity CLI",
    mode: "cli",
    protocol: "cli-stdio",
    capabilities: {
      streaming: true,
      resume: false,
      cancel: true,
      readOnlySandbox: false,
      ephemeralReview: false,
      mcp: false,
      acp: false,
    },
  },
  zcode_desktop: {
    kind: "zcode_desktop",
    label: "ZCode 原生应用",
    mode: "native",
    protocol: "zcode-embedded-cli",
    capabilities: {
      streaming: true,
      resume: false,
      cancel: true,
      readOnlySandbox: false,
      ephemeralReview: false,
      mcp: false,
      acp: false,
    },
  },
  zcode_cli: {
    kind: "zcode_cli",
    label: "ZCode CLI",
    mode: "cli",
    protocol: "zcode-cli-stdio",
    capabilities: {
      streaming: true,
      resume: false,
      cancel: true,
      readOnlySandbox: false,
      ephemeralReview: false,
      mcp: false,
      acp: false,
    },
  },
  deepseek_desktop: {
    kind: "deepseek_desktop",
    label: "DeepSeek Harness 原生应用",
    mode: "native",
    protocol: "dsh-embedded-headless",
    capabilities: {
      streaming: true,
      resume: false,
      cancel: true,
      readOnlySandbox: false,
      ephemeralReview: false,
      mcp: false,
      acp: false,
    },
  },
  deepseek_cli: {
    kind: "deepseek_cli",
    label: "DeepSeek Harness CLI",
    mode: "cli",
    protocol: "dsh-headless-stdio",
    capabilities: {
      streaming: true,
      resume: false,
      cancel: true,
      readOnlySandbox: false,
      ephemeralReview: false,
      mcp: false,
      acp: false,
    },
  },
  acp_stdio: {
    kind: "acp_stdio",
    label: "ACP 标准 Agent",
    mode: "cli",
    protocol: "acp-jsonrpc-stdio",
    capabilities: {
      streaming: true,
      resume: false,
      cancel: true,
      readOnlySandbox: true,
      ephemeralReview: true,
      mcp: true,
      acp: true,
    },
  },
  openai_compat: {
    kind: "openai_compat",
    label: "OpenAI 兼容 API",
    mode: "api",
    protocol: "openai-chat-completions-sse",
    capabilities: {
      streaming: true,
      resume: false,
      cancel: true,
      readOnlySandbox: true,
      ephemeralReview: true,
      mcp: false,
      acp: false,
    },
  },
};

export function getAgentManifest(kind: AgentKind): AgentAdapterManifest {
  return AGENT_MANIFESTS[kind];
}

/**
 * Build standard Codex CLI `-c mcp_servers.*` overrides
 * (aligned with Phasor's buildCodexMcpConfigArgs).
 */
export function buildCodexMcpConfigArgs(mcpServers?: McpServerSpec[]): string[] {
  const args: string[] = ["-c", "mcp_servers={}"];
  if (!mcpServers || mcpServers.length === 0) return args;

  for (const server of mcpServers) {
    const rawKey = (server.name || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    const key = rawKey && /^[a-zA-Z_]/.test(rawKey) ? rawKey : `srv_${rawKey || "mcp"}`;
    if (!server.command) continue;
    args.push("-c", `mcp_servers.${key}.command=${JSON.stringify(server.command)}`);
    args.push("-c", `mcp_servers.${key}.args=${JSON.stringify(server.args ?? [])}`);
    for (const envEntry of server.env ?? []) {
      const envName = (envEntry.name || "").trim();
      if (!envName || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(envName)) continue;
      args.push(
        "-c",
        `mcp_servers.${key}.env.${envName}=${JSON.stringify(envEntry.value ?? "")}`,
      );
    }
  }
  return args;
}
