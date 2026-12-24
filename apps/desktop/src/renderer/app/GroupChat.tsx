import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  Code2,
  Folder,
  Globe,
  Menu,
  MoreHorizontal,
  Pause,
  Pencil,
  Settings2,
  Square,
  Terminal,
  Trash2,
  Users,
} from "lucide-react";
import { AgentStatusBadge } from "./AgentsPanel";
import { MarkdownView } from "./MarkdownView";
import {
  agentKindLabels,
  roleLabels,
  type ChatMode,
  type Group,
  type GroupMessage,
  type GroupRun,
} from "./model";

const runStateLabels: Record<GroupRun["state"], string> = {
  running: "执行中",
  paused: "已暂停",
  stopped: "已终止",
  awaiting_accept: "待验收",
  accepted: "已验收",
  failed: "执行失败",
};

const verdictLabels: Record<string, string> = {
  approved: "审查通过",
  changes_required: "需修改",
  needs_info: "待补充",
};

const modeLabels: Record<ChatMode, string> = {
  chat: "普通对话（@ 点名触发）",
  repair_review: "修复并审查（自动交接）",
  review_once: "只审一次（只读）",
};

export interface MentionRange {
  start: number;
  end: number;
  query: string;
}

export function findMentionQuery(text: string, caret: number): MentionRange | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safeCaret);
  const match = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (!match) return null;
  const query = match[1] ?? "";
  const atIndex = safeCaret - query.length - 1;
  return { start: atIndex, end: safeCaret, query };
}

export function applyMention(
  text: string,
  range: MentionRange,
  displayName: string,
): { nextText: string; nextCaret: number } {
  const insert = `@${displayName} `;
  const nextText = text.slice(0, range.start) + insert + text.slice(range.end);
  return { nextText, nextCaret: range.start + insert.length };
}

function MemberAvatar({
  iconDataUrl,
  kind,
  name,
  role,
  variant = "stack",
}: {
  iconDataUrl?: string;
  kind?: string;
  name: string;
  role?: string;
  variant?: "stack" | "bubble";
}) {
  const isReview =
    role === "code_reviewer" ||
    role === "reviewer" ||
    role === "design_reviewer";
  const cls =
    variant === "bubble"
      ? "avatar " + (isReview ? "review" : "format")
      : "stack-avatar " + (isReview ? "review" : "format");
  if (iconDataUrl) {
    return (
      <img
        className={cls + " member-icon-img"}
        src={iconDataUrl}
        alt={name}
        title={name}
      />
    );
  }
  if (kind === "openai_compat") {
    return (
      <span className={cls} title={name}>
        <Globe size={variant === "bubble" ? 16 : 13} />
      </span>
    );
  }
  if (kind === "codex_cli" || kind === "antigravity_cli") {
    return (
      <span className={cls} title={name}>
        <Terminal size={variant === "bubble" ? 16 : 13} />
      </span>
    );
  }
  return (
    <span className={cls} title={name}>
      {name.slice(0, 1)}
    </span>
  );
}

