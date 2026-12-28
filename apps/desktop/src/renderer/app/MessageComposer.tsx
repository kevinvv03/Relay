import { SendButton } from "./SendButton";
import { GROUP_MESSAGE_BYTES, asksReadOnly, reviewPlan, teamPool, textOnlyApp, unknownMention, parseMentions, presentationRequest, teamDelivery } from "../../relayd/mentions";
import { useDraft } from "./drafts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AtSign, FileText, ImagePlus, Paperclip, Smile, Square, X } from "lucide-react";
import { groupMessageText, applyMention, findMentionQuery, type MentionRange } from "./chatUtils";
import { CollaborationModeSelector, MODE_OPTIONS } from "./CollaborationModeSelector";
import {
  extractImageFilesFromClipboard,
  processImageFile,
  type ImageAttachment,
} from "./imageAttachments";
import { memberLabel } from "./memberLabel";
import { mapAgentStatusToPresence, MemberAvatar } from "./MemberAvatar";
import { roleLabels, type ChatMode, type GroupMember } from "./model";

import { useDismiss } from "./useDismiss";

const QUICK_EMOJIS = ["👍", "❤️", "🎉", "👀", "🚀", "✅", "🤔", "🙏", "💡", "🛠️"];
const MAX_IMAGES = 4;

export interface AttachedSnippet {
  id?: string;
  name: string;
  size: number;
  content: string;
}

export function appendSnippet(prev:AttachedSnippet[], incoming:AttachedSnippet) {
  let name = incoming.name;
  for (let n=2; prev.some(a=>a.name === name); n++) name=incoming.name + " (" + n + ")";
  return [...prev,{...incoming,name}];
}

export function teamCommandDraft(input: string, command: string, members: GroupMember[]) {
  const body = input.trimStart().replace(/^\/(?:讨论|会商|分工|ppt)(?:\s+|$)/iu, "");
  if (command !== "/PPT" || body.startsWith("@")) {
    return { next: command + " " + body, range: null };
  }
  // Keep /PPT explicit. Only prefill a named member or a configured Leader.
  const target = teamDelivery("/分工 " + body, members).targets[0];
  if (target && (target.role === "leader" || parseMentions(body, members)[0] === target)) {
    return { next: "/PPT @" + target.displayName + " " + body, range: null };
  }
  const prefix = "/PPT @";
  return { next: prefix + body, range: {start: prefix.length - 1, end: prefix.length, query: ""} };
}

