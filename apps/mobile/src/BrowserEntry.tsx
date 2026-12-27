import {useCallback, useEffect, useRef, useState} from "react";
import {ActivityIndicator, Platform, Pressable, SafeAreaView, Text, View, useColorScheme} from "react-native";
import App from "./App";
import {clearPairedHost, savePairedHost} from "./storage";
import {disconnectRemoteTunnel, fetchRemoteConversations, pairWithDesktop, pairWithTunnelUri} from "./services/relayBridge";
import type {PairedHostConfig} from "./types";

type Invite = {lan:true;code:string} | {lan:false;connection:PairedHostConfig} | {invalid:true};

function takeInvite(): Invite | null {
  if (Platform.OS!=="web") return null;
  const {pathname,hash,protocol} = window.location;
  const local = pathname==="/connect";
  if (!local && !hash.startsWith("#relay-")) return null;
  // The fragment never goes to the server. Remove it before rendering or
  // making a connection, including for malformed and expired links.
  try {
    window.history.replaceState(null,"",pathname);
    if (local && protocol==="http:" && /^#relay-lan=\d{6}$/.test(hash))
      return {lan:true,code:hash.slice("#relay-lan=".length)};
    if (protocol==="https:" && hash.startsWith("#relay-cloud=")) {
      const uri=decodeURIComponent(hash.slice("#relay-cloud=".length));
      const connection=pairWithTunnelUri({uri,deviceName:"手机浏览器"});
      const endpoint=new URL(connection.url);
      if (!["wss:","https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password)
        throw Error();
      return {lan:false,connection};
    }
  } catch { /* fail closed, without echoing a link */ }
  return {invalid:true};
}

let initial = takeInvite();
const remoteOnly = initial !== null;

function revoke(host:PairedHostConfig | null) {
  if (host?.token && host.url===window.location.origin) {
    void fetch("/disconnect",{method:"POST",headers:{Authorization:"Bearer "+host.token},
      keepalive:true,credentials:"omit",redirect:"error"}).catch(()=>undefined);
  }
}

function BrowserEntry() {
  const dark=useColorScheme()==="dark";
  const [connected,setConnected]=useState(false);
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const closed=useRef(false);
  const host=useRef<PairedHostConfig|null>(null);
  const disconnect=useCallback((reason?:string)=>{
    closed.current=true;
    initial=null;
    revoke(host.current);
    host.current=null;
    disconnectRemoteTunnel();
    void clearPairedHost();
    setConnected(false);
    setNotice(reason || "已断开连接");
  },[]);
  const pair=useCallback(async()=>{
    const invite=initial;
    if (!invite || "invalid" in invite || closed.current) return;
    initial=null;
    setBusy(true);
    try {
      const next=invite.lan
        ? await pairWithDesktop({url:window.location.origin,code:invite.code,deviceName:"手机网页"})
        : invite.connection;
      if (closed.current) return revoke(next);
      host.current=next;
      await fetchRemoteConversations(next);
      if (host.current!==next) return;
      await savePairedHost(next);
      if (host.current===next) setConnected(true);
    } catch {
      if (!closed.current) disconnect(invite.lan ? "配对码已失效，或电脑已离线" : "加密连接失败，请检查电脑是否在线");
    } finally { setBusy(false); }
  },[disconnect]);
  useEffect(()=>{
    if (initial && "lan" in initial && initial.lan) void pair();
    const leave=()=>disconnect();
    window.addEventListener("pagehide",leave);
    return ()=>window.removeEventListener("pagehide",leave);
  },[disconnect,pair]);
  if (connected) return <App onDisconnect={disconnect}/>;
  const title=dark?"#FAFAFC":"#18181B";
  const detail=dark?"#C9C8D3":"#52525B";
  const problem=notice || (!busy && (!initial || "invalid" in initial) ? "此页面没有有效的配对信息" : "");
  return <SafeAreaView style={{flex:1,alignItems:"center",justifyContent:"center",backgroundColor:dark?"#17171D":"white"}}>
    <View style={{padding:24,gap:16,maxWidth:440,width:"100%"}}>
      <Text style={{fontSize:24,fontWeight:"700",color:title}}>Relay 远程控制</Text>
      {problem ? <>
        <Text accessibilityRole="alert" style={{color:title,fontSize:16}}>{problem}</Text>
        <Text style={{color:detail,lineHeight:22}}>请在电脑的「手机远程控制」中生成新的浏览器二维码，再用系统相机扫码。</Text>
      </> : busy || !initial || !("lan" in initial) || initial.lan ? <>
        <ActivityIndicator color="#7057F5"/>
        <Text style={{color:detail}}>正在连接电脑…</Text>
      </> : <>
        <Text style={{color:detail,lineHeight:22}}>仅连接自己电脑上显示的二维码。加密服务地址为 {new URL(initial.connection.url).host}。</Text>
        <Pressable accessibilityRole="button" onPress={()=>void pair()}
          style={{minHeight:48,borderRadius:12,backgroundColor:"#5943CE",alignItems:"center",justifyContent:"center"}}>
          <Text style={{color:"white",fontWeight:"600"}}>连接设备</Text>
        </Pressable>
      </>}
    </View>
  </SafeAreaView>;
}

export default function Entry() {
  return remoteOnly ? <BrowserEntry /> : <App />;
}
