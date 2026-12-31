import type { GroupCopy } from "./groupCopy";
import { defaultTeamLeader } from "../../relayd/mentions";
import { buildExecutionPrompt, memberPromptText, teamStages } from "../../relayd/rolePrompt";
import { useEffect, useRef, useState } from "react";
import { SetupReview } from "./work/SetupReview";
import { FolderOpen, Plus, Settings2, SlidersHorizontal, Trash2 } from "lucide-react";
import {
  roleLabels,
  type AgentConnection,
  type AgentRole,
  type Group,
  type GroupMemberDraft,
  type GroupPromptMode,
  type RoleSpec,
} from "./model";

const sessionPromptModeLabels: Record<GroupPromptMode, string> = {
  "": "跟随角色",
  default: "使用原始默认",
  append: "追加群规则",
  inherit_append: "沿用全局并追加",
  override: "本群替换",
};

export function GroupEditor({
  initial,
  copy,
  agents,
  roles,
  busy,
  onPickWorkspace,
  onManageAgents,
  onManageRoles,
  onVerify,
  onSubmit,
  onCancel,
}: {
  initial?: Group;
  copy?: GroupCopy;
  agents: AgentConnection[];
  roles?: RoleSpec[];
  busy: boolean;
  onPickWorkspace: () => Promise<string>;
  onManageAgents: () => void;
  onManageRoles?: () => void;
  onVerify?: (id:string)=>Promise<void>;
  onSubmit: (params: {
    commandId?: string;
    name: string;
    workspacePath: string;
    description: string;
    members: GroupMemberDraft[];
  }) => Promise<void>;
  onCancel: () => void;
}) {
  const builtinRoles = (roles || []).filter((r) => r.source === "builtin");
  const customRoles = (roles || []).filter((r) => r.source === "custom");
  const hasDynamicRoles = builtinRoles.length > 0 || customRoles.length > 0;

  const defaultAgentId =
    agents.find((a) => a.status === "available")?.id || agents[0]?.id || "";
  const seed = copy ?? initial;
  const [name, setName] = useState(seed?.name || "");
  const [workspacePath, setWorkspacePath] = useState(
    seed?.workspacePath || "",
  );
  const [description, setDescription] = useState(seed?.description || "");
  const [openPromptIdx, setOpenPromptIdx] = useState<number | null>(null);
  const [members, setMembers] = useState<GroupMemberDraft[]>(() =>
    copy?.members ?? (initial?.members.length
      ? initial.members.map((m) => ({
          id: m.id,
          displayName: m.displayName,
          role: m.role,
          agentId: m.agentId,
          promptMode: m.promptMode || "",
          promptText: m.promptText || "",
          sessionId: m.sessionId || "",
        }))
      : [
          {
            displayName: "开发者",
            role: "developer",
            agentId: defaultAgentId,
            promptMode: "",
            promptText: "",
          },
          {
            displayName: "代码评审者",
            role: "code_reviewer",
            agentId: defaultAgentId,
            promptMode: "",
            promptText: "",
          },
        ]),
  );
  const defaultLeader = members.length > 1 ? defaultTeamLeader(members) : undefined;
  const leaderRole = builtinRoles.find(r => r.id === "leader");
  useEffect(() => {
    if (defaultAgentId && !copy) setMembers(prev => prev.map(m =>
      m.agentId ? m : { ...m, agentId: defaultAgentId }));
  }, [defaultAgentId, copy]);
  const [error, setError] = useState("");

  const updateMember = (idx: number, patch: Partial<GroupMemberDraft>) => {
    setMembers((prev) =>
      prev.map((m, i) => (i === idx ? { ...m, ...patch } : m)),
    );
    setError("");
  };

  const addMember = () => {
    setMembers((prev) => [
      ...prev,
      {
        displayName: `成员 ${prev.length + 1}`,
        role: "general",
        agentId: defaultAgentId,
        promptMode: "",
        promptText: "",
      },
    ]);
    setError("");
  };

  const removeMember = (idx: number) => {
    setMembers((prev) => prev.filter((_, i) => i !== idx));
    if (openPromptIdx === idx) setOpenPromptIdx(null);
    setError("");
  };

  const pending = useRef<{input:string; id:string} | null>(null);
  const handleSave = async () => {
    if (!name.trim()) {
      setError("请填写群聊名称");
      return;
    }
    if (members.length === 0) {
      setError("请至少添加一名成员");
      return;
    }
    const seen = new Set<string>();
    for (const m of members) {
      const display = m.displayName.trim();
      if (!display) {
        setError("成员名称不能为空");
        return;
      }
      if (seen.has(display.toLowerCase())) {
        setError(`成员名称重复：${display}`);
        return;
      }
      seen.add(display.toLowerCase());
      if (!m.agentId || (copy && !agents.some(agent => agent.id === m.agentId))) {
        setError(`「${display}」未绑定 Agent`);
        return;
      }
      if (
        (m.promptMode && m.promptMode !== "default") &&
        !(m.promptText || "").trim()
      ) {
        setError(`「${display}」的提示词不能为空`);
        return;
      }
    }
    setError("");
    const values = {
      name: name.trim(),
      workspacePath: workspacePath.trim(),
      description: description.trim(),
      members: members.map((m):GroupMemberDraft => ({
        ...m,
        displayName: m.displayName.trim(),
        promptMode: m.promptMode || "",
        promptText:
          m.promptMode && m.promptMode !== "default"
            ? (m.promptText || "").trim()
            : "",
      })),
    };
    if (initial) return onSubmit(values);
    const input=JSON.stringify(values);
    if (pending.current?.input!==input) pending.current={input,id:crypto.randomUUID()};
    await onSubmit({...values,commandId:pending.current.id});
  };

  return (
    <div className="group-editor">
      <div className="form-grid-2">
        <label>
          群聊名称
          <input
            aria-label="群聊名称"
            value={name}
            placeholder="例如：Bug 修复小组"
            onChange={(e) => {
              setName(e.target.value);
              setError("");
            }}
          />
        </label>
        <label>
          备注（可选）
          <input
            aria-label="群聊说明"
            value={description}
            placeholder="简短备注"
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
      </div>

      <label>
        项目目录
        <div className="inline-input">
          <input
            aria-label="项目目录"
            value={workspacePath}
            placeholder="可选，用于读写代码"
            onChange={(e) => setWorkspacePath(e.target.value)}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void onPickWorkspace().then((p) => {
                if (p) setWorkspacePath(p);
              })
            }
          >
            <FolderOpen size={14} />
            选择
          </button>
        </div>
      </label>

      <div className="members-header">
        <b>成员（{members.length}）</b>
        <div className="actions">
          {onManageRoles && (
            <button type="button" onClick={onManageRoles}>
              <Settings2 size={14} />
              全局角色
            </button>
          )}
          <button type="button" onClick={onManageAgents}>
            <Settings2 size={14} />
            Agent
          </button>
          <button type="button" onClick={addMember}>
            <Plus size={14} />
            添加
          </button>
        </div>
      </div>

      {copy && <small className="empty-hint">不复制聊天记录和群记忆。</small>}
      {!copy && defaultLeader?.displayName.trim() && (
        <small className="empty-hint">
          团队分工默认由 @{defaultLeader.displayName.trim()} 负责。首位 Leader 优先，也可在消息中先 @ 其他成员临时负责。
        </small>
      )}

      {agents.length === 0 && (
        <div className="warning-banner">尚未连接 Agent，请先配置</div>
      )}

      <div className="member-rows">
        <div className="member-row-head">
          <span>名称（@）</span>
          <span>角色</span>
          <span>Agent</span>
          <span>提示词</span>
          <span />
        </div>
        {members.map((m, idx) => {
          const role = roles?.find(r => r.id === m.role);
          const effectivePrompt = role && memberPromptText(role, m.promptMode || "", m.promptText || "");
          const hasOverride = Boolean(m.promptMode);
          const isOpen = openPromptIdx === idx;
          return (
            <div className="member-row-wrap" key={m.id || idx}>
              <div className="member-row">
                <input
                  aria-label={`成员 ${idx + 1} 名称`}
                  value={m.displayName}
                  placeholder="显示名"
                  onChange={(e) =>
                    updateMember(idx, { displayName: e.target.value })
                  }
                />
                <select
                  aria-label={`成员 ${idx + 1} 角色`}
                  value={m.role}
                  onChange={(e) =>
                    updateMember(idx, { role: e.target.value as AgentRole })
                  }
                >
                  {hasDynamicRoles ? (
                    <>
                      <optgroup label="内置角色">
                        {builtinRoles.map((role) => (
                          <option key={role.id} value={role.id}>
                            {role.name}
                          </option>
                        ))}
                      </optgroup>
                      {customRoles.length > 0 && (
                        <optgroup label="自定义角色">
                          {customRoles.map((role) => (
                            <option key={role.id} value={role.id}>
                              {role.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </>
                  ) : (
                    Object.keys(roleLabels)
                      .filter((k) => k !== "reviewer")
                      .map((role) => (
                        <option key={role} value={role}>
                          {roleLabels[role]}
                        </option>
                      ))
                  )}
                </select>
                <select
                  aria-label={`成员 ${idx + 1} Agent`}
                  value={copy && !agents.some(agent => agent.id === m.agentId) ? "" : m.agentId}
                  onChange={(e) =>
                    updateMember(idx, { agentId: e.target.value })
                  }
                >
                  <option value="">选择 Agent…</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={hasOverride || isOpen ? "chip-on" : ""}
                  aria-label={`配置成员 ${idx + 1} 提示词`}
                  onClick={() => setOpenPromptIdx(isOpen ? null : idx)}
                >
                  <SlidersHorizontal size={13} />
                  {sessionPromptModeLabels[m.promptMode || ""]}
                </button>
                <button
                  type="button"
                  className="danger"
                  aria-label={`删除成员 ${idx + 1}`}
                  disabled={members.length <= 1}
                  onClick={() => removeMember(idx)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
              {isOpen && (
                <div className="member-prompt-box">
                  <div className="row">
                    <div className="mode-row">
                      {(["", "inherit_append", "default", "append", "override"] as const).map(
                        (pm) => (
                          <button
                            type="button"
                            key={pm || "inherit"}
                            className={
                              (m.promptMode || "") === pm ? "on" : ""
                            }
                            onClick={() => updateMember(idx, { promptMode: pm })}
                          >
                            {sessionPromptModeLabels[pm]}
                          </button>
                        ),
                      )}
                    </div>
                    <span className="pill">仅本群生效</span>
                  </div>
                  {m.promptMode && m.promptMode !== "default" && (
                    <textarea
                      rows={3}
                      aria-label={`成员 ${idx + 1} 群聊提示词`}
                      value={m.promptText || ""}
                      placeholder={
                        m.promptMode !== "override"
                          ? "追加的提示词规则…"
                          : "覆盖后的提示词…"
                      }
                      onChange={(e) =>
                        updateMember(idx, { promptText: e.target.value })
                      }
                    />
                  )}
                  {role && effectivePrompt && <details>
                    <summary>预览生效提示词 · {m.promptMode === "override" ? "仅本群" :
                      !m.promptMode || m.promptMode === "inherit_append" ? "包含角色的全局配置" :
                      role.source === "custom" ? "基于自定义角色" : "基于原始默认，不使用全局修改"}</summary>
                    <pre>{buildExecutionPrompt({ ...role, effectivePrompt })}</pre>
                  </details>}
                  {role && <details>
                    <summary>团队协作各阶段的附加规则</summary>
                    <p>团队步骤使用本群角色正文和对应阶段规则，输出格式以该步骤为准。分工、认领、改派和复核不操作项目。执行权限由连接、项目授权和任务清单共同限制。</p>
                    <dl>{teamStages.map(([kind, label, rule]) =>
                      <div key={kind}><dt>{label}</dt><dd>{rule}</dd></div>)}</dl>
                  </details>}
                  {leaderRole && m.role !== "leader" && <details>
                    <summary>临时负责时附加的全局 Leader 规则 · 只读</summary>
                    <pre>{leaderRole.effectivePrompt}</pre>
                  </details>}
                  {!copy && agents.find((a) => a.id === m.agentId)?.kind ===
                    "antigravity_desktop" && (
                    <details>
                      <summary>高级设置 · 使用已有的 Antigravity 会话</summary>
                      <label>
                        会话 ID（留空自动创建）
                        <input
                          aria-label={`成员 ${idx + 1} 会话 ID`}
                          value={m.sessionId || ""}
                          onChange={(e) =>
                            updateMember(idx, { sessionId: e.target.value })
                          }
                        />
                      </label>
                    </details>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!initial && <SetupReview members={members} agents={agents} roles={roles} busy={busy}
        workspacePath={workspacePath} onVerify={onVerify}/>}
      {error && <p className="form-error">{error}</p>}

      <div className="actions">
        <button type="button" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => void handleSave()}
        >
          {initial ? "保存" : "创建群聊"}
        </button>
      </div>
    </div>
  );
}
