export type ApiProtocol = "openai_chat" | "anthropic_messages";

export interface TunnelConfig {
  relayUrl: string;
  roomId: string;
  roomKey: string;
}

export interface PairedHostConfig {
  url: string;
  token: string;
  deviceId: string;
  deviceName: string;
  tunnel?: TunnelConfig;
}

export interface MobileProviderConfig {
  id: string;
  label: string;
  protocol: ApiProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface RemoteGroupSummary {
  id: string;
  name: string;
  workspacePath: string;
  members: Array<{
    id: string;
    displayName: string;
    role: string;
    roleName?: string;
    agentStatus?: string;
  }>;
}

export interface RemoteMessage {
  id: string;
  senderKind: "user" | "agent" | "system";
  memberName: string;
  content: string;
  status: string;
  error?: string;
  createdAt: string;
}

export interface RemoteRun {
  id: string;
  state: "running" | "paused" | "stopped" | "awaiting_accept" | "accepted" | "failed";
  round: number;
  maxRounds?: number;
  requirement: string;
}

export interface ChatMessageItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  error?: string;
}
