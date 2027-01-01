import Feather from "@expo/vector-icons/Feather";
import { useMemo, useCallback, useEffect, useRef, useState } from "react";
import { StatusBar } from "expo-status-bar";
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Linking,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
  useWindowDimensions,
} from "react-native";
import { mentionedMembers } from "./services/mentions";
import { routePairingScan } from "./services/pairingScan";
import { useProviderChats } from "./useProviderChats";
import { ConversationList, type Selection } from "./components/ConversationList";
import { DirectHistory } from "./components/DirectHistory";
import { QrScannerModal } from "./components/QrScannerModal";
import {
  MOBILE_PROVIDER_PRESETS,
  buildEndpointUrl,
} from "./services/providerChat";
import {
  controlRemoteRun,
  disconnectRemoteTunnel,
  fetchRemoteChatState,
  fetchRemoteConversations,
  pairWithDesktop,
  pairWithTunnelUri,
  sendRemoteGroupMessage,
  remoteReviewScope,
  UnauthorizedError,
} from "./services/relayBridge";
import {
  clearPairedHost,
  deleteProvider,
  loadPairedHost,
  loadProviders,
  savePairedHost,
  saveProvider,
} from "./storage";
import type {
  MobileProviderConfig,
  PairedHostConfig,
  RemoteConversations,
  RemoteMessage, RemoteReviewScope,
  RemoteMode,
  RemoteRun, RemoteTaskSummary,
} from "./types";

type RemoteDraft = {
  text:string; mode:RemoteMode; scopeRevision?:number;
  pending?:{id:string;key:string};
};

const modes = {chat:"对话",review_once:"仅审查",repair_review:"修复与复审",team:"团队协作"} as const;
const states = {running:"执行中",paused:"已暂停",awaiting_accept:"待验收",accepted:"已验收",failed:"失败",stopped:"已终止"};
function runStatus(run: RemoteRun) {
  const waiting = run.state === "awaiting_accept" && !run.takeover;
  const approved = run.latestVerdict === "approved";
  if (waiting && run.mode === "repair_review" && run.reportOutcome) {
    const outcome = run.reportOutcome;
    const canAccept = approved && !!run.version && (outcome === "investigation" || outcome === "no_change_needed");
    const label = outcome === "repair_incomplete" ? "修复未完成" :
      outcome === "needs_info" ? "证据不足" :
      !canAccept ? "报告待核对" :
      outcome === "investigation" ? "调查完成" : "无需修改";
    return {report:true, canAccept, label, detail:label + " · 无代码变更" + (canAccept ? " · 待验收报告" : " · 待补充")};
  }
  const tested = run.testStatus === "passed" || run.testStatus === "waived";
  const canAccept = waiting && (run.mode === "team" || (approved && (run.mode !== "repair_review" || tested)));
  const label = run.takeover ? "人工接管" : states[run.state];
  const verdict = approved ? " · 审查通过" : run.latestVerdict === "needs_info" ? " · 待补充" :
    run.latestVerdict === "changes_required" ? " · 需返修" : "";
  const test = run.testStatus === "passed" ? " · 测试通过" : run.testStatus === "waived" ? " · 免测" :
    run.testStatus === "error" ? " · 环境故障，待处理" : run.testStatus === "not_run" ? " · 未执行，待验证" :
    run.testStatus === "failed" ? " · 测试失败" :
    run.mode === "repair_review" && approved && !run.reportOutcome ? " · 请在电脑核对测试" : "";
  return {report:false, canAccept, label, detail:label + " · " + modes[run.mode] + verdict + test};
}

type TabKey = "home" | "remote" | "chat" | "settings";

