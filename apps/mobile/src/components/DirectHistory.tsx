import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View, useColorScheme } from "react-native";
import { fetchDirectHistory, UnauthorizedError } from "../services/relayBridge";
import type { PairedHostConfig, RemoteDirectMessage, RemoteDirectSummary } from "../types";

export function DirectHistory({host, thread, unpair}: {
  host: PairedHostConfig;
  thread: RemoteDirectSummary;
  unpair: (reason: string) => void;
}) {
  const dark = useColorScheme() === "dark";
  const ink = dark ? "#FAFAFC" : "#18181B";
  const muted = dark ? "#ABAAB6" : "#686875";
  const accent = dark ? "#B5A8FF" : "#5943CE";
  const [messages, setMessages] = useState<RemoteDirectMessage[]>([]);
  const [hasOlder, setHasOlder] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [page, setPage] = useState<{before?: number}>({});
  const feed = useRef<ScrollView>(null);
  const scrollToLatest = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    void fetchDirectHistory(host, thread.id, page.before).then(result => {
      if (cancelled) return;
      scrollToLatest.current = !page.before;
      setMessages(old => page.before ? [...result.messages, ...old] : result.messages);
      setHasOlder(result.hasOlder);
      setError(false);
    }).catch(err => {
      if (cancelled) return;
      setMessages([]);
      setHasOlder(false);
      setError(true);
      if (err instanceof UnauthorizedError) unpair("授权已失效，请重新配对");
    }).finally(() => {
      if (!cancelled) setBusy(false);
    });
    return () => { cancelled = true; };
  }, [host, thread.id, page, unpair]);

  return <>
    <View style={{flexDirection: "row", alignItems: "center", paddingHorizontal: 14, gap: 8}}>
      <Text style={{flex: 1, color: muted, fontSize: 13}}>只读 · 回复和附件请在电脑查看</Text>
      <Pressable accessibilityRole="button" style={{minHeight: 44, justifyContent: "center"}}
        disabled={busy} onPress={() => setPage({})}>
        <Text style={{color: accent}}>{busy ? "读取中…" : "刷新消息"}</Text>
      </Pressable>
    </View>
    <ScrollView style={{flex: 1}} ref={feed} contentContainerStyle={{padding: 14, gap: 10}}
      onContentSizeChange={() => {
        if (scrollToLatest.current) {
          feed.current?.scrollToEnd({animated: false});
          scrollToLatest.current = false;
        }
      }}>
      {hasOlder && <Pressable accessibilityRole="button" disabled={busy}
        style={{minHeight: 44, justifyContent: "center", alignItems: "center"}}
        onPress={() => setPage({before: messages[0]?.cursor})}>
        <Text style={{color: accent}}>加载更早消息</Text>
      </Pressable>}
      {!messages.length && !busy && <Text style={{color: muted}}>
        {error ? "无法读取私聊，请检查桌面授权并刷新。" : "暂无私聊消息"}
      </Text>}
      {messages.map(message => {
        const own = message.role === "user";
        return <View key={message.id} style={{maxWidth: "92%", gap: 4, padding: 11, borderRadius: 12,
          alignSelf: own ? "flex-end" : "flex-start",
          backgroundColor: own ? dark ? "#30294A" : "#EEE9FF" : dark ? "#22222B" : "#F7F8FA"}}>
          <Text style={{color: muted, fontSize: 12}}>{own ? "我" : thread.agentName || "Agent"}</Text>
          <Text selectable style={{color: ink, fontSize: 15, lineHeight: 23}}>{message.content ||
            (message.status === "running" ? "正在回复…" : message.status === "failed" ? "回复失败" : "（请在电脑查看）")}</Text>
        </View>;
      })}
    </ScrollView>
  </>;
}
