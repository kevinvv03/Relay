export type AgentKind =
  | "codex_desktop"
  | "codex_cli"
  | "claude_cli"
  | "claude_desktop"
  | "antigravity_desktop"
  | "antigravity_cli"
  | "zcode_desktop"
  | "zcode_cli"
  | "deepseek_desktop"
  | "deepseek_cli"
  | "acp_stdio"
  | "openai_compat";

export type CompatibilityLevel = "verified" | "observed" | "unverified" | "blocked";

export interface CompatibilityRule {
  version: string;
  level: CompatibilityLevel;
  note: string;
}

export interface CompatibilityReport {
  kind: AgentKind;
  detectedVersion: string;
  level: CompatibilityLevel;
  note: string;
}

export interface AgentCapabilities {
  streaming: boolean;
  resume: boolean;
  cancel: boolean;
  readOnlySandbox: boolean;
  ephemeralReview: boolean;
  mcp: boolean;
  acp: boolean;
}

export interface AgentAdapterManifest {
  kind: AgentKind;
  label: string;
  mode: "native" | "cli" | "api";
  protocol: string;
  capabilities: AgentCapabilities;
}

export interface McpServerSpec {
  name: string;
  command: string;
  args?: string[];
  env?: Array<{ name: string; value: string }>;
}

export type AgentRunEvent =
  | { type: "session"; sessionId: string }
  | { type: "delta"; text: string }
  | { type: "message"; text: string }
  | { type: "error"; message: string };

export interface AgentRunResult {
  /** A write request was sent but the host never confirmed its termination. */
  unconfirmed?: boolean;
  ok: boolean;
  reply: string;
  error: string;
  sessionId?: string;
  unknownUpdateTypes?: string[];
}
