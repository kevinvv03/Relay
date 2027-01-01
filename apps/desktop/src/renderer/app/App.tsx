import { connectionHint } from "./AntigravityAction";
import { shortcuts } from "./shortcuts";
import { ReviewInbox } from "./ReviewInbox";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Menu, MessageSquare, PanelLeft, Plus, Settings, X, UsersRound, ArrowUpRight } from "lucide-react";
import {
  applyAppearance,
  loadAppearance,
  saveAppearance,
  type AppearanceSettings,
} from "./appearance";
import { AppSidebar, type GroupSummaryMeta } from "./AppSidebar";
import { formatMessageSnippet } from "./chatUtils";
import { DirectChat } from "./DirectChat";
import { GroupChat } from "./GroupChat";
import { TaskWorkspace, useWorkBadge, type WorkRoute } from "./work/TaskWorkspace";
import type { TaskFocus } from "../../relayd/work/taskTypes";
import { forgetDraft } from "./drafts";
import { GroupEditor } from "./GroupModal";
import { SetupExample } from "./work/SetupReview";
import { groupCopyDraft, type GroupCopy } from "./groupCopy";
import {
  type AgentConnection,
  type AgentKind,
  type ApiProtocol,
  type DetectedAgent,
  type Conversation,
  type ConversationRequest,
  type DirectThread,
  type Group,
  type GroupMemberDraft,
  type GroupMessage,
  type PromptMode,
  type ProviderPreset,
  type RoleAccessMode,
  type RoleSpec,
} from "./model";
import { SettingsModal, type SettingsTab } from "./SettingsModal";
import {
  loadUserProfile,
  saveUserProfile,
  type UserProfile,
} from "./userProfile";

const SIDEBAR_HIDDEN_KEY = "relay.sidebar_hidden.v1";

function loadSidebarHidden(): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    return window.localStorage.getItem(SIDEBAR_HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

function Modal({
  title,
  wide,
  children,
  close,
}: {
  title: string;
  wide?: boolean;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? "modal wide" : "modal"}
      aria-label={title}
      onCancel={close}
    >
      <div className="modal-head">
        <h3>{title}</h3>
        <button className="icon-btn-subtle" aria-label="关闭" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div className="modal-body">{children}</div>
    </dialog>
  );
}

function NewDirectModal({
  agents,
  busy,
  onManageAgents,
  onCancel,
  onCreate,
}: {
  agents: AgentConnection[];
  busy: boolean;
  onManageAgents: () => void;
  onCancel: () => void;
  onCreate: (params: {
    agentId: string;
    model?: string;
  }) => Promise<void>;
}) {
  const [savedAgentId, setAgentId] = useState("");
  const agentId = savedAgentId || agents.find(agent=>agent.kind !== "antigravity_cli")?.id || "";
  const selectedAgent = agents.find((a) => a.id === agentId);
  const availableModels =
    selectedAgent?.models && selectedAgent.models.length > 0
      ? selectedAgent.models
      : selectedAgent?.model
        ? [selectedAgent.model]
        : [];
  const [model, setModel] = useState(availableModels[0] ?? "");

  useEffect(() => {
    const nextAgent = agents.find((a) => a.id === agentId);
    const list =
      nextAgent?.models && nextAgent.models.length > 0
        ? nextAgent.models
        : nextAgent?.model
          ? [nextAgent.model]
          : [];
    setModel(list[0] ?? "");
  }, [agentId, agents]);

  if (agents.length === 0) {
    return (
      <div className="empty-box">
        <small>尚未连接任何 Agent 或 API 服务商</small>
        <div className="actions">
          <button onClick={onCancel}>取消</button>
          <button className="primary" onClick={onManageAgents}>
            去添加 API / Agent
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="group-editor">
      <label>
        选择 AI 服务商 / Agent
        <select
          aria-label="选择私聊对象"
          value={agentId}
          onChange={(e) => setAgentId(e.target.value)}
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id} disabled={a.kind === "antigravity_cli"}>
              {a.name}{a.kind === "antigravity_cli" && "（仅群聊）"}
              {a.kind === "openai_compat"
                ? a.protocol === "anthropic_messages"
                  ? "（Anthropic 兼容）"
                  : "（OpenAI 兼容）"
                : ""}
            </option>
          ))}
        </select>
      </label>

      {selectedAgent?.kind === "openai_compat" && (
        <label>
          模型
          {availableModels.length > 0 ? (
            <select
              aria-label="选择模型"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            >
              {availableModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          ) : (
            <input
              aria-label="输入模型"
              value={model}
              placeholder="例如 deepseek-chat"
              onChange={(e) => setModel(e.target.value)}
            />
          )}
        </label>
      )}

      <div className="actions">
        <button onClick={onCancel}>取消</button>
        <button
          className="primary"
          disabled={busy || !agentId}
          onClick={() =>
            void onCreate({
              agentId,
              model: model.trim() || undefined,
            })
          }
        >
          开始私聊
        </button>
      </div>
    </div>
  );
}

