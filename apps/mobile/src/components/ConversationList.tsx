import Feather from "@expo/vector-icons/Feather";
import { useMemo } from "react";
import { ActivityIndicator, Pressable, SectionList, StyleSheet, Text, TextInput, View, useColorScheme } from "react-native";
import type { RemoteConversations } from "../types";

export type Selection = {kind: "group" | "direct"; id: string};
type Row = Selection & {title: string; detail: string; pinned?: boolean};

export function ConversationList({data, error, refreshing, query, setQuery, refresh, open}: {
  data: RemoteConversations | null;
  error: string;
  refreshing: boolean;
  query: string;
  setQuery: (query: string) => void;
  refresh: () => void;
  open: (selection: Selection) => void;
}) {
  const dark = useColorScheme() === "dark";
  const styles = useMemo(() => createStyles(dark), [dark]);
  const accent = dark ? "#B5A8FF" : "#5943CE";
  const muted = dark ? "#ABAAB6" : "#686875";
  const match = query.trim().toLowerCase();
  const sections = useMemo(() => {
    const groups: Row[] = (data?.groups ?? []).map(g => ({
      kind: "group", id: g.id, title: g.name, pinned: g.pinned,
      detail: g.members.length + " 位成员 · " + g.members.map(m => m.displayName).join("、"),
    }));
    const direct: Row[] = (data?.direct ?? []).map(t => ({
      kind: "direct", id: t.id, title: t.title || "未命名私聊", pinned: t.pinned,
      detail: (t.agentName || "Agent") + " · 只读",
    }));
    const filter = (item: Row) => (item.title + " " + item.detail).toLowerCase().includes(match);
    return [
      {title: "群聊", data: groups.filter(filter), empty: match ? "没有匹配的群聊" : "暂无群聊，请先在电脑上新建群聊。"},
      {title: "私聊", data: direct.filter(filter), empty:
        data?.direct === undefined ? "当前桌面版本仅共享群聊，请更新桌面端。" :
        data.direct === null ? "私聊未共享。如需查看，请在电脑的「手机远程控制」开启「允许查看桌面私聊」，然后重新扫码。" :
        match ? "没有匹配的私聊" : "暂无未归档的桌面私聊。"},
    ];
  }, [data, match]);

  return <View style={styles.screen}>
    <View style={styles.top}>
      <Text accessibilityRole="header" style={styles.heading}>桌面会话</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="刷新会话" style={styles.refresh}
        disabled={refreshing} onPress={refresh}>
        {refreshing ? <ActivityIndicator color={accent}/> : <Feather name="refresh-cw" size={18} color={accent}/>}
      </Pressable>
    </View>
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    {!data ? <Text style={styles.hint}>{error ? "请确认电脑在线，再点右上角刷新。" : "正在读取会话…"}</Text> : <>
      <View style={styles.search}>
        <Feather name="search" color={muted} size={17}/>
        <TextInput style={styles.input} value={query} onChangeText={setQuery} accessibilityLabel="搜索会话或成员"
          placeholder="搜索会话或成员" placeholderTextColor={muted} returnKeyType="search"/>
        {query ? <Pressable accessibilityRole="button" accessibilityLabel="清除搜索" onPress={() => setQuery("")}
          style={styles.refresh}><Feather name="x-circle" color={muted} size={18}/></Pressable> : null}
      </View>
      <SectionList<Row> style={{flex: 1}} sections={sections} stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled" keyExtractor={item => item.kind + "-" + item.id}
        renderSectionHeader={({section}) => <View style={styles.titleRow}>
          <Text style={styles.section}>{section.title}</Text>
          {section.data.length > 0 && <Text style={styles.count}>{section.data.length}</Text>}
        </View>}
        renderSectionFooter={({section}) => section.data.length ? null : <Text style={styles.hint}>{section.empty}</Text>}
        renderItem={({item}) => <Pressable accessibilityRole="button"
          accessibilityLabel={`打开${item.kind === "group" ? "群聊" : "私聊"} ${item.title}`}
          onPress={() => open({kind: item.kind, id: item.id})}
          style={({pressed}) => [styles.row, pressed && {opacity: 0.65}]}>
          <View style={[styles.icon, item.kind === "direct" && styles.direct]}>
            <Feather name={item.kind === "group" ? "users" : "message-square"} size={20}
              color={item.kind === "group" ? accent : dark ? "#8ADAC1" : "#00765F"}/>
          </View>
          <View style={{flex: 1, gap: 4}}>
            <Text numberOfLines={1} style={styles.name}>{item.title}</Text>
            <Text numberOfLines={1} style={styles.detail}>{item.detail}</Text>
          </View>
          {item.pinned && <Text style={styles.count}>置顶</Text>}
          <Feather name="chevron-right" color={muted} size={17}/>
        </Pressable>}
      />
    </>}
  </View>;
}

const createStyles = (dark: boolean) => {
  const ink = dark ? "#FAFAFC" : "#18181B";
  const muted = dark ? "#ABAAB6" : "#686875";
  const panel = dark ? "#25252F" : "#F4F4F8";
  return StyleSheet.create({
    screen: {flex: 1, width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: 16},
    top: {flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 10},
    heading: {color: ink, fontSize: 24, fontWeight: "700"},
    refresh: {width: 44, height: 44, alignItems: "center", justifyContent: "center"},
    search: {flexDirection: "row", gap: 9, alignItems: "center", backgroundColor: panel, borderRadius: 13, paddingLeft: 12},
    input: {flex: 1, minWidth: 0, minHeight: 46, fontSize: 16, color: ink},
    titleRow: {flexDirection: "row", gap: 8, alignItems: "center", paddingTop: 22, paddingBottom: 6},
    section: {fontWeight: "600", fontSize: 15, color: muted},
    count: {fontSize: 12, fontWeight: "600", paddingVertical: 3, paddingHorizontal: 7, borderRadius: 8, backgroundColor: panel, color: muted},
    hint: {paddingVertical: 12, fontSize: 14, lineHeight: 22, color: muted},
    error: {paddingBottom: 12, color: dark ? "#FF8E89" : "#AD2020", fontSize: 14},
    row: {flexDirection: "row", gap: 12, alignItems: "center", paddingVertical: 13,
      borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: dark ? "#303039" : "#EAEAEF"},
    name: {fontSize: 16, fontWeight: "600", color: ink},
    detail: {fontSize: 13, color: muted},
    icon: {width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: dark ? "#30294A" : "#F0EDFF"},
    direct: {backgroundColor: dark ? "#13372F" : "#E1F7F0"},
  });
};
