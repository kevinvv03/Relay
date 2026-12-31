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
  scopeRevision?:number;
  id: string;
  name: string;
  workspacePath: string;
  pinned?: boolean;
  members: Array<{
    id: string;
    displayName: string;
    role: string;
    roleName?: string;
    agentKind?:string;
    agentStatus?: string;
  }>;
}

export interface RemoteMessage {
  cursor?: number;
  id: string;
  senderKind: "user" | "agent" | "system";
  memberName: string;
  content: string;
  status: string;
  error?: string;
  createdAt: string;
}

export type RemoteMode = "chat" | "review_once" | "repair_review" | "team";
export interface RemoteReviewScope {
  digest:string; size:number;
  choices?: {index:number;label:string;size:number;disabled:boolean}[];
}
export interface RemoteTaskSummary {
  version: 1;
  counts: {check:number; pending:number; active:number; closed:number};
  rows: {
    number:number;
    mode:Exclude<RemoteMode,"chat">;
    state:"running"|"paused"|"stopped"|"failed"|"awaiting_accept"|"accepted";
    lane:"check"|"pending"|"active"|"closed";
    round:number;
  }[];
}

export interface RemoteRun {
  desktopResume?:boolean;
  partial?:boolean;
  mode: RemoteMode;
  controlEpoch: number;
  version?: string;
  takeover?: boolean;
  testStatus?: string;
  latestVerdict?: string;
  reportOutcome?: "investigation" | "no_change_needed" | "repair_incomplete" | "needs_info";
  blockingCount?: number;
  steps?: {kind:string;status:string;memberName:string}[];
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

export interface RemoteDirectSummary {
  historyRevision?: number;
  id: string;
  title: string;
  agentName: string;
  pinned: boolean;
}

export interface RemoteConversations {
  groups: RemoteGroupSummary[];
  // Older desktops omit this field. A current desktop returns null without a grant.
  direct?: RemoteDirectSummary[] | null;
}

export interface RemoteDirectMessage {
  id: string;
  cursor: number;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  status: string;
}