export default function App({onDisconnect}:{onDisconnect?:(reason?:string)=>void}={}) {
  const dark = useColorScheme() === "dark";
  const {height, fontScale} = useWindowDimensions();
  // On short screens keep the conversation header and composer available.
  // Run actions and modes scroll with history instead of squeezing it out.
  const [chatHeight,setChatHeight] = useState(height);
  const compactGroup = chatHeight < 420 * Math.max(1, fontScale);
  const styles = useMemo(()=>{
    const base = createStyles(dark);
    if (!onDisconnect) return base;
    return {...base,header:{...base.header,display:"none" as const},
      tabBar:{...base.tabBar,display:"none" as const}};
  },[dark,onDisconnect]);
  const accent = dark ? "#B5A8FF" : "#5943CE";
  const muted = dark ? "#ABAAB6" : "#686875";
  const [tab, setTab] = useState<TabKey>("home");
  const secure = Platform.OS !== "web" || globalThis.location?.protocol === "https:";
  const [saving,setSaving] = useState(false);
  const [removing,setRemoving] = useState("");
  const [clearing,setClearing] = useState("");
  const feed = useRef<ScrollView>(null);
  const [host, setHost] = useState<PairedHostConfig | null>(null);
  const [providers, setProviders] = useState<MobileProviderConfig[]>([]);
  const [toast, setToast] = useState("");
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [conversations, setConversations] = useState<RemoteConversations | null>(null);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [query, setQuery] = useState("");
  const [listError, setListError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [chatError, setChatError] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const activeGroup = selected?.kind === "group"
    ? conversations?.groups.find(group => group.id === selected.id) : undefined;
  const activeDirect = selected?.kind === "direct"
    ? conversations?.direct?.find(thread => thread.id === selected.id) : undefined;
  const remoteFeed = useRef<ScrollView>(null);
  const scrollToLatest = useRef(false);
  const atLatest = useRef(true);
  const fetchingList = useRef(false);
  const [remoteMessages, setRemoteMessages] = useState<RemoteMessage[]>([]);
  const [taskSummary, setTaskSummary] = useState<RemoteTaskSummary>();
  const [showTasks, setShowTasks] = useState(false);
  const [activeRun, setActiveRun] = useState<RemoteRun | null>(null);
  // Drafts and idempotency keys belong to this pairing only. A late reply
  // acknowledges its originating draft, even when another group is on screen.
  const drafts = useMemo(()=>new Map<string,RemoteDraft>(),[host]);
  const [,redrawDraft] = useState(0);
  const draft = useMemo<RemoteDraft>(()=>{
    const id = activeGroup?.id;
    if (id && drafts.has(id)) return drafts.get(id)!;
    const item:RemoteDraft = {text:"",mode:"chat"};
    if (id) drafts.set(id,item);
    return item;
  },[drafts,activeGroup?.id]);
  const remoteInput = draft.text, mode = draft.mode;
  const setRemoteInput = (text:string)=>{
    if (!draft.text.trim() || !text.trim()) draft.scopeRevision=activeGroup?.scopeRevision;
    draft.text=text;
    redrawDraft(n=>n+1);
  };
  const setMode = (next:RemoteMode)=>{draft.mode=next; redrawDraft(n=>n+1);};
  const [canWrite,setCanWrite] = useState(false);
  const modeLocked = !canWrite && (mode === "repair_review" || mode === "team");
  const [scope,setScope] = useState<RemoteReviewScope | null>(null);
  const [sections,setSections] = useState<number[]>([]);
  const cache = useRef<RemoteMessage[]>([]);
  const historyRevision = useRef(0);
  const [hasOlder,setHasOlder] = useState(false);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const pollSeqRef = useRef(0);
  const pollInFlightRef = useRef(false);

  const selection = useRef(0);
  const groupRequest = useRef(0);
  useEffect(() => {
    selection.current++;
    setScope(null);
    setSections([]);
  }, [host, activeGroup?.id]);

  // Pairing form
  const [pairMode, setPairMode] = useState<"cloud" | "lan">("cloud");
  const [pairUri, setPairUri] = useState("");
  const [pairUrl, setPairUrl] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [deviceName, setDeviceName] = useState("我的手机");
  const [pairBusy, setPairBusy] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const browserLan = Platform.OS === "android" && pairMode === "lan";

  // Direct API chat state
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const chat = useProviderChats(selectedProviderId);
  const {messages:chatMessages,draft:chatInput,busy:chatBusy,setDraft:setChatInput} = chat;
  const currentProvider = providers.find(p=>p.id===selectedProviderId);

  // Add provider form
  const [newPresetId, setNewPresetId] = useState("deepseek");
  const [newApiKey, setNewApiKey] = useState("");
  const [newModel, setNewModel] = useState(MOBILE_PROVIDER_PRESETS[0]!.defaultModel);
  const [newBaseUrl, setNewBaseUrl] = useState("https://api.deepseek.com/v1");

  const notify = useCallback((msg: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = setTimeout(() => {
      setToast((prev) => (prev === msg ? "" : prev));
    }, 3500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    void (async () => {
      const [paired, saved] = await Promise.allSettled([loadPairedHost(),loadProviders()]);
      const h = paired.status === "fulfilled" ? paired.value : null;
      const p = saved.status === "fulfilled" ? saved.value : [];
      if (h) setHost(h);
      if (p.length > 0) {
        setProviders(p);
        setSelectedProviderId(p[0]!.id);
      }
      if (paired.status==="rejected" || saved.status==="rejected") notify("部分连接暂时无法读取，请解锁设备后重试");
      setTab(previous => previous !== "home" ? previous : h && !p.length ? "remote" :
        !h && p.length ? "chat" : "home");
    })();
  }, [notify]);

  useEffect(()=>{
    setClearing("");
    setRemoving("");
    if (tab!=="settings") setNewApiKey("");
  },[tab,selectedProviderId]);

  useEffect(()=>{ if (onDisconnect) setTab("remote"); },[onDisconnect]);

  const handleUnpair = useCallback(
    async (reason?: string) => {
      groupRequest.current++;
      drafts.clear();
      disconnectRemoteTunnel();
      await clearPairedHost();
      setHost(null);
      setConversations(null);
      setSelected(null);
      setQuery("");
      setListError("");
      fetchingList.current = false;
      setRefreshing(false);
      setRemoteMessages([]);
      setActiveRun(null);
      setTaskSummary(undefined);
      if (onDisconnect) onDisconnect(reason);
      else notify(reason || "已断开桌面端连接");
    },
    [notify,onDisconnect,drafts],
  );

  const refreshGroups = useCallback(async (manual = false) => {
    if (!host || fetchingList.current) return;
    fetchingList.current = true;
    if (manual) setRefreshing(true);
    const request = ++groupRequest.current;
    try {
      const list = await fetchRemoteConversations(host);
      if (request !== groupRequest.current) return;
      setListError("");
      setConversations(list);
      setSelected(previous => {
        if (!previous) return null;
        const rows = previous.kind === "group" ? list.groups : list.direct;
        return rows?.some(row => row.id === previous.id) ? previous : null;
      });
    } catch (err) {
      if (request !== groupRequest.current) return;
      if (err instanceof UnauthorizedError) {
        await handleUnpair("授权已失效，请重新配对");
        return;
      }
      setListError("暂时无法刷新会话，请检查电脑连接。");
      // Do not retain private data after losing contact with the desktop.
      setConversations(null);
      setSelected(null);
    } finally {
      if (request === groupRequest.current) {
        fetchingList.current = false;
        setRefreshing(false);
      }
    }
  }, [host, handleUnpair]);

  const refreshActiveChat = useCallback(
    async (groupId: string, force = false, older = false) => {
      if (!host) return;
      if (!force && pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      const seq = ++pollSeqRef.current;
      try {
        const current = cache.current;
        const after = older ? undefined : current[current.length-1]?.cursor;
        const st = await fetchRemoteChatState(host, groupId,{
          after,before:older ? current[0]?.cursor : undefined,historyRevision:historyRevision.current,
          refresh:current.filter(m=>m.status === "running").map(m=>m.id),
        });
        if (seq !== pollSeqRef.current) return;
        setChatError(false);
        const reset = st.historyRevision !== undefined && st.historyRevision !== historyRevision.current;
        historyRevision.current = st.historyRevision ?? 0;
        if ((reset || !current.length) && st.messages.length) scrollToLatest.current = true;
        const entries = new Map((reset ? [] : current).map(m=>[m.id,m]));
        for (const m of st.messages) entries.set(m.id,m);
        cache.current = [...entries.values()].sort((a,b)=>(a.cursor ?? 0)-(b.cursor ?? 0));
        if (!after || reset) setHasOlder(st.hasOlder);
        setRemoteMessages(cache.current);
        setCanWrite(Boolean(st.allowRemoteWrite));
        if (st.members) setConversations(prev=>prev && ({...prev,
          groups:prev.groups.map(g=>g.id===groupId ? {...g,members:st.members!,scopeRevision:st.scopeRevision ?? g.scopeRevision} : g)}));
        setActiveRun(st.activeRun);
        setTaskSummary(st.taskSummary?.version === 1 ? st.taskSummary : undefined);
      } catch (err) {
        if (seq !== pollSeqRef.current) return;
        if (err instanceof UnauthorizedError) {
          await handleUnpair("设备授权已撤销，请重新配对");
        } else {
          setChatError(true);
          void refreshGroups();
        }
      } finally {
        if (seq === pollSeqRef.current) {
          setChatLoading(false);
          pollInFlightRef.current = false;
        }
      }
    },
    [host, handleUnpair, refreshGroups],
  );

  useEffect(() => {
    if (!host || tab !== "remote" || activeGroup) return;
    void refreshGroups();
    const id = setInterval(() => void refreshGroups(), 5000);
    return () => clearInterval(id);
  }, [host, tab, activeGroup?.id, refreshGroups]);

  // Keep IDs, invitation fragments and conversation titles out of browser history.
  const openConversation = (next: Selection) => {
    if (onDisconnect && Platform.OS === "web") window.history.pushState({detail: true}, "");
    setSelected(next);
  };
  const backToList = () => {
    if (onDisconnect && Platform.OS === "web" && window.history.state?.detail) window.history.back();
    else setSelected(null);
  };
  useEffect(() => {
    if (tab !== "remote" || !selected) return;
    if (onDisconnect && Platform.OS === "web") {
      const back = () => setSelected(null);
      window.addEventListener("popstate", back);
      return () => window.removeEventListener("popstate", back);
    }
    if (Platform.OS === "android") {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        setSelected(null);
        return true;
      });
      return () => sub.remove();
    }
  }, [tab, selected, onDisconnect]);

  useEffect(() => {
    cache.current=[];
    historyRevision.current=0;
    scrollToLatest.current = false;
    atLatest.current = true;
    setChatError(false);
    setChatLoading(Boolean(activeGroup));
    setCanWrite(false);
    setScope(null);
    setHasOlder(false);
    pollSeqRef.current += 1;
    pollInFlightRef.current = false;
    setRemoteMessages([]);
    setActiveRun(null);
    setShowTasks(false);
    setTaskSummary(undefined);
    if (!host || !activeGroup || tab !== "remote") return;
    const gid = activeGroup.id;
    void refreshActiveChat(gid, true);
    const id = setInterval(() => void refreshActiveChat(gid), 1500);
    return () => {
      clearInterval(id);
      pollSeqRef.current += 1;
      pollInFlightRef.current = false;
    };
  }, [host, activeGroup?.id, tab, refreshActiveChat]);

  const connectTunnel = async (uri: string) => {
    const paired = pairWithTunnelUri({ uri, deviceName });
    try {
      const list = await fetchRemoteConversations(paired);
      await savePairedHost(paired);
      setConversations(list);
      setSelected(null);
      setHost(paired);
      setPairUri("");
      setTab("remote");
    } catch (error) {
      disconnectRemoteTunnel();
      throw error;
    }
  };

  const handleScannedQr = async (raw: string) => {
    if (pairBusy) return;
    setScannerOpen(false);
    await routePairingScan(raw, Platform.OS, {
      busy: setPairBusy,
      tunnel: connectTunnel,
      native: async (url, code) => {
        setPairMode("lan");
        setPairUrl(url);
        setPairCode("");
        const paired = await pairWithDesktop({url, code, deviceName});
        await savePairedHost(paired);
        setHost(paired);
        notify("扫码成功，已连接局域网桌面端");
        setTab("remote");
      },
      confirmBrowser: (address, link) => {
        Alert.alert("在浏览器中连接？", "电脑地址为 "+address+"。仅在可信 Wi-Fi 下继续，局域网连接未加密。", [
          {text:"取消",style:"cancel"},
          {text:"打开浏览器",onPress:()=>{
            void Linking.openURL(link).catch(()=>notify("请使用系统相机重新扫码"));
          }},
        ]);
      },
      explain: notify,
    });
  };

  const handlePair = async () => {
    if (pairBusy) return;
    if (pairMode === "cloud") {
      if (!pairUri.trim()) {
        notify("请粘贴桌面端生成的配对链接");
        return;
      }
      setPairBusy(true);
      try {
        await connectTunnel(pairUri);
      } catch (err) {
        notify(err instanceof Error ? err.message : "配对链接无效");
      } finally {
        setPairBusy(false);
      }
      return;
    }
    if (!pairUrl.trim() || !pairCode.trim()) {
      notify("请填写桌面端地址与 6 位配对码");
      return;
    }
    setPairBusy(true);
    try {
      const paired = await pairWithDesktop({
        url: pairUrl,
        code: pairCode,
        deviceName,
      });
      await savePairedHost(paired);
      setHost(paired);
      setPairCode("");
      notify("已配对桌面端 Relay");
      setTab("remote");
    } catch (err) {
      notify(err instanceof Error ? err.message : "配对失败");
    } finally {
      setPairBusy(false);
    }
  };

  const handleSendRemote = async () => {
    if (!host || !activeGroup || !remoteInput.trim() || remoteBusy) return;
    const target = selection.current;
    setRemoteBusy(true);
    try {
      if (draft.pending) {
        const previous = draft.pending;
        const state = await fetchRemoteChatState(host,activeGroup.id,{receiptId:previous.id});
        if (target !== selection.current || previous !== draft.pending) return;
        if (state.receipt === undefined) throw Error("请先在电脑核对上次发送结果");
        if (state.receipt) {
          if (previous.key === JSON.stringify([activeGroup.id,mode,remoteInput.trim()])) setRemoteInput("");
          draft.pending=undefined;
          setScope(null);
          notify("上次消息已送达");
          await refreshActiveChat(activeGroup.id,true);
          return;
        }
      }
      if (draft.scopeRevision !== undefined && activeGroup.scopeRevision !== draft.scopeRevision) {
        draft.scopeRevision=activeGroup.scopeRevision;
        throw Error("群成员或权限已更新，请核对后再发");
      }
      if (modeLocked) throw Error("请在桌面授权，或切换模式");
      const key = JSON.stringify([activeGroup.id,mode,remoteInput.trim()]);
      if (mode === "review_once" && !scope) {
        const preview = await remoteReviewScope(host,activeGroup.id);
        if (!preview.choices?.length) throw Error("请在电脑选择并确认审查范围");
        if (target === selection.current) { setScope(preview); setSections([]); }
        return;
      }
      if (mode === "review_once" && !sections.length) throw Error("请先选择审查片段");
      if (draft.pending?.key !== key)
        draft.pending = {key,id:Date.now().toString(36)+"-"+Math.random().toString(36).slice(2)};
      const response = await sendRemoteGroupMessage(host,activeGroup.id,remoteInput.trim(),mode,
        draft.pending.id,invitees.map(m=>m.id),activeGroup.scopeRevision,scope?.digest,scope ? sections : undefined);
      draft.pending=undefined;
      setRemoteInput("");
      if (target !== selection.current) return;
      if (!response.run) notify("已留言，未调用成员");
      setScope(null);
      scrollToLatest.current = true;
      await refreshActiveChat(activeGroup.id);
    } catch (err) {
      if (target !== selection.current) return;
      if (err instanceof UnauthorizedError) {
        await handleUnpair("授权已失效，请重新配对");
      } else {
        setScope(null);
        notify(err instanceof Error ? err.message : "发送失败");
      }
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleControl = async (action: "stop" | "pause" | "resume" | "accept" | "return" | "takeover" | "handback") => {
    if (!host || !activeRun || !activeGroup || controlBusy) return;
    const target = selection.current;
    setControlBusy(true);
    try {
      await controlRemoteRun(host, action, activeRun, action === "return" ? remoteInput.trim() : undefined);
      if (target !== selection.current) return;
      if (action === "return") setRemoteInput("");
      await refreshActiveChat(activeGroup.id);
    } catch (err) {
      if (target !== selection.current) return;
      if (err instanceof UnauthorizedError) {
        await handleUnpair("授权已失效，请重新配对");
      } else {
        notify(err instanceof Error ? err.message : "操作失败");
      }
    } finally {
      setControlBusy(false);
    }
  };

  const handleAddProvider = async () => {
    const preset = MOBILE_PROVIDER_PRESETS.find((p) => p.id === newPresetId);
    if (!preset || !newApiKey.trim()) {
      notify("请输入有效的 API Key");
      return;
    }
    if (!newModel.trim() && !preset.defaultModel) {
      notify("请填写模型名称");
      return;
    }
    const nextItem: MobileProviderConfig = {
      id: `${preset.id}-${Date.now()}`,
      label: preset.label,
      protocol: preset.protocol,
      baseUrl: newBaseUrl.trim() || preset.baseUrl,
      model: newModel.trim() || preset.defaultModel,
      apiKey: newApiKey.trim(),
    };
    if (saving || !secure) return;
    try {
      const url = buildEndpointUrl(nextItem.baseUrl,nextItem.protocol);
      if (nextItem.baseUrl !== preset.baseUrl) nextItem.label = new URL(url).host;
    } catch (error) {
      notify(error instanceof Error ? error.message : "请检查服务地址");
      return;
    }
    setSaving(true);
    try {
      await saveProvider(nextItem);
      setProviders(prev=>[...prev,nextItem]);
      setSelectedProviderId(nextItem.id);
      setNewApiKey("");
      setTab("chat");
      notify(`已添加 ${preset.label}`);
    } catch {
      notify("保存失败，请检查系统安全存储");
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveProvider = async (id: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await deleteProvider(id);
      chat.forget(id);
      const next = providers.filter(p=>p.id!==id);
      setProviders(next);
      if (selectedProviderId === id) setSelectedProviderId(next[0]?.id ?? "");
      setRemoving("");
      notify("已移除密钥和本次对话");
    } catch {
      notify("无法移除密钥，请检查系统安全存储");
    } finally {
      setSaving(false);
    }
  };

  if (onDisconnect && (tab!=="remote" || !host)) {
    return <SafeAreaView style={styles.container}><ActivityIndicator color={accent}/></SafeAreaView>;
  }

  const status = activeRun && runStatus(activeRun);
  const runActions = activeRun && status &&
    ["running", "paused", "awaiting_accept"].includes(activeRun.state) && (
      <View style={styles.runBar}>
        <Text style={styles.runText}>
          {status.detail} {activeRun.version?.slice(0,8)}
        </Text>
        <View style={styles.rowGap}>
          {activeRun.state === "running" && (
            <>
              <Pressable
                style={styles.smallBtn}
                disabled={controlBusy}
                onPress={() => void handleControl("pause")}
              >
                <Text style={styles.smallBtnText}>暂停</Text>
              </Pressable>
              <Pressable
                style={[styles.smallBtn, styles.dangerBtn]}
                disabled={controlBusy}
                onPress={() => void handleControl("stop")}
              >
                <Text style={styles.dangerText}>终止</Text>
              </Pressable>
            </>
          )}
          {activeRun.state === "paused" && !activeRun.takeover && activeRun.desktopResume &&
            <Text style={styles.hint}>请在电脑恢复</Text>}
          {activeRun.state === "paused" && !activeRun.takeover && !activeRun.desktopResume && (
            <Pressable
              style={styles.smallBtn}
              disabled={controlBusy}
              onPress={() => void handleControl("resume")}
            >
              <Text style={styles.smallBtnText}>恢复</Text>
            </Pressable>
          )}
          {activeRun.takeover && activeRun.mode === "review_once" &&
            <Text style={styles.hint}>请在电脑重新选片并交还</Text>}
          {canWrite && activeRun.mode !== "chat" && activeRun.mode !== "team" &&
            !(activeRun.takeover && activeRun.mode==="review_once") && activeRun.state !== "running" &&
            <Pressable style={styles.smallBtn} disabled={controlBusy} onPress={()=>void handleControl(activeRun.takeover?"handback":"takeover")}>
              <Text style={styles.smallBtnText}>{activeRun.takeover ? "交还重审":"接管"}</Text>
            </Pressable>}
          {canWrite && !activeRun.takeover && activeRun.state === "awaiting_accept" && activeRun.mode !== "team" &&
            <Pressable style={styles.smallBtn} disabled={controlBusy || !remoteInput.trim()} onPress={()=>void handleControl("return")}>
              <Text style={styles.smallBtnText}>{remoteInput.trim() ? status.report ? "退回补充" : "退回" : "填写退回意见"}</Text>
            </Pressable>}
          {canWrite && status.canAccept && (
            <Pressable
              style={styles.primarySmallBtn}
              disabled={controlBusy}
              onPress={() => void handleControl("accept")}
            >
              <Text style={styles.primaryBtnText}>{status.report ? "确认验收报告" : "验收通过"}</Text>
            </Pressable>
          )}
        </View>
      </View>
    );
  const selectionSize = Math.max(0,sections.reduce((n,i)=>n+1+(scope?.choices?.[i]?.size ?? 0),-1));
  const permission = scope ? <View style={{maxHeight:compactGroup ? 102:155}}>
    <Text style={styles.runText}>已选 {sections.length} 个片段 · {selectionSize}/64000 字符 · 正文请在电脑核对</Text>
    <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled">
      {scope.choices?.map(({index,label,size,disabled})=>
        <Pressable key={index} accessibilityRole="checkbox" disabled={disabled || remoteBusy}
          accessibilityState={{checked:sections.includes(index),disabled}}
          onPress={()=>setSections(old=>old.includes(index) ? old.filter(i=>i!==index) : [...old,index])}>
          <Text style={[styles.chipText,{paddingVertical:7}]}>{sections.includes(index) ? "☑" : "☐"} {index+1}. {label} · {disabled?"需拆分":size+" 字符"}</Text>
        </Pressable>)}
    </ScrollView>
  </View> : <Text style={styles.runText}>{canWrite ? "已允许远程写入" : "只读连接 · 写入需在桌面授权"}</Text>;
  const invitees = mentionedMembers(remoteInput,activeGroup?.members ?? []);
  const memberPicker = activeGroup && !scope && <ScrollView horizontal style={{flexGrow:0,maxHeight:44}}
      contentContainerStyle={{gap:6,paddingHorizontal:12,alignItems:"center"}} keyboardShouldPersistTaps="handled">
    {activeGroup.members.map(member=><Pressable key={member.id} style={[styles.chip,invitees.includes(member) && styles.chipActive]}
      disabled={remoteBusy} onPress={()=>setRemoteInput((remoteInput.trim() ? remoteInput.trim()+" " : "")+"@"+member.displayName+" ")}>
      <Text style={[styles.chipText,invitees.includes(member) && styles.chipTextActive]}>@{member.displayName}</Text>
    </Pressable>)}
  </ScrollView>;
  const modePicker = <View style={{paddingHorizontal:12,gap:8}}>
    {(!compactGroup || !scope) && permission}
    <View style={{flexDirection:"row",flexWrap:"wrap",gap:6}}>
      {(Object.keys(modes) as RemoteMode[]).map(key=>{
        const locked = !canWrite && ["repair_review","team"].includes(key);
        return <Pressable key={key} disabled={locked || remoteBusy} accessibilityState={{selected:key===mode,disabled:locked}}
          style={[styles.chip,key===mode && styles.chipActive,locked && {opacity:0.45}]}
          onPress={()=>{setMode(key); setScope(null);}}>
          <Text style={[styles.chipText,key===mode && styles.chipTextActive]}>{modes[key]}</Text>
        </Pressable>;
      })}
    </View>
  </View>;

  return (
    <SafeAreaView style={[styles.container, Platform.OS === "web" && {maxHeight:height}]}>
      <StatusBar style={dark ? "light":"dark"} />
      {onDisconnect && <View style={styles.webHeader}>
        <Text style={styles.brand}>Relay</Text>
        <Text style={[styles.hint,styles.flex]}>{host?.tunnel ? "加密连接" : "局域网 · 仅限本页"}</Text>
        <Pressable accessibilityRole="button" style={styles.smallBtn} onPress={()=>onDisconnect()}>
          <Text style={styles.smallBtnText}>断开</Text>
        </Pressable>
      </View>}
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="返回首页" onPress={()=>setTab("home")}
            style={{flexDirection:"row",alignItems:"center",gap:9,minHeight:42}}>
            <Image source={require("../assets/relay-icon.png")} style={styles.logo} accessible={false} />
            <Text style={styles.brand}>Relay</Text>
          </Pressable>
          <View style={styles.flex} />
          <Text style={styles.subtitle}>
            {tab === "home" ? "" : tab === "remote" ? (host ? "已配对" : "未连接") : tab === "chat" ? "独立对话" : "连接设置"}
          </Text>
        </View>

        {toast ? (
          <View style={styles.toast} pointerEvents="none">
            <Text style={styles.toastText}>{toast}</Text>
          </View>
        ) : null}

        <View style={styles.body}>
          {tab==="home" && <ScrollView contentContainerStyle={[styles.panel,styles.start]}>
            <Text style={styles.heading}>今天想做什么？</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="与模型对话" onPress={()=>setTab("chat")}
              style={({pressed})=>[styles.startAction,styles.startMain,pressed && styles.pressed]}>
              <View style={styles.startIcon}><Feather name="message-circle" color={accent} size={23}/></View>
              <View style={styles.flex}>
                <Text style={styles.cardTitle}>与模型对话</Text>
                <Text style={styles.hint}>{providers.length ? "继续本机对话，无需电脑在线" : "用自己的 API 密钥直连，无需扫码"}</Text>
              </View>
              <Feather name="arrow-right" color={accent} size={18}/>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="连接电脑" onPress={()=>setTab("remote")}
              style={({pressed})=>[styles.startAction,pressed && styles.pressed]}>
              <View style={styles.startIcon}><Feather name="monitor" color={accent} size={23}/></View>
              <View style={styles.flex}>
                <Text style={styles.cardTitle}>连接电脑</Text>
                <Text style={styles.hint}>{host ? "查看群聊和任务，需电脑在线" : "配对后控制桌面 Agent，需电脑在线"}</Text>
              </View>
              <Feather name="arrow-right" color={muted} size={18}/>
            </Pressable>
          </ScrollView>}
          {tab === "remote" &&
            (!host ? (
              <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.panel}>
                <View style={styles.intro}>
                  <View style={styles.devices}>
                    <Feather name="monitor" size={34} color={accent} />
                    <Feather name="repeat" size={17} color={muted} />
                    <Feather name="smartphone" size={30} color={accent} />
                  </View>
                  <Text style={styles.heading}>连接桌面端</Text>
                  <Text style={styles.hint}>在手机上查看进度、分配任务和审查改动</Text>
                </View>
                {Platform.OS !== "web" && <View style={styles.switcher} accessibilityRole="tablist">
                  {(["cloud","lan"] as const).map(id=>(
                    <Pressable key={id} accessibilityRole="tab" accessibilityState={{selected:id===pairMode}}
                      style={[styles.segment,id===pairMode && styles.selected]} onPress={()=>setPairMode(id)}>
                      <Feather name={id==="cloud"?"shield":"wifi"} size={16} color={id===pairMode?accent:muted} />
                      <Text style={[styles.chipText,id===pairMode && styles.chipTextActive]}>{id==="cloud"?"加密连接":"局域网"}</Text>
                    </Pressable>
                  ))}
                </View>}
                <View style={styles.form}>
                {browserLan ? <>
                  <Text style={styles.hint}>在电脑上打开「手机远程控制」，选择「浏览器扫码」。请在同一可信 Wi-Fi 下使用手机相机扫码，也可以在这里扫码后确认打开浏览器。</Text>
                  <Pressable accessibilityRole="button" style={styles.primaryBtn} disabled={pairBusy}
                    onPress={()=>setScannerOpen(true)}>
                    <Text style={styles.primaryBtnText}>扫描网页二维码</Text>
                  </Pressable>
                </> : pairMode === "cloud" ? (
                  <>
                    <Text style={styles.hint}>
                      在电脑上打开「设置 → 手机远程控制」，添加设备并复制配对链接。
                    </Text>
                    {Platform.OS !== "web" && (
                      <Pressable
                        style={styles.smallBtn}
                        disabled={pairBusy}
                        onPress={() => setScannerOpen(true)}
                      >
                        <Text style={styles.smallBtnText}>扫码连接</Text>
                      </Pressable>
                    )}
                    <Text style={styles.label}>配对链接</Text>
                    <TextInput placeholderTextColor={muted}
                      style={[styles.input,{minHeight:76,textAlignVertical:"top"}]}
                      accessibilityLabel="配对链接"
                      editable={!pairBusy}
                      value={pairUri}
                      onChangeText={setPairUri}
                      placeholder="粘贴 relay:// 开头的链接"
                      autoCapitalize="none"
                      autoCorrect={false}
                      multiline
                    />
                  </>
                ) : (
                  <>
                    <Text style={styles.hint}>
                      同一 Wi-Fi 下填写桌面端局域网地址与 6 位配对码。
                    </Text>
                    <Text style={styles.label}>桌面地址</Text>
                    <TextInput placeholderTextColor={muted}
                      style={styles.input}
                      accessibilityLabel="桌面地址"
                      value={pairUrl}
                      onChangeText={setPairUrl}
                      placeholder="例如 http://192.168.1.10:43817"
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    <Text style={styles.label}>配对码</Text>
                    <TextInput placeholderTextColor={muted}
                      style={styles.input}
                      accessibilityLabel="配对码"
                      maxLength={6}
                      value={pairCode}
                      onChangeText={setPairCode}
                      placeholder="6 位配对码"
                      keyboardType="number-pad"
                    />
                  </>
                )}
                {!browserLan && <>
                <Text style={styles.label}>设备名称</Text>
                <TextInput placeholderTextColor={muted}
                  style={styles.input}
                  accessibilityLabel="设备名称"
                  value={deviceName}
                  onChangeText={setDeviceName}
                  placeholder="设备名称"
                />
                <Pressable
                  accessibilityRole="button"
                  style={[styles.primaryBtn,{marginTop:12}]}
                  disabled={pairBusy}
                  onPress={() => void handlePair()}
                >
                  {pairBusy ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text style={styles.primaryBtnText}>
                      {pairMode === "cloud" ? "连接设备" : "配对并连接"}
                    </Text>
                  )}
                </Pressable>
                </>}
                </View>
                <View style={styles.note}>
                  <Feather name={pairMode==="cloud"?"lock":"info"} size={14} color={muted}/>
                  <Text style={styles.hint}>{pairMode==="cloud"?"端到端加密，请勿分享配对链接":"仅在可信网络内使用局域网配对"}</Text>
                </View>
              </ScrollView>
            ) : !activeGroup && !activeDirect ? (
              <ConversationList data={conversations} query={query} setQuery={setQuery}
                error={listError} refreshing={refreshing} refresh={() => void refreshGroups(true)} open={openConversation}/>
            ) : (
              <View style={styles.flex} onLayout={e=>setChatHeight(e.nativeEvent.layout.height)}>
                <View style={[styles.chatTopBar, compactGroup && {paddingVertical:0}]}>
                  <Pressable accessibilityRole="button" accessibilityLabel="返回会话列表" onPress={backToList}
                    style={{flexDirection: "row", alignItems: "center", minHeight: 44, paddingHorizontal: 8}}>
                    <Feather name="chevron-left" color={accent} size={22}/>
                    <Text style={styles.chipTextActive}>会话</Text>
                  </Pressable>
                  <Text accessibilityRole="header" numberOfLines={1} style={[styles.cardTitle, styles.flex]}>
                    {activeGroup?.name || activeDirect?.title || "未命名私聊"}
                  </Text>
                  {activeGroup && compactGroup ?
                    <Pressable accessibilityRole="button" accessibilityLabel="查看任务与切换模式"
                      style={{minHeight:44,flexDirection:"row",alignItems:"center",gap:4}}
                      onPress={()=>remoteFeed.current?.scrollTo({y:0,animated:false})}>
                      <Feather name="sliders" color={accent} size={16}/>
                      <Text style={styles.chipTextActive}>{runActions && status ? status.label : modes[mode]}</Text>
                    </Pressable> :
                    <Text style={styles.hint}>{activeGroup ? `${activeGroup.members.length} 位成员` : "私聊"}</Text>}
                </View>
                {activeDirect ? <DirectHistory key={activeDirect.id+":"+(activeDirect.historyRevision ?? 0)} host={host} thread={activeDirect} unpair={handleUnpair}/> : <>
                {!compactGroup && runActions}
                <ScrollView
                  style={styles.feed}
                  ref={remoteFeed}
                  onScroll={({nativeEvent:e})=>{
                    atLatest.current = e.contentSize.height - e.layoutMeasurement.height - e.contentOffset.y < 16;
                  }}
                  onLayout={()=>{
                    if (atLatest.current && remoteMessages.length) remoteFeed.current?.scrollToEnd({animated:false});
                  }}
                  keyboardShouldPersistTaps="handled"
                  onContentSizeChange={() => {
                    if (!scrollToLatest.current) return;
                    remoteFeed.current?.scrollToEnd({animated: false});
                    scrollToLatest.current = false;
                  }}
                  contentContainerStyle={{ padding: 14, gap: 10 }}
                >
                  {compactGroup && <>{runActions}{modePicker}{memberPicker}</>}
                  {!chatLoading && !chatError && taskSummary?.rows.length ? (
                    <View style={{gap:8}}>
                      <Pressable accessibilityRole="button" accessibilityLabel="本群任务摘要"
                        accessibilityState={{expanded:showTasks}} onPress={()=>setShowTasks(prev=>!prev)}
                        style={[styles.rowGap,{minHeight:44}]}>
                        <Feather name="layers" color={accent} size={17}/>
                        <Text style={[styles.chipTextActive,styles.flex]}>
                          本群任务 · 待处理 {taskSummary.counts.pending+taskSummary.counts.check} · 执行中 {taskSummary.counts.active}
                        </Text>
                        <Feather name={showTasks?"chevron-up":"chevron-down"} color={muted} size={17}/>
                      </Pressable>
                      {showTasks && <>
                        {taskSummary.rows.map(task=><View key={task.number} style={styles.rowGap}>
                          <Text style={[styles.hint,styles.flex]}>T-{task.number} · {modes[task.mode]}
                            {task.round ? " · 第 "+task.round+" 轮" : ""}</Text>
                          <Text style={styles.cardTitle}>{task.lane==="check" ? "回电脑核对" : task.state==="awaiting_accept" ? "待处理" :
                            task.mode==="team" && task.state==="accepted" ? "已完成" : states[task.state]}</Text>
                        </View>)}
                        <Text style={styles.hint}>每类最多展示最近 5 项。摘要只读，详细依据请在电脑查看。</Text>
                      </>}
                    </View>
                  ) : null}
                  {chatLoading && <ActivityIndicator color={accent}/>}
                  {chatError && <Text accessibilityRole="alert" style={styles.errText}>无法读取群聊，正在重试…</Text>}
                  {hasOlder && activeGroup && <Pressable style={styles.smallBtn} onPress={()=>void refreshActiveChat(activeGroup.id,true,true)}>
                    <Text style={styles.smallBtnText}>加载更早消息</Text>
                  </Pressable>}
                  {!chatLoading && !chatError && remoteMessages.length === 0 && <View style={styles.intro}>
                    <Feather name="users" color={accent} size={28} />
                    <Text style={styles.cardTitle}>{activeGroup ? "发起对话" : "暂无群聊"}</Text>
                    <Text style={styles.hint}>{activeGroup ? "点选成员，输入你想讨论的问题" : "请先在桌面端创建群聊"}</Text>
                  </View>}
                  {remoteMessages.map((m) => (
                    <View
                      key={m.id}
                      style={[
                        styles.msgBox,
                        m.senderKind === "user" ? styles.userBubble : styles.agentBlock,
                      ]}
                    >
                      <Text style={styles.msgSender}>
                        {m.senderKind === "user" ? "我" : m.memberName || "系统"}
                      </Text>
                      <Text style={styles.msgContent}>{m.content}</Text>
                      {m.error ? <Text style={styles.errText}>错误：{m.error}</Text> : null}
                    </View>
                  ))}
                </ScrollView>

                {!compactGroup && memberPicker}
                {compactGroup ? scope && <View style={{paddingHorizontal:12}}>{permission}</View> : modePicker}
                <View style={styles.composer}>
                  <TextInput placeholderTextColor={muted}
                    style={[styles.input, styles.composerInput]}
                    editable={!remoteBusy && !controlBusy}
                    value={remoteInput}
                    onChangeText={setRemoteInput}
                    placeholder={mode==="chat" ? "@ 成员，输入消息…" : "输入任务要求…"}
                    multiline
                  />
                  <Pressable
                    style={[styles.primaryBtn, (!activeGroup || !remoteInput.trim()) && {opacity:0.5}]}
                    disabled={remoteBusy || controlBusy || !activeGroup || !remoteInput.trim() || (modeLocked && !draft.pending) || Boolean(scope && (!sections.length || selectionSize>64000))}
                    onPress={() => void handleSendRemote()}
                  >
                    {remoteBusy ? (
                      <ActivityIndicator color="#fff" />
                    ) : (
                      <Text style={styles.primaryBtnText}>{draft.pending?"核对送达":modeLocked?"需授权":scope?"确认":mode==="review_once"?"核对":mode==="chat" && remoteInput.trim() && !invitees.length?"留言":"发送"}</Text>
                    )}
                  </Pressable>
                </View>
                </>}
              </View>
            ))}

          {tab === "chat" &&
            (providers.length === 0 || !secure ? (
              <View style={[styles.panel,styles.intro]}>
                <View style={styles.devices}><Feather name="message-circle" color={accent} size={32}/></View>
                <Text style={styles.heading}>与模型直接对话</Text>
                <Text style={styles.hint}>
                  {!secure ? "请通过 HTTPS 打开网页后再添加密钥。" : Platform.OS === "web"
                    ? "无需连接电脑。密钥仅留在此页面，刷新后清除。服务商须允许浏览器访问。"
                    : "无需连接电脑。密钥加密保存在本机，仅用于请求你选择的服务商。"}
                </Text>
                {secure && <Pressable accessibilityRole="button" style={styles.primaryBtn} onPress={() => setTab("settings")}>
                  <Text style={styles.primaryBtnText}>添加模型连接</Text>
                </Pressable>}
              </View>
            ) : (
              <View style={styles.flex}>
                <View style={styles.chatTopBar}>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{ paddingHorizontal: 12, gap: 8, alignItems: "center" }}
                  >
                    {providers.map((p) => (
                      <Pressable
                        key={p.id}
                        style={[
                          styles.chip,
                          selectedProviderId === p.id && styles.chipActive,
                        ]}
                        accessibilityRole="button"
                        accessibilityState={{selected:selectedProviderId===p.id}}
                        onPress={() => setSelectedProviderId(p.id)}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            selectedProviderId === p.id && styles.chipTextActive,
                          ]}
                        >
                          {p.label} · {p.model}
                        </Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                  {chatMessages.length > 0 && <Pressable accessibilityRole="button"
                    style={styles.smallBtn} onPress={()=>setClearing(selectedProviderId)}>
                    <Text style={styles.smallBtnText}>清空</Text>
                  </Pressable>}
                </View>
                {clearing===selectedProviderId && <View style={[styles.card,{margin:10}]}>
                  <Text style={styles.hint}>清空本连接的消息和草稿，并停止当前请求？</Text>
                  <View style={styles.confirmRow}>
                    <Pressable style={styles.smallBtn} onPress={()=>setClearing("")}><Text style={styles.smallBtnText}>取消</Text></Pressable>
                    <Pressable style={[styles.smallBtn,styles.dangerBtn]} onPress={()=>{
                      chat.forget(selectedProviderId);setClearing("");
                    }}><Text style={styles.dangerText}>确认清空</Text></Pressable>
                  </View>
                </View>}

                <ScrollView key={selectedProviderId} ref={feed}
                  style={styles.feed} onContentSizeChange={()=>feed.current?.scrollToEnd({animated:false})}
                  contentContainerStyle={{ padding: 14, gap: 10 }}>
                  {!chatMessages.length && <View style={styles.intro}>
                    <Feather name="message-circle" size={25} color={accent}/>
                    <Text style={styles.cardTitle}>{currentProvider?.model}</Text>
                    <Text style={styles.hint}>本机直连 · 无需电脑在线</Text>
                    <Text style={styles.hint}>本次对话只保留到应用关闭或页面刷新</Text>
                  </View>}
                  {chatMessages.map((m) => (
                    <View
                      key={m.id}
                      style={[
                        styles.msgBox,
                        m.role === "user" ? styles.userBubble : styles.agentBlock,
                      ]}
                    >
                      <Text style={styles.msgSender}>{m.role === "user" ? "我" : "AI"}</Text>
                      {m.reasoning ? (
                        <Text style={styles.reasoning}>思考过程：{m.reasoning}</Text>
                      ) : null}
                      {m.content ? <Text style={styles.msgContent}>{m.content}</Text> : null}
                      {m.error ? <Text style={styles.errText}>错误：{m.error}</Text> : null}
                    </View>
                  ))}
                </ScrollView>

                <View style={styles.composer}>
                  <TextInput accessibilityLabel="模型消息" placeholderTextColor={muted}
                    style={[styles.input, styles.composerInput]}
                    value={chatInput}
                    onChangeText={setChatInput}
                    placeholder="直接向大模型提问…"
                    multiline
                  />
                  <Pressable
                    accessibilityRole="button" accessibilityLabel="发送给模型"
                    style={[styles.primaryBtn,(!chatInput.trim()||chatBusy) && styles.disabled]}
                    disabled={chatBusy || !chatInput.trim() || !currentProvider}
                    onPress={() => {if (currentProvider) void chat.send(currentProvider);}}
                  >
                    {chatBusy ? (
                      <ActivityIndicator color="#fff" />
                    ) : (
                      <Text style={styles.primaryBtnText}>发送</Text>
                    )}
                  </Pressable>
                </View>
              </View>
            ))}

          {tab === "settings" && (
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.panel}>
              <Text style={styles.heading}>连接与密钥</Text>
              <Text style={styles.cardTitle}>桌面端</Text>
              {host ? (
                <View style={styles.card}>
                  <Text style={styles.hint}>已连接：{host.url}</Text>
                  <Pressable style={styles.dangerBtnFull} onPress={() => void handleUnpair()}>
                    <Text style={styles.dangerText}>断开配对</Text>
                  </Pressable>
                </View>
              ) : (
                <Pressable style={[styles.providerRow,{justifyContent:"space-between"}]} onPress={()=>setTab("remote")}>
                  <Feather name="monitor" color={muted} size={20} />
                  <Text style={[styles.hint,styles.flex]}>配对电脑</Text>
                  <Feather name="chevron-right" color={muted} size={18} />
                </Pressable>
              )}

              {providers.length > 0 && (
                <>
                  <Text style={[styles.cardTitle, { marginTop: 14 }]}>已保存的 API</Text>
                  {providers.map((p) => (
                    <View key={p.id} style={styles.card}>
                      <View style={styles.confirmRow}>
                        <Pressable style={styles.flex} onPress={()=>{setSelectedProviderId(p.id);setTab("chat");}}>
                          <Text style={styles.providerName}>{p.label} · {p.model}</Text>
                          <Text style={styles.hint}>{p.baseUrl}</Text>
                        </Pressable>
                        <Pressable accessibilityRole="button" accessibilityLabel={"移除 "+p.model}
                          style={[styles.smallBtn,styles.dangerBtn]} onPress={()=>setRemoving(p.id)}>
                          <Text style={styles.dangerText}>移除</Text>
                        </Pressable>
                      </View>
                      {removing===p.id && <>
                        <Text style={styles.hint}>移除密钥并清空本连接的消息与草稿？</Text>
                        <View style={styles.confirmRow}>
                          <Pressable style={styles.smallBtn} disabled={saving} onPress={()=>setRemoving("")}>
                            <Text style={styles.smallBtnText}>取消</Text></Pressable>
                          <Pressable style={[styles.smallBtn,styles.dangerBtn]} disabled={saving}
                            onPress={()=>void handleRemoveProvider(p.id)}><Text style={styles.dangerText}>确认移除</Text></Pressable>
                        </View>
                      </>}
                    </View>
                  ))}
                </>
              )}

              {!secure ? <Text style={styles.hint}>仅 HTTPS 网页可以添加密钥</Text> : <>
              <Text style={[styles.cardTitle, { marginTop: 14 }]}>添加模型连接</Text>
              {Platform.OS === "web" && (
                <Text style={styles.hint}>
                  密钥仅在本次网页会话中可用，刷新后清除。
                </Text>
              )}
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View style={{ flexDirection: "row", gap: 6, marginBottom: 8 }}>
                  {MOBILE_PROVIDER_PRESETS.map((p) => (
                    <Pressable
                      key={p.id}
                      style={[styles.chip, newPresetId === p.id && styles.chipActive]}
                      onPress={() => {
                        setNewApiKey("");
                        setNewPresetId(p.id);
                        setNewBaseUrl(p.baseUrl);
                        setNewModel(p.defaultModel);
                      }}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          newPresetId === p.id && styles.chipTextActive,
                        ]}
                      >
                        {p.label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </ScrollView>
              {newPresetId==="custom" && <Text style={styles.hint}>支持 OpenAI Chat Completions 兼容接口</Text>}
              <Text style={styles.label}>服务地址</Text>
              <TextInput accessibilityLabel="服务地址" placeholderTextColor={muted}
                style={styles.input}
                value={newBaseUrl}
                onChangeText={v=>{setNewBaseUrl(v);setNewApiKey("");}}
                placeholder="Base URL"
                autoCapitalize="none"
              />
              <Text style={styles.label}>模型名称</Text>
              <TextInput accessibilityLabel="模型名称" placeholderTextColor={muted}
                style={styles.input}
                value={newModel}
                onChangeText={setNewModel}
                placeholder="模型名称"
                autoCapitalize="none"
              />
              <Text style={styles.label}>API 密钥</Text>
              <TextInput accessibilityLabel="API 密钥" placeholderTextColor={muted}
                style={styles.input}
                value={newApiKey}
                onChangeText={setNewApiKey}
                autoComplete="off"
                autoCorrect={false}
                placeholder="输入个人 API Key"
                secureTextEntry
                autoCapitalize="none"
              />
              <Text style={styles.hint}>请核实服务地址。发送消息时，密钥和本连接的对话将直接发给该服务商。</Text>
              <Pressable accessibilityRole="button" disabled={saving}
                style={styles.primaryBtn} onPress={() => void handleAddProvider()}>
                <Text style={styles.primaryBtnText}>
                  {Platform.OS === "web" ? "保存至当前会话" : "加密保存"}
                </Text>
              </Pressable>
              </>}
            </ScrollView>
          )}
        </View>

        {tab!=="home" && <View style={styles.tabBar}>
          {(
            [
              { key: "remote", label: "远程控制" },
              { key: "chat", label: "模型对话" },
              { key: "settings", label: "设置" },
            ] as Array<{ key: TabKey; label: string }>
          ).map((item) => (
            <Pressable
              key={item.key}
              accessibilityRole="tab" accessibilityLabel={item.label}
              accessibilityState={{selected:tab===item.key}}
              style={styles.tabItem}
              onPress={() => setTab(item.key)}
            >
              <Feather name={item.key==="remote"?"users":item.key==="chat"?"message-circle":"settings"} size={20}
                color={tab===item.key?accent:muted} />
              <Text style={[styles.tabText, tab === item.key && styles.tabTextActive]}>
                {item.label}
              </Text>
            </Pressable>
          ))}
        </View>}
      </KeyboardAvoidingView>
      <QrScannerModal
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScanned={(data) => void handleScannedQr(data)}
      />
    </SafeAreaView>
  );
}

const createStyles = (dark:boolean) => StyleSheet.create({
  start:{flexGrow:1,justifyContent:"center",paddingBottom:90,gap:16},
  startAction:{padding:18,borderRadius:20,alignItems:"center",gap:14,flexDirection:"row",minHeight:112,
    backgroundColor:dark?"#25252F":"#F7F8FA",borderWidth:1,borderColor:dark?"#393944":"#EAEAEF"},
  startMain:{backgroundColor:dark?"#30294A":"#F2EFFF",borderColor:dark?"#564391":"#E3DCFF"},
  startIcon:{width:42,height:42,alignItems:"center",justifyContent:"center",borderRadius:14,backgroundColor:dark?"#1C1B25":"white"},
  pressed:{opacity:0.78},
  disabled:{opacity:0.55},
  confirmRow:{flexDirection:"row",alignItems:"center",justifyContent:"flex-end",gap:8},
  logo:{width:32,height:32,borderRadius:9},
  intro:{alignItems:"center",gap:9,paddingVertical:14},
  heading:{fontSize:24,fontWeight:"700",letterSpacing:-0.6,color:dark ? "#FAFAFC" : "#18181B"},
  devices:{flexDirection:"row",gap:12,alignItems:"center",justifyContent:"center",padding:20,
    backgroundColor:dark ? "#30294A" : "#F0EDFF",borderRadius:22,marginBottom:8},
  switcher:{flexDirection:"row",gap:4,borderRadius:14,backgroundColor:dark ? "#25252F" : "#F4F4F8",padding:4},
  segment:{flex:1,minHeight:44,alignItems:"center",justifyContent:"center",flexDirection:"row",gap:7,borderRadius:11},
  selected:{backgroundColor:dark ? "#17171D" : "#FFFFFF",borderWidth:1,borderColor:dark ? "#303039" : "#EAEAEF"},
  form:{gap:8,paddingVertical:6},
  label:{fontSize:13,fontWeight:"600",color:dark ? "#DBDAE4" : "#52525B",marginTop:7},
  note:{flexDirection:"row",alignItems:"center",justifyContent:"center",gap:6},

  container: {
    flex: 1,
    backgroundColor: dark ? "#17171D" : "#FFFFFF",
    paddingTop: Platform.OS === "android" ? (RNStatusBar.currentHeight ?? 24) : 0,
  },
  flex: { flex: 1 },
  webHeader:{flexDirection:"row",gap:10,paddingHorizontal:14,paddingVertical:8,alignItems:"center",
    borderBottomWidth:1,borderBottomColor:dark?"#303039":"#EAEAEF"},
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: dark ? "#303039" : "#EAEAEF",
  },
  brand: { fontSize: 20, fontWeight: "700", color: dark ? "#FAFAFC" : "#18181B" },
  subtitle: { fontSize: 13, color: dark ? "#AFADBD" : "#71717A" },
  body: { flex: 1 },
  panel: { width:"100%",maxWidth:560,alignSelf:"center",padding: 20, gap: 14 },
  card: {
    padding: 12,
    borderRadius: 12,
    backgroundColor: dark ? "#22222B" : "#F7F8FA",
    borderWidth: 1,
    borderColor: dark ? "#303039" : "#EAEAEF",
    gap: 8,
  },
  providerRow: {
    flexDirection: "row",
    alignItems: "center",
    padding: 10,
    borderRadius: 10,
    backgroundColor: dark ? "#22222B" : "#F7F8FA",
    borderWidth: 1,
    borderColor: dark ? "#303039" : "#EAEAEF",
    gap: 8,
  },
  providerName: { fontSize: 14, fontWeight: "600", color: dark ? "#FAFAFC" : "#18181B" },
  cardTitle: { fontSize: 16, fontWeight: "600", color: dark ? "#FAFAFC" : "#18181B" },
  hint: { fontSize: 13, color: dark ? "#AFADBD" : "#71717A", lineHeight: 19 },
  input: {
    borderWidth: 1,
    borderColor: dark ? "#444453" : "#D9D9E3",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    minHeight:46,
    color: dark ? "#FAFAFC" : "#18181B",
    backgroundColor: dark ? "#17171D" : "#FFFFFF",
  },
  primaryBtn: {
    minHeight:46,
    backgroundColor: "#7057F5",
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  primarySmallBtn: {
    minHeight:42,justifyContent:"center",
    backgroundColor: "#7057F5",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  primaryBtnText: { color: "white", fontWeight: "600", fontSize: 14 },
  chatTopBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: dark ? "#303039" : "#EAEAEF",
    gap: 8,
  },
  chip: {
    minHeight:42,justifyContent:"center",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: dark ? "#25252F" : "#F4F4F8",
  },
  chipActive: { backgroundColor: dark ? "#30294A" : "#F0EDFF" },
  chipText: { fontSize: 13, color: dark ? "#DBDAE4" : "#52525B" },
  chipTextActive: { color: dark ? "#B5A8FF":"#5943CE", fontWeight: "600" },
  runBar: {
    flexWrap:"wrap",gap:6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: dark ? "#30294A" : "#F0EDFF",
    borderBottomWidth: 1,
    borderBottomColor: dark ? "#4D3B90" : "#CFC7FB",
  },
  runText: { fontSize: 12, color: dark ? "#BCADFF" : "#5E44E8", fontWeight: "600" },
  rowGap: { flexDirection: "row", flexWrap:"wrap", gap: 6 },
  smallBtn: {
    minHeight:42,justifyContent:"center",alignItems:"center",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: dark ? "#17171D" : "#FFFFFF",
    borderWidth: 1,
    borderColor: dark ? "#444453" : "#D9D9E3",
  },
  smallBtnText: { fontSize: 12, color: dark ? "#FAFAFC" : "#18181B" },
  dangerBtn: { borderColor: "#FCA5A5", backgroundColor: dark ? "#3D2226" : "#FEF2F2" },
  dangerBtnFull: {
    paddingVertical: 10,
    borderRadius: 9,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#FCA5A5",
    backgroundColor: dark ? "#3D2226" : "#FEF2F2",
  },
  dangerText: { fontSize: 12, color: dark ? "#FF8E89" : "#DC2626", fontWeight: "600" },
  feed: { flex: 1 },
  msgBox: { padding: 11, borderRadius: 12, gap: 4 },
  userBubble: { backgroundColor: dark ? "#30294A" : "#EEE9FF", alignSelf: "flex-end", maxWidth: "86%" },
  agentBlock: { backgroundColor: dark ? "#22222B" : "#F7F8FA", alignSelf: "flex-start", maxWidth: "92%" },
  msgSender: { fontSize: 11, color: dark ? "#AFADBD" : "#71717A", fontWeight: "600" },
  msgContent: { fontSize: 15, color: dark ? "#FAFAFC" : "#18181B", lineHeight: 23 },
  reasoning: { fontSize: 12, color: dark ? "#AFADBD" : "#71717A", fontStyle: "italic" },
  errText: { fontSize: 12, color: dark ? "#FF8E89" : "#DC2626" },
  composer: {
    flexDirection: "row",
    gap: 8,
    padding: 10,
    borderTopWidth: 1,
    borderTopColor: dark ? "#303039" : "#EAEAEF",
    alignItems: "flex-end",
  },
  composerInput: { flex: 1, minWidth: 0, maxHeight: 100 },
  toast: {
    position: "absolute",
    top: 56,
    left: 16,
    right: 16,
    zIndex: 20,
    backgroundColor: "#242434",
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
  },
  toastText: { color: "white", fontSize: 12 },
  tabBar: {
    flexDirection: "row",
    borderTopWidth: 1,
    borderTopColor: dark ? "#303039" : "#EAEAEF",
    backgroundColor: dark ? "#1B1B23" : "#FAFAFC",
  },
  tabItem: { flex: 1, paddingVertical: 10, gap:4, alignItems: "center" },
  tabText: { fontSize: 13, color: dark ? "#AFADBD" : "#71717A", fontWeight: "500" },
  tabTextActive: { color: dark ? "#B5A8FF":"#5943CE", fontWeight: "700" },
});