export function MessageComposer({
  groupId,
  members,
  input,
  onInputChange,
  mode,
  onModeChange,
  sending,
  isRunning,
  replyTarget,
  onClearReply,
  onSend,
  onStop,
  onNotify,
  textareaRef,
}: {
  groupId: string;
  members: GroupMember[];
  input: string;
  onInputChange: (val: string) => void;
  mode: ChatMode;
  onModeChange: (mode: ChatMode) => void;
  sending: boolean;
  isRunning: boolean;
  replyTarget: { id: string; sender: string; snippet: string } | null;
  onClearReply: () => void;
  onSend: (attachments: AttachedSnippet[], images: ImageAttachment[], native?: {desktopThread: string; desktopMember: string}) => Promise<void | boolean>;
  onStop: () => void;
  onNotify: (msg: string) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const [mentionRange, setMentionRange] = useState<MentionRange | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [showEmoji, setShowEmoji] = useState(false);
  const { draft, snapshot: { images, attachments } } = useDraft(`group:${groupId}`);
  const setAttachments = draft.setter("attachments");
  const setImages = draft.setter("images");
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const emojiRef = useRef<HTMLDivElement>(null);

  useDismiss(showEmoji, () => setShowEmoji(false));
  const mentionCandidates = mentionRange
    ? members.filter((m) => {
        const q = mentionRange.query.trim().toLowerCase();
        if (!q) return true;
        const roleName = (m.roleName || roleLabels[m.role] || m.role).toLowerCase();
        return m.displayName.toLowerCase().includes(q) || roleName.includes(q);
      })
    : [];

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input, textareaRef]);

  useEffect(() => {
    if (!showEmoji) return;
    const onDocClick = (e: MouseEvent) => {
      if (!emojiRef.current?.contains(e.target as Node)) setShowEmoji(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [showEmoji]);

  const addImageFiles = async (files: File[]) => {
    for (const file of files) {
      if (images.length >= MAX_IMAGES) {
        onNotify(`单条消息最多附加 ${MAX_IMAGES} 张图片`);
        break;
      }
      try {
        const processed = await processImageFile(file);
        setImages((prev) =>
          prev.length >= MAX_IMAGES ? prev : [...prev, processed],
        );
      } catch (err) {
        onNotify(err instanceof Error ? err.message : "图片处理失败");
      }
    }
  };

  // Commit the caret with the draft. A later animation frame could overwrite
  // a selection the user already made for their next edit.
  const pendingCaret = useRef<{groupId: string; value: string; caret?: number} | null>(null);
  useLayoutEffect(() => {
    const pending = pendingCaret.current;
    pendingCaret.current = null;
    const el = textareaRef.current;
    if (!pending || !el || pending.groupId !== groupId || el.value !== pending.value) return;
    el.focus();
    if (pending.caret !== undefined) el.setSelectionRange(pending.caret, pending.caret);
  });

  const insertDraft = (value: string, range: MentionRange | null, caret = range?.end) => {
    pendingCaret.current = {groupId, value, caret};
    onInputChange(value);
    setMentionRange(range);
    setMentionIdx(0);
  };

  const selectMentionCandidate = (displayName: string) => {
    if (!mentionRange) return;
    const { nextText, nextCaret } = applyMention(input, mentionRange, displayName);
    insertDraft(nextText, null, nextCaret);
  };

  const updateMentionFromEl = (el: HTMLTextAreaElement) => {
    const caret = el.selectionStart ?? el.value.length;
    setMentionRange(findMentionQuery(el.value, caret));
    setMentionIdx(0);
  };

  const triggerMentionButton = () => {
    const needsSpace = input.length > 0 && !/\s$/.test(input);
    const next = input.endsWith("@") ? input : `${input}${needsSpace ? " " : ""}@`;
    insertDraft(next, { start: next.length - 1, end: next.length, query: "" });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    const imgFiles = files.filter((f) => f.type.startsWith("image/"));
    const textFiles = files.filter((f) => !f.type.startsWith("image/"));
    if (imgFiles.length > 0) {
      await addImageFiles(imgFiles);
    }
    for (const file of textFiles) {
      if (file.size > GROUP_MESSAGE_BYTES) {
        onNotify(`文件「${file.name}」超过群消息上限 8,000 字节，请选择片段`);
        continue;
      }
      try {
        const content = await file.text();
        const snippet = {id:crypto.randomUUID(),name:file.name,size:file.size,content};
        setAttachments(prev=>appendSnippet(prev,snippet));
      } catch {
        onNotify(`无法读取文件「${file.name}」`);
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pastedImages = extractImageFilesFromClipboard(e.clipboardData);
    if (pastedImages.length > 0) {
      e.preventDefault();
      void addImageFiles(pastedImages);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const droppedImages = extractImageFilesFromClipboard(e.dataTransfer);
    if (droppedImages.length > 0) {
      void addImageFiles(droppedImages);
    }
  };

  const recipients = parseMentions(input,members);
  const plan = mode === "repair_review" || mode === "review_once" ? reviewPlan(mode,members,recipients,input) : null;
  const inquiry = asksReadOnly(input);
  const inquiryName = (member:typeof members[number]) =>
    "@" + member.displayName + (textOnlyApp(member.agentKind) ? "（仅文本）" : "");
  const team = mode === "team" ? teamDelivery(input, members) : null;
  const presentation = team && presentationRequest(input, members);
  const pool = team && !team.discussion ? teamPool(input,members,Boolean(images.length)) : null;
  const lead = presentation?.leader ?? team?.targets[0];
  const unsupported = pool?.excluded.find(member=>pool.limited || member === lead);
  const poolIssue = unsupported ? "@" + unsupported.displayName + " 暂不能参与分工，请检查连接和附件" :
    pool && pool.eligible.length < 2 ? "请添加能独立认领的成员" : "";
  const switchCommand = (command: string) => {
    const {next, range} = teamCommandDraft(input, command, members);
    insertDraft(next, range);
  };
  const orphan = Boolean(presentation ? presentation.error : team?.error) || input.trim() === "@" || Boolean(team &&
    (input.trim() === "/讨论" || input.trim() === "/分工" || (team.discussion && !team.targets.length)));
  const unknown = unknownMention(input, members);
  const imageTarget = images.length && !pool ? (team?.targets ?? plan?.targets ?? recipients)
    .find(m=>!["codex_desktop","openai_compat"].includes(m.agentKind)) : undefined;
  const bytes = new TextEncoder().encode(groupMessageText(input, replyTarget, attachments)).length;
  const issue = bytes > GROUP_MESSAGE_BYTES ? "正文、引用和附件超过 8,000 字节，请缩短 " + (bytes - GROUP_MESSAGE_BYTES) + " 字节"
    : imageTarget ? "@" + imageTarget.displayName + " 不能接收图片" : poolIssue ? poolIssue : plan?.error ? plan.error : unknown && !orphan ? "群内没有 " + unknown + "，请检查点名" : "";
  const hasContent = !issue && !orphan && Boolean(input.trim() || attachments.length > 0 || images.length > 0);

  const desktop = mode === "chat" && !inquiry && recipients.length === 1 && !replyTarget && !images.length && !attachments.length
    ? members.find(m => m.agentKind === "codex_desktop" && m.sessionId && input.trimStart().startsWith("@" + m.displayName + " "))
    : undefined;
  const submit = async (viaDesktop = false) => {
    if (!hasContent || sending || isRunning) return;
    const currentAttachments = attachments;
    const currentImages = images;
    setShowEmoji(false);
    setMentionRange(null);
    if (viaDesktop && desktop?.sessionId && !window.confirm(
      "发送到 @" + desktop.displayName + " 的 Codex 原会话？本条沿用桌面的模型、工具与权限，可能修改项目。Relay 的角色只读限制不适用，回复不计入审查。"
    )) return;
    return viaDesktop && desktop?.sessionId
      ? await onSend(currentAttachments, currentImages, {desktopMember: desktop.id, desktopThread: desktop.sessionId})
      : await onSend(currentAttachments, currentImages);
  };

  return (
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
                className={`mention-option ${idx === mentionIdx ? "active" : ""}`.trim()}
                onMouseEnter={() => setMentionIdx(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectMentionCandidate(m.displayName);
                }}
              >
                <MemberAvatar
                  memberId={m.id}
                  name={m.agentName || m.displayName}
                  role={m.role}
                  iconDataUrl={m.agentIconDataUrl}
                  kind={m.agentKind}
                  endpoint={m.agentEndpoint}
                  size={30}
                  presence={mapAgentStatusToPresence(m.agentStatus)}
                  showPresence
                />
                <div className="mention-meta">
                  <b>{m.displayName}</b>
                  <small>{memberLabel(m)}</small>
                </div>
              </button>
            ))}
          </div>
        )}

        <div
          className={`composer-card ${dragOver ? "drag-over" : ""}`.trim()}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) {
              e.preventDefault();
              setDragOver(true);
            }
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          {replyTarget && (
            <div className="composer-reply-strip">
              <span className="quote-ref-bar" aria-hidden="true" />
              <span className="composer-reply-text">
                回复 <strong>{replyTarget.sender}</strong>：{replyTarget.snippet}
              </span>
              <button
                type="button"
                className="icon-btn-tiny"
                aria-label="取消引用"
                onClick={onClearReply}
              >
                <X size={13} />
              </button>
            </div>
          )}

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

          {attachments.length > 0 && (
            <div className="composer-attachments">
              {attachments.map((att) => (
                <span key={att.id ?? att.name} className="composer-file-chip">
                  <FileText size={13} />
                  <span>{att.name}</span>
                  <button
                    type="button"
                    aria-label={`移除 ${att.name}`}
                    onClick={() =>
                      setAttachments((prev) =>
                        prev.filter(item => att.id ? item.id !== att.id : item.name !== att.name),
                      )
                    }
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {issue && <div role="alert" className="delivery-hint">{issue}</div>}
          {plan && !issue && <div role="status" className="delivery-hint">
            {plan.inquiry ? "只读调查 · " + plan.targets.map(inquiryName).join("、") :
              mode === "review_once" ? "只读审查 · @" + plan.targets[0].displayName :
              "@" + plan.targets[0].displayName + " 修改 → @" + plan.targets[1].displayName + " 只读复审"}
          </div>}
          {team && (
            <div className="delivery-hint" role="status">
              <span>{presentation ? presentation.error || "PPT · @" + presentation.leader?.displayName + " 分工复核，自动返修最多两次"
                : team.consultation ? team.error || ("会商 · " + team.targets.map(m=>"@" + m.displayName).join("、") +
                    " 独立发言后互相回应，由 @" + team.targets[0].displayName + " 汇总")
                : team.discussion ? team.targets.length
                ? "逐一发言 · " + team.targets.map(m => "@" + m.displayName).join("、")
                : "未找到受邀成员，请检查 @ 名称"
                : team.error || ("@" + team.targets[0].displayName + " 分工并逐项复核，自动返修最多两次")}</span>
              {pool && !issue && <span>
                {pool.limited ? "仅限 " : "可认领 "}
                {pool.eligible.filter(m=>m!==lead).map(m=>"@" + m.displayName +
                  (textOnlyApp(m.agentKind) || m.agentKind === "openai_compat" ? "（文本）" : "")).join("、")}
                {pool.excluded.length ? " · 未参与 " + pool.excluded.map(m=>m.displayName).join("、") : ""}
              </span>}
              <button type="button" onMouseDown={e => e.preventDefault()}
                onClick={() => switchCommand(team.discussion || presentation ? "/分工" : "/讨论")}>
                {team.discussion || presentation ? "改为分工" : "逐一发言"}
              </button>
              {!team.consultation && <button type="button" onMouseDown={e => e.preventDefault()}
                onClick={() => switchCommand("/会商")}>会商</button>}
              {!presentation && <button type="button" onMouseDown={e => e.preventDefault()}
                onClick={() => switchCommand("/PPT")}>制作 PPT</button>}
            </div>
          )}
          {mode === "chat" && hasContent && (
            <div className="delivery-hint" role="status">
              {recipients.length ? (inquiry ? "只读调查 · " : "将通知 ") + recipients.map(m => inquiry ? inquiryName(m) : "@" + m.displayName).join("、") +
                (recipients.length > 1 ? " · 依次接收本轮先前发言" : "") :
                <>仅留言，不会触发回复 <button type="button" onMouseDown={e => e.preventDefault()}
                  onClick={triggerMentionButton}>选择成员</button></>}
            </div>
          )}
          <textarea
            ref={textareaRef}
            rows={2}
            aria-label="群聊消息"
            placeholder={mode === "chat" ? "输入 @ 选择成员，或拖入图片…" :
              MODE_OPTIONS.find(m=>m.id === mode)?.desc}
            value={input}
            onPaste={handlePaste}
            onChange={(e) => {
              onInputChange(e.target.value);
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
                void submit();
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
              <input
                ref={fileInputRef}
                type="file"
                hidden
                multiple
                accept=".md,.txt,.json,.ts,.tsx,.js,.jsx,.py,.css,.html,.yaml,.yml,.sql,.diff,image/png,image/jpeg,image/webp,image/gif"
                onChange={(e) => void handleFileChange(e)}
              />
              <button
                type="button"
                className="composer-tool-btn"
                title="附加文本或代码文件（≤ 64 KB）"
                aria-label="添加附件"
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip size={17} />
              </button>
              <button
                type="button"
                className="composer-tool-btn"
                title="提及成员 (@)"
                aria-label="提及成员"
                onMouseDown={e => e.preventDefault()}
                onClick={triggerMentionButton}
              >
                <AtSign size={17} />
              </button>
              <div className="emoji-anchor" ref={emojiRef}>
                <button
                  type="button"
                  className="composer-tool-btn"
                  title="插入表情"
                  aria-label="插入表情"
                  onClick={() => setShowEmoji((v) => !v)}
                >
                  <Smile size={17} />
                </button>
                {showEmoji && (
                  <div className="emoji-popover" role="menu" aria-label="快捷表情">
                    {QUICK_EMOJIS.map((em) => (
                      <button
                        type="button"
                        key={em}
                        onClick={() => {
                          onInputChange(`${input}${em}`);
                          setShowEmoji(false);
                          textareaRef.current?.focus();
                        }}
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <span className="toolbar-divider" aria-hidden="true" />
              <CollaborationModeSelector value={mode} onChange={onModeChange} />
            </div>

            <div className="composer-tools-right">
              {desktop && !isRunning && (
                <button type="button" disabled={sending} className="composer-native-send"
                  title="使用 Codex 桌面的模型和权限发送本条消息"
                  onClick={() => void submit(true)}>发到原会话</button>
              )}
              {isRunning && (
                <button
                  type="button"
                  className="stop-btn"
                  aria-label="停止任务"
                  title="停止任务，冻结后续交接"
                  onClick={onStop}
                >
                  <Square size={13} />
                </button>
              )}
              <SendButton
                reason={isRunning ? "等待任务结束" : sending ? "正在发送" :
                  orphan ? "请选择成员" : !hasContent ? "请输入消息或添加附件" : ""}
                onSend={() => void submit()}
              />
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
