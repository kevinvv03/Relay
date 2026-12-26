import { useCallback, useEffect, useRef, useState } from "react";
import { StatusBar } from "expo-status-bar";
import {
  ActivityIndicator,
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
} from "react-native";
import { QrScannerModal } from "./components/QrScannerModal";
import {
  MOBILE_PROVIDER_PRESETS,
  sendDirectProviderChat,
} from "./services/providerChat";
import {
  controlRemoteRun,
  disconnectRemoteTunnel,
  fetchRemoteChatState,
  fetchRemoteGroups,
  pairWithDesktop,
  pairWithTunnelUri,
  sendRemoteGroupMessage,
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
  ChatMessageItem,
  MobileProviderConfig,
  PairedHostConfig,
  RemoteGroupSummary,
  RemoteMessage,
  RemoteRun,
} from "./types";

type TabKey = "remote" | "chat" | "settings";

export default function App() {
  const [tab, setTab] = useState<TabKey>("remote");
  const [host, setHost] = useState<PairedHostConfig | null>(null);
  const [providers, setProviders] = useState<MobileProviderConfig[]>([]);
  const [toast, setToast] = useState("");
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Remote group state
  const [groups, setGroups] = useState<RemoteGroupSummary[]>([]);
  const [activeGroup, setActiveGroup] = useState<RemoteGroupSummary | null>(null);
  const [remoteMessages, setRemoteMessages] = useState<RemoteMessage[]>([]);
  const [activeRun, setActiveRun] = useState<RemoteRun | null>(null);
  const [remoteInput, setRemoteInput] = useState("");
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const pollSeqRef = useRef(0);
  const pollInFlightRef = useRef(false);

  // Pairing form
  const [pairMode, setPairMode] = useState<"cloud" | "lan">("cloud");
  const [pairUri, setPairUri] = useState("");
  const [pairUrl, setPairUrl] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [deviceName, setDeviceName] = useState("我的手机");
  const [pairBusy, setPairBusy] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Direct API chat state
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [chatMessages, setChatMessages] = useState<ChatMessageItem[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);

  // Add provider form
  const [newPresetId, setNewPresetId] = useState("deepseek");
  const [newApiKey, setNewApiKey] = useState("");
  const [newModel, setNewModel] = useState("deepseek-chat");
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
      const [h, p] = await Promise.all([loadPairedHost(), loadProviders()]);
      if (h) setHost(h);
      if (p.length > 0) {
        setProviders(p);
        setSelectedProviderId(p[0]!.id);
      }
    })();
  }, []);

  const handleUnpair = useCallback(
    async (reason?: string) => {
      disconnectRemoteTunnel();
      await clearPairedHost();
      setHost(null);
      setGroups([]);
      setActiveGroup(null);
      setRemoteMessages([]);
      setActiveRun(null);
      notify(reason || "已断开桌面端连接");
    },
    [notify],
  );

  const refreshGroups = useCallback(async () => {
    if (!host) return;
    try {
      const list = await fetchRemoteGroups(host);
      setGroups(list);
      setActiveGroup((prev) =>
        prev && list.some((g) => g.id === prev.id) ? prev : (list[0] ?? null),
      );
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        await handleUnpair("授权已失效，请重新配对");
        return;
      }
      notify(err instanceof Error ? err.message : "无法连接桌面端");
    }
  }, [host, handleUnpair, notify]);

  const refreshActiveChat = useCallback(
    async (groupId: string, force = false) => {
      if (!host) return;
      if (!force && pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      const seq = ++pollSeqRef.current;
      try {
        const st = await fetchRemoteChatState(host, groupId);
        if (seq !== pollSeqRef.current) return;
        setRemoteMessages(st.messages);
        setActiveRun(st.activeRun);
      } catch (err) {
        if (seq !== pollSeqRef.current) return;
        if (err instanceof UnauthorizedError) {
          await handleUnpair("设备授权已撤销，请重新配对");
        }
      } finally {
        if (seq === pollSeqRef.current) {
          pollInFlightRef.current = false;
        }
      }
    },
    [host, handleUnpair],
  );

  useEffect(() => {
    if (host && tab === "remote") {
      void refreshGroups();
    }
  }, [host, tab, refreshGroups]);

  useEffect(() => {
    if (!host || !activeGroup || tab !== "remote") return;
    const gid = activeGroup.id;
    pollSeqRef.current += 1;
    pollInFlightRef.current = false;
    setRemoteMessages([]);
    setActiveRun(null);
    void refreshActiveChat(gid, true);
    const id = setInterval(() => void refreshActiveChat(gid), 1500);
    return () => {
      clearInterval(id);
      pollSeqRef.current += 1;
      pollInFlightRef.current = false;
    };
  }, [host, activeGroup?.id, tab, refreshActiveChat]);

  const handleScannedQr = async (raw: string) => {
    setScannerOpen(false);
    const trimmed = raw.trim();
    if (trimmed.startsWith("relay://pair?")) {
      setPairBusy(true);
      try {
        const paired = pairWithTunnelUri({ uri: trimmed, deviceName });
        await savePairedHost(paired);
        setHost(paired);
        setPairUri("");
        notify("扫码成功，已建立端到端加密连接");
        setTab("remote");
      } catch (err) {
        notify(err instanceof Error ? err.message : "无效的配对二维码");
      } finally {
        setPairBusy(false);
      }
      return;
    }
    try {
      const obj = JSON.parse(trimmed) as { url?: string; code?: string };
      if (obj.url && obj.code) {
        setPairMode("lan");
        setPairUrl(obj.url);
        setPairCode(obj.code);
        setPairBusy(true);
        const paired = await pairWithDesktop({
          url: obj.url,
          code: obj.code,
          deviceName,
        });
        await savePairedHost(paired);
        setHost(paired);
        setPairCode("");
        notify("扫码成功，已连接局域网桌面端");
        setTab("remote");
        return;
      }
    } catch {
      /* fall through to invalid notice */
    }
    notify("未识别到有效的 Relay 配对二维码");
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
        const paired = pairWithTunnelUri({ uri: pairUri, deviceName });
        await savePairedHost(paired);
        setHost(paired);
        setPairUri("");
        notify("已建立端到端加密连接");
        setTab("remote");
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
    setRemoteBusy(true);
    try {
      // Always default mobile messages to safe read-only "chat" mode.
      await sendRemoteGroupMessage(host, activeGroup.id, remoteInput.trim(), "chat");
      setRemoteInput("");
      await refreshActiveChat(activeGroup.id);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        await handleUnpair("授权已失效，请重新配对");
      } else {
        notify(err instanceof Error ? err.message : "发送失败");
      }
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleControl = async (action: "stop" | "pause" | "resume" | "accept") => {
    if (!host || !activeRun || !activeGroup || controlBusy) return;
    setControlBusy(true);
    try {
      await controlRemoteRun(host, action, activeRun.id);
      await refreshActiveChat(activeGroup.id);
    } catch (err) {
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
    const nextItem: MobileProviderConfig = {
      id: `${preset.id}-${Date.now()}`,
      label: preset.label,
      protocol: preset.protocol,
      baseUrl: newBaseUrl.trim() || preset.baseUrl,
      model: newModel.trim() || preset.defaultModel,
      apiKey: newApiKey.trim(),
    };
    await saveProvider(nextItem);
    const next = [...providers, nextItem];
    setProviders(next);
    setSelectedProviderId(nextItem.id);
    setNewApiKey("");
    notify(`已添加 ${preset.label}`);
  };

  const handleRemoveProvider = async (id: string) => {
    await deleteProvider(id);
    const next = providers.filter((p) => p.id !== id);
    setProviders(next);
    if (selectedProviderId === id) {
      setSelectedProviderId(next[0]?.id ?? "");
    }
    notify("已删除 API 配置");
  };

  const handleSendDirect = async () => {
    const provider = providers.find((p) => p.id === selectedProviderId);
    if (!provider || !chatInput.trim() || chatBusy) return;
    const userMsg: ChatMessageItem = {
      id: `u-${Date.now()}`,
      role: "user",
      content: chatInput.trim(),
    };
    const nextHistory = [...chatMessages, userMsg];
    setChatMessages(nextHistory);
    setChatInput("");
    setChatBusy(true);
    try {
      const reply = await sendDirectProviderChat({
        provider,
        messages: nextHistory,
      });
      setChatMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: reply.content,
          reasoning: reply.reasoning,
        },
      ]);
    } catch (err) {
      setChatMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: "assistant",
          content: "",
          error: err instanceof Error ? err.message : "请求失败",
        },
      ]);
    } finally {
      setChatBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.header}>
          <Text style={styles.brand}>Relay</Text>
          <Text style={styles.subtitle}>
            {tab === "remote" ? "远程群聊" : tab === "chat" ? "API 直连私聊" : "连接与密钥"}
          </Text>
        </View>

        {toast ? (
          <View style={styles.toast} pointerEvents="none">
            <Text style={styles.toastText}>{toast}</Text>
          </View>
        ) : null}

        <View style={styles.body}>
          {tab === "remote" &&
            (!host ? (
              <ScrollView contentContainerStyle={styles.panel}>
                <Text style={styles.cardTitle}>连接桌面端 Relay</Text>
                <View style={{ flexDirection: "row", gap: 8, marginBottom: 4 }}>
                  <Pressable
                    style={[styles.chip, pairMode === "cloud" && styles.chipActive]}
                    onPress={() => setPairMode("cloud")}
                  >
                    <Text style={[styles.chipText, pairMode === "cloud" && styles.chipTextActive]}>
                      全球加密连接
                    </Text>
                  </Pressable>
                  <Pressable
                    style={[styles.chip, pairMode === "lan" && styles.chipActive]}
                    onPress={() => setPairMode("lan")}
                  >
                    <Text style={[styles.chipText, pairMode === "lan" && styles.chipTextActive]}>
                      局域网配对
                    </Text>
                  </Pressable>
                </View>
                {pairMode === "cloud" ? (
                  <>
                    <Text style={styles.hint}>
                      打开桌面端「设置 → 手机远程控制 → 添加」，扫码或粘贴配对链接即可全球加密连接。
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
                    <TextInput
                      style={styles.input}
                      value={pairUri}
                      onChangeText={setPairUri}
                      placeholder="relay://pair?relay=wss://...&room=...&key=..."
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
                    <TextInput
                      style={styles.input}
                      value={pairUrl}
                      onChangeText={setPairUrl}
                      placeholder="例如 http://192.168.1.10:43817"
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    <TextInput
                      style={styles.input}
                      value={pairCode}
                      onChangeText={setPairCode}
                      placeholder="6 位配对码"
                      keyboardType="number-pad"
                    />
                  </>
                )}
                <TextInput
                  style={styles.input}
                  value={deviceName}
                  onChangeText={setDeviceName}
                  placeholder="设备名称"
                />
                <Pressable
                  style={styles.primaryBtn}
                  disabled={pairBusy}
                  onPress={() => void handlePair()}
                >
                  {pairBusy ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text style={styles.primaryBtnText}>
                      {pairMode === "cloud" ? "加密连接" : "配对并连接"}
                    </Text>
                  )}
                </Pressable>
              </ScrollView>
            ) : (
              <View style={styles.flex}>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={styles.groupStrip}
                  contentContainerStyle={{ paddingHorizontal: 12, gap: 8 }}
                >
                  {groups.map((g) => (
                    <Pressable
                      key={g.id}
                      style={[
                        styles.chip,
                        activeGroup?.id === g.id && styles.chipActive,
                      ]}
                      onPress={() => setActiveGroup(g)}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          activeGroup?.id === g.id && styles.chipTextActive,
                        ]}
                      >
                        {g.name}
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>

                {activeRun &&
                  ["running", "paused", "awaiting_accept"].includes(activeRun.state) && (
                    <View style={styles.runBar}>
                      <Text style={styles.runText}>
                        状态：{activeRun.state} · 第 {activeRun.round} 轮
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
                        {activeRun.state === "paused" && (
                          <Pressable
                            style={styles.smallBtn}
                            disabled={controlBusy}
                            onPress={() => void handleControl("resume")}
                          >
                            <Text style={styles.smallBtnText}>恢复</Text>
                          </Pressable>
                        )}
                        {activeRun.state === "awaiting_accept" && (
                          <Pressable
                            style={styles.primarySmallBtn}
                            disabled={controlBusy}
                            onPress={() => void handleControl("accept")}
                          >
                            <Text style={styles.primaryBtnText}>验收通过</Text>
                          </Pressable>
                        )}
                      </View>
                    </View>
                  )}

                <ScrollView
                  style={styles.feed}
                  contentContainerStyle={{ padding: 14, gap: 10 }}
                >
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

                <View style={styles.composer}>
                  <TextInput
                    style={[styles.input, styles.composerInput]}
                    value={remoteInput}
                    onChangeText={setRemoteInput}
                    placeholder="发送普通对话消息或 @ 成员…"
                    multiline
                  />
                  <Pressable
                    style={styles.primaryBtn}
                    disabled={remoteBusy}
                    onPress={() => void handleSendRemote()}
                  >
                    {remoteBusy ? (
                      <ActivityIndicator color="#fff" />
                    ) : (
                      <Text style={styles.primaryBtnText}>发送</Text>
                    )}
                  </Pressable>
                </View>
              </View>
            ))}

          {tab === "chat" &&
            (providers.length === 0 ? (
              <View style={styles.panel}>
                <Text style={styles.cardTitle}>尚未配置 API Key</Text>
                <Text style={styles.hint}>
                  {Platform.OS === "web"
                    ? "当前为 Web 模式，密钥仅保存在当前标签页内存中，刷新后清除。"
                    : "前往「设置」添加密钥，密钥通过系统 SecureStore 分条加密保存在本机手机。"}
                </Text>
                <Pressable style={styles.primaryBtn} onPress={() => setTab("settings")}>
                  <Text style={styles.primaryBtnText}>去配置</Text>
                </Pressable>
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
                  {chatMessages.length > 0 && (
                    <Pressable
                      style={styles.smallBtn}
                      onPress={() => {
                        setChatMessages([]);
                        notify("已清空当前对话");
                      }}
                    >
                      <Text style={styles.smallBtnText}>清空</Text>
                    </Pressable>
                  )}
                </View>

                <ScrollView
                  style={styles.feed}
                  contentContainerStyle={{ padding: 14, gap: 10 }}
                >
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
                  <TextInput
                    style={[styles.input, styles.composerInput]}
                    value={chatInput}
                    onChangeText={setChatInput}
                    placeholder="直接向大模型提问…"
                    multiline
                  />
                  <Pressable
                    style={styles.primaryBtn}
                    disabled={chatBusy}
                    onPress={() => void handleSendDirect()}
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
            <ScrollView contentContainerStyle={styles.panel}>
              <Text style={styles.cardTitle}>桌面端连接</Text>
              {host ? (
                <View style={styles.card}>
                  <Text style={styles.hint}>已连接：{host.url}</Text>
                  <Pressable style={styles.dangerBtnFull} onPress={() => void handleUnpair()}>
                    <Text style={styles.dangerText}>断开配对</Text>
                  </Pressable>
                </View>
              ) : (
                <Text style={styles.hint}>尚未配对桌面端</Text>
              )}

              {providers.length > 0 && (
                <>
                  <Text style={[styles.cardTitle, { marginTop: 14 }]}>已保存的 API</Text>
                  {providers.map((p) => (
                    <View key={p.id} style={styles.providerRow}>
                      <View style={styles.flex}>
                        <Text style={styles.providerName}>{p.label}</Text>
                        <Text style={styles.hint}>{p.model}</Text>
                      </View>
                      <Pressable
                        style={[styles.smallBtn, styles.dangerBtn]}
                        onPress={() => void handleRemoveProvider(p.id)}
                      >
                        <Text style={styles.dangerText}>删除</Text>
                      </Pressable>
                    </View>
                  ))}
                </>
              )}

              <Text style={[styles.cardTitle, { marginTop: 14 }]}>添加直连 API Key</Text>
              {Platform.OS === "web" && (
                <Text style={styles.hint}>
                  注意：Web 版密钥仅保留在当前会话内存中，不写入 localStorage。
                </Text>
              )}
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View style={{ flexDirection: "row", gap: 6, marginBottom: 8 }}>
                  {MOBILE_PROVIDER_PRESETS.map((p) => (
                    <Pressable
                      key={p.id}
                      style={[styles.chip, newPresetId === p.id && styles.chipActive]}
                      onPress={() => {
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
              <TextInput
                style={styles.input}
                value={newBaseUrl}
                onChangeText={setNewBaseUrl}
                placeholder="Base URL"
                autoCapitalize="none"
              />
              <TextInput
                style={styles.input}
                value={newModel}
                onChangeText={setNewModel}
                placeholder="模型名称"
                autoCapitalize="none"
              />
              <TextInput
                style={styles.input}
                value={newApiKey}
                onChangeText={setNewApiKey}
                placeholder="API Key (sk-...)"
                secureTextEntry
                autoCapitalize="none"
              />
              <Pressable style={styles.primaryBtn} onPress={() => void handleAddProvider()}>
                <Text style={styles.primaryBtnText}>
                  {Platform.OS === "web" ? "保存至当前会话" : "加密保存"}
                </Text>
              </Pressable>
            </ScrollView>
          )}
        </View>

        <View style={styles.tabBar}>
          {(
            [
              { key: "remote", label: "远程群聊" },
              { key: "chat", label: "直连私聊" },
              { key: "settings", label: "设置" },
            ] as Array<{ key: TabKey; label: string }>
          ).map((item) => (
            <Pressable
              key={item.key}
              style={styles.tabItem}
              onPress={() => setTab(item.key)}
            >
              <Text style={[styles.tabText, tab === item.key && styles.tabTextActive]}>
                {item.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </KeyboardAvoidingView>
      <QrScannerModal
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScanned={(data) => void handleScannedQr(data)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#FFFFFF",
    paddingTop: Platform.OS === "android" ? (RNStatusBar.currentHeight ?? 24) : 0,
  },
  flex: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#EAEAEF",
  },
  brand: { fontSize: 20, fontWeight: "700", color: "#18181B" },
  subtitle: { fontSize: 13, color: "#71717A" },
  body: { flex: 1 },
  panel: { padding: 16, gap: 10 },
  card: {
    padding: 12,
    borderRadius: 12,
    backgroundColor: "#F7F8FA",
    borderWidth: 1,
    borderColor: "#EAEAEF",
    gap: 8,
  },
  providerRow: {
    flexDirection: "row",
    alignItems: "center",
    padding: 10,
    borderRadius: 10,
    backgroundColor: "#F7F8FA",
    borderWidth: 1,
    borderColor: "#EAEAEF",
    gap: 8,
  },
  providerName: { fontSize: 14, fontWeight: "600", color: "#18181B" },
  cardTitle: { fontSize: 16, fontWeight: "600", color: "#18181B" },
  hint: { fontSize: 13, color: "#71717A", lineHeight: 19 },
  input: {
    borderWidth: 1,
    borderColor: "#D9D9E3",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: "#18181B",
    backgroundColor: "#FFFFFF",
  },
  primaryBtn: {
    backgroundColor: "#7057F5",
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  primarySmallBtn: {
    backgroundColor: "#7057F5",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  primaryBtnText: { color: "#FFFFFF", fontWeight: "600", fontSize: 14 },
  groupStrip: {
    maxHeight: 50,
    borderBottomWidth: 1,
    borderBottomColor: "#EAEAEF",
    paddingVertical: 8,
  },
  chatTopBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#EAEAEF",
    gap: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: "#F4F4F8",
  },
  chipActive: { backgroundColor: "#F0EDFF" },
  chipText: { fontSize: 13, color: "#52525B" },
  chipTextActive: { color: "#7057F5", fontWeight: "600" },
  runBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: "#F0EDFF",
    borderBottomWidth: 1,
    borderBottomColor: "#CFC7FB",
  },
  runText: { fontSize: 12, color: "#5E44E8", fontWeight: "600" },
  rowGap: { flexDirection: "row", gap: 6 },
  smallBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#D9D9E3",
  },
  smallBtnText: { fontSize: 12, color: "#18181B" },
  dangerBtn: { borderColor: "#FCA5A5", backgroundColor: "#FEF2F2" },
  dangerBtnFull: {
    paddingVertical: 10,
    borderRadius: 9,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#FCA5A5",
    backgroundColor: "#FEF2F2",
  },
  dangerText: { fontSize: 12, color: "#DC2626", fontWeight: "600" },
  feed: { flex: 1 },
  msgBox: { padding: 11, borderRadius: 12, gap: 4 },
  userBubble: { backgroundColor: "#EEE9FF", alignSelf: "flex-end", maxWidth: "86%" },
  agentBlock: { backgroundColor: "#F7F8FA", alignSelf: "flex-start", maxWidth: "92%" },
  msgSender: { fontSize: 11, color: "#71717A", fontWeight: "600" },
  msgContent: { fontSize: 14, color: "#18181B", lineHeight: 20 },
  reasoning: { fontSize: 12, color: "#71717A", fontStyle: "italic" },
  errText: { fontSize: 12, color: "#DC2626" },
  composer: {
    flexDirection: "row",
    gap: 8,
    padding: 10,
    borderTopWidth: 1,
    borderTopColor: "#EAEAEF",
    alignItems: "flex-end",
  },
  composerInput: { flex: 1, maxHeight: 100 },
  toast: {
    position: "absolute",
    top: 56,
    left: 16,
    right: 16,
    zIndex: 20,
    backgroundColor: "#18181B",
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
  },
  toastText: { color: "#FFFFFF", fontSize: 12 },
  tabBar: {
    flexDirection: "row",
    borderTopWidth: 1,
    borderTopColor: "#EAEAEF",
    backgroundColor: "#FAFAFC",
  },
  tabItem: { flex: 1, paddingVertical: 12, alignItems: "center" },
  tabText: { fontSize: 13, color: "#71717A", fontWeight: "500" },
  tabTextActive: { color: "#7057F5", fontWeight: "700" },
});
