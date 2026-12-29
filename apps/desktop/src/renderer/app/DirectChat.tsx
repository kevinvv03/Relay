import { AgentInputButton } from "./AgentInputButton";
import { RevisedTurn, TurnActions } from "./TurnRevision";
import { ClaudeHandoff } from "./ClaudeHandoff";
import { SendButton } from "./SendButton";
import { useDraft } from "./drafts";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  Brain,
  Check,
  ChevronDown,
  Copy,
  ImagePlus,
  Menu,
  PanelLeft,
  RefreshCw,
  Square,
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
import type { DirectMessage, DirectThread, LastTurn } from "./model";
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
  onNotify,
}: {
  thread: DirectThread;
  sidebarHidden?: boolean;
  userProfile?: UserProfile;
  onToggleSidebar?: () => void;
  onOpenNav?: () => void;
  onThreadUpdated: (next: DirectThread) => void;
  onNotify: (msg: string) => void;
}) {
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [lastTurn,setLastTurn] = useState<LastTurn>();
  const [streaming, setStreaming] = useState(false);
  const [canOpenClaude, setCanOpenClaude] = useState(false);
  const { draft, snapshot } = useDraft(`direct:${thread.id}`);
  const { input, images } = snapshot;
  const setInput = draft.setter("input");
  const setImages = draft.setter("images");
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState("");
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState("");

  useDismiss(Boolean(lightboxUrl), () => setLightboxUrl(""));
  const feedRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const nearBottomRef = useRef(true);

  const canAttachImage = ["codex_desktop","openai_compat"].includes(thread.agentKind);
  const addImageFiles = async (files: File[]) => {
    if (!canAttachImage) { onNotify("该连接仅支持文本私聊"); return; }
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

  const [hasOlder,setHasOlder] = useState(false);
  const page = useRef<{owner:string;rows:DirectMessage[];revision?:number;pending?:number}>({owner:thread.id,rows:[]});
  const seq = useRef(0);
  const refresh = useCallback(async (reason:"update"|"older"|"poll"="update") => {
    const cache = page.current;
    if (cache.owner !== thread.id || (reason === "poll" && cache.pending)) return;
    const request = ++seq.current;
    cache.pending = request;
    const older = reason === "older";
    const after = !older ? cache.rows.at(-1)?.cursor : undefined;
    const running = cache.rows.find(m=>m.status==="running");
    try {
      const state = await window.relay.directState(thread.id,{
        limit:60,historyRevision:cache.revision,after,before:older ? cache.rows[0]?.cursor : undefined,
        runningId:running?.id,runningAt:running?.updatedAt,
      });
      if (page.current !== cache || cache.pending !== request) return;
      const reset = cache.revision !== state.historyRevision;
      if (!after || reset) setHasOlder(state.hasOlder);
      if (state.messages.length || reset) {
        const map = new Map((reset ? [] : cache.rows).map(m=>[m.id,m]));
        for (const m of state.messages) map.set(m.id,m);
        cache.rows = [...map.values()].sort((a,b)=>(a.cursor ?? 0)-(b.cursor ?? 0));
        cache.revision = state.historyRevision;
        if (older && !reset && feedRef.current) {
          nearBottomRef.current=false;
          const feed=feedRef.current, gap=feed.scrollHeight-feed.scrollTop;
          requestAnimationFrame(()=>{ if (page.current===cache) feed.scrollTop=feed.scrollHeight-gap; });
        }
        setMessages(cache.rows);
      }
      setLastTurn(state.lastTurn);
      // An older page can arrive just after streaming finished. Its rows
      // cannot settle the in-flight tail, so fetch one final delta.
      setStreaming(state.streaming || state.hasNewer || (older && !reset && Boolean(running)));
      setCanOpenClaude(state.canOpenClaude === true);
      if (reason!=="poll" || !state.streaming) onThreadUpdated(state.thread);
    } catch {
      if (reason!=="poll" && page.current===cache && cache.pending===request) onNotify("暂时无法读取私聊记录");
    } finally {
      if (cache.pending === request) cache.pending=undefined;
    }
  }, [thread.id, onThreadUpdated,onNotify]);

  useEffect(() => {
    page.current = {owner:thread.id,rows:[]};
    setMessages([]);
    setLastTurn(undefined);
    setHasOlder(false);
    setCanOpenClaude(false);
    setStreaming(false);
    nearBottomRef.current = true;
    void refresh();
    return ()=>{page.current={owner:"",rows:[]};};
  }, [thread.id, refresh]);

  useEffect(() => {
    if (!streaming) return;
    const id = setInterval(() => { void refresh("poll"); }, 300);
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
          {thread.agentKind === "claude_desktop" && canOpenClaude && (
            <ClaudeHandoff kind="direct" id={thread.id} disabled={streaming || sending} onDone={() => void refresh()} />
          )}
        </header>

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
            {hasOlder && <button type="button" className="run-btn" onClick={()=>void refresh("older")}>加载更早消息</button>}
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
                if (msg.revisionAction) return <RevisedTurn key={msg.id} kind="direct" ownerId={thread.id}
                  messageId={msg.id} label={msg.content}/>;
                const isLastAssistant =
                  msg.role === "assistant" && idx === messages.length - 1;
                if (msg.role === "user") {
                  return (
                    <div key={msg.id} className="chat-row user">
                      <div className="msg-hover-bar user">
                        <TurnActions kind="direct" ownerId={thread.id} content={msg.content}
                          turn={!streaming && !sending && msg.id===lastTurn?.messageId ? lastTurn : undefined}
                          onRevised={async()=>{nearBottomRef.current=true;await refresh();}}/>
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
                        {msg.role === "assistant" && (
                          <AgentInputButton kind="direct" ownerId={thread.id} messageId={msg.id} />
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
                        {msg.alternates?.map(other => (
                          <details key={other.id} open={other.status === "running"}>
                            <summary>{other.status === "succeeded" ? "历史回答" : other.status === "running"
                              ? "正在重新生成…" : other.status === "cancelled" ? "已停止重新生成" : "重新生成失败"}</summary>
                            <AgentInputButton kind="direct" ownerId={thread.id} messageId={other.id} />
                            {other.content && <MarkdownView content={other.content} streaming={other.status === "running"}/>}
                            {other.status === "succeeded" && isLastAssistant && !streaming &&
                              <button type="button" onClick={async()=>{
                                try { await window.relay.selectDirectReply(thread.id,msg.id,other.id); await refresh(); }
                                catch (error) { onNotify(String(error)); }
                              }}>使用这版回答</button>}
                            {other.error && <div className="msg-error-line">{other.error}</div>}
                          </details>
                        ))}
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
                placeholder={`发送消息给 ${thread.agentName || "AI"}${canAttachImage ? "，支持粘贴或拖入图片" : ""}…`}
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
                    aria-label="附加图片" disabled={!canAttachImage}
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
