import {
  Bug,
  Code2,
  Layers,
  Palette,
  Plus,
  Search,
  Settings,
  SquarePen,
  Terminal,
  Users,
  X,
} from "lucide-react";
import { resolveGroupAvatarTheme } from "./avatars";
import { formatRelativeDateTime } from "./chatUtils";
import { MemberAvatar } from "./MemberAvatar";
import type { Group } from "./model";

export interface GroupSummaryMeta {
  lastSender?: string;
  lastSnippet?: string;
  lastAt?: string;
  unread?: number;
}

/**
 * Extensible contract for future direct message threads with AI members.
 * Kept empty until backend DM persistence is implemented — never populated with fake data.
 */
export interface DirectThread {
  id: string;
  memberId: string;
  displayName: string;
  role?: string;
  lastSnippet?: string;
  lastAt?: string;
  unread?: number;
}

function GroupGlyph({ groupId }: { groupId: string }) {
  const theme = resolveGroupAvatarTheme(groupId);
  const Icon =
    theme.icon === "code"
      ? Code2
      : theme.icon === "bug"
        ? Bug
        : theme.icon === "palette"
          ? Palette
          : theme.icon === "layers"
            ? Layers
            : theme.icon === "terminal"
              ? Terminal
              : Users;

  return (
    <span
      className="group-avatar"
      style={{ backgroundColor: theme.bg, color: theme.fg }}
      aria-hidden="true"
    >
      <Icon size={18} />
    </span>
  );
}

export function GroupAvatar({
  groupId,
  size = 38,
}: {
  groupId: string;
  size?: number;
}) {
  const theme = resolveGroupAvatarTheme(groupId);
  const Icon =
    theme.icon === "code"
      ? Code2
      : theme.icon === "bug"
        ? Bug
        : theme.icon === "palette"
          ? Palette
          : theme.icon === "layers"
            ? Layers
            : theme.icon === "terminal"
              ? Terminal
              : Users;

  return (
    <span
      className="group-avatar"
      style={{
        width: size,
        height: size,
        backgroundColor: theme.bg,
        color: theme.fg,
      }}
      aria-hidden="true"
    >
      <Icon size={Math.round(size * 0.48)} />
    </span>
  );
}

export function AppSidebar({
  groups,
  filteredGroups,
  groupSummaries,
  directThreads = [],
  activeGroupId,
  query,
  onQueryChange,
  runtime,
  busy,
  onPickGroup,
  onCreateGroup,
  onOpenSettings,
  onCloseMobile,
  searchBoxRef,
}: {
  groups: Group[];
  filteredGroups: Group[];
  groupSummaries: Record<string, GroupSummaryMeta>;
  directThreads?: DirectThread[];
  activeGroupId?: string;
  query: string;
  onQueryChange: (q: string) => void;
  runtime: string;
  busy: boolean;
  onPickGroup: (group: Group) => void;
  onCreateGroup: () => void;
  onOpenSettings: () => void;
  onCloseMobile?: () => void;
  searchBoxRef: React.RefObject<HTMLInputElement | null>;
}) {
  return (
    <aside className="nav">
      <div className="brand drag">
        <div className="brand-left">
          <i className="mark" aria-hidden="true" />
          <h1>Relay</h1>
        </div>
        <div className="brand-actions no-drag">
          <button
            type="button"
            className="icon-btn-subtle"
            title="新建群聊"
            aria-label="新建群聊"
            disabled={busy}
            onClick={onCreateGroup}
          >
            <SquarePen size={17} />
          </button>
          {onCloseMobile && (
            <button
              type="button"
              className="icon-btn-subtle compact"
              aria-label="关闭侧栏"
              onClick={onCloseMobile}
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      <div className="search-wrap">
        <div className="search-box">
          <Search size={15} />
          <input
            ref={searchBoxRef}
            aria-label="搜索群聊"
            value={query}
            placeholder="搜索"
            onChange={(e) => onQueryChange(e.target.value)}
          />
          <kbd>⌘ K</kbd>
        </div>
      </div>

      <div className="sidebar-scroll scroll">
        <div className="sidebar-section-head">
          <span>群聊</span>
          <button
            type="button"
            className="icon-btn-tiny"
            aria-label="创建群聊"
            title="创建群聊"
            disabled={busy}
            onClick={onCreateGroup}
          >
            <Plus size={15} />
          </button>
        </div>

        <div className="conversation-list">
          {filteredGroups.map((g) => {
            const summary = groupSummaries[g.id];
            const isSelected = activeGroupId === g.id;
            const snippetText = summary?.lastSnippet
              ? summary.lastSender
                ? `${summary.lastSender}: ${summary.lastSnippet}`
                : summary.lastSnippet
              : `${g.members.length} 位 AI 成员`;
            const timeText = summary?.lastAt
              ? formatRelativeDateTime(summary.lastAt)
              : "";

            return (
              <button
                key={g.id}
                type="button"
                disabled={busy}
                className={`conv-item ${isSelected ? "selected" : ""}`.trim()}
                onClick={() => onPickGroup(g)}
              >
                <GroupGlyph groupId={g.id} />
                <div className="conv-meta">
                  <div className="conv-row-top">
                    <span className="conv-name">{g.name}</span>
                    {timeText && <span className="conv-time">{timeText}</span>}
                  </div>
                  <div className="conv-row-bottom">
                    <span className="conv-snippet">{snippetText}</span>
                    {(summary?.unread ?? 0) > 0 && (
                      <span className="conv-unread">{summary?.unread}</span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
          {!filteredGroups.length && (
            <div className="sidebar-empty">
              {query.trim()
                ? "没有匹配的群聊或成员"
                : groups.length === 0
                  ? "尚未创建群聊"
                  : "无匹配项"}
            </div>
          )}
        </div>

        <div className="sidebar-section-head dm-head">
          <span>私聊</span>
        </div>

        <div className="conversation-list dm-list">
          {directThreads.length > 0 ? (
            directThreads.map((dm) => (
              <div key={dm.id} className="conv-item dm-item">
                <MemberAvatar
                  memberId={dm.memberId}
                  name={dm.displayName}
                  role={dm.role}
                  size={34}
                />
                <div className="conv-meta">
                  <div className="conv-row-top">
                    <span className="conv-name">{dm.displayName}</span>
                    {dm.lastAt && (
                      <span className="conv-time">
                        {formatRelativeDateTime(dm.lastAt)}
                      </span>
                    )}
                  </div>
                  <div className="conv-row-bottom">
                    <span className="conv-snippet">{dm.lastSnippet || ""}</span>
                    {(dm.unread ?? 0) > 0 && (
                      <span className="conv-unread">{dm.unread}</span>
                    )}
                  </div>
                </div>
              </div>
            ))
          ) : (
            <div className="sidebar-empty dm-empty">
              独立私聊即将支持
            </div>
          )}
        </div>
      </div>

      <div className="sidebar-user-bar">
        <div className="user-bar-profile">
          <MemberAvatar
            name="本地用户"
            isUser
            size={34}
            presence={runtime ? "online" : "offline"}
            showPresence
          />
          <div className="user-bar-meta">
            <b>本地用户</b>
            <small>{runtime ? "本机已连接" : "后台未连接"}</small>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn-subtle"
          title="设置"
          aria-label="打开设置"
          onClick={onOpenSettings}
        >
          <Settings size={18} />
        </button>
      </div>
    </aside>
  );
}
