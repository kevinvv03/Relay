import type {QuestionPage, QuestionRequest, QuestionControl, Question} from "../../relayd/work/questionTypes";
import type { Mode } from "../../../../../contracts/generated/relay";
export type Draft = {
  name: string;
  title: string;
  mode: Mode;
  requirement: string;
  source: string;
};
export const states = {
  paused: "已暂停",
  pending: "待验收",
  blocked: "有阻塞",
  returned: "已退回",
  accepted: "已完成",
  cancelled: "已终止",
};
export type Row = {
  id: string;
  title: string;
  name: string;
  state: keyof typeof states;
};
export type Task = Row &
  Omit<Draft, "source"> & {
    issues: {
      id: number;
      version: number;
      message: string;
      evidence: string;
    }[];
    revision: number;
    versions: string[];
    diff: string[];
    current: {
      source: string;
      digest: string;
      findings: {
        line: number;
        message: string;
        blocking: boolean;
        code: string;
      }[];
    };
    events: { actor: string; at: string; version: number; message: string }[];
  };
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
  | "openai_compat";
export type AgentStatus =
  | "detected"
  | "available"
  | "needs_login"
  | "unavailable"
  | "unverified"
  | "error";
export type AgentRole = string;
export type PromptMode = "default" | "append" | "override";
export interface RemoteBridgeStatus {
  browserAvailable?: boolean;
  pairedId?: string;
  enabled: boolean;
  host: string;
  port: number;
  allowRemoteWrite: boolean;
  allowDirectHistory?: boolean;
  lanIp: string;
  lanIps: string[];
  url: string;
  pendingPair: {
    client?: "app" | "browser";
    code: string;
    expiresAt: string;
    attemptsLeft: number;
    qrPayload: string;
  } | null;
  tunnel?: {
    status: "disconnected" | "connecting" | "connected";
    relayUrl: string;
    pairUri: string;
    browserUrl?: string;
  } | null;
  defaultRelayUrl?: string;
  devices: Array<{ id: string; name: string; createdAt: string; lastSeenAt: string }>;
  allowlist: string[];
}
export type RoleAccessMode = "read_only" | "workspace_write";

export const agentKindLabels: Record<AgentKind, string> = {
  codex_desktop: "Codex",
  codex_cli: "Codex CLI",
  claude_cli: "Claude Code CLI",
  claude_desktop: "Claude 桌面应用（通过 Claude Code）",
  antigravity_desktop: "Antigravity",
  antigravity_cli: "Antigravity CLI",
  zcode_desktop: "ZCode",
  zcode_cli: "ZCode CLI",
  deepseek_desktop: "DeepSeek Harness",
  deepseek_cli: "DeepSeek Harness CLI",
  openai_compat: "OpenAI 兼容 API",
};

export const agentStatusLabels: Record<AgentStatus, string> = {
  available: "可用",
  detected: "已检测到",
  needs_login: "需登录",
  unavailable: "不可用",
  unverified: "未验证",
  error: "异常",
};

export const promptModeLabels: Record<PromptMode, string> = {
  default: "默认系统提示词",
  append: "系统提示词基础上增量补充",
  override: "覆盖系统提示词",
};

export const accessModeLabels: Record<RoleAccessMode, string> = {
  read_only: "只读",
  workspace_write: "可写项目目录",
};

export const roleLabels: Record<string, string> = {
  architect: "方案设计者",
  design_reviewer: "方案评审者",
  developer: "开发者",
  code_reviewer: "代码评审者",
  reviewer: "代码评审者",
  tester: "测试工程师",
  general: "通用成员",
  leader: "Leader",
};

export type RoleSpec = {
  id: string;
  name: string;
  description: string;
  source: "builtin" | "custom";
  accessMode: RoleAccessMode;
  structuredVerdict: boolean;
  defaultPrompt: string;
  promptMode: PromptMode;
  promptText: string;
  effectivePrompt: string;
  updatedAt?: string;
};

