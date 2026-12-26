import { useEffect, useRef, useState } from "react";
import { sendDirectProviderChat } from "./services/providerChat";
import type { ChatMessageItem, MobileProviderConfig } from "./types";

type Chat = {draft:string; messages:ChatMessageItem[]; busy:boolean};
const empty:Chat = {draft:"",messages:[],busy:false};

// Connections, including two keys for the same service, have independent
// drafts, transcripts and request lifetimes. None of these go to the desktop.
export function useProviderChats(id:string) {
  const [sessions,setSessions] = useState<Record<string,Chat>>({});
  const pending = useRef(new Map<string,AbortController>());
  const selected = sessions[id] ?? empty;
  useEffect(()=>{
    const requests=pending.current;
    return ()=>{
      requests.forEach(c=>c.abort());
      requests.clear();
    };
  },[]);

  function update(key:string, edit:(session:Chat)=>Chat) {
    setSessions(previous=>({...previous,[key]:edit(previous[key] ?? empty)}));
  }
  function forget(key:string) {
    pending.current.get(key)?.abort();
    pending.current.delete(key);
    setSessions(previous=>{
      const next = {...previous};
      delete next[key];
      return next;
    });
  }
  async function send(provider:MobileProviderConfig) {
    const content = selected.draft.trim();
    if (!content || provider.id!==id || pending.current.has(id)) return;
    const controller=new AbortController();
    pending.current.set(id,controller);
    const user:ChatMessageItem={id:"u-"+Date.now(),role:"user",content};
    const messages=[...selected.messages,user];
    update(id,()=>({messages,busy:true,draft:""}));
    let response:ChatMessageItem;
    try {
      const answer=await sendDirectProviderChat({provider,messages,signal:controller.signal});
      response={id:"a-"+Date.now(),role:"assistant",...answer};
    } catch (err) {
      response={id:"e-"+Date.now(),role:"assistant",content:"",
        error:err instanceof Error ? err.message : "未收到回复，请检查模型连接"};
    }
    if (pending.current.get(id)!==controller) return;
    pending.current.delete(id);
    update(id,session=>({...session,busy:false,messages:[...session.messages,response]}));
  }

  return {
    ...selected,send,forget,
    setDraft:(draft:string)=>update(id,session=>({...session,draft})),
  };
}
