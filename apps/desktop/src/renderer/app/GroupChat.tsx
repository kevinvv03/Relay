import { HistorySearch } from "./HistorySearch";
import type { TaskFocus } from "../../relayd/work/taskTypes";
import { TaskCard } from "./work/TaskCard";
import { useGroupTasks } from "./work/TaskWorkspace";
import { AgentInputButton } from "./AgentInputButton";
import { RevisedTurn, TurnActions } from "./TurnRevision";
import { flushSync } from "react-dom";
import { memberLabel } from "./memberLabel";
import { retainedScope, ScopeList } from "./ScopeList";
import { DEFAULT_TEAM_CALLS, MAX_TEAM_CALLS, revisionMinimum, revisionPreview } from "../../relayd/pipelines/teamCalls";
import { teamDelivery } from "../../relayd/mentions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  Check,
  Copy,
  Menu,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Pause,
  Pencil,
  Play,
  Reply,
  Search,
  Settings2,
  Square,
  X,
} from "lucide-react";
import { MODE_OPTIONS } from "./CollaborationModeSelector";
import { ArtifactPreview } from "./ArtifactPreview";
import { GroupAvatar } from "./AppSidebar";
import { AttachmentCard } from "./AttachmentCard";
import {
  applyMention,
  extractMessageArtifacts,
  collectArtifacts,
  extractShortConclusion,
  findMentionQuery,
  formatDateDivider,
  groupMessageText,
  formatTime,
  parseReplyQuote,
  messageVerdict,
  reviewState,
  shouldCollapseMessage,
  shouldShowDateDivider,
  type ChatArtifact,
} from "./chatUtils";
import { ExecutionIndicator } from "./ExecutionIndicator";
import { GroupMemberPanel } from "./GroupMemberPanel";
import { useDraft } from "./drafts";
import { QuestionPanel, useQuestions } from "./questions/QuestionPanel";
import type { ImageAttachment } from "./imageAttachments";
import { MarkdownView } from "./MarkdownView";
import { mapAgentStatusToPresence, MemberAvatar } from "./MemberAvatar";
import { MentionText } from "./MentionText";
import { GroupMemoryButton } from "./GroupMemory";
import { MessageComposer, teamCommandDraft, type AttachedSnippet } from "./MessageComposer";
import { QuoteMessage } from "./QuoteMessage";
import { ReviewCard } from "./ReviewCard";
import {
  roleLabels,
  type Group,
  type GroupMember,
  type GroupMessage,
  type LastTurn,
  type GroupRun,
} from "./model";
import { shortcuts } from "./shortcuts";
import { useDismiss } from "./useDismiss";
import { DEFAULT_USER_PROFILE, type UserProfile } from "./userProfile";

export { applyMention, findMentionQuery };

const runStateLabels: Record<GroupRun["state"], string> = {
  running: "执行中",
  paused: "已暂停",
  stopped: "已停止",
  awaiting_accept: "待验收",
  accepted: "已验收",
  failed: "执行失败",
};

