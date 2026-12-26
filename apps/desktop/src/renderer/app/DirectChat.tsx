import { SendButton } from "./SendButton";
import { useDraft, forgetDraft } from "./drafts";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  Brain,
  Check,
  ChevronDown,
  Copy,
  Eraser,
  ImagePlus,
  Menu,
  PanelLeft,
  RefreshCw,
  SlidersHorizontal,
  Square,
  MoreHorizontal,
  X,
} from "lucide-react";
import { useDismiss } from "./useDismiss";
import { formatTime } from "./chatUtils";
import {
  extractImageFilesFromClipboard,
  processImageFile,
} from "./imageAttachments";
import { MarkdownView } from "./MarkdownView";
import { mapAgentStatusToPresence, MemberAvatar } from "./MemberAvatar";
import type { DirectMessage, DirectThread } from "./model";
import { ModelSelector } from "./ModelSelector";
import { DEFAULT_USER_PROFILE, type UserProfile } from "./userProfile";

function ReasoningBlock({ text, streaming }: { text: string; streaming: boolean }) {
  const [open, setOpen] = useState(streaming);
  useEffect(() => {
    if (streaming) setOpen(true);
  }, [streaming]);
  if (!text.trim()) return null;
  return (
    <div className="reasoning-block">
      <button
        type="button"
        className="reasoning-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        <Brain size={13} />
        <span>{streaming ? "正在思考…" : "思考过程"}</span>
        <ChevronDown size={13} className={open ? "rotated" : undefined} />
      </button>
      {open && <div className="reasoning-body">{text}</div>}
    </div>
  );
}

