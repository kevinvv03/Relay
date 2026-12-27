import { BookOpen, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { GroupDelivery, GroupMemory, GroupMemoryAction } from "./model";
import "./groupMemory.css";

export function GroupMemoryButton({groupId,sending,fresh,onFresh,onSelect,onDisconnect}: {
  groupId:string;
  sending:boolean;
  fresh:boolean;
  onFresh:(value:boolean)=>void;
  onDisconnect:()=>void;
  onSelect:(item:GroupDelivery, slides:boolean)=>void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [memory,setMemory] = useState<GroupMemory>();
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  const [error,setError] = useState("");
  const [text,setText] = useState("");
  const [pin,setPin] = useState(false);
  const sharingHint = useId();

  const update = async (action:GroupMemoryAction) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await window.relay.chatMemory({...action,groupId,scope:memory?.scope});
      setMemory(data);
      if (action.action === "add" || action.action === "pin") {
        setText("");
        setPin(false);
      }
      if (action.action === "forget") setNotice("已停止引用旧消息。");
      if (action.action === "revoke") {
        if (action.disconnect) onDisconnect();
        setNotice(action.disconnect ? "已撤销约束。" : "已撤销决策。");
      }
    } catch (reason) {
      setError(String(reason).replace(/^.*Error: /,""));
    } finally {
      setBusy(false);
    }
  };
  const choose = (item:GroupDelivery,slides:boolean) => {
    dialog.current?.close();
    onSelect(item,slides);
  };

  return <>
    <button type="button" className="icon-btn-subtle memory-trigger" title="群记忆" aria-label="群记忆"
      disabled={busy || sending} onClick={()=>{
        setMemory(undefined);
        dialog.current?.showModal();
        void update({action:"list"});
      }}>
      <BookOpen size={17}/><span>群记忆</span>
    </button>
    <dialog ref={dialog} className="modal group-memory" aria-label="群记忆">
      <div className="modal-head">
        <h3>群记忆</h3>
        <button className="icon-btn-subtle" type="button" aria-label="关闭群记忆" onClick={()=>dialog.current?.close()}>
          <X size={16}/>
        </button>
      </div>
      <div className="modal-body">
        {busy && !memory && <p role="status">正在读取…</p>}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {memory && <>
          <section>
            <div className="row">
              <h4>群决策</h4>
              <span className="memory-count">{memory.decisions.length} / 8</span>
            </div>
            {memory.decisions.map(item=><div className="row" key={item.id}>
              <span>{item.constraint && <strong>固定约束 · </strong>}{item.text}</span>
              <button type="button" disabled={busy} onClick={()=>{
                if (!window.confirm(item.constraint
                  ? "撤销约束并停止引用旧消息？相关成员下次可能新开对话，原记录保留。"
                  : "撤销决策？Relay 将停止引用本群旧消息，聊天记录保留。")) return;
                void update({action:"revoke",id:item.id,disconnect:item.constraint});
              }}>撤销</button>
            </div>)}
            {memory.decisions.length < 8 && <form onSubmit={e=>{e.preventDefault(); void update({action:pin ? "pin" : "add",text});}}>
              <textarea value={text} disabled={busy} rows={2} aria-label="新群决策"
                placeholder="例如，营收只统计已支付的订单" onChange={e=>setText(e.target.value)}/>
              <div className="row">
                <label><input type="checkbox" checked={pin} disabled={busy} onChange={e=>setPin(e.target.checked)}/>固定为约束</label>
                <button className="primary" disabled={busy || !text.trim()}>{pin ? "固定约束" : "记录决策"}</button>
              </div>
              {pin && <p>普通对话和团队分工会附上约束原文。</p>}
            </form>}
          </section>
          <section>
            <div className="row">
              <h4>对话历史</h4>
              <button type="button" className="memory-forget" disabled={busy} onClick={()=>{
                if (window.confirm("让 Relay 停止引用旧消息？聊天记录、群决策和其他应用里的对话将保留。"))
                  void update({action:"forget"});
              }}>停止引用旧消息</button>
            </div>
            <div>
              <label>
                <input type="checkbox" checked={memory.sharing} disabled={busy} aria-describedby={sharingHint}
                  onChange={e=>void update({action:"sharing",enabled:e.target.checked})}/>
                接续多人对话
              </label>
              <p id={sharingHint} className="memory-hint">{memory.sharing
                ? "仅同一批成员可接续。关闭后，之前的多人消息不再共享。"
                : "仅同一批成员共享开启后的多人对话，单独点名的内容不共享。"}</p>
            </div>
            <label>
              <input type="checkbox" checked={fresh} onChange={e=>onFresh(e.target.checked)} />
              本轮跳过群记忆
            </label>
          </section>
          {memory.deliveries.length > 0 && <section>
            <h4>已验收交付</h4>
            {memory.deliveries.map(item=><div className="memory-source" key={item.id}>
              <strong>{item.label}</strong>
              <p>@{item.leader} · {new Date(item.createdAt).toLocaleString()}</p>
              <div className="actions">
                <button type="button" disabled={busy} onClick={()=>choose(item,false)}>引用原件</button>
                <button type="button" disabled={busy} onClick={()=>choose(item,true)}>续作 PPT</button>
              </div>
            </div>)}
          </section>}
        </>}
      </div>
    </dialog>
  </>;
}