export function GroupChat({
  group,
  busy,
  onOpenNav,
  onEdit,
  onManageAgents,
  onDelete,
  onNotify,
}: {
  group: Group;
  busy: boolean;
  onOpenNav?: () => void;
  onEdit: () => void;
  onManageAgents: () => void;
  onDelete: () => void;
  onNotify: (msg: string) => void;
}) {
  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [activeRun, setActiveRun] = useState<GroupRun | null>(null);
  const [mode, setMode] = useState<ChatMode>("repair_review");
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [mentionRange, setMentionRange] = useState<MentionRange | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const feedRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mentionCandidates = mentionRange
    ? group.members.filter((m) => {
        const q = mentionRange.query.trim().toLowerCase();
        if (!q) return true;
        const roleName = (m.roleName || roleLabels[m.role] || m.role).toLowerCase();
        return (
          m.displayName.toLowerCase().includes(q) || roleName.includes(q)
        );
      })
    : [];
  const selectMentionCandidate = (displayName: string) => {
    if (!mentionRange) return;
    const { nextText, nextCaret } = applyMention(input, mentionRange, displayName);
    setInput(nextText);
    setMentionRange(null);
    setMentionIdx(0);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    });
  };
  const updateMentionFromEl = (el: HTMLTextAreaElement) => {
    const caret = el.selectionStart ?? el.value.length;
    const range = findMentionQuery(el.value, caret);
    setMentionRange(range);
    setMentionIdx(0);
  };
  const workspaceName = group.workspacePath
    ? group.workspacePath.split("/").filter(Boolean).pop() || group.workspacePath
    : "";

  const refresh = async () => {
    try {
      const state = await window.relay.chatState(group.id);
      setMessages(state.messages);
      setActiveRun(state.activeRun);
    } catch {
      /* handled by outer toast when user triggers action */
    }
  };

  useEffect(() => {
    setMessages([]);
    setActiveRun(null);
    void refresh();
  }, [group.id]);

  useEffect(() => {
    if (activeRun?.state !== "running") return;
    const id = setInterval(() => {
      void refresh();
    }, 400);
    return () => clearInterval(id);
  }, [group.id, activeRun?.state]);

  const lastMessageContentLen = messages[messages.length - 1]?.content?.length ?? 0;
  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [messages.length, lastMessageContentLen]);

  const send = async () => {
    const content = input.trim();
    if (!content || sending) return;
    setSending(true);
    try {
      const res = await window.relay.chatSend({
        groupId: group.id,
        content,
        mode,
      });
      setInput("");
      if (res.run) {
        onNotify(
          res.targets.length
            ? `已派发给 @${res.targets.join("、@")}`
            : "已启动协作任务",
        );
      }
      await refresh();
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    } finally {
      setSending(false);
    }
  };

  const control = async (action: "stop" | "pause" | "resume" | "accept") => {
    if (!activeRun) return;
    try {
      if (action === "stop") await window.relay.chatStop(activeRun.id);
      else if (action === "pause") await window.relay.chatPause(activeRun.id);
      else if (action === "resume") await window.relay.chatResume(activeRun.id);
      else await window.relay.chatAccept(activeRun.id);
      await refresh();
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    }
  };

  const insertMention = (name: string) => {
    const token = `@${name} `;
    setInput((prev) => (prev.includes(token) ? prev : `${token}${prev}`));
  };

  return (
    <div className="group-chat">
      <div className="gc-header drag">
        <div className="gc-head-left">
          {onOpenNav && (
            <button
              type="button"
              className="compact no-drag"
              aria-label="打开菜单"
              onClick={onOpenNav}
            >
              <Menu size={16} />
            </button>
          )}
          <h2 className="gc-title" title={group.name}>
            {group.name}
          </h2>
          <button
            type="button"
            className="gc-meta-pill no-drag"
            onClick={() => {
              setShowMenu(false);
              setShowMembers((v) => !v);
            }}
          >
            <Users size={12} />
            {group.members.length}
          </button>
          {activeRun && (
            <span className={"agent-status " + activeRun.state}>
              {runStateLabels[activeRun.state]}
              {activeRun.round > 0
                ? ` · 第 ${activeRun.round}${activeRun.maxRounds ? `/${activeRun.maxRounds}` : ""} 轮`
                : ""}
              {activeRun.state === "running" && activeRun.activeMemberId
                ? ` · @${group.members.find((m) => m.id === activeRun.activeMemberId)?.displayName || "处理中"}`
                : ""}
            </span>
          )}
          {workspaceName && (
            <span
              className="gc-workspace-pill"
              title={`项目目录：${group.workspacePath}`}
            >
              <Folder size={12} />
              {workspaceName}
            </span>
          )}
        </div>

        <div className="gc-head-right no-drag">
          {activeRun?.state === "running" && (
            <>
              <button
                className="gc-icon-btn"
                title="暂停交接"
                onClick={() => void control("pause")}
              >
                <Pause size={13} />
                暂停
              </button>
              <button
                className="gc-icon-btn danger"
                title="终止接管"
                onClick={() => void control("stop")}
              >
                <Square size={12} />
                终止
              </button>
            </>
          )}
          {activeRun?.state === "paused" && (
            <>
              <button
                className="primary gc-action-sm"
                onClick={() => void control("resume")}
              >
                恢复
              </button>
              <button
                className="gc-icon-btn danger"
                onClick={() => void control("stop")}
              >
                <Square size={12} />
                终止
              </button>
            </>
          )}
          {activeRun?.state === "awaiting_accept" && (
            <button
              className="primary gc-action-sm"
              onClick={() => void control("accept")}
            >
              <Check size={13} />
              验收
            </button>
          )}

          <button
            type="button"
            className="avatar-stack"
            aria-label="查看成员"
            onClick={() => {
              setShowMenu(false);
              setShowMembers((v) => !v);
            }}
          >
            {group.members.slice(0, 4).map((m) => (
              <MemberAvatar
                key={m.id}
                iconDataUrl={m.agentIconDataUrl}
                kind={m.agentKind}
                name={m.displayName}
                role={m.role}
                variant="stack"
              />
            ))}
            {group.members.length > 4 && (
              <span className="stack-avatar more">
                +{group.members.length - 4}
              </span>
            )}
          </button>

          <button
            type="button"
            className="gc-icon-btn"
            disabled={busy}
            onClick={onEdit}
          >
            <Pencil size={13} />
            编辑成员
          </button>

          <div className="gc-menu-anchor">
            <button
              type="button"
              className="gc-icon-btn icon-only"
              aria-label="更多操作"
              disabled={busy}
              onClick={() => {
                setShowMembers(false);
                setShowMenu((v) => !v);
              }}
            >
              <MoreHorizontal size={16} />
            </button>
            {showMenu && (
              <div className="gc-popover menu">
                <button
                  type="button"
                  onClick={() => {
                    setShowMenu(false);
                    onManageAgents();
                  }}
                >
                  <Settings2 size={14} />
                  Agent 连接
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    setShowMenu(false);
                    onDelete();
                  }}
                >
                  <Trash2 size={14} />
                  删除群聊
                </button>
              </div>
            )}
          </div>
        </div>

        {showMembers && (
          <div className="gc-popover members-pop no-drag">
            <div className="gc-pop-head">
              <b>群成员（{group.members.length}）</b>
              <small>点击 @ 提及</small>
            </div>
            <div className="gc-pop-list">
              {group.members.map((m) => (
                <button
                  type="button"
                  key={m.id}
                  className="gc-pop-member"
                  onClick={() => {
                    insertMention(m.displayName);
                    setShowMembers(false);
                  }}
                >
                  <MemberAvatar
                    iconDataUrl={m.agentIconDataUrl}
                    kind={m.agentKind}
                    name={m.displayName}
                    role={m.role}
                    variant="stack"
                  />
                  <div className="gc-pop-meta">
                    <b>@{m.displayName}</b>
                    <small>
                      {m.roleName || roleLabels[m.role] || m.role}
                      {m.agentName ? ` · ${m.agentName}` : ""}
                      {m.agentKind ? ` (${agentKindLabels[m.agentKind]})` : ""}
                    </small>
                  </div>
                  <AgentStatusBadge status={m.agentStatus} />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="chat-canvas scroll" ref={feedRef}>
        {messages.length === 0 ? (
          <div className="empty-chat">
            <small>暂无消息，点击右上角成员头像可快速 @</small>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={
                msg.senderKind === "system"
                  ? "chat-system"
                  : msg.senderKind === "user"
                    ? "chat-row user"
                    : "chat-row agent"
              }
            >
              {msg.senderKind === "system" ? (
                <small>{msg.content}</small>
              ) : msg.senderKind === "user" ? (
                <div className="bubble user">
                  <div className="chat-content">{msg.content}</div>
                </div>
              ) : (
                <>
                  {(() => {
                    const member = group.members.find((m) => m.id === msg.memberId);
                    return (
                      <MemberAvatar
                        iconDataUrl={member?.agentIconDataUrl}
                        kind={member?.agentKind}
                        name={msg.memberName}
                        role={msg.role}
                        variant="bubble"
                      />
                    );
                  })()}
                  <div className="bubble agent">
                    <div className="bubble-head">
                      <b>@{msg.memberName}</b>
                      {msg.role && (
                        <span className="pill">
                          {group.members.find((m) => m.id === msg.memberId)
                            ?.roleName ||
                            roleLabels[msg.role] ||
                            msg.role}
                        </span>
                      )}
                      {msg.verdict && (
                        <span
                          className={
                            "agent-status " +
                            (msg.verdict === "approved"
                              ? "available"
                              : "needs_login")
                          }
                        >
                          {verdictLabels[msg.verdict] || msg.verdict}
                        </span>
                      )}
                      {msg.status === "running" && (
                        <small className="running-dot">执行中…</small>
                      )}
                      {msg.status === "failed" && (
                        <small className="red">失败</small>
                      )}
                      {msg.status === "cancelled" && <small>已终止</small>}
                    </div>
                    <div className="chat-content">
                      <MarkdownView
                        content={msg.content}
                        streaming={msg.status === "running"}
                      />
                    </div>
                    {msg.error && (
                      <div className="form-error">错误：{msg.error}</div>
                    )}
                    {msg.diffText && (
                      <details className="diff-details">
                        <summary>
                          <Code2 size={13} />
                          代码差异
                        </summary>
                        <pre>
                          {msg.diffText.split("\n").map((line, i) => (
                            <div
                              key={i}
                              className={
                                line.startsWith("+")
                                  ? "plus"
                                  : line.startsWith("-")
                                    ? "minus"
                                    : ""
                              }
                            >
                              {line || " "}
                            </div>
                          ))}
                        </pre>
                      </details>
                    )}
                  </div>
                </>
              )}
            </div>
          ))
        )}
      </div>

      <footer className="chat-footer">
        <div className="composer-wrap">
          {mentionRange && mentionCandidates.length > 0 && (
            <div
              className="mention-popover"
              role="listbox"
              aria-label="选择要 @ 的成员"
            >
              {mentionCandidates.map((m, idx) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={idx === mentionIdx}
                  key={m.id}
                  className={
                    "mention-option" + (idx === mentionIdx ? " active" : "")
                  }
                  onMouseEnter={() => setMentionIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectMentionCandidate(m.displayName);
                  }}
                >
                  <MemberAvatar
                    iconDataUrl={m.agentIconDataUrl}
                    kind={m.agentKind}
                    name={m.displayName}
                    role={m.role}
                    variant="stack"
                  />
                  <div className="gc-pop-meta">
                    <b>@{m.displayName}</b>
                    <small>
                      {m.roleName || roleLabels[m.role] || m.role}
                      {m.agentName ? ` · ${m.agentName}` : ""}
                    </small>
                  </div>
                  <AgentStatusBadge status={m.agentStatus} />
                </button>
              ))}
            </div>
          )}
          <div className="composer-card">
            <div className="mode-row">
              {(Object.keys(modeLabels) as ChatMode[]).map((m) => (
                <button
                  type="button"
                  key={m}
                  className={mode === m ? "on" : ""}
                  onClick={() => setMode(m)}
                >
                  {modeLabels[m]}
                </button>
              ))}
            </div>
            <div className="composer-input-row">
              <textarea
                ref={textareaRef}
                rows={2}
                aria-label="群聊消息"
                placeholder="输入消息或 @成员…"
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  updateMentionFromEl(e.target);
                }}
                onClick={(e) => updateMentionFromEl(e.currentTarget)}
                onKeyUp={(e) => {
                  if (
                    e.key === "ArrowLeft" ||
                    e.key === "ArrowRight" ||
                    e.key === "Home" ||
                    e.key === "End"
                  ) {
                    updateMentionFromEl(e.currentTarget);
                  }
                }}
                onBlur={() => setMentionRange(null)}
                onKeyDown={(e) => {
                  if (
                    mentionRange &&
                    mentionCandidates.length > 0 &&
                    !e.nativeEvent.isComposing
                  ) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setMentionIdx((i) => (i + 1) % mentionCandidates.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setMentionIdx(
                        (i) =>
                          (i - 1 + mentionCandidates.length) %
                          mentionCandidates.length,
                      );
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setMentionRange(null);
                      return;
                    }
                    if (e.key === "Enter" || e.key === "Tab") {
                      e.preventDefault();
                      const chosen =
                        mentionCandidates[mentionIdx] ?? mentionCandidates[0];
                      if (chosen) selectMentionCandidate(chosen.displayName);
                      return;
                    }
                  }
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              <button
                className="send-btn"
                aria-label="发送消息"
                disabled={
                  !input.trim() || sending || activeRun?.state === "running"
                }
                onClick={() => void send()}
              >
                <ArrowUp size={17} />
              </button>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
