import { ClaudeHandoff } from "./ClaudeHandoff";
import { memberLabel } from "./memberLabel";
import { AtSign, PanelRightClose, Pencil, Plus } from "lucide-react";
import { AttachmentCard } from "./AttachmentCard";
import type { ChatArtifact } from "./chatUtils";
import { mapAgentStatusToPresence, MemberAvatar } from "./MemberAvatar";
import {
  agentKindLabels,
  agentStatusLabels,
  roleLabels,
  type Group,
  type GroupMember,
  type GroupRun,
} from "./model";
import { DEFAULT_USER_PROFILE, type UserProfile } from "./userProfile";

function conversationHint(member: GroupMember, project: string) {
  if (member.agentKind === "openai_compat") return "由 Relay 提供上下文，可在「群记忆」中管理。";
  if (member.agentKind === "antigravity_desktop" && member.roleAccessMode === "read_only")
    return project ? "Antigravity 无法保证项目只读，请换用支持只读的连接。" :
      "无项目的只读对话每轮新开会话，历史由 Relay 按授权提供。";
  if (!member.agentKind) return "请先选择连接。";
  return member.sessionId ? "已绑定。单独 @ 此成员时会尝试续用原会话。" : "尚未绑定应用会话。";
}

export function GroupMemberPanel({
  group,
  activeRun,
  artifacts,
  selectedMember,
  userProfile = DEFAULT_USER_PROFILE,
  onSelectMember,
  onMentionMember,
  onEditGroup,
  onPreviewArtifact,
  onDownloadArtifact,
  onCollapse,
}: {
  group: Group;
  activeRun: GroupRun | null;
  artifacts: ChatArtifact[];
  selectedMember: GroupMember | null;
  userProfile?: UserProfile;
  onSelectMember: (member: GroupMember | null) => void;
  onMentionMember: (displayName: string) => void;
  onEditGroup: () => void;
  onPreviewArtifact: (artifact: ChatArtifact) => void;
  onDownloadArtifact: (artifact: ChatArtifact) => void;
  onCollapse?: () => void;
}) {
  const totalCount = group.members.length + 1; // +1 for local owner

  return (
    <aside className="right-panel" aria-label="群成员与群文件">
      <div className="rp-head drag">
        <span className="rp-title">群成员 · {totalCount}</span>
        <div className="rp-head-actions no-drag">
          <button
            type="button"
            className="icon-btn-subtle"
            title="添加或编辑成员"
            aria-label="添加成员"
            onClick={onEditGroup}
          >
            <Plus size={16} />
          </button>
          {onCollapse && (
            <button
              type="button"
              className="icon-btn-subtle"
              title="收起右栏 (⌘ \)"
              aria-label="收起群成员面板"
              onClick={onCollapse}
            >
              <PanelRightClose size={16} />
            </button>
          )}
        </div>
      </div>

      <div className="rp-body scroll">
        <div id="rp-member-list" className="rp-member-list">
          {/* Local Owner */}
          <div className="rp-member-row owner">
            <MemberAvatar
              name={userProfile.displayName}
              isUser
              customAvatarUrl={userProfile.avatarUrl}
              size={38}
              presence="online"
              showPresence
            />
            <div className="rp-member-meta">
              <b>{userProfile.displayName}</b>
              <small>群主</small>
            </div>
          </div>

          {group.members.map((m) => {
            const isRunning =
              activeRun?.state === "running" && activeRun.activeMemberId === m.id;
            const presence = mapAgentStatusToPresence(m.agentStatus, isRunning);
            const isSelected = selectedMember?.id === m.id;
            return (
              <div key={m.id} className="rp-member-item-wrap">
                <button
                  type="button"
                  className={`rp-member-row ${isSelected ? "selected" : ""}`.trim()}
                  title={memberLabel(m, isRunning)}
                  onClick={() => onSelectMember(isSelected ? null : m)}
                >
                  <MemberAvatar
                    memberId={m.id}
                    name={m.agentName || m.displayName}
                    role={m.role}
                    iconDataUrl={m.agentIconDataUrl}
                    kind={m.agentKind}
                    endpoint={m.agentEndpoint}
                    size={38}
                    presence={presence}
                    showPresence
                  />
                  <div className="rp-member-meta">
                    <b>{m.displayName}</b>
                    <small>{memberLabel(m, isRunning)}</small>
                  </div>
                </button>

                {isSelected && (
                  <div className="rp-member-detail">
                    <dl>
                      <dt>角色</dt>
                      <dd>{m.roleName || roleLabels[m.role] || m.role}</dd>
                      <dt>引擎</dt>
                      <dd>
                        {m.agentName || "未绑定"}
                        {m.agentKind ? ` · ${agentKindLabels[m.agentKind]}` : ""}
                      </dd>
                      <dt>状态</dt>
                      <dd className={`status-text ${presence}`}>
                        {isRunning
                          ? "执行中"
                          : agentStatusLabels[m.agentStatus] || m.agentStatus}
                      </dd>
                      <dt>普通对话</dt>
                      <dd>{conversationHint(m, group.workspacePath)}</dd>
                      {isRunning && activeRun?.requirement && (
                        <>
                          <dt>当前任务</dt>
                          <dd>{activeRun.requirement.slice(0, 60)}</dd>
                        </>
                      )}
                    </dl>
                    {m.agentKind && m.agentKind !== "openai_compat" && <details>
                      <summary>何时另开会话？</summary>
                      <small>
                        在桌面「对话」中，多人点名或本次跳过历史时会分开处理。团队任务、修复工作树和独立审查不沿用普通对话。
                        可在回复旁点「查看输入」核对「续聊」标记。
                      </small>
                    </details>}
                    {m.agentKind === "claude_desktop" && m.sessionId && (
                      <ClaudeHandoff kind="group" id={group.id} member={m.id} disabled={isRunning} />
                    )}
                    <div className="rp-detail-actions">
                      <button
                        type="button"
                        className="rp-action-btn"
                        onClick={() => onMentionMember(m.displayName)}
                      >
                        <AtSign size={13} />
                        提及
                      </button>
                      <button
                        type="button"
                        className="rp-action-btn"
                        onClick={onEditGroup}
                      >
                        <Pencil size={13} />
                        编辑
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <section className="rp-files-section">
          <div className="rp-files-head">
            <span>群文件</span>
            {artifacts.length > 0 && <small>{artifacts.length}</small>}
          </div>
          {artifacts.length > 0 ? (
            <div className="rp-files-list">
              {artifacts.map((art) => (
                <AttachmentCard
                  key={art.id}
                  artifact={art}
                  compact
                  onPreview={onPreviewArtifact}
                  onDownload={onDownloadArtifact}
                />
              ))}
            </div>
          ) : (
            <p className="rp-files-empty">暂无交付文件或代码差异</p>
          )}
        </section>
      </div>
    </aside>
  );
}
