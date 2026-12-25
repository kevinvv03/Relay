import { useState } from "react";
import { AtSign, ChevronDown, ChevronRight, Pencil, Plus, X } from "lucide-react";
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

const MEMBERS_EXPANDED_KEY = "relay.members_expanded.v1";

function loadMembersExpanded(): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return true;
    const raw = window.localStorage.getItem(MEMBERS_EXPANDED_KEY);
    return raw === null ? true : raw === "1";
  } catch {
    return true;
  }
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
  onCloseMobile,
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
  onCloseMobile?: () => void;
}) {
  const [membersExpanded, setMembersExpanded] = useState(loadMembersExpanded);
  const totalCount = group.members.length + 1; // +1 for local owner

  const toggleMembers = () => {
    setMembersExpanded((prev) => {
      const next = !prev;
      try {
        window.localStorage?.setItem(MEMBERS_EXPANDED_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  return (
    <aside className="right-panel" aria-label="群成员与群文件">
      <div className="rp-head drag">
        <button
          type="button"
          className="rp-collapse-toggle no-drag"
          aria-expanded={membersExpanded}
          aria-controls="rp-member-list"
          aria-label={membersExpanded ? "收起群成员" : "展开群成员"}
          onClick={toggleMembers}
        >
          {membersExpanded ? (
            <ChevronDown size={15} />
          ) : (
            <ChevronRight size={15} />
          )}
          <span className="rp-title">群成员 · {totalCount}</span>
        </button>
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
          {onCloseMobile && (
            <button
              type="button"
              className="icon-btn-subtle mobile-only"
              aria-label="关闭成员面板"
              onClick={onCloseMobile}
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      <div className="rp-body scroll">
        {membersExpanded && (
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
                      <small>{m.roleName || roleLabels[m.role] || m.role}</small>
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
                        {isRunning && activeRun?.requirement && (
                          <>
                            <dt>当前任务</dt>
                            <dd>{activeRun.requirement.slice(0, 60)}</dd>
                          </>
                        )}
                      </dl>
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
        )}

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