export function GroupChat({
  taskFocus,
  onOpenTask,
  group,
  busy,
  sidebarHidden = false,
  userProfile = DEFAULT_USER_PROFILE,
  onToggleSidebar,
  onOpenNav,
  onEdit,
  onWritingGroup,
  onDuplicate,
  onManageAgents,
  onNotify,
  onMessagesChange,
}: {
  taskFocus?: TaskFocus;
  onOpenTask?: (id:string)=>void;
  group: Group;
  busy: boolean;
  sidebarHidden?: boolean;
  userProfile?: UserProfile;
  onToggleSidebar?: () => void;
  onOpenNav?: () => void;
  onEdit: () => void;
  onWritingGroup?:(id:string)=>void;
  onDuplicate?: () => void;
  onManageAgents: () => void;
  onNotify: (msg: string) => void;
  onMessagesChange?: (groupId: string, messages: GroupMessage[]) => void;
}) {
  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [lastTurn,setLastTurn] = useState<LastTurn>();
  const [owner,setOwner] = useState<{groupId:string;name:string}>();
  const selectedRun = useRef("");
  const [pendingRuns, setPendingRuns] = useState<{id:string;title:string;createdAt:string}[]>([]);
  const [activeRun, setActiveRun] = useState<GroupRun | null>(null);
  const [origin,setOrigin]=useState<string>();
  const [targetRun,setTargetRun]=useState("");
  const formalTasks=useGroupTasks(group.id,messages,activeRun?.id);
  const bySource=useMemo(()=>new Map(formalTasks.filter(t=>t.sourceId).map(t=>[t.sourceId,t])),[formalTasks]);
  const currentTask=formalTasks.find(t=>t.runId===activeRun?.id);
  const mismatch=Boolean(targetRun && targetRun!==activeRun?.id);
  const [pendingWriter, setPendingWriter] = useState<{runId:string; root:string; settling:boolean; antigravity?: "unknown" | "conflict" | "reply" | "truncated" | "pending"} | null>(null);
  const { draft, snapshot } = useDraft(`group:${group.id}`);
  const { mode, input, replyTarget, delivery, fresh } = snapshot;
  const setDelivery = draft.setter("delivery");
  const setFresh = draft.setter("fresh");
  const setInput = draft.setter("input");
  const setMode = draft.setter("mode");
  const setReplyTarget = draft.setter("replyTarget");
  const [sending, setSending] = useState(false);
  const [liveGroup, setLiveGroup] = useState(group);
  const questions=useQuestions(group.id);
  const closeQuestions=questions.open ? questions.close : undefined;
  const [showRightPanel, setShowRightPanel] = useState(() => {
    if (typeof window === "undefined") return true;
    try {
      const saved = window.localStorage?.getItem("relay.right_panel_open.v1");
      if (saved !== null) return saved === "1";
    } catch {
      /* ignore */
    }
    return window.innerWidth >= 1120;
  });
  const toggleRightPanel = useCallback((nextVal?: boolean) => {
    closeQuestions?.();
    setShowRightPanel((prev) => {
      const next = typeof nextVal === "boolean" ? nextVal : !prev;
      try {
        window.localStorage?.setItem("relay.right_panel_open.v1", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }, [closeQuestions]);
  const [lightboxUrl, setLightboxUrl] = useState("");
  const [showMenu, setShowMenu] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedMember, setSelectedMember] = useState<GroupMember | null>(null);
  const [previewArtifact, setPreviewArtifact] = useState<ChatArtifact | null>(null);
  const [copiedId, setCopiedId] = useState("");
  const [highlightedId, setHighlightedId] = useState("");
  const [showJumpBottom, setShowJumpBottom] = useState(false);

  useDismiss(showMenu, () => setShowMenu(false));
  useDismiss(showSearch, () => { setShowSearch(false); setSearchQuery(""); });
  useDismiss(Boolean(previewArtifact), () => setPreviewArtifact(null));
  useDismiss(Boolean(lightboxUrl), () => setLightboxUrl(""));

  const feedRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const knownNames = useMemo(
    () => [
      ...group.members.map((m) => m.displayName),
      userProfile.displayName,
      "本地用户",
    ],
    [group.members, userProfile.displayName],
  );

  const allArtifacts = useMemo(() => collectArtifacts(messages), [messages]);

  const activeMember = useMemo(
    () =>
      activeRun?.state === "running" && activeRun.activeMemberId
        ? group.members.find((m) => m.id === activeRun.activeMemberId)
        : undefined,
    [activeRun, group.members],
  );

  const page = useRef<GroupMessage[]>([]);
  const requestSeq = useRef(0);
  const [hasOlder, setHasOlder] = useState(false);
  const refresh = useCallback(async (older = false) => {
    const sequence = ++requestSeq.current;
    const current = page.current;
    const after = older ? undefined : current.at(-1)?.cursor;
    try {
      const state = await window.relay.chatState(group.id, {
        limit:60, after, pendingRunId:selectedRun.current || undefined, before:older ? current[0]?.cursor : undefined,
        refresh:current.filter(m=>m.status === "running").map(m=>m.id),
      });
      if (sequence !== requestSeq.current) return;
      const byId = new Map(current.map(m=>[m.id,m]));
      for (const message of state.messages) byId.set(message.id,message);
      const next = [...byId.values()].sort((a,b)=>(a.cursor ?? 0)-(b.cursor ?? 0));
      if (!after) setHasOlder(Boolean(state.hasOlder));
      if (older && feedRef.current) {
        const feed = feedRef.current;
        const offset = feed.scrollHeight-feed.scrollTop;
        nearBottomRef.current = false;
        requestAnimationFrame(()=>{ feed.scrollTop=feed.scrollHeight-offset; });
      }
      page.current = next;
      if (state.messages.length || !current.length) {
        setMessages(next);
        onMessagesChange?.(group.id, next);
      }
      if (state.group) setLiveGroup(state.group);
      setActiveRun(state.activeRun);
      setPendingRuns(state.pendingRuns ?? []);
      setOwner(state.writingGroup);
      if (state.activeRun?.id !== selectedRun.current || state.activeRun?.state !== "awaiting_accept") selectedRun.current = "";
      setLastTurn(state.lastTurn);
      setPendingWriter(state.pendingWriter ?? null);
    } catch (error) {
      if (older) console.warn(String(error));
    }
  }, [group.id, onMessagesChange]);

  useEffect(() => {
    page.current = [];
    selectedRun.current = "";
    setPendingRuns([]);
    setPendingWriter(null);
    setNote("");
    setHasOlder(false);
    setMessages([]);
    setActiveRun(null);
    setSelectedMember(null);
    setPreviewArtifact(null);
    setShowSearch(false);
    setSearchQuery("");
    nearBottomRef.current = true;
    void refresh();
    return () => { requestSeq.current++; };
  }, [group.id, refresh]);

  useEffect(()=>{
    if (!taskFocus || taskFocus.groupId!==group.id) {
      setTargetRun("");
      setOrigin(undefined);
      return;
    }
    // Only an existing pending delivery can be selected. Do not fall through
    // to actions for a newer run if the target completed while navigating.
    setShowSearch(false);
    setSearchQuery("");
    setOrigin(taskFocus.sourceId);
    setTargetRun(taskFocus.runId);
    selectedRun.current=taskFocus.state==="awaiting_accept" ? taskFocus.runId : "";
    void refresh();
  },[group.id,taskFocus,refresh]);

  // The task feed may receive a transition before the chat polling cycle.
  // Refresh the controls for that run without resetting the active draft.
  useEffect(()=>{
    if (currentTask && activeRun && currentTask.state!==activeRun.state) void refresh();
  },[activeRun?.id,activeRun?.state,currentTask?.state,refresh]);

  useEffect(() => {
    const id = setInterval(() => {
      void refresh();
    }, activeRun?.state === "running" || activeRun?.state === "paused" ? 800 : 5000);
    return () => clearInterval(id);
  }, [activeRun?.state, refresh]);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 1120) {
        setShowRightPanel(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key === shortcuts.members.key) {
        e.preventDefault();
        toggleRightPanel();
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKey);
    };
  }, [lightboxUrl, toggleRightPanel]);

  useEffect(() => {
    if (!showMenu) return;
    const onDocClick = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setShowMenu(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [showMenu]);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = feedRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? "smooth" : "auto",
    });
    nearBottomRef.current = true;
    setShowJumpBottom(false);
  }, []);

  const lastMessageContentLen = messages[messages.length - 1]?.content?.length ?? 0;
  useEffect(() => {
    if (nearBottomRef.current) {
      scrollToBottom(false);
    } else if (messages.length > 0) {
      setShowJumpBottom(true);
    }
  }, [messages.length, lastMessageContentLen, scrollToBottom]);

  const handleFeedScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNear = distance < 100;
    nearBottomRef.current = isNear;
    if (isNear) setShowJumpBottom(false);
  };

  const [note, setNote] = useState("");
  const [returnedTasks,setReturnedTasks] = useState<number[]>([]);
  const [testStatus, setTestStatus] = useState("");
  const [evidence, setEvidence] = useState("");
  useEffect(() => {
    setTestStatus("");
    setEvidence("");
    setNote("");
    setReturnedTasks([]);
  }, [activeRun?.id, activeRun?.version]);
  const failure = activeRun?.state === "failed" ?
    messages.slice().reverse().find(msg => msg.runId === activeRun.id && (msg.error || msg.status === "failed")) : null;
  const [oversized,setOversized] = useState<number[]>([]);
  const [preview, setPreview] = useState<string[]>([]);
  const previewDialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [retained, setRetained] = useState<number | null>(null);
  const confirmScope = async (prior?: string[]) => {
    const scope = await window.relay.chatPreview(group.id);
    const dialog = previewDialog.current;
    if (!dialog || dialog.open) return;
    // Install the new selection before opening the native dialog to keyboard input.
    flushSync(() => {
      const initial = retainedScope(scope.sections, prior ?? (scope.oversized ? [] : undefined))
        .filter(i=>!scope.oversized?.includes(i));
      setOversized(scope.oversized ?? []);
      setPreview(scope.sections);
      setSelected(initial);
      setRetained(prior ? initial.length : null);
    });
    dialog.returnValue = "";
    dialog.showModal();
    await new Promise<void>(done => dialog.addEventListener("close", () => done(), {once:true}));
    if (dialog.returnValue !== "share") return;
    const sections = [...dialog.querySelectorAll<HTMLInputElement>("input:checked")].map(el=>Number(el.value));
    if (!sections.length) throw new Error("请选择要审查的片段");
    return { version:scope.digest, sections };
  };
  const callLimit = snapshot.teamCallLimit ?? DEFAULT_TEAM_CALLS;
  const setCallLimit = draft.setter("teamCallLimit");
  const [pins,setPins] = useState<{id:string;text:string}[]>([]);
  const isolated = mode === "review_once" || mode === "repair_review" ||
    (mode === "team" && teamDelivery(input,group.members).discussion);
  const selectConstraints = async () => {
    try {
      const result = await window.relay.chatMemory({groupId:group.id,action:"list"});
      const choices = result.decisions.filter(item=>item.constraint);
      if (!choices.length) { onNotify("请先在群记忆中固定约束"); return; }
      if (window.confirm("仅将以下固定约束带入本轮？\n\n" + choices.map(pin=>pin.text).join("\n"))) setPins(choices);
    } catch (error) { onNotify(String(error)); }
  };
  useEffect(()=>{setPins([]);},[group.id,mode,isolated]);
  const teamCallLimit = mode === "team" && !teamDelivery(input, group.members).discussion ? callLimit : undefined;
  const review = activeRun && reviewState(activeRun);
  const calls = activeRun?.teamCalls;
  const revision = calls?.revisionTasks;
  const cannotContinue = (calls?.used ?? 0) + revisionMinimum(revision?.length ?? 0) > MAX_TEAM_CALLS;
  const tasks = activeRun?.teamTasks ?? [];
  const {affected,minimum:requiredCalls,exceedsCap} = revisionPreview(tasks,returnedTasks,calls?.used ?? 0);
  const downstream = tasks.filter(item=>affected.has(item.id) && !returnedTasks.includes(item.id));
  const totalAfterReturn = (calls?.used ?? 0) + requiredCalls;
  const extension = calls?.exhausted ? Math.min(MAX_TEAM_CALLS, calls.limit + 8) : undefined;
  const priorLimit = useRef<number | undefined>(undefined);
  const pending = useRef<{ key: string; id: string } | null>(null);
  const send = async (
    attachments: AttachedSnippet[],
    images: ImageAttachment[],
    native?: { desktopThread: string; desktopMember: string },
  ) => {
    const content = groupMessageText(input,replyTarget,attachments);
    if ((!content && images.length === 0) || sending) return false;
    if (priorLimit.current !== teamCallLimit) {
      priorLimit.current = teamCallLimit;
      pending.current = null;
    }
    setSending(true);
    try {
      if ((delivery || fresh) && (native || mode === "review_once" || mode === "repair_review"))
        throw Error("请先移除本次群记忆选项，或切回普通对话或团队分工");
      const confirmed = mode === "review_once" ? await confirmScope() : undefined;
      if (mode === "review_once" && !confirmed) return false;
      const pinIds = isolated && pins.length ? pins.map(pin=>pin.id) : undefined;
      const key = JSON.stringify([group.id, mode, confirmed, pinIds, native, delivery?.id, fresh, content, images.map(img => img.dataUrl)]);
      if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
      await window.relay.chatSend({
        ...confirmed,
        ...native,
        pinIds, deliveryId: delivery?.id,
        fresh: fresh || undefined,
        commandId: pending.current.id,
        body: input.trim(),
        groupId: group.id,
        content,
        mode,
        teamCallLimit,
        images: images.map((img) => img.dataUrl),
      });
      pending.current = null;
      setPins([]);
      setTargetRun("");
      setOrigin(undefined);
      draft.sent(snapshot);
      nearBottomRef.current = true;
      await refresh();
      return true;
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
      return false;
    } finally {
      setSending(false);
    }
  };

  const control = async (action: "stop" | "pause" | "resume" | "accept" | "takeover" | "handback" | "return" | "teamReturn" | "teamContinue" | "test" | "extend" | "retryReview" | "autoTest") => {
    if (!activeRun || mismatch) return;
    try {
      if (action === "stop") await window.relay.chatStop(activeRun.id);
      else if (action === "pause") await window.relay.chatPause(activeRun.id);
      else if (action === "resume") await window.relay.chatResume(activeRun.id, extension);
      else if (action === "accept") await window.relay.chatAccept(activeRun.id, activeRun.version);
      else {
        const reselect = action === "handback" && activeRun.mode === "review_once";
        const confirmed = reselect ? await confirmScope(activeRun.approvedSections ?? []) : undefined;
        if (reselect && !confirmed) return;
        await window.relay.chatReviewControl({
          runId:activeRun.id,version:action === "retryReview" ? activeRun.retryReview?.stamp : activeRun.version,epoch:activeRun.controlEpoch,...confirmed,
          ...(action === "teamReturn" ? {tasks:returnedTasks} : {}),
          action,command:action === "autoTest" ? activeRun.testCommand : undefined,status:testStatus,detail:action === "test" ? evidence.trim() : note.trim(),
        });
        if (action === "test") {
          setTestStatus("");
          setEvidence("");
        } else setNote("");
      }
      await refresh();
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    }
  };

  const insertMention = (name: string) => {
    const token = `@${name} `;
    setInput((prev) => (prev.includes(token) ? prev : prev.trim() ? prev.trimEnd() + " " + token : token));
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleMentionClick = (name: string) => {
    const found = group.members.find(
      (m) => m.displayName.toLowerCase() === name.toLowerCase(),
    );
    if (found) {
      setSelectedMember(found);
      setShowRightPanel(true);
    }
  };

  const handleCopyMessage = (msg: GroupMessage) => {
    void navigator.clipboard?.writeText(msg.content).then(() => {
      setCopiedId(msg.id);
      setTimeout(() => setCopiedId(""), 1400);
    });
  };

  const handleDownloadArtifact = async (artifact: ChatArtifact) => {
    if (artifact.presentation) {
      try {
        const { makePresentation } = await import("./presentation");
        if (await window.relay.save(artifact.title, await makePresentation(artifact.presentation)))
          onNotify("已保存 " + artifact.title);
      } catch (error) {
        onNotify(error instanceof Error ? error.message : "PPTX 保存失败，请重试");
      }
      return;
    }
    try {
      if (window.relay?.save) {
        const saved = await window.relay.save(artifact.title, artifact.content);
        if (saved) onNotify(`已保存 ${artifact.title}`);
        return;
      }
    } catch {
      /* fallback to browser download below */
    }
    const blob = new Blob([artifact.content], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = artifact.title;
    a.click();
    URL.revokeObjectURL(url);
  };

  const jumpToQuotedMessage = (sender: string, snippet: string) => {
    const clean = snippet.slice(0, 24).trim();
    const reversed = [...messages].reverse();
    let target = reversed.find(
      (m) =>
        (m.memberName === sender ||
          ((sender === "本地用户" || sender === userProfile.displayName) &&
            m.senderKind === "user")) &&
        m.content.includes(clean),
    );
    if (!target && clean) {
      const userMatches = reversed.filter(
        (m) => m.senderKind === "user" && m.content.includes(clean),
      );
      if (userMatches.length === 1) target = userMatches[0];
    }
    if (!target) return;
    const node = document.getElementById(`msg-${target.id}`);
    if (node) {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
      setHighlightedId(target.id);
      setTimeout(() => setHighlightedId(""), 1800);
    }
  };

  const totalMembers = group.members.length + 1;

  return (
    <div className="group-chat-layout">
      <div className="group-chat-main">
        {/* Top Header */}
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
            <GroupAvatar groupId={group.id} size={34} />
            <div className="gc-head-title-group">
              <h2 className="gc-title" title={group.name}>
                {group.name}
              </h2>
              <span className="gc-member-count">{totalMembers} 人</span>
            </div>
          </div>

          <div className="gc-head-right no-drag">
            <GroupMemoryButton
              key={group.id + ":" + group.revision} groupId={group.id} sending={sending}
              fresh={Boolean(fresh)} onFresh={setFresh} onDisconnect={()=>void refresh()}
              onSelect={(item, slides) => {
                setDelivery(item);
                if (slides) {
                  setMode("team");
                  const {next,range} = teamCommandDraft(input,"/PPT",group.members);
                  setInput(range ? next.slice(0,range.end) + item.leader + " " + next.slice(range.end) : next);
                }
                requestAnimationFrame(()=>textareaRef.current?.focus());
              }}
            />
            <button
              type="button"
              className={`icon-btn-subtle ${showSearch ? "active" : ""}`.trim()}
              aria-label="搜索消息"
              title="搜索消息"
              onClick={() => {
                setOrigin(undefined);
                setShowSearch((v) => {
                  const next = !v;
                  if (next) requestAnimationFrame(() => searchInputRef.current?.focus());
                  else setSearchQuery("");
                  return next;
                });
              }}
            >
              <Search size={17} />
            </button>
            <button
              type="button"
              className={`icon-btn-subtle ${showRightPanel ? "active" : ""}`.trim()}
              aria-label={showRightPanel ? "收起群成员面板" : "展开群成员面板"}
              title={showRightPanel ? "收起右栏 (⌘ \\)" : "展开右栏 (⌘ \\)"}
              onClick={() => toggleRightPanel()}
            >
              <PanelRight size={17} />
            </button>

            <div className="gc-menu-anchor" ref={menuRef}>
              <button
                type="button"
                className="icon-btn-subtle"
                aria-label="更多操作"
                title="更多操作"
                disabled={busy}
                onClick={() => setShowMenu((v) => !v)}
              >
                <MoreHorizontal size={18} />
              </button>
              {showMenu && (
                <div className="gc-popover menu">
                  <button
                    type="button"
                    onClick={() => {
                      setShowMenu(false);
                      onEdit();
                    }}
                  >
                    <Pencil size={14} />
                    编辑成员与群设置
                  </button>
                  {onDuplicate && (
                    <button type="button" onClick={() => { setShowMenu(false); onDuplicate(); }}>
                      <Copy size={14} />
                      复制群聊
                    </button>
                  )}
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
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Inline Message Search Bar */}
        {showSearch && (
          <div className="gc-search-bar">
            <Search size={14} />
            <input
              ref={searchInputRef}
              value={searchQuery}
              placeholder="搜索当前群聊消息…" maxLength={128}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <button
              type="button"
              className="icon-btn-tiny"
              aria-label="关闭消息搜索"
              onClick={() => {
                setShowSearch(false);
                setSearchQuery("");
              }}
            >
              <X size={14} />
            </button>
          </div>
        )}

        <dialog ref={previewDialog} className="review-preview">
          <form method="dialog">
            <h3>确认审查范围</h3>
            <p>仅将勾选的改动片段发送给审查者。请检查是否包含敏感信息。</p>
            {retained !== null && <p>沿用 {retained} 个原授权片段，其他 {preview.length - retained} 个片段需重新选择。</p>}
            <ScopeList sections={preview} oversized={oversized} selected={selected} onChange={setSelected} />
            <button className="run-btn" value="cancel">取消</button>
            <button className="run-btn primary" disabled={!selected.length || selected.reduce((len,i)=>len+preview[i].length+1,-1)>64000} value="share">确认并审查</button>
          </form>
        </dialog>
        {/* Active Task Status / Acceptance Bar */}
        {owner && owner.groupId !== group.id && onWritingGroup && <div className="run-banner paused">
          <span>同一项目有写入任务</span>
          <button className="run-btn" onClick={()=>onWritingGroup(owner.groupId)}>查看「{owner.name}」</button>
        </div>}
        {mismatch && <div className="run-banner paused" role="status">
          <span>所选任务与群内当前任务不同，已隐藏当前任务操作。</span>
          <button className="run-btn" onClick={()=>{setTargetRun("");selectedRun.current="";void refresh();}}>切回当前任务</button>
        </div>}
        {pendingWriter && (!targetRun || targetRun===pendingWriter.runId) && (
          <div className="run-banner paused" role="status">
            <div className="run-banner-meta">
              <strong>{pendingWriter.settling ? "正在停止任务" : "请核对文件改动"}</strong>
              <small title={pendingWriter.root}>{pendingWriter.antigravity
                ? ({
                    reply: "Antigravity 已回复，请到应用中核对。",
                    truncated: "答复不完整，请到 Antigravity 查看。",
                    pending: "Antigravity 可能仍在执行，请勿重发。",
                    unknown: "无法确认 Antigravity 是否已停止，已暂停写入。",
                    conflict: "Antigravity 中有新消息，请核对后再继续。",
                  })[pendingWriter.antigravity]
                : "已暂时限制此目录的写入"}</small>
            </div>
            {!pendingWriter.settling && (
              <button className="run-btn" onClick={async () => {
                if (!window.confirm(`请确认 Agent 已停止写入，并已核对以下目录的改动。\n${pendingWriter.root}\n\n确认解除写入限制？`)) return;
                try {
                  await window.relay.chatReconcile(group.id, pendingWriter.runId);
                  await refresh();
                } catch (error) { onNotify(String(error)); }
              }}>核对并解除限制</button>
            )}
          </div>
        )}
        {pendingRuns.length > 0 && (pendingRuns.length > 1 || pendingRuns[0].id !== activeRun?.id || selectedRun.current) &&
          <label className="run-banner">
            待验收（{pendingRuns.length}）
            <select aria-label="切换待验收任务" style={{maxWidth:"70%"}} value={selectedRun.current}
              disabled={activeRun?.state === "running" || activeRun?.state === "paused"}
              onChange={e=>{selectedRun.current=e.target.value; setTargetRun(e.target.value); void refresh();}}>
              <option value="">最新任务</option>
              {pendingRuns.map(item=><option key={item.id} value={item.id}>
                {new Date(item.createdAt).toLocaleString()} · {item.title}
              </option>)}
            </select>
          </label>}
        {!mismatch && activeRun && !(activeRun.state === "failed" && pendingWriter?.runId === activeRun.id) &&
          ["running", "paused", "awaiting_accept", "failed"].includes(
            activeRun.state,
          ) && (
            <div className={`run-banner ${activeRun.state}`}>
              <div className="run-banner-meta">
                {currentTask && onOpenTask && <button className="tw-link" onClick={()=>onOpenTask(currentTask.id)}
                  aria-label={"任务详情 T-"+currentTask.number}>T-{currentTask.number}</button>}
                <span className={`run-dot ${activeRun.state}`} />
                <strong>{activeRun.state === "failed" ? "执行失败" : activeRun.takeover ? "人工接管" :
                  calls?.preflight ? "待连接 Antigravity" :
                  calls?.retryTask ? "任务 " + calls.retryTask + " 超时" :
                  revision ? "待返修 · 任务 " + revision.join("、") :
                  review?.label ?? runStateLabels[activeRun.state]}</strong>
                {review?.report && activeRun.state === "awaiting_accept" && <span>无代码变更</span>}
                {activeRun.partial && <small>部分片段</small>}
                {calls && <span title="按实际派发次数统计，含失败和中断。预计次数会随分工和返修变化。">
                  已调用 {calls.used}/{calls.limit} 次
                  {activeRun.state === "running" && " · 预计共 " + calls.estimatedTotal + " 次"}
                </span>}
                {activeRun.version && activeRun.mode !== "team" && <code title={activeRun.workspace}>快照 {activeRun.version.slice(0,8)}</code>}
                {activeRun.round > 0 && (
                  <span>
                    第 {activeRun.round}
                    {activeRun.maxRounds ? `/${activeRun.maxRounds}` : ""} 轮
                  </span>
                )}
                {activeRun.state === "running" && activeMember && (
                  <span className="run-banner-actor">
                    · @{activeMember.displayName}
                  </span>
                )}
              </div>
              {activeRun.retryReview && <div className="review-actions">
                {activeRun.retryReview.kind === "report" && <textarea placeholder="粘贴 Antigravity 本轮完整答复"
                  aria-label="补交完整答复" value={note} onChange={e=>setNote(e.target.value)}/>}
                <button className="run-btn primary" disabled={activeRun.retryReview.kind === "report" && !note.trim()}
                  onClick={()=>void control("retryReview")}>
                  {activeRun.retryReview.kind === "diff" ? "仅复审现有改动" :
                    activeRun.retryReview.kind === "report" ? "补交并复审" : "仅重试复审"}
                </button>
              </div>}
              {activeRun.state === "failed" && <details className="run-failure">
                <summary>查看失败原因</summary>
                <p>{failure?.error || failure?.content || "请核对连接和项目改动。"}</p>
                {failure?.error && failure.content && failure.error !== failure.content && <p>{failure.content}</p>}
              </details>}
              {revision && !cannotContinue && <div className="review-actions">
                <input aria-label="补充返修要求" placeholder="补充要求（可选）" maxLength={600}
                  value={note} onChange={e=>setNote(e.target.value)}/>
              </div>}
              <div className="run-banner-actions">
                {activeRun.state === "running" && (
                  <>
                    <button
                      type="button"
                      className="run-btn"
                      onClick={() => void control("pause")}
                    >
                      <Pause size={13} />
                      暂停交接
                    </button>
                    <button
                      type="button"
                      className="run-btn danger"
                      onClick={() => void control("stop")}
                    >
                      <Square size={12} />
                      停止任务
                    </button>
                  </>
                )}
                {activeRun.takeover && <button className="run-btn primary" onClick={() => void control("handback")}>交还并重审</button>}
                {activeRun.state === "paused" && !activeRun.takeover && (
                  <>
                    {revision ? <button type="button" className="run-btn primary" disabled={cannotContinue}
                      onClick={()=>void control("teamContinue")}>
                      {cannotContinue ? "剩余调用不足" : "再返修一轮"}
                    </button> : <button
                      type="button"
                      className="run-btn primary"
                      disabled={calls?.exhausted && calls.limit >= MAX_TEAM_CALLS}
                      onClick={() => void control("resume")}
                    >
                      <Play size={12} />
                      {extension && calls ? extension > calls.limit ? "追加 " + (extension - calls.limit) +
                        (calls.retryTask ? " 次并重试" : " 次并恢复") : "已达最高上限" :
                        calls?.retryTask ? "重试本步" : "恢复"}
                    </button>}
                    <button
                      type="button"
                      className="run-btn danger"
                      onClick={() => void control("stop")}
                    >
                      <Square size={12} />
                      停止任务
                    </button>
                  </>
                )}
                {["paused","awaiting_accept"].includes(activeRun.state) && !activeRun.takeover && activeRun.mode !== "team" && activeRun.mode !== "chat" &&
                  <button className="run-btn" onClick={() => void control("takeover")}>接管</button>}
                {activeRun.canExtend && !review?.report && (
                  <button className="run-btn primary" onClick={() => void control("extend")}>追加一次返修</button>
                )}
                {activeRun.mode === "team" && activeRun.state === "awaiting_accept" &&
                  <button className="run-btn danger" onClick={()=>void control("stop")}>结束任务</button>}
                {review?.canAccept && (
                  <button
                    type="button"
                    className="run-btn primary"
                    onClick={() => void control("accept")}
                  >
                    <Check size={13} />
                    {review.report ? "确认验收报告" : "确认验收"}
                  </button>
                )}
              </div>
            </div>
          )}

        {!mismatch && activeRun?.state === "awaiting_accept" && activeRun.mode === "team" && activeRun.teamTasks?.length &&
          <details className="review-record" key={activeRun.version}>
            <summary>按任务退回</summary>
            <div className="team-return-tasks">
              {activeRun.teamTasks.map(item =>
                <label key={item.id}>
                  <input type="checkbox" checked={returnedTasks.includes(item.id)}
                    onChange={event=>setReturnedTasks(event.target.checked
                      ? [...returnedTasks,item.id] : returnedTasks.filter(id=>id !== item.id))} />
                  <span>{item.id}. @{item.memberName} · {item.task}</span>
                </label>)}
            </div>
            {returnedTasks.length > 0 && <div className="team-return-impact" role="status">
              {downstream.length > 0 && <span>联动复核 {downstream.map(t=>t.id + ". @" + t.memberName).join("、")} · </span>}
              {exceedsCap ? "剩余调用不足，请减少退回项或另开任务" :
                "至少调用 " + requiredCalls + " 次" + (calls && totalAfterReturn > calls.limit ? "，过程中需追加额度" : "")}
            </div>}
            <div className="review-actions">
              <input aria-label="团队退回要求" maxLength={600} placeholder="需要修改什么？"
                value={note} onChange={event=>setNote(event.target.value)} />
              <button className="run-btn" disabled={!returnedTasks.length || !note.trim() || exceedsCap} onClick={()=>void control("teamReturn")}>
                退回并复核
              </button>
            </div>
          </details>}
        {!mismatch && activeRun?.state === "awaiting_accept" && !activeRun.takeover && activeRun.mode !== "team" &&
          <details className="review-record" key={activeRun.id} open={window.innerWidth > 640}>
            <summary>{review?.report ? "退回或补充要求" : "测试记录与退回要求"}</summary>
            <div className="review-actions">
            {!review?.report && activeRun.mode === "repair_review" && activeRun.latestVerdict === "approved" && <>
              {activeRun.testCommand && <button className="run-btn" onClick={()=>{
                if (window.confirm("将在交付工作树执行项目代码，请仅在信任项目和改动时继续。\n" +
                    activeRun.workspace + "\n" + activeRun.testCommand)) void control("autoTest");
              }}>运行测试</button>}
              <select aria-label="测试结果" value={testStatus} onChange={e=>setTestStatus(e.target.value)}>
                <option value="" disabled>人工记录</option>
                <option value="passed">测试通过</option><option value="failed">断言失败</option>
                <option value="error">环境故障</option><option value="not_run">未执行</option>
                <option value="waived">明确免测</option>
              </select>
              <input aria-label="测试证据" placeholder="测试结果、环境或免测原因" value={evidence} onChange={e=>setEvidence(e.target.value)} />
              <button className="run-btn" disabled={!testStatus || !evidence.trim()} onClick={()=>void control("test")}>
                {testStatus === "failed" && activeRun.round < activeRun.maxRounds ? "记录并返修" : "记录"}
              </button>
            </>}
            <input aria-label="退回要求" placeholder="填写退回或补充要求" value={note} onChange={e=>setNote(e.target.value)} />
            <button className="run-btn" disabled={!note.trim()} onClick={()=>void control("return")}>
              {review?.report ? "退回补充" : activeRun.mode === "repair_review" ? "退回返修" : "补充并重审"}
            </button>
            <button className="run-btn danger" onClick={()=>void control("stop")}>结束审查</button>
            </div>
          </details>}
        {origin && <HistorySearch key={origin} groupId={group.id} query="" origin={origin}
          onClose={()=>setOrigin(undefined)}/>}
        {searchQuery.trim() ?
          <HistorySearch key={group.id+":"+searchQuery.trim()} groupId={group.id} query={searchQuery.trim()}/> :
        <div className="chat-canvas-wrap" style={origin?{display:"none"}:undefined}>
          <div
            className="chat-canvas scroll"
            ref={feedRef}
            onScroll={handleFeedScroll}
          >
            {hasOlder && <button className="run-btn" onClick={()=>void refresh(true)}>加载更早消息</button>}
            {messages.length === 0 ? (
              <div className="empty-chat">
                  <h3>{mode === "chat" ? "选择成员开始对话" : MODE_OPTIONS.find(m=>m.id===mode)?.label}</h3>
                  <p>{mode === "chat" ? "点选成员填入 @，再输入你的问题。" : MODE_OPTIONS.find(m=>m.id===mode)?.desc}</p>
                  <div className="empty-chat-avatars">
                    {group.members.map(m=>(
                      <button key={m.id} type="button" className="member-shortcut" title={memberLabel(m)} onClick={()=>insertMention(m.displayName)}>
                        <MemberAvatar
                          memberId={m.id} name={m.agentName || m.displayName} role={m.role}
                          iconDataUrl={m.agentIconDataUrl} kind={m.agentKind} endpoint={m.agentEndpoint}
                          size={32} presence={mapAgentStatusToPresence(m.agentStatus)} showPresence />
                        <span><b>{m.displayName}</b><small>{memberLabel(m)}</small></span>
                      </button>
                    ))}
                  </div>
              </div>
            ) : (
              messages.map((msg, idx) => {
                if (msg.revisionAction) return <RevisedTurn key={msg.id} kind="group" ownerId={group.id}
                  messageId={msg.id} label={msg.content}/>;
                const prev = idx > 0 ? messages[idx - 1] : undefined;
                const showDate = shouldShowDateDivider(prev, msg);
                const collapsed = !showDate && shouldCollapseMessage(prev, msg);
                const member = group.members.find((m) => m.id === msg.memberId);
                const displayName = member?.displayName || msg.memberName;
                const isRunningMsg = msg.status === "running";
                const presence = mapAgentStatusToPresence(
                  member?.agentStatus,
                  isRunningMsg,
                );
                const delivery = msg.senderKind === "system"
                  ? msg.content.match(/^(.+?)。交付保留在 (\/.+)$/) : null;
                const roleLabel =
                  member?.roleName || roleLabels[msg.role] || msg.role;
                const quote = parseReplyQuote(msg.content);
                const displayBody = quote ? quote.body : msg.content;
                const linkedTask = bySource.get(msg.id);
                const parsedVerdict = messageVerdict(msg, displayBody);
                const artifacts = extractMessageArtifacts(msg);
                const longDoc = artifacts.find((a) => a.kind === "markdown");
                const attachment = artifacts.find((a) => a.kind === "diff" || a.kind === "presentation");

                return (
                  <div key={msg.id}>
                    {showDate && (
                      <div className="date-divider">
                        <span>{formatDateDivider(msg.createdAt)}</span>
                      </div>
                    )}

                    {msg.senderKind === "system" ? (
                      <div className="chat-system">
                        {delivery ? <details className="delivery-location">
                          <summary>{delivery[1]} · 查看交付目录</summary>
                          <code>{delivery[2]}</code>
                        </details> : <span>{msg.content}</span>}
                      </div>
                    ) : msg.senderKind === "user" ? (
                      <div
                        id={`msg-${msg.id}`}
                        className={`chat-row user ${collapsed ? "collapsed" : ""} ${highlightedId === msg.id ? "highlighted" : ""}`.trim()}
                      >
                        <div className="msg-hover-bar user">
                          <TurnActions kind="group" ownerId={group.id} content={msg.content} fresh={fresh}
                            turn={!sending && msg.id===lastTurn?.messageId ? lastTurn : undefined}
                            onRevised={async removed=>{
                              if (replyTarget && removed.includes(replyTarget.id)) setReplyTarget(null);
                              page.current = page.current.filter(m=>!removed.includes(m.id));
                              nearBottomRef.current = true;
                              await refresh();
                            }}/>
                          <button
                            type="button"
                            title="引用回复"
                            aria-label="引用回复"
                            onClick={() => {
                              setReplyTarget({
                                id: msg.id,
                                sender: userProfile.displayName,
                                snippet: displayBody.replace(/\s+/g, " ").slice(0, 60),
                              });
                              textareaRef.current?.focus();
                            }}
                          >
                            <Reply size={14} />
                          </button>
                          <button
                            type="button"
                            title="复制"
                            aria-label="复制消息"
                            onClick={() => handleCopyMessage(msg)}
                          >
                            {copiedId === msg.id ? (
                              <Check size={14} />
                            ) : (
                              <Copy size={14} />
                            )}
                          </button>
                        </div>

                        <div className="user-msg-col">
                          {!collapsed && (
                            <div className="msg-head user">
                              <span className="msg-name">{userProfile.displayName}</span>
                              <span className="msg-role">群主</span>
                              <span className="msg-time">
                                {formatTime(msg.createdAt)}
                              </span>
                            </div>
                          )}
                          <div className="user-bubble">
                            {quote && (
                              <QuoteMessage
                                sender={quote.sender}
                                snippet={quote.snippet}
                                onJump={() =>
                                  jumpToQuotedMessage(quote.sender, quote.snippet)
                                }
                              />
                            )}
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
                            {displayBody && (
                              <div className="msg-body-text">
                                <MentionText
                                  text={displayBody}
                                  knownNames={knownNames}
                                  onMentionClick={handleMentionClick}
                                />
                              </div>
                            )}
                          </div>
                          {linkedTask && onOpenTask && <TaskCard task={linkedTask} onOpen={onOpenTask} compact/>}
                        </div>

                        {collapsed ? (
                          <span className="avatar-spacer" aria-hidden="true" />
                        ) : (
                          <MemberAvatar
                            name={userProfile.displayName}
                            isUser
                            customAvatarUrl={userProfile.avatarUrl}
                            size={38}
                            presence="online"
                            showPresence
                          />
                        )}
                      </div>
                    ) : (
                      <div
                        id={`msg-${msg.id}`}
                        className={`chat-row agent ${collapsed ? "collapsed" : ""} ${highlightedId === msg.id ? "highlighted" : ""}`.trim()}
                      >
                        {collapsed ? (
                          <span className="avatar-spacer" aria-hidden="true" />
                        ) : (
                          <MemberAvatar
                            memberId={msg.memberId}
                            name={member?.agentName || displayName}
                            role={msg.role}
                            iconDataUrl={member?.agentIconDataUrl}
                            kind={member?.agentKind}
                            endpoint={member?.agentEndpoint}
                            size={38}
                            presence={presence}
                            showPresence
                          />
                        )}

                        <div className="agent-msg-col">
                          <div className="msg-head agent">
                            {!collapsed && <>
                              <span className="msg-name" title={member ? memberLabel(member, isRunningMsg) : undefined}>{displayName}</span>
                              {roleLabel && roleLabel !== displayName && (
                                <span className="msg-role">{roleLabel}</span>
                              )}
                              <span className="msg-time">
                                {formatTime(msg.createdAt)}
                              </span>
                            </>}
                            {msg.status === "failed" && <span className="msg-status-tag error">失败</span>}
                            {msg.status === "cancelled" && <span className="msg-status-tag">已停止</span>}
                            <AgentInputButton kind="group" ownerId={group.id} messageId={msg.id} />
                          </div>

                          {quote && (
                            <QuoteMessage
                              sender={quote.sender}
                              snippet={quote.snippet}
                              onJump={() =>
                                jumpToQuotedMessage(quote.sender, quote.snippet)
                              }
                            />
                          )}

                          <div className="agent-open-body">
                            {parsedVerdict ? (
                              <ReviewCard verdict={parsedVerdict} />
                            ) : longDoc ? (
                              <div className="deliverable-inline">
                                <p className="msg-body-text">
                                  {extractShortConclusion(displayBody) ||
                                    "已生成完整方案文档，点击下方卡片查看详情。"}
                                </p>
                                <AttachmentCard
                                  artifact={longDoc}
                                  onPreview={(art) => setPreviewArtifact(art)}
                                  onDownload={(art) =>
                                    void handleDownloadArtifact(art)
                                  }
                                />
                              </div>
                            ) : (
                              <MarkdownView
                                content={displayBody}
                                streaming={isRunningMsg}
                                knownNames={knownNames}
                                onMentionClick={handleMentionClick}
                              />
                            )}

                            {attachment && (
                              <div className="deliverable-diff-wrap">
                                <AttachmentCard
                                  artifact={attachment}
                                  onPreview={(art) => setPreviewArtifact(art)}
                                  onDownload={(art) =>
                                    void handleDownloadArtifact(art)
                                  }
                                />
                              </div>
                            )}

                            {msg.error && (
                              <div className="msg-error-line">
                                错误：{msg.error}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="msg-hover-bar agent">
                          <button
                            type="button"
                            title="引用回复"
                            aria-label="引用回复"
                            onClick={() => {
                              setReplyTarget({
                                id: msg.id,
                                sender: displayName,
                                snippet: displayBody.replace(/\s+/g, " ").slice(0, 60),
                              });
                              textareaRef.current?.focus();
                            }}
                          >
                            <Reply size={14} />
                          </button>
                          <button
                            type="button"
                            title="复制"
                            aria-label="复制消息"
                            onClick={() => handleCopyMessage(msg)}
                          >
                            {copiedId === msg.id ? (
                              <Check size={14} />
                            ) : (
                              <Copy size={14} />
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {activeRun?.state === "running" && activeMember && (
              <ExecutionIndicator
                memberName={activeMember.displayName}
                role={activeMember.role}
              />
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
        </div>}

        {(fresh || delivery) && <div className="group-context-options">
          {fresh && <button type="button" onClick={()=>setFresh(false)} disabled={sending}
            aria-label="恢复本轮群记忆">本轮跳过群记忆 <X size={13}/></button>}
          {delivery && <button type="button" onClick={()=>setDelivery(undefined)} disabled={sending}
            aria-label="移除交付原件" title={delivery.label}>
            <span>引用原件 · {delivery.label}</span><X size={13}/>
          </button>}
        </div>}

        {questions.entry}
        {/* Bottom Composer */}
        {isolated && <div className="team-call-limit">
          <button className="run-btn" disabled={sending} onClick={()=>pins.length ? setPins([]) : void selectConstraints()}>
            {pins.length ? "固定约束 " + pins.length + " 条 ×" : "带入固定约束"}
          </button>
        </div>}
        {teamCallLimit && !["running","paused"].includes(activeRun?.state ?? "") && (
          <label className="team-call-limit" title="每次规划、认领、改派、执行、复核和能力说明各计一次。耗尽时暂停。">
            团队调用上限
            <select value={callLimit} onChange={event => setCallLimit(Number(event.target.value))} disabled={sending}>
              {[4,8,16,24,DEFAULT_TEAM_CALLS,80,MAX_TEAM_CALLS].map(n => <option key={n} value={n}>{n} 次</option>)}
            </select>
            <span>用完后暂停</span>
          </label>
        )}
        <MessageComposer
          groupId={group.id}
          members={liveGroup.id === group.id && liveGroup.revision === group.revision ? liveGroup.members : group.members}
          input={input}
          onInputChange={setInput}
          mode={mode}
          onModeChange={setMode}
          sending={sending}
          isRunning={activeRun?.state === "running"}
          replyTarget={replyTarget}
          onClearReply={() => setReplyTarget(null)}
          onSend={send}
          onStop={() => void control("stop")}
          onNotify={onNotify}
          textareaRef={textareaRef}
        />
      </div>

      {/* Right Slide-Over Artifact Preview OR Horizontally Collapsible Members Panel */}
      {questions.open ? <QuestionPanel panel={questions.panel} onManage={onManageAgents}/> : previewArtifact ? (
        <ArtifactPreview
          artifact={previewArtifact}
          onClose={() => setPreviewArtifact(null)}
          onDownload={(art) => void handleDownloadArtifact(art)}
        />
      ) : (
        <div
          className={`right-panel-shell ${showRightPanel ? "is-open" : "is-collapsed"}`.trim()}
          aria-hidden={!showRightPanel}
        >
          <GroupMemberPanel
            group={liveGroup.id === group.id && liveGroup.revision === group.revision ? liveGroup : group}
            activeRun={activeRun}
            artifacts={allArtifacts}
            selectedMember={selectedMember}
            userProfile={userProfile}
            onSelectMember={setSelectedMember}
            onMentionMember={insertMention}
            onEditGroup={onEdit}
            onPreviewArtifact={(art) => setPreviewArtifact(art)}
            onDownloadArtifact={(art) => void handleDownloadArtifact(art)}
            onCollapse={() => toggleRightPanel(false)}
          />
        </div>
      )}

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
