import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Menu, MessageSquare, Plus, Settings, X } from "lucide-react";
import {
  applyAppearance,
  loadAppearance,
  saveAppearance,
  type AppearanceSettings,
} from "./appearance";
import { AppSidebar, type GroupSummaryMeta } from "./AppSidebar";
import { formatMessageSnippet } from "./chatUtils";
import { GroupChat } from "./GroupChat";
import { GroupEditor } from "./GroupModal";
import {
  type AgentConnection,
  type AgentKind,
  type DetectedAgent,
  type Group,
  type GroupMemberDraft,
  type GroupMessage,
  type PromptMode,
  type RoleAccessMode,
  type RoleSpec,
} from "./model";
import { SettingsModal, type SettingsTab } from "./SettingsModal";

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

export function App() {
  const [runtime, connect] = useState("");
  const [agents, setAgents] = useState<AgentConnection[]>([]);
  const [detected, setDetected] = useState<DetectedAgent[]>([]);
  const [roles, setRoles] = useState<RoleSpec[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupSummaries, setGroupSummaries] = useState<
    Record<string, GroupSummaryMeta>
  >({});
  const [activeGroup, setActiveGroup] = useState<Group>();
  const [busy, setBusy] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [appearance, setAppearance] = useState<AppearanceSettings>(() =>
    loadAppearance(),
  );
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
  const [modal, open] = useState("");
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

  const filteredGroups = groups.filter((g) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      g.name.toLowerCase().includes(q) ||
      g.workspacePath.toLowerCase().includes(q) ||
      g.members.some((m) => m.displayName.toLowerCase().includes(q))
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

  const handleMessagesChange = useCallback(
    (groupId: string, messages: GroupMessage[]) => {
      const last = messages[messages.length - 1];
      if (!last) return;
      const group = groups.find((g) => g.id === groupId);
      const member = group?.members.find((m) => m.id === last.memberId);
      setGroupSummaries((prev) => ({
        ...prev,
        [groupId]: {
          lastSender:
            last.senderKind === "user"
              ? "我"
              : last.senderKind === "agent"
                ? member?.displayName || last.memberName
                : "",
          lastSnippet: formatMessageSnippet(last),
          lastAt: last.createdAt,
        },
      }));
    },
    [groups],
  );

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

  function pickGroup(group?: Group) {
    setActiveGroup(group);
    slide("");
    open("");
  }

  function openSettings(tab: SettingsTab = "agents") {
    setSettingsTab(tab);
    if (tab === "agents") {
      void loadAgents();
    }
    open("settings");
    slide("");
  }

  useEffect(() => {
    void attempt(async () => {
      const st = await window.relay.status();
      connect(st.runtime || (st.python ? `python-${st.python}` : ""));
      await loadAgents();
      await loadRoles();
      const loadedGroups = await loadGroups();
      if (loadedGroups[0]) setActiveGroup(loadedGroups[0]);
      for (const g of loadedGroups) {
        try {
          const state = await window.relay.chatState(g.id);
          handleMessagesChange(g.id, state.messages);
        } catch {
          /* ignore per-group preview errors */
        }
      }
    });
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") slide("");
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        slide("left");
        requestAnimationFrame(() => searchBox.current?.focus());
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [handleMessagesChange]);

  useEffect(() => {
    if (toast) {
      const id = setTimeout(() => notify(""), 4200);
      return () => clearTimeout(id);
    }
  }, [toast]);

  return (
    <main className={"shell " + drawer}>
      <div className="veil" onClick={() => slide("")} />

      <AppSidebar
        groups={groups}
        filteredGroups={filteredGroups}
        groupSummaries={groupSummaries}
        activeGroupId={activeGroup?.id}
        query={query}
        onQueryChange={search}
        runtime={runtime}
        busy={busy}
        onPickGroup={(g) => pickGroup(g)}
        onCreateGroup={() => open("group-create")}
        onOpenSettings={() => openSettings("agents")}
        onCloseMobile={() => slide("")}
        searchBoxRef={searchBox}
      />

      <div className="center">
        {activeGroup ? (
          <GroupChat
            group={activeGroup}
            busy={busy}
            onOpenNav={() => slide("left")}
            onEdit={() => open("group-edit")}
            onManageAgents={() => openSettings("agents")}
            onDelete={() => open("group-remove")}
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
            </div>
            <div className="welcome-card">
              <div className="welcome-icon">
                <MessageSquare size={26} />
              </div>
              <span className="eyebrow">AI COLLABORATION</span>
              <h2>创建你的第一个协作群聊</h2>
              <p className="welcome-desc">
                接入本机 Codex、Antigravity 或 OpenAI 兼容
                API，分配角色后通过 @ 与自动交接协作完成研发任务。
              </p>
              <div className="welcome-actions">
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => open("group-create")}
                >
                  <Plus size={16} />
                  新建群聊
                </button>
                <button
                  disabled={busy}
                  onClick={() => openSettings("agents")}
                >
                  <Settings size={15} />
                  打开设置
                  {availableAgentsCount > 0 ? ` (${availableAgentsCount})` : ""}
                </button>
              </div>
            </div>
          </section>
        )}
      </div>

      {modal === "settings" && (
        <SettingsModal
          activeTab={settingsTab}
          onTabChange={(tab) => {
            setSettingsTab(tab);
            if (tab === "agents") void loadAgents();
          }}
          onClose={() => open("")}
          runtime={runtime}
          agents={agents}
          detected={detected}
          roles={roles}
          busy={busy}
          detecting={detecting}
          appearance={appearance}
          onUpdateAppearance={updateAppearance}
          onDetect={async () => {
            if (detecting) return;
            setDetecting(true);
            try {
              const res = await window.relay.detectAgents();
              setDetected(res.detected);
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
          onSaveAgent={(params: {
            name: string;
            kind: AgentKind;
            endpoint: string;
            model?: string;
            apiKey?: string;
          }) =>
            attempt(async () => {
              await window.relay.saveAgent(params);
              await loadAgents();
              await loadGroups();
              notify("已保存 Agent 连接");
            })
          }
          onTestAgent={(id) =>
            attempt(async () => {
              const res = await window.relay.testAgent(id);
              await loadAgents();
              await loadGroups();
              notify(
                res.agent.status === "available"
                  ? "连接可用"
                  : res.agent.detail || "连接检查完成",
              );
            })
          }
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
          onCreateCustomRole={(params: {
            name: string;
            description: string;
            accessMode: RoleAccessMode;
            promptText: string;
            structuredVerdict: boolean;
          }) =>
            attempt(async () => {
              await window.relay.createCustomRole(params);
              await loadRoles();
              notify("已创建自定义角色");
            })
          }
          onRemoveCustomRole={(id) =>
            attempt(async () => {
              await window.relay.removeCustomRole(id);
              await loadRoles();
              notify("已删除自定义角色");
            })
          }
        />
      )}

      {(modal === "group-create" ||
        modal === "group-edit" ||
        modal === "group-remove") && (
        <Modal
          wide={modal === "group-create" || modal === "group-edit"}
          title={
            {
              "group-create": "创建协作群聊",
              "group-edit": "编辑群聊与成员",
              "group-remove": "删除协作群聊",
            }[modal] || ""
          }
          close={() => open("")}
        >
          {modal === "group-create" || modal === "group-edit" ? (
            <GroupEditor
              initial={modal === "group-edit" ? activeGroup : undefined}
              agents={agents}
              roles={roles}
              busy={busy}
              onPickWorkspace={() => window.relay.pickWorkspace()}
              onManageAgents={() => openSettings("agents")}
              onManageRoles={() => openSettings("roles")}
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
                  pickGroup(res.group);
                  notify(
                    modal === "group-edit" ? "群聊已更新" : "群聊创建成功",
                  );
                })
              }
            />
          ) : (
            <>
              <p>
                将删除群聊「{activeGroup?.name}
                」及其成员绑定，已绑定的项目目录和 Agent 连接不受影响。
              </p>
              <div className="actions">
                <button onClick={() => open("")}>取消</button>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    void attempt(async () => {
                      if (!activeGroup) return;
                      await window.relay.removeGroup(activeGroup.id);
                      const remaining = await loadGroups();
                      pickGroup(remaining[0]);
                      notify("已删除群聊");
                    })
                  }
                >
                  确认删除
                </button>
              </div>
            </>
          )}
        </Modal>
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </main>
  );
}