export function DirectChat({
  thread,
  sidebarHidden = false,
  userProfile = DEFAULT_USER_PROFILE,
  onToggleSidebar,
  onOpenNav,
  onThreadUpdated,
  onDeleted,
  onNotify,
}: {
  thread: DirectThread;
  sidebarHidden?: boolean;
  userProfile?: UserProfile;
  onToggleSidebar?: () => void;
  onOpenNav?: () => void;
  onThreadUpdated: (next: DirectThread) => void;
  onDeleted: () => void;
  onNotify: (msg: string) => void;
}) {
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const { draft, snapshot } = useDraft(`direct:${thread.id}`);
  const { input, images } = snapshot;
  const setInput = draft.setter("input");
  const setImages = draft.setter("images");
  const [sending, setSending] = useState(false);
  const [more, setMore] = useState(false);
  const confirmation = useRef<HTMLDialogElement>(null);
  const [action, setAction] = useState<"clear" | "delete">("clear");
  const confirm = (next: "clear" | "delete") => {
    setMore(false);
    setAction(next);
    confirmation.current?.showModal();
  };
  const [showSettings, setShowSettings] = useState(false);
  const [sysPrompt, setSysPrompt] = useState(thread.systemPrompt);
  const [contextLimit, setContextLimit] = useState(String(thread.contextLimit));
  const [titleDraft, setTitleDraft] = useState(thread.title);
  const [copiedId, setCopiedId] = useState("");
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState("");

  useDismiss(Boolean(lightboxUrl), () => setLightboxUrl(""));
  const feedRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const nearBottomRef = useRef(true);

  const addImageFiles = async (files: File[]) => {
    for (const file of files) {
      if (images.length >= 4) {
        onNotify("单条消息最多附加 4 张图片");
        break;
      }
      try {
        const processed = await processImageFile(file);
        setImages((prev) => (prev.length >= 4 ? prev : [...prev, processed]));
      } catch (err) {
        onNotify(err instanceof Error ? err.message : "图片处理失败");
      }
    }
  };

  const refresh = useCallback(async () => {
    try {
      const state = await window.relay.directState(thread.id);
      setMessages(state.messages);
      setStreaming(state.streaming);
      onThreadUpdated(state.thread);
    } catch {
      /* ignore transient poll failure */
    }
  }, [thread.id, onThreadUpdated]);

  useEffect(() => {
    setMessages([]);
    setStreaming(false);
    setShowSettings(false);
    setSysPrompt(thread.systemPrompt);
    setContextLimit(String(thread.contextLimit));
    setTitleDraft(thread.title);
    nearBottomRef.current = true;
    void refresh();
  }, [thread.id, refresh]);

  useEffect(() => {
    if (!streaming) return;
    const id = setInterval(() => {
      void refresh();
    }, 300);
    return () => clearInterval(id);
  }, [streaming, refresh]);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = feedRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    nearBottomRef.current = true;
    setShowJumpBottom(false);
  }, []);

  const lastLen =
    (messages[messages.length - 1]?.content?.length ?? 0) +
    (messages[messages.length - 1]?.reasoning?.length ?? 0);
  useEffect(() => {
    if (nearBottomRef.current) scrollToBottom(false);
    else if (messages.length > 0) setShowJumpBottom(true);
  }, [messages.length, lastLen, scrollToBottom]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const handleSend = async () => {
    const content = input.trim();
    if ((!content && images.length === 0) || sending || streaming) return;
    const currentImages = images;
    setSending(true);
    try {
      await window.relay.directSend({
        threadId: thread.id,
        content,
        images: currentImages.map((img) => img.dataUrl),
      });
      draft.sent(snapshot);
      nearBottomRef.current = true;
      setStreaming(true);
      await refresh();
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    } finally {
      setSending(false);
    }
  };

  const handleStop = async () => {
    try {
      await window.relay.directStop(thread.id);
      await refresh();
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    }
  };

  const handleRegenerate = async () => {
    if (streaming) return;
    try {
      await window.relay.directRegenerate(thread.id);
      setStreaming(true);
      await refresh();
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    }
  };

  const handleModelChange = async (nextModel: string) => {
    try {
      const res = await window.relay.updateDirectThread({
        id: thread.id,
        model: nextModel,
      });
      onThreadUpdated(res.thread);
      onNotify(`已切换模型为 ${nextModel}`);
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    }
  };

  const validLimit = Number.isInteger(Number(contextLimit)) && Number(contextLimit) >= 1 && Number(contextLimit) <= 100;
  const handleSaveSettings = async () => {
    if (!validLimit) return;
    try {
      const res = await window.relay.updateDirectThread({
        id: thread.id,
        title: titleDraft.trim() || thread.title,
        systemPrompt: sysPrompt,
        contextLimit: Number(contextLimit),
      });
      onThreadUpdated(res.thread);
      setShowSettings(false);
      onNotify("会话设置已保存");
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    }
  };

  const handleClear = async () => {
    try {
      await window.relay.clearDirectThread(thread.id);
      setMessages([]);
      setStreaming(false);
      setShowSettings(false);
      onNotify("已清空会话历史");
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    }
  };

  const handleDelete = async () => {
    try {
      await window.relay.removeDirectThread(thread.id);
      forgetDraft(`direct:${thread.id}`);
      onDeleted();
      onNotify("已删除私聊会话");
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    }
  };

  const modelOptions =
    thread.agentModels.length > 0
      ? thread.agentModels
      : thread.model
        ? [thread.model]
        : [];

  return (
    <div className="group-chat-layout">
      <div className="group-chat-main">
        <header className="gc-header drag">
          <div className="gc-head-left">
            {onOpenNav && (
              <button
                type="button"
                className="icon-btn-subtle compact no-drag"
                aria-label="打开菜单"
                onClick={onOpenNav}
              >
                <Menu size={18} />
              </button>
            )}
            {sidebarHidden && onToggleSidebar && (
              <button
                type="button"
                className="icon-btn-subtle desktop-only no-drag"
                title="显示侧边栏 (⌘ B)"
                aria-label="显示侧边栏"
                onClick={onToggleSidebar}
              >
                <PanelLeft size={17} />
              </button>
            )}
            <MemberAvatar
              name={thread.agentName || thread.title}
              iconDataUrl={thread.agentIconDataUrl}
              kind={thread.agentKind}
              endpoint={thread.agentEndpoint}
              size={34}
              presence={mapAgentStatusToPresence(thread.agentStatus, streaming)}
              showPresence
            />
            <div className="gc-head-title-group dm-title">
              <h2 className="gc-title" title={thread.title}>
                {thread.title}
              </h2>
              <span className="gc-member-count">{thread.agentName}</span>
            </div>
          </div>

          <div className="gc-head-right no-drag">
            <button
              type="button"
              className={`icon-btn-subtle ${showSettings ? "active" : ""}`.trim()}
              title="会话参数"
              aria-label="会话参数"
              onClick={() => {
                setSysPrompt(thread.systemPrompt);
                setContextLimit(String(thread.contextLimit));
                setTitleDraft(thread.title);
                setShowSettings(!showSettings);
              }}
            >
              <SlidersHorizontal size={17} />
            </button>
            <div className="gc-menu-anchor" onBlur={e => {
              if (!e.currentTarget.contains(e.relatedTarget)) setMore(false);
            }} onKeyDown={e => {
              if (e.key === "Escape") {
                setMore(false);
                e.currentTarget.querySelector("button")?.focus();
              }
            }}>
              <button type="button" className="icon-btn-subtle" title="更多操作"
                aria-label="更多操作" aria-expanded={more} onClick={() => setMore(!more)}>
                <MoreHorizontal size={17} />
              </button>
              {more && <div className="gc-popover menu">
                <button type="button" onClick={() => confirm("delete")}>删除私聊</button>
              </div>}
            </div>
          </div>
        </header>
        <dialog ref={confirmation} aria-labelledby="direct-confirm-title">
          <form method="dialog">
            <h3 id="direct-confirm-title">{action === "clear" ? "清空历史" : "删除私聊"}「{thread.title}」？</h3>
            <p>{action === "clear" ? "此会话的全部消息将被清空，保留会话设置。" : "将同时删除此会话和全部消息。"}操作无法撤销。</p>
            <div className="actions">
              <button autoFocus>取消</button>
              <button className="dm-destructive" onClick={() => void (action === "clear" ? handleClear() : handleDelete())}>
                {action === "clear" ? "确认清空" : "确认删除"}
              </button>
            </div>
          </form>
        </dialog>

        {showSettings && (
          <div className="dm-settings-bar">
            <div className="dm-settings-grid">
              <label>
                会话标题
                <input
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                />
              </label>
              <label>
                上下文轮数
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={contextLimit}
                  aria-invalid={!validLimit}
                  onChange={(e) => setContextLimit(e.target.value)}
                />
                {!validLimit && <small role="alert">请输入 1 至 100 的整数</small>}
              </label>
            </div>
            <label>
              系统提示词（可选）
              <textarea
                rows={2}
                placeholder="例如：你是一位资深后端工程师，回答简洁直接。"
                value={sysPrompt}
                onChange={(e) => setSysPrompt(e.target.value)}
              />
            </label>
            <div className="dm-settings-actions">
              <button type="button" onClick={() => confirm("clear")}>
                <Eraser size={13} />
                清空历史
              </button>
              <div className="actions">
                <button type="button" onClick={() => setShowSettings(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!validLimit}
                  onClick={() => void handleSaveSettings()}
                >
                  保存
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="chat-canvas-wrap">
          <div
            className="chat-canvas scroll"
            ref={feedRef}
            onScroll={() => {
              const el = feedRef.current;
              if (!el) return;
              const isNear = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
              nearBottomRef.current = isNear;
              if (isNear) setShowJumpBottom(false);
            }}
          >
            {messages.length === 0 ? (
              <div className="empty-chat">
                <MemberAvatar
                  name={thread.agentName || thread.title}
                  iconDataUrl={thread.agentIconDataUrl}
                  kind={thread.agentKind}
                  endpoint={thread.agentEndpoint}
                  size={48}
                  presence={mapAgentStatusToPresence(thread.agentStatus)}
                  showPresence
                />
                <h3>{thread.agentName || "私聊"}</h3>
                <p>{thread.model ? thread.model + " · " : ""}输入问题，开始独立对话</p>
              </div>
            ) : (
              messages.map((msg, idx) => {
                const isLastAssistant =
                  msg.role === "assistant" && idx === messages.length - 1;
                if (msg.role === "user") {
                  return (
                    <div key={msg.id} className="chat-row user">
                      <div className="msg-hover-bar user">
                        <button
                          type="button"
                          title="复制"
                          aria-label="复制消息"
                          onClick={() => {
                            void navigator.clipboard?.writeText(msg.content).then(() => {
                              setCopiedId(msg.id);
                              setTimeout(() => setCopiedId(""), 1400);
                            });
                          }}
                        >
                          {copiedId === msg.id ? <Check size={14} /> : <Copy size={14} />}
                        </button>
                      </div>
                      <div className="user-msg-col">
                        <div className="msg-head user">
                          <span className="msg-name">{userProfile.displayName}</span>
                          <span className="msg-time">{formatTime(msg.createdAt)}</span>
                        </div>
                        <div className="user-bubble">
                          {msg.images && msg.images.length > 0 && (
                            <div className="msg-image-grid">
                              {msg.images.map((src, i) => (
                                <button
                                  key={`${msg.id}-img-${i}`}
                                  type="button"
                                  className="msg-image-thumb"
                                  aria-label={`预览图片 ${i + 1}`}
                                  onClick={() => setLightboxUrl(src)}
                                >
                                  <img src={src} alt={`附件图片 ${i + 1}`} />
                                </button>
                              ))}
                            </div>
                          )}
                          {msg.content && (
                            <div className="msg-body-text">{msg.content}</div>
                          )}
                        </div>
                      </div>
                      <MemberAvatar
                        name={userProfile.displayName}
                        isUser
                        customAvatarUrl={userProfile.avatarUrl}
                        size={38}
                        presence="online"
                        showPresence
                      />
                    </div>
                  );
                }
                return (
                  <div key={msg.id} className="chat-row agent">
                    <MemberAvatar
                      name={thread.agentName || "AI"}
                      iconDataUrl={thread.agentIconDataUrl}
                      kind={thread.agentKind}
                      endpoint={thread.agentEndpoint}
                      size={38}
                      presence={mapAgentStatusToPresence(
                        thread.agentStatus,
                        msg.status === "running",
                      )}
                      showPresence
                    />
                    <div className="agent-msg-col">
                      <div className="msg-head agent">
                        <span className="msg-name">{thread.agentName || "AI"}</span>
                        {msg.modelUsed && (
                          <span className="msg-role">{msg.modelUsed}</span>
                        )}
                        <span className="msg-time">{formatTime(msg.createdAt)}</span>
                        {msg.status === "failed" && (
                          <span className="msg-status-tag error">失败</span>
                        )}
                        {msg.status === "cancelled" && (
                          <span className="msg-status-tag">已停止</span>
                        )}
                      </div>
                      <div className="agent-open-body">
                        <ReasoningBlock
                          text={msg.reasoning}
                          streaming={msg.status === "running" && !msg.content}
                        />
                        {msg.content ? (
                          <MarkdownView
                            content={msg.content}
                            streaming={msg.status === "running"}
                          />
                        ) : msg.status === "running" && !msg.reasoning ? (
                          <span className="dm-waiting-text">正在生成…</span>
                        ) : null}
                        {msg.error && (
                          <div className="msg-error-line">错误：{msg.error}</div>
                        )}
                      </div>
                    </div>
                    <div className="msg-hover-bar agent">
                      {isLastAssistant && !streaming && (
                        <button
                          type="button"
                          title="重新生成"
                          aria-label="重新生成"
                          onClick={() => void handleRegenerate()}
                        >
                          <RefreshCw size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        title="复制"
                        aria-label="复制消息"
                        onClick={() => {
                          void navigator.clipboard?.writeText(msg.content).then(() => {
                            setCopiedId(msg.id);
                            setTimeout(() => setCopiedId(""), 1400);
                          });
                        }}
                      >
                        {copiedId === msg.id ? <Check size={14} /> : <Copy size={14} />}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          {showJumpBottom && (
            <button
              type="button"
              className="jump-bottom-btn"
              onClick={() => scrollToBottom(true)}
            >
              <ArrowDown size={14} />
              新消息
            </button>
          )}
        </div>

        <footer className="chat-footer">
          <div className="composer-wrap">
            <div
              className={`composer-card ${dragOver ? "drag-over" : ""}`.trim()}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("Files")) {
                  e.preventDefault();
                  setDragOver(true);
                }
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                const dropped = extractImageFilesFromClipboard(e.dataTransfer);
                if (dropped.length > 0) void addImageFiles(dropped);
              }}
            >
              {images.length > 0 && (
                <div className="composer-image-strip" aria-label="待发送图片">
                  {images.map((img) => (
                    <div key={img.id} className="composer-image-thumb">
                      <img src={img.dataUrl} alt={img.name} />
                      <button
                        type="button"
                        aria-label={`移除图片 ${img.name}`}
                        onClick={() =>
                          setImages((prev) => prev.filter((item) => item.id !== img.id))
                        }
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <textarea
                ref={textareaRef}
                rows={2}
                aria-label="私聊消息"
                placeholder={`发送消息给 ${thread.agentName || "AI"}，支持粘贴或拖入图片…`}
                value={input}
                onPaste={(e) => {
                  const pasted = extractImageFilesFromClipboard(e.clipboardData);
                  if (pasted.length > 0) {
                    e.preventDefault();
                    void addImageFiles(pasted);
                  }
                }}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
              />
              <div className="composer-toolbar">
                <div className="composer-tools-left">
                  <input
                    ref={imageInputRef}
                    type="file"
                    hidden
                    multiple
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    onChange={(e) => {
                      const files = Array.from(e.target.files ?? []);
                      e.target.value = "";
                      void addImageFiles(files);
                    }}
                  />
                  <button
                    type="button"
                    className="composer-tool-btn"
                    title="附加图片（支持粘贴或拖拽，≤ 5 MB）"
                    aria-label="附加图片"
                    onClick={() => imageInputRef.current?.click()}
                  >
                    <ImagePlus size={17} />
                  </button>
                  {modelOptions.length > 0 && (
                    <>
                      <span className="toolbar-divider" aria-hidden="true" />
                      <ModelSelector
                        models={modelOptions}
                        value={thread.model || modelOptions[0]!}
                        providerEndpoint={thread.agentEndpoint}
                        providerName={thread.agentName}
                        disabled={streaming}
                        onChange={(m) => void handleModelChange(m)}
                      />
                    </>
                  )}
                  <span className="dm-hint-pill">
                    保留 {thread.contextLimit} 轮
                  </span>
                </div>
                <div className="composer-tools-right">
                  {streaming && (
                    <button
                      type="button"
                      className="stop-btn"
                      aria-label="停止生成"
                      title="停止生成"
                      onClick={() => void handleStop()}
                    >
                      <Square size={13} />
                    </button>
                  )}
                  <SendButton
                    reason={streaming ? "等待回复结束" : sending ? "正在发送" :
                      !input.trim() && !images.length ? "请输入消息或添加图片" : ""}
                    onSend={() => void handleSend()}
                  />
                </div>
              </div>
            </div>
          </div>
        </footer>
      </div>

      {lightboxUrl && (
        <div
          className="image-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="图片预览"
          onClick={() => setLightboxUrl("")}
        >
          <button
            type="button"
            className="lightbox-close"
            aria-label="关闭图片预览"
            onClick={() => setLightboxUrl("")}
          >
            <X size={20} />
          </button>
          <img
            src={lightboxUrl}
            alt="预览大图"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