export type AntigravityStatus = { ready: boolean; automatic: boolean; detail: string };

export type AntigravityConnection = {
  automatic?: boolean;
  ready: boolean;
  detail: string;
  name?: string;
  selected?: string;
  choices?: {id: string; name: string; ready: boolean; installed: boolean}[];
};

export type AgentDiagnostics = {
  appInstalled?: boolean;
  appPath?: string;
  appVersion?: string;
  appRunning?: boolean;
  socketPath?: string;
  socketState?: "present" | "dangling" | "missing";
  daemonStatus?: string;
  daemonVersion?: string;
  handshakeOk?: boolean;
  directConnected?: boolean;
  automatic?: boolean;
  lsAddressPresent?: boolean;
  canStartDaemon?: boolean;
};

export type DetectedAgent = {
  kind: AgentKind;
  mode?: "native" | "cli";
  name: string;
  endpoint: string;
  model: string;
  status: AgentStatus;
  detail: string;
  found: boolean;
  iconDataUrl?: string;
  diagnostics?: AgentDiagnostics;
  compatibility?: {
    detectedVersion?: string;
    level: "verified" | "observed" | "unverified" | "blocked";
    note?: string;
  };
};

export type ApiProtocol = "openai_chat" | "anthropic_messages";

export type ProviderPreset = {
  id: string;
  label: string;
  protocol: ApiProtocol;
  baseUrl: string;
  defaultModels: string[];
  requiresKey: boolean;
  hint: string;
};

export type AgentConnection = {
  id: string;
  name: string;
  kind: AgentKind;
  endpoint: string;
  model: string;
  protocol?: ApiProtocol;
  models?: string[];
  hasSecret: boolean;
  status: AgentStatus;
  detail: string;
  checkedAt: string;
  createdAt: string;
  iconDataUrl?: string;
};

export type Conversation = {kind:"group" | "direct"; id:string; title:string; archivedAt?:string};
export type ConversationAction = "rename" | "archive" | "restore" | "delete" | "clear" | "instructions";
export type ConversationRequest = Pick<Conversation,"kind"|"id"> & {action:ConversationAction};
export type ConversationPreview = {version:string; title:string; eligible:string[]; excluded:string[]; instructions?:string};

export type DirectThread = {
  id: string;
  title: string;
  agentId: string;
  model: string;
  systemPrompt: string;
  contextLimit: number;
  pinned?: boolean;
  lastMessageAt: string;
  lastSnippet?: string;
  createdAt: string;
  updatedAt: string;
  agentName: string;
  agentKind: AgentKind | "";
  agentEndpoint?: string;
  agentStatus: AgentStatus;
  agentProtocol: ApiProtocol;
  agentModels: string[];
  agentIconDataUrl?: string;
};

export type AgentInputRequest = {
  kind: "group" | "direct";
  ownerId: string;
  messageId: string;
};

export type AgentInput = {
  agentKind: string;
  model: string;
  resumed: boolean;
  redacted: boolean;
  messages: {
    role: "system" | "developer" | "user" | "assistant" | "schema";
    content: string;
    imageCount: number;
  }[];
};

export type LastTurn = {messageId:string; editable:boolean; version:string; fresh:boolean};
export type RevisionAction = "withdraw" | "edit";
export type OriginalMessage = {id:string; role:string; content:string; name:string; error:string; imageCount:number};

export type HistoryHit = {
  cursor:number; id:string; senderKind:string; memberName:string; createdAt:string; content:string;
};

export type DirectMessage = {
  cursor?:number;
  alternates?: DirectMessage[];
  revisionAction?:RevisionAction;
  id: string;
  threadId: string;
  role: "user" | "assistant" | "system";
  content: string;
  reasoning: string;
  status: "sent" | "running" | "succeeded" | "failed" | "cancelled";
  error: string;
  modelUsed: string;
  images?: string[];
  createdAt: string;
  updatedAt: string;
};

