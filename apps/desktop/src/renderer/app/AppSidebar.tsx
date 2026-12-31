import { shortcuts } from "./shortcuts";
import {
  Bug,
  Code2,
  House,
  ClipboardList,
  LayoutDashboard,
  Layers,
  Palette,
  PanelLeft,
  Pin,
  Archive,
  Plus,
  Search,
  Settings,
  Terminal,
  Users,
  X,
} from "lucide-react";
import { resolveGroupAvatarTheme } from "./avatars";
import { formatRelativeDateTime } from "./chatUtils";
import { mapAgentStatusToPresence, MemberAvatar } from "./MemberAvatar";
import { useState } from "react";
import { ConversationRow, ConversationDialog } from "./ConversationActions";
import type { Conversation, ConversationAction, ConversationRequest, DirectThread, Group } from "./model";
import { DEFAULT_USER_PROFILE, type UserProfile } from "./userProfile";

export interface GroupSummaryMeta {
  lastSender?: string;
  lastSnippet?: string;
  lastAt?: string;
  unread?: number;
}

export type { DirectThread };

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
  work,
  attention,
  onWork,
  groups,
  filteredGroups,
  groupSummaries,
  directThreads = [],
  activeGroupId,
  activeDirectId,
  query,
  onQueryChange,
  runtime,
  busy,
  userProfile = DEFAULT_USER_PROFILE,
  onPickGroup,
  onPickDirect,
  archived = [],
  onConversationChanged = ()=>{},
  onPinGroup,
  onPinDirect,
  onCreateGroup,
  onDuplicateGroup,
  onCreateDirect,
  onToggleSidebar,
  onOpenSettings,
  onCloseMobile,
  onHome,
  searchBoxRef,
}: {
  work?: "desk" | "tasks";
  attention?: number;
  onWork?: (view:"desk"|"tasks")=>void;
  groups: Group[];
  filteredGroups: Group[];
  groupSummaries: Record<string, GroupSummaryMeta>;
  directThreads?: DirectThread[];
  activeGroupId?: string;
  activeDirectId?: string;
  query: string;
  onQueryChange: (q: string) => void;
  runtime: string;
  busy: boolean;
  userProfile?: UserProfile;
  onPickGroup: (group: Group) => void;
  onPickDirect?: (thread: DirectThread) => void;
  archived?: Conversation[];
  onConversationChanged?: (request:ConversationRequest)=>void;
  onPinGroup?: (group: Group, pinned: boolean) => void;
  onPinDirect?: (thread: DirectThread, pinned: boolean) => void;
  onCreateGroup: () => void;
  onDuplicateGroup: (id: string) => void;
  onCreateDirect?: () => void;
  onToggleSidebar?: () => void;
  onOpenSettings: () => void;
  onCloseMobile?: () => void;
  onHome: () => void;
  searchBoxRef: React.RefObject<HTMLInputElement | null>;
}) {
  const [selection,choose] = useState<{item:Conversation;action:ConversationAction}>();
  return (
    <aside className="nav">
      <div className="sidebar-chrome drag">
        <div className="brand-actions no-drag">
          {onToggleSidebar && (
            <button
              type="button"
              className="icon-btn-subtle desktop-only"
              title="隐藏侧边栏 (⌘ B)"
              aria-label="隐藏侧边栏"
              onClick={onToggleSidebar}
            >
              <PanelLeft size={16} />
            </button>
          )}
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
      <div className="brand drag">
        <h1>
          <button type="button" className="brand-home no-drag" onClick={onHome}
            aria-label="返回首页" aria-keyshortcuts="Meta+Shift+H Control+Shift+H"
            aria-current={!work && !activeGroupId && !activeDirectId ? "page" : undefined}
            title={`返回首页 (${shortcuts.home.label})`}>
            <i className="mark" aria-hidden="true" />
            Relay
            <House className="brand-home-hint" size={14} aria-hidden="true" />
          </button>
        </h1>
      </div>

      <div className="search-wrap">
        <div className="search-box">
          <Search size={15} />
          <input
            ref={searchBoxRef}
            aria-label="搜索会话"
            title={shortcuts.search.detail}
            onKeyDown={e => {
              if (e.key === "Escape" && query && !e.nativeEvent.isComposing) {
                e.preventDefault();
                onQueryChange("");
              }
            }}
            value={query}
            placeholder="搜索会话、成员或模型"
            onChange={(e) => onQueryChange(e.target.value)}
          />
          {query ? <button className="icon-btn-subtle" aria-label="清除搜索"
            onClick={() => { onQueryChange(""); searchBoxRef?.current?.focus(); }}><X size={14} /></button>
            : <kbd>{shortcuts.search.label}</kbd>}
        </div>
      </div>

      <div className="sidebar-scroll scroll">
        {onWork && <nav className="tw-nav" aria-label="任务导航">
          <button type="button" aria-label="工作台" aria-description={attention ? attention+" 件待处理" : undefined}
            aria-current={work==="desk"?"page":undefined} onClick={()=>onWork("desk")}>
            <LayoutDashboard size={17}/>工作台
            {!!attention && <small aria-hidden="true">{attention}</small>}
          </button>
          <button type="button" aria-current={work==="tasks"?"page":undefined} onClick={()=>onWork("tasks")}>
            <ClipboardList size={17}/>任务中心
          </button>
        </nav>}
        <div className="sidebar-section-head">
          <span>群聊</span>
          <button
            type="button"
            className="icon-btn-tiny section-plus"
            aria-label="创建群聊"
            title="创建群聊"
            disabled={busy}
            onClick={onCreateGroup}
          >
            <Plus size={17} strokeWidth={2.2} />
          </button>
        </div>

        <div className="conversation-list">
          {filteredGroups.map((g) => {
            const summary = groupSummaries[g.id];
            const isSelected = activeGroupId === g.id;
            const isPinned = Boolean(g.pinned);
            const snippetText = summary?.lastSnippet
              ? summary.lastSender
                ? `${summary.lastSender}: ${summary.lastSnippet}`
                : summary.lastSnippet
              : `${g.members.length} 位 AI 成员`;
            const timeText = summary?.lastAt
              ? formatRelativeDateTime(summary.lastAt)
              : "";

            return (
              <ConversationRow key={g.id} item={{kind:"group",id:g.id,title:g.name}}
                selected={isSelected} pinned={isPinned} busy={busy} choose={choose}
                duplicate={()=>onDuplicateGroup(g.id)}
                pin={onPinGroup && (()=>onPinGroup(g,!isPinned))}>
                <button
                  type="button"
                  disabled={busy}
                  className={`conv-item ${isSelected ? "selected" : ""}`.trim()}
                  onClick={() => onPickGroup(g)}
                >
                  <GroupGlyph groupId={g.id} />
                  <div className="conv-meta">
                    <div className="conv-row-top">
                      <span className="conv-name">
                        {isPinned && (
                          <Pin size={11} className="conv-pin-badge" aria-hidden="true" />
                        )}
                        {g.name}
                      </span>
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
              </ConversationRow>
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
          {onCreateDirect && (
            <button
              type="button"
              className="icon-btn-tiny section-plus"
              aria-label="新建私聊"
              title="新建私聊"
              disabled={busy}
              onClick={onCreateDirect}
            >
              <Plus size={17} strokeWidth={2.2} />
            </button>
          )}
        </div>

        <div className="conversation-list dm-list">
          {directThreads.length > 0 ? (
            directThreads.map((dm) => {
              const isSelected = activeDirectId === dm.id;
              const isPinned = Boolean(dm.pinned);
              return (
                <ConversationRow key={dm.id} item={{kind:"direct",id:dm.id,title:dm.title}}
                  selected={isSelected} pinned={isPinned} busy={busy} choose={choose}
                  pin={onPinDirect && (()=>onPinDirect(dm,!isPinned))}>
                  <button
                    type="button"
                    disabled={busy}
                    className={`conv-item dm-item ${isSelected ? "selected" : ""}`.trim()}
                    onClick={() => onPickDirect?.(dm)}
                  >
                    <MemberAvatar
                      name={dm.agentName || dm.title}
                      iconDataUrl={dm.agentIconDataUrl}
                      kind={dm.agentKind}
                      endpoint={dm.agentEndpoint}
                      size={34}
                      presence={mapAgentStatusToPresence(dm.agentStatus)}
                      showPresence
                    />
                    <div className="conv-meta">
                      <div className="conv-row-top">
                        <span className="conv-name">
                          {isPinned && (
                            <Pin size={11} className="conv-pin-badge" aria-hidden="true" />
                          )}
                          {dm.title}
                        </span>
                        {dm.lastMessageAt && (
                          <span className="conv-time">
                            {formatRelativeDateTime(dm.lastMessageAt)}
                          </span>
                        )}
                      </div>
                      <div className="conv-row-bottom">
                        <span className="conv-snippet">
                          {dm.lastSnippet || dm.model || dm.agentName}
                        </span>
                      </div>
                    </div>
                  </button>
                </ConversationRow>
              );
            })
          ) : (
            <div className="sidebar-empty dm-empty">
              {query.trim() ? "没有匹配的私聊" : onCreateDirect ? "点击 + 发起独立私聊" : "独立私聊即将支持"}
            </div>
          )}
        </div>
        {archived.length > 0 && <details className="archived-conversations">
          <summary><Archive size={15}/>已归档 <span>{archived.length}</span></summary>
          <div className="conversation-list">
            {archived.map(item=><ConversationRow key={item.kind+item.id} item={item}
              busy={busy} choose={choose}>
              <button className="conv-item" disabled={busy} title="恢复到列表"
                onClick={()=>choose({item,action:"restore"})}>
                <small>{item.kind==="group" ? "群聊" : "私聊"}</small>
                <span className="conv-name">{item.title}</span>
              </button>
            </ConversationRow>)}
          </div>
        </details>}
      </div>
      {selection && <ConversationDialog selection={selection} close={()=>choose(undefined)}
        changed={onConversationChanged} />}

      <div className="sidebar-user-bar">
        <div className="user-bar-profile">
          <MemberAvatar
            name={userProfile.displayName}
            isUser
            customAvatarUrl={userProfile.avatarUrl}
            size={34}
            presence={runtime ? "online" : "offline"}
            showPresence
          />
          <div className="user-bar-meta">
            <b>{userProfile.displayName}</b>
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