export function App() {
  const [runtime, connect] = useState("");
  const [agents, setAgents] = useState<AgentConnection[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [detected, setDetected] = useState<DetectedAgent[]>([]);
  const [roles, setRoles] = useState<RoleSpec[]>([]);
  const [archived,setArchived] = useState<Conversation[]>([]);
  const [cleared,setCleared] = useState<Record<string,number>>({});
  const [groups, setGroups] = useState<Group[]>([]);
  const [directThreads, setDirectThreads] = useState<DirectThread[]>([]);
  const [groupSummaries, setGroupSummaries] = useState<
    Record<string, GroupSummaryMeta>
  >({});
  const navigated = useRef(false);
  const welcomeHeading = useRef<HTMLHeadingElement>(null);
  const [activeGroup, setActiveGroup] = useState<Group>();
  const [work,setWork] = useState<WorkRoute>();
  const [focus,setFocus] = useState<TaskFocus>();
  const badge = useWorkBadge();
  const returnFocus = useRef<HTMLElement | null>(null);
  function openWork(route:WorkRoute) {
    if (!work) returnFocus.current = document.activeElement as HTMLElement;
    slide("");
    setWork(route);
  }
  function closeWork() {
    setWork(undefined);
    requestAnimationFrame(()=>returnFocus.current?.focus({preventScroll:true}));
  }
  const [activeDirect, setActiveDirect] = useState<DirectThread>();
  const [busy, setBusy] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [appearance, setAppearance] = useState<AppearanceSettings>(() =>
    loadAppearance(),
  );
  const [userProfile, setUserProfile] = useState<UserProfile>(() =>
    loadUserProfile(),
  );
  const [sidebarHidden, setSidebarHidden] = useState<boolean>(() =>
    loadSidebarHidden(),
  );
  const toggleSidebar = useCallback(() => {
    setSidebarHidden((prev) => {
      const next = !prev;
      try {
        window.localStorage?.setItem(SIDEBAR_HIDDEN_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);
  const updateUserProfile = useCallback((next: UserProfile) => {
    setUserProfile(next);
    if (!saveUserProfile(next)) {
      notify("个人资料保存失败：本地存储不可用或已满");
    } else {
      notify("已保存个人资料");
    }
  }, []);
  const updateAppearance = (patch: Partial<AppearanceSettings>) => {
    setAppearance((prev) => {
      const next = { ...prev, ...patch };
      saveAppearance(next);
      applyAppearance(next);
      return next;
    });
  };
  const [toast, notify] = useState("");
  const [query, search] = useState("");
  const [modal, open] = useState<"" | "group-create" | "group-edit" | "direct-create" | {copy: GroupCopy}>("");
  const [settingsOpen, showSettings] = useState(false);
  const [entry, setEntry] = useState<"detect" | "api" | undefined>();
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("agents");
  const [drawer, slide] = useState("");
  const searchBox = useRef<HTMLInputElement>(null);

  useEffect(() => {
    applyAppearance(appearance);
    if (
      appearance.theme !== "system" ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyAppearance(appearance);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [appearance]);

  const qLower = query.trim().toLowerCase();
  const filteredGroups = groups.filter((g) => {
    if (!qLower) return true;
    return (
      g.name.toLowerCase().includes(qLower) ||
      g.workspacePath.toLowerCase().includes(qLower) ||
      g.members.some((m) => m.displayName.toLowerCase().includes(qLower))
    );
  });
  const filteredDirectThreads = directThreads.filter((dm) => {
    if (!qLower) return true;
    return (
      dm.title.toLowerCase().includes(qLower) ||
      dm.agentName.toLowerCase().includes(qLower) ||
      dm.model.toLowerCase().includes(qLower)
    );
  });

  const availableAgentsCount = agents.filter(
    (a) => a.status === "available",
  ).length;

  const loadAgents = async () => {
    const result = await window.relay.listAgents();
    setAgents(result.agents);
    return result.agents;
  };
  const loadPresets = async () => {
    try {
      const result = await window.relay.listPresets();
      setPresets(result.presets);
    } catch {
      /* fallback presets inside AgentsPanel */
    }
  };
  const loadRoles = async () => {
    const result = await window.relay.listRoles();
    setRoles(result.roles);
    return result.roles;
  };
  const loadGroups = async () => {
    const result = await window.relay.listGroups();
    setGroups(result.groups);
    return result.groups;
  };
  const loadDirectThreads = async () => {
    try {
      const result = await window.relay.listDirectThreads();
      setDirectThreads(result.threads);
      return result.threads;
    } catch {
      return [];
    }
  };

  const loadArchive = async () => {
    const result = await window.relay.archivedConversations();
    setArchived(result.items);
  };
  function conversationChanged({kind,id,action}:ConversationRequest) {
    if (action === "delete") forgetDraft(`${kind}:${id}`);
    if (action === "clear") setCleared(prev=>({...prev,[id]:(prev[id]??0)+1}));
    if (action === "delete" || action === "archive") {
      if (kind === "group") {
        setActiveGroup(prev=>prev?.id===id ? undefined : prev);
        setGroups(prev=>prev.filter(g=>g.id!==id));
      } else {
        setActiveDirect(prev=>prev?.id===id ? undefined : prev);
        setDirectThreads(prev=>prev.filter(dm=>dm.id!==id));
      }
    }
    void attempt(async ()=>{
      if (kind === "group") {
        const next = await loadGroups();
        setActiveGroup(prev=>prev?.id===id ? next.find(g=>g.id===id) : prev);
      } else {
        const next = await loadDirectThreads();
        setActiveDirect(prev=>prev?.id===id ? next.find(dm=>dm.id===id) : prev);
      }
      await loadArchive();
      notify({rename:"已重命名",delete:"已删除会话",archive:"已归档，可在左栏恢复",restore:"已恢复到列表",
        clear:"已清空历史",instructions:"已更新会话指令"}[action]);
    });
  }

  const groupsRef = useRef<Group[]>(groups);
  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);

  const handleMessagesChange = useCallback(
    (groupId: string, messages: GroupMessage[]) => {
      const last = messages[messages.length - 1];
      if (!last) return;
      const owner = groupsRef.current.find((g) => g.id === groupId);
      const currentMember =
        last.senderKind === "agent"
          ? owner?.members.find((m) => m.id === last.memberId)
          : undefined;
      setGroupSummaries((prev) => ({
        ...prev,
        [groupId]: {
          lastSender:
            last.senderKind === "user"
              ? "我"
              : last.senderKind === "agent"
                ? currentMember?.displayName || last.memberName
                : "",
          lastSnippet: formatMessageSnippet(last),
          lastAt: last.createdAt,
        },
      }));
    },
    [],
  );

  const handleDirectUpdated = useCallback((next: DirectThread) => {
    setActiveDirect((prev) => (prev?.id === next.id ? next : prev));
    setDirectThreads((prev) =>
      prev.map((item) => (item.id === next.id ? { ...item, ...next } : item)),
    );
  }, []);

  async function attempt(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
    }
  }

  function checkConnection(id:string) {
    return attempt(async () => {
      const res = await window.relay.testAgent(id);
      await loadAgents();
      await loadGroups();
      await loadDirectThreads();
      const detail = res.agent.kind === "antigravity_desktop"
        ? connectionHint(res.agent.detail) : res.agent.detail;
      notify(detail || "连接检查完成");
    });
  }

  function home() {
    pickGroup();
    search("");
    requestAnimationFrame(() => welcomeHeading.current?.focus());
  }

  function duplicateGroup(id: string) {
    void attempt(async () => {
      const {group} = await window.relay.getGroup(id);
      const names = groups.map(item => item.name).concat(
        archived.filter(item => item.kind === "group").map(item => item.title),
      );
      notify("");
      open({copy: groupCopyDraft(group, names)});
    });
  }

  function pickGroup(group?: Group) {
    setWork(undefined);
    setFocus(undefined);
    navigated.current = true;
    setActiveGroup(group);
    setActiveDirect(undefined);
    slide("");
    open("");
  }

  function pickDirect(thread?: DirectThread) {
    setWork(undefined);
    setFocus(undefined);
    navigated.current = true;
    setActiveDirect(thread);
    setActiveGroup(undefined);
    slide("");
    open("");
  }

  function openSettings(tab: SettingsTab = "agents", start?: "detect" | "api") {
    setEntry(start);
    notify("");
    setSettingsTab(tab);
    if (tab === "agents") {
      void loadAgents();
      void loadPresets();
    }
    showSettings(true);
    slide("");
  }

  useEffect(() => {
    void attempt(async () => {
      const st = await window.relay.status();
      connect(st.runtime || (st.python ? `python-${st.python}` : ""));
      await loadAgents();
      await loadPresets();
      await loadArchive();
      await loadRoles();
      const [loadedGroups, loadedDirects] = await Promise.all([
        loadGroups(),
        loadDirectThreads(),
      ]);
      if (!navigated.current) {
        if (loadedGroups[0]) setActiveGroup(loadedGroups[0]);
        else if (loadedDirects[0]) setActiveDirect(loadedDirects[0]);
      }
      for (const g of loadedGroups) {
        try {
          const state = await window.relay.chatState(g.id,{limit:1,preview:true});
          handleMessagesChange(g.id, state.messages);
        } catch {
          /* ignore per-group preview errors */
        }
      }
    });
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector("dialog[open]")) return;
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === shortcuts.home.key) {
        e.preventDefault();
        home();
        return;
      }
      if (e.key === "Escape") slide("");
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === shortcuts.search.key) {
        e.preventDefault();
        setSidebarHidden(false);
        try {
          window.localStorage?.setItem(SIDEBAR_HIDDEN_KEY, "0");
        } catch {
          /* ignore */
        }
        slide("left");
        requestAnimationFrame(() => searchBox.current?.focus());
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === shortcuts.sidebar.key) {
        const target = e.target as HTMLElement | null;
        const isEditable =
          target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable);
        if (isEditable || document.querySelector("dialog[open]")) return;
        if (window.innerWidth <= 820) return;
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  useEffect(() => {
    if (toast) {
      const id = setTimeout(() => notify(""), 4200);
      return () => clearTimeout(id);
    }
  }, [toast]);

  return (
    <main
      className={`shell ${drawer} ${sidebarHidden ? "sidebar-hidden" : ""}`.trim()}
    >
      <div className="veil" onClick={() => slide("")} />

      <ReviewInbox />
      <AppSidebar
        groups={groups}
        filteredGroups={filteredGroups}
        groupSummaries={groupSummaries}
        directThreads={filteredDirectThreads}
        activeGroupId={work ? undefined : activeGroup?.id}
        activeDirectId={work ? undefined : activeDirect?.id}
        work={work?.view}
        attention={badge.count}
        onWork={badge.enabled ? view=>openWork({view}) : undefined}
        query={query}
        onQueryChange={search}
        runtime={runtime}
        busy={busy}
        userProfile={userProfile}
        onPickGroup={(g) => pickGroup(g)}
        onPickDirect={(dm) => pickDirect(dm)}
        archived={archived}
        onConversationChanged={conversationChanged}
        onPinGroup={(g, pinned) => {
          void (async () => {
            try {
              const res = await window.relay.pinGroup(g.id, pinned);
              setActiveGroup((prev) =>
                prev?.id === g.id ? { ...prev, pinned: Boolean(res.group.pinned) } : prev,
              );
              await loadGroups();
            } catch (e) {
              notify(String(e).replace(/^.*Error: /, ""));
            }
          })();
        }}
        onPinDirect={(dm, pinned) => {
          void (async () => {
            try {
              const res = await window.relay.pinDirectThread(dm.id, pinned);
              setActiveDirect((prev) =>
                prev?.id === dm.id ? { ...prev, pinned: Boolean(res.thread.pinned) } : prev,
              );
              await loadDirectThreads();
            } catch (e) {
              notify(String(e).replace(/^.*Error: /, ""));
            }
          })();
        }}
        onCreateGroup={() => open("group-create")}
        onDuplicateGroup={duplicateGroup}
        onCreateDirect={() => open("direct-create")}
        onToggleSidebar={toggleSidebar}
        onOpenSettings={() => openSettings("agents")}
        onCloseMobile={() => slide("")}
        onHome={home}
        searchBoxRef={searchBox}
      />

      <div className="center" style={work ? {display:"none"} : undefined}>
        {activeDirect ? (
          <DirectChat key={activeDirect.id+":"+(cleared[activeDirect.id]??0)}
            thread={activeDirect}
            sidebarHidden={sidebarHidden}
            userProfile={userProfile}
            onToggleSidebar={toggleSidebar}
            onOpenNav={() => slide("left")}
            onThreadUpdated={handleDirectUpdated}
            onNotify={notify}
          />
        ) : activeGroup ? (
          <GroupChat key={activeGroup.id}
            group={activeGroup}
            taskFocus={focus}
            onOpenTask={id=>openWork({view:"tasks",groupId:activeGroup.id,id})}
            busy={busy}
            sidebarHidden={sidebarHidden}
            userProfile={userProfile}
            onToggleSidebar={toggleSidebar}
            onOpenNav={() => slide("left")}
            onEdit={() => open("group-edit")}
            onWritingGroup={id=>pickGroup(groups.find(g=>g.id===id))}
            onDuplicate={() => duplicateGroup(activeGroup.id)}
            onManageAgents={() => openSettings("agents")}
            onNotify={notify}
            onMessagesChange={handleMessagesChange}
          />
        ) : (
          <section className="welcome-wrap scroll">
            <div className="welcome-drag drag">
              <button
                type="button"
                className="icon-btn-subtle compact no-drag"
                aria-label="打开菜单"
                onClick={() => slide("left")}
              >
                <Menu size={18} />
              </button>
              {sidebarHidden && (
                <button
                  type="button"
                  className="icon-btn-subtle desktop-only no-drag"
                  title="显示侧边栏 (⌘ B)"
                  aria-label="显示侧边栏"
                  onClick={toggleSidebar}
                >
                  <PanelLeft size={17} />
                </button>
              )}
            </div>
            <div className="welcome-card">
              <div className="welcome-icon">
                <UsersRound size={28} />
              </div>
              <h2 tabIndex={-1} ref={welcomeHeading}>今天想和谁协作？</h2>
              {!agents.length ? <>
                <p className="welcome-desc">连接第一个 Agent，然后发起私聊或创建协作群。</p>
                <div className="welcome-actions">
                  <button className="primary" disabled={busy} onClick={() => openSettings("agents", "detect")}>
                    检测本机 Agent
                  </button>
                  <button disabled={busy} onClick={() => openSettings("agents", "api")}>添加 API</button>
                </div>
                <SetupExample/>
              </> : <p className="welcome-desc">在群聊里分工和审查代码，或与一个 Agent 单独对话。</p>}
              <div className="welcome-actions">
                <button
                  className={agents.length ? "primary" : ""}
                  disabled={busy}
                  onClick={() => open("group-create")}
                >
                  <Plus size={17} />
                  新建群聊
                </button>
                <button
                  disabled={busy}
                  onClick={() => open("direct-create")}
                >
                  <MessageSquare size={15} />
                  新建私聊
                </button>
                <button
                  disabled={busy}
                  onClick={() => openSettings("agents")}
                >
                  <Settings size={15} />
                  管理连接 <ArrowUpRight size={13} />
                  {availableAgentsCount > 0 ? ` (${availableAgentsCount})` : ""}
                </button>
              </div>
            </div>
          </section>
        )}
      </div>

      {work && <TaskWorkspace route={work} change={setWork} close={closeWork} groups={groups}
        showNav={()=>slide("left")} expand={sidebarHidden ? toggleSidebar : undefined}
        onGroup={task=>{
          const target = groups.find(g=>g.id===task.groupId);
          if (!target) {notify("该群不可用，请刷新会话列表");return;}
          pickGroup(target);
          setFocus({id:task.id,groupId:task.groupId,runId:task.runId,sourceId:task.sourceId,state:task.state});
        }}/>}
      {settingsOpen && (
        <SettingsModal
          activeTab={settingsTab}
          onTabChange={(tab) => {
            setSettingsTab(tab);
            if (tab === "agents") {
              void loadAgents();
              void loadPresets();
            }
          }}
          entry={entry}
          feedback={toast}
          groups={groups}
          onClose={() => { showSettings(false); notify(""); }}
          runtime={runtime}
          agents={agents}
          detected={detected}
          presets={presets.length > 0 ? presets : undefined}
          roles={roles}
          busy={busy}
          detecting={detecting}
          appearance={appearance}
          onUpdateAppearance={updateAppearance}
          userProfile={userProfile}
          onUpdateUserProfile={updateUserProfile}
          onNotify={notify}
          onDetect={async () => {
            if (detecting) return;
            setDetecting(true);
            try {
              const res = await window.relay.detectAgents();
              setDetected(res.detected);
              // A sidecar can become ready or be revoked outside Relay.
              // Sync saved Antigravity rows without running a model test.
              const host = res.detected.find(item => item.kind === "antigravity_desktop");
              const stale = agents.filter(agent => host && agent.kind === host.kind &&
                (agent.status !== host.status || agent.detail !== host.detail));
              if (stale.length) {
                for (const agent of stale) await window.relay.testAgent(agent.id, false);
                await Promise.all([loadAgents(), loadGroups(), loadDirectThreads()]);
              }
            } catch (e) {
              notify(String(e).replace(/^.*Error: /, ""));
            } finally {
              setDetecting(false);
            }
          }}
          onStartCodexDaemon={() =>
            attempt(async () => {
              const started = await window.relay.startCodexDaemon();
              const res = await window.relay.detectAgents();
              setDetected(res.detected);
              notify(
                started.probe.status === "available"
                  ? "Codex 官方托管 Daemon 已启动并通过握手"
                  : started.probe.detail,
              );
            })
          }
          onSaveAgent={async (params: {
            name: string;
            kind: AgentKind;
            endpoint: string;
            model?: string;
            protocol?: ApiProtocol;
            models?: string[];
            apiKey?: string;
          }) => {
            let saved = false;
            await attempt(async () => {
              await window.relay.saveAgent(params);
              saved = true;
              await loadAgents();
              await loadGroups();
              await loadDirectThreads();
              notify("已保存 Agent 连接");
            });
            return saved;
          }}
          onFetchModels={(params) => window.relay.fetchModels(params)}
          onTestAgent={checkConnection}
          onRemoveAgent={(id) =>
            attempt(async () => {
              await window.relay.removeAgent(id);
              await loadAgents();
              notify("已移除 Agent 连接");
            })
          }
          onConfigureRole={(params: {
            id: string;
            promptMode: PromptMode;
            promptText: string;
          }) =>
            attempt(async () => {
              await window.relay.configureRole(params);
              await loadRoles();
              await loadGroups();
              notify("角色提示词配置已保存");
            })
          }
          onResetRole={(id) =>
            attempt(async () => {
              await window.relay.resetRole(id);
              await loadRoles();
              await loadGroups();
              notify("已恢复默认系统提示词");
            })
          }
          onCreateCustomRole={async (params: {
            id?: string;
            name: string;
            description: string;
            accessMode: RoleAccessMode;
            promptText: string;
            structuredVerdict: boolean;
          }) => {
            let saved = false;
            await attempt(async () => {
              if (params.id) await window.relay.updateCustomRole({ ...params, id: params.id });
              else await window.relay.createCustomRole(params);
              saved = true;
              await loadRoles();
              await loadGroups();
              notify(params.id ? "已更新自定义角色" : "已创建自定义角色");
            });
            return saved;
          }}
          onRemoveCustomRole={(id) =>
            attempt(async () => {
              await window.relay.removeCustomRole(id);
              await loadRoles();
              notify("已删除自定义角色");
            })
          }
        />
      )}

      {modal && (
        <Modal
          wide={modal !== "direct-create"}
          title={typeof modal === "object" ? "复制群聊" : {
            "group-create": "创建协作群聊",
            "group-edit": "编辑群聊与成员",
            "direct-create": "新建独立私聊",
          }[modal]}
          close={() => open("")}
        >
          {modal === "direct-create" ? (
            <NewDirectModal
              agents={agents}
              busy={busy}
              onManageAgents={() => openSettings("agents")}
              onCancel={() => open("")}
              onCreate={(params) =>
                attempt(async () => {
                  const res = await window.relay.createDirectThread(params);
                  await loadDirectThreads();
                  pickDirect(res.thread);
                })
              }
            />
          ) : (
            <GroupEditor
              initial={modal === "group-edit" ? activeGroup : undefined}
              copy={typeof modal === "object" ? modal.copy : undefined}
              agents={agents}
              roles={roles}
              busy={busy}
              onPickWorkspace={() => window.relay.pickWorkspace()}
              onManageAgents={() => openSettings("agents")}
              onManageRoles={() => openSettings("roles")}
              onVerify={checkConnection}
              onCancel={() => open("")}
              onSubmit={(params: {
                name: string;
                workspacePath: string;
                description: string;
                members: GroupMemberDraft[];
              }) =>
                attempt(async () => {
                  const res =
                    modal === "group-edit" && activeGroup
                      ? await window.relay.updateGroup({
                          id: activeGroup.id,
                          revision: activeGroup.revision,
                          ...params,
                        })
                      : await window.relay.createGroup(params);
                  await loadGroups();
                  if (typeof modal === "object") search("");
                  pickGroup(res.group);
                  notify(
                    modal === "group-edit" ? "群聊已更新" : "群聊创建成功",
                  );
                })
              }
            />
          )}
          {toast && !settingsOpen && <div className="toast" role="status">{toast}</div>}
        </Modal>
      )}

      {toast && !settingsOpen && !modal && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </main>
  );
}