export type GroupPromptMode = "" | PromptMode | "inherit_append";

export type GroupMemberDraft = {
  id?: string;
  displayName: string;
  role: AgentRole;
  agentId: string;
  promptMode?: GroupPromptMode;
  promptText?: string;
  sessionId?: string;
};

export type GroupMember = {
  id: string;
  displayName: string;
  role: AgentRole;
  roleName?: string;
  roleSource?: "builtin" | "custom";
  roleAccessMode?: RoleAccessMode;
  rolePromptMode?: PromptMode;
  promptMode?: GroupPromptMode;
  promptText?: string;
  sessionId?: string;
  structuredVerdict?: boolean;
  agentId: string;
  sortOrder: number;
  createdAt: string;
  agentName: string;
  agentKind: AgentKind | "";
  agentEndpoint?: string;
  agentIconDataUrl?: string;
  agentModel: string;
  agentStatus: AgentStatus;
  agentDetail: string;
};

export type ChatMode = "chat" | "repair_review" | "review_once" | "team";

export type GroupDelivery = {id:string; label:string; leader:string; createdAt:string};
export type GroupMemory = {
  scope: string;
  sharing: boolean;
  decisions: {id:string; text:string; constraint?:boolean}[];
  deliveries: GroupDelivery[];
};
export type GroupMemoryAction = {action:"list"} | {action:"add" | "pin"; text:string} |
  {action:"sharing"; enabled:boolean} |
  {action:"revoke"; id:string; disconnect?:boolean} | {action:"forget"};

export type GroupMessage = {
  revisionAction?:RevisionAction;
  presentation?: import("../../relayd/pipelines/presentationTypes").Presentation;
  cursor?: number;
  id: string;
  groupId: string;
  senderKind: "user" | "agent" | "system";
  memberId: string;
  memberName: string;
  role: string;
  content: string;
  status: "sent" | "queued" | "running" | "succeeded" | "failed" | "cancelled";
  runId: string;
  mode: ChatMode;
  verdict: "" | "approved" | "changes_required" | "needs_info";
  deliveryRound?: number;
  patchId?: string;
  diffText: string;
  error: string;
  images?: string[];
  createdAt: string;
  updatedAt: string;
};

export type GroupRun = {
  approvedSections?: string[];
  partial?: boolean;
  takeover?: boolean;
  version?: string;
  workspace?: string;
  canExtend?: boolean;
  testCommand?:string;
  retryReview?: {kind:"report"|"diff"|"review";stamp:string};
  test?: {status:"passed"|"waived"|"failed"|"error"|"not_run";detail:string};
  blocking?: string[];
  id: string;
  groupId: string;
  controlEpoch: number;
  state:
    | "running"
    | "paused"
    | "stopped"
    | "awaiting_accept"
    | "accepted"
    | "failed";
  mode: ChatMode;
  requirement: string;
  round: number;
  maxRounds: number;
  teamCalls?: {used:number; limit:number; estimatedTotal:number; exhausted:boolean; preflight?:boolean; retryTask?:number; revisionTasks?:number[]};
  teamTasks?: Array<{id:number; memberName:string; task:string; dependsOn?:number[]}>;
  activeMemberId: string;
  latestDiff: string;
  latestVerdict: string;
  reportOutcome?: "investigation" | "no_change_needed" | "repair_incomplete" | "needs_info";
  createdAt: string;
  updatedAt: string;
};

export type Group = {
  id: string;
  name: string;
  workspacePath: string;
  description: string;
  revision: number;
  pinned?: boolean;
  createdAt: string;
  members: GroupMember[];
};

declare global {
  interface Window {
    relay: {
      agentInput(params: AgentInputRequest): Promise<{ input: AgentInput | null }>;
      nextReview(): Promise<{item:null|{id:string;workspace:string;requirement:string;state:string;report:string}}>;
      reviewScope(id:string):Promise<{sections:string[]}>;
      approveReview(id:string,sections:number[]):Promise<unknown>;
      closeReview(id:string):Promise<unknown>;
      status(): Promise<{ runtime?: string; python?: string; mode?: string; transport?: string }>;
      getLogs(limit?: number): Promise<{ path: string; entries: Array<{ ts: string; level: string; event: string; data?: Record<string, unknown> }> }>;
      openLogsDir(): Promise<{ path: string; ok: boolean; error: string }>;
      remove(id: string, revision: number): Promise<void>;
      list(): Promise<{ tasks: Row[] }>;
      get(id: string, index: number): Promise<Task>;
      create(params: Draft & { commandId: string }): Promise<Task>;
      update(params: Record<string, unknown>): Promise<Task>;
      save(name: string, source: string | Uint8Array): Promise<boolean>;
      pickWorkspace(): Promise<string>;
      detectAgents(): Promise<{ detected: DetectedAgent[] }>;
      listPresets(): Promise<{ presets: ProviderPreset[] }>;
      fetchModels(params: {
        id?: string;
        endpoint: string;
        protocol?: ApiProtocol;
        apiKey?: string;
      }): Promise<{ ok: boolean; models: string[]; status?: number; error: string }>;
      listAgents(): Promise<{ agents: AgentConnection[] }>;
      saveAgent(params: {
        id?: string;
        name: string;
        kind: AgentKind;
        endpoint: string;
        model?: string;
        protocol?: ApiProtocol;
        models?: string[];
        apiKey?: string;
        clearSecret?: boolean;
      }): Promise<{ agent: AgentConnection }>;
      removeAgent(id: string): Promise<{ removed: boolean; id: string }>;
      testAgent(id: string, verifyResponse?: boolean): Promise<{ agent: AgentConnection }>;
      openClaude(params: { kind: "group" | "direct"; id: string; member?: string }):
        Promise<{ manual: boolean; session?: string }>;
      startCodexDaemon(): Promise<{
        probe: {
          status: AgentStatus;
          detail: string;
          endpoint: string;
          diagnostics: AgentDiagnostics;
        };
      }>;
      connectAntigravity(): Promise<AntigravityStatus>;
      disconnectAntigravity(): Promise<AntigravityStatus>;
      prepareAntigravity(workspacePath: string, checkOnly?: boolean, selection?: string): Promise<AntigravityConnection>;
      bindAntigravitySession(
        conversationId: string,
        workspacePath: string,
      ): Promise<{
        binding: {
          conversationId: string;
          workspaceUris: string[];
          transcriptPath: string;
        };
      }>;
      listRoles(): Promise<{ roles: RoleSpec[] }>;
      configureRole(params: {
        id: string;
        promptMode: PromptMode;
        promptText: string;
      }): Promise<{ role: RoleSpec }>;
      resetRole(id: string): Promise<{ role: RoleSpec }>;
      createCustomRole(params: {
        name: string;
        description: string;
        accessMode: RoleAccessMode;
        promptText: string;
        structuredVerdict: boolean;
      }): Promise<{ role: RoleSpec }>;
      updateCustomRole(params: {
        id: string;
        name: string;
        description: string;
        accessMode: RoleAccessMode;
        promptText: string;
        structuredVerdict: boolean;
      }): Promise<{ role: RoleSpec }>;
      removeCustomRole(id: string): Promise<{ removed: boolean; id: string }>;
      listGroups(): Promise<{ groups: Group[] }>;
      getGroup(id: string): Promise<{ group: Group }>;
      createGroup(params: {
        commandId?: string;
        name: string;
        workspacePath: string;
        description?: string;
        members: GroupMemberDraft[];
      }): Promise<{ group: Group }>;
      updateGroup(params: {
        id: string;
        revision: number;
        name: string;
        workspacePath: string;
        description?: string;
        members: GroupMemberDraft[];
      }): Promise<{ group: Group }>;
      pinGroup(id: string, pinned: boolean): Promise<{ group: Group }>;
      removeGroup(id: string): Promise<{ removed: boolean; id: string }>;
      listWorktrees():Promise<{
        rows:Array<{id:string;path:string;project:string;group:string;title:string;state:string;created:string;reason:string}>;
        stats:{conversations:number;reviewed:number;accepted:number;retries:number};
      }>;
      inspectWorktree(id:string):Promise<{reason:string;head?:string;stamp?:string}>;
      removeWorktree(id:string,stamp:string):Promise<{removed:boolean}>;
      workRevision(): Promise<{revision:string}>;
      groupCards(groupId:string,sources:string[],runId?:string): Promise<{tasks:import("../../relayd/work/taskTypes").TaskSummary[]}>;
      listTasks(params: import("../../relayd/work/taskTypes").TaskQuery): Promise<import("../../relayd/work/taskTypes").TaskPage>;
      getTask(id: string, verify?: boolean): Promise<{task: import("../../relayd/work/taskTypes").TaskDetail}>;
      searchGroup(groupId:string,opts:{query:string;before?:number;anchor?:string}):Promise<{
        messages:HistoryHit[];hasMore:boolean;
      }>;
      chatState(groupId: string, page?:{limit?:number;after?:number;before?:number;refresh?:string[];preview?:boolean;pendingRunId?:string}): Promise<{
        hasOlder?:boolean;
        lastTurn?:LastTurn;
        group: Group;
        messages: GroupMessage[];
        activeRun: GroupRun | null;
        writingGroup?: {groupId:string;name:string;runId:string};
        pendingRuns?: {id:string;mode:string;title:string;createdAt:string}[];
        pendingWriter?: {runId: string; root: string; settling: boolean; antigravity?: "unknown" | "conflict" | "reply" | "truncated" | "pending"} | null;
      }>;
      chatMemory(params: GroupMemoryAction & {groupId:string; scope?:string}): Promise<GroupMemory>;
      chatSend(params: {
        deliveryId?: string;
        pinIds?:string[];
        fresh?: boolean;
        sections?: number[];
        version?: string;
        commandId?: string;
        body?: string;
        groupId: string;
        content: string;
        mode: ChatMode;
        desktopThread?: string;
        desktopMember?: string;
        teamCallLimit?: number;
        images?: string[];
      }): Promise<{
        message: GroupMessage;
        run: GroupRun | null;
        targets: string[];
      }>;
      listQuestions(groupId:string,before?:number): Promise<QuestionPage>;
      submitQuestion(params:QuestionRequest): Promise<{question:Question}>;
      questionReceipt(groupId:string,commandId:string): Promise<{question?:Question}>;
      cancelQuestion(params:QuestionControl): Promise<{question:Question}>;
      releaseQuestion(params:QuestionControl): Promise<{question:Question}>;
      chatStop(runId: string): Promise<{ run: GroupRun }>;
      chatReconcile(groupId: string, runId: string): Promise<{ok: boolean}>;
      chatPause(runId: string): Promise<{ run: GroupRun }>;
      chatResume(runId: string, teamCallLimit?: number): Promise<{ run: GroupRun }>;
      chatPreview(groupId: string): Promise<{diff:string;digest:string;sections:string[];oversized?:number[]}>;
      chatReviewControl(params: {runId:string;command?:string;action:string;epoch:number;version?:string;sections?:number[];tasks?:number[];status?:string;detail?:string}): Promise<{run:GroupRun}>;
      chatAccept(runId: string, version?: string): Promise<{ run: GroupRun }>;
      originalTurn(params:AgentInputRequest):Promise<{messages:OriginalMessage[]}>;
      reviseTurn(kind:"group"|"direct",params: {
        groupId?:string; threadId?:string; messageId:string; version:string; action:RevisionAction; content?:string; fresh?:boolean;
      }):Promise<{removed?:string[]}>;
      archivedConversations(): Promise<{items:Conversation[]}>;
      conversationPreview(params:ConversationRequest): Promise<ConversationPreview>;
      changeConversation(params:ConversationRequest & {version:string; value?:string; sync?:boolean}): Promise<{ok:true}>;
      listDirectThreads(): Promise<{ threads: DirectThread[] }>;
      createDirectThread(params: {
        agentId: string;
        model?: string;
        title?: string;
        systemPrompt?: string;
        contextLimit?: number;
      }): Promise<{ thread: DirectThread }>;
      updateDirectThread(params: {
        id: string;
        title?: string;
        model?: string;
        systemPrompt?: string;
        contextLimit?: number;
      }): Promise<{ thread: DirectThread }>;
      pinDirectThread(id: string, pinned: boolean): Promise<{ thread: DirectThread }>;
      removeDirectThread(id: string): Promise<{ removed: boolean; id: string }>;
      clearDirectThread(id: string): Promise<{ cleared: boolean; id: string }>;
      directState(threadId: string, page?:{limit?:number;before?:number;after?:number;historyRevision?:number;
        runningId?:string;runningAt?:string}): Promise<{
        historyRevision:number;
        hasOlder:boolean;
        hasNewer:boolean;
        canOpenClaude?: boolean;
        lastTurn?:LastTurn;
        thread: DirectThread;
        messages: DirectMessage[];
        streaming: boolean;
      }>;
      directSend(params: {
        threadId: string;
        content: string;
        images?: string[];
      }): Promise<{ userMessageId: string; messageId: string; threadId: string }>;
      selectDirectReply(threadId:string,selectedId:string,messageId:string): Promise<{messageId:string}>;
      directRegenerate(threadId: string): Promise<{ messageId: string; threadId: string }>;
      directStop(threadId: string): Promise<{ stopped: boolean; threadId: string }>;
      remoteStatus(): Promise<RemoteBridgeStatus>;
      remoteStart(params: {
        allowLan?: boolean;
        allowRemoteWrite?: boolean;
        allowDirectHistory?: boolean;
        useCloudTunnel?: boolean;
        relayUrl?: string;
        port?: number;
      }): Promise<RemoteBridgeStatus>;
      remoteStop(): Promise<RemoteBridgeStatus>;
      remoteCreatePairCode(client?:"app"|"browser"): Promise<{
        code: string;
        expiresAt: string;
        attemptsLeft: number;
        url: string;
        qrPayload: string;
      }>;
      remoteCancelPairCode(code: string): Promise<RemoteBridgeStatus>;
      remoteRevokeDevice(id: string): Promise<{ revoked: boolean; id: string }>;
    };
  }
}
export const blank: Draft = {
  name: "",
  title: "",
  mode: "repair_review",
  requirement: "",
  source: "",
};
export const example: Draft = {
  name: "settings.json",
  title: "整理导出配置",
  mode: "repair_review",
  requirement: "检查 JSON 结构，保留所有配置项，清理行尾空白并补齐末尾换行。",
  source:
    '{\n  "export": {  \n    "format": "csv",\n    "includeHeader": true  \n  }\n}',
};
export function handoff(t: Task, n: number) {
  return [
    `任务：${t.title}`,
    `要求：${t.requirement}`,
    `文件：${t.name} · A${n}`,
    t.mode === "review_once"
      ? "只审查，不修改。请列出问题、依据和验证方法。"
      : "请给出修复后的完整文件和验证说明。",
    ...t.issues
      .filter((i) => !i.evidence)
      .map((i) => `待处理 F${i.id}：${i.message}`),
    ...t.current.findings.map((f) => `L${f.line} ${f.message}`),
    "--- 文件内容 ---",
    t.current.source,
  ].join("\n");
}
