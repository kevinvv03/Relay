import { BookOpen, X } from "lucide-react";
import { useRef, useState } from "react";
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

  const update = async (action:GroupMemoryAction) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await window.relay.chatMemory({...action,groupId,scope:memory?.scope});
      setMemory(data);
      if (action.action === "add" || action.action === "pin") setText("");
      if (action.action === "sharing") setNotice(data.sharing ?
        "已开启。多人接续从下一轮开始记录。" : "已关闭。再次开启也不会带入之前的多人对话。");
      if (action.action === "forget") setNotice("已断开群对话历史。原生会话、群决策、固定约束和已验收交付保留。");
      if (action.action === "revoke" && action.disconnect) {
        onDisconnect();
        setNotice("已撤销固定约束并断开相关续聊，聊天记录保留。");
      } else if (action.action === "revoke") setNotice("已撤销决策并停止传递早前的群对话。其他原生会话不变。");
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
    <button type="button" className="icon-btn-subtle memory-trigger" title="群记忆与交付续作" aria-label="群记忆与交付续作"
      disabled={busy || sending} onClick={()=>{
        setMemory(undefined);
        dialog.current?.showModal();
        void update({action:"list"});
      }}>
      <BookOpen size={17}/><span>群记忆</span>
    </button>
    <dialog ref={dialog} className="modal group-memory" aria-label="群记忆与交付续作">
      <div className="modal-head">
        <h3>群记忆与交付续作</h3>
        <button className="icon-btn-subtle" type="button" aria-label="关闭群记忆" onClick={()=>dialog.current?.close()}>
          <X size={16}/>
        </button>
      </div>
      <div className="modal-body">
        {busy && <p role="status">正在更新群记忆…</p>}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {memory && <>
          <section>
            <h4>对话上下文</h4>
            <p>单独点名时，API 成员和无项目群的只读 Antigravity 可接续同一授权下自己的纯文本对话。其他原生会话由宿主管理。</p>
            <label>
              <input type="checkbox" checked={memory.sharing} disabled={busy}
                onChange={e=>void update({action:"sharing",enabled:e.target.checked})} />
              开启多人接续
            </label>
            <p>多人点名默认只共享本轮公开发言。开启后，同一批成员可以接续此后的多人纯文本对话。授权须可核验，单独点名的历史始终隔离。</p>
            <details>
              <summary>历史太长时会保留什么？</summary>
              <p>Relay 优先带入最近的完整轮次（16 KiB），再摘录较早原话的首尾（8 KiB）。超出部分会省略。用消息旁的「查看输入」核对实际范围。重要要求请固定为约束。</p>
            </details>
            <label>
              <input type="checkbox" checked={fresh} onChange={e=>onFresh(e.target.checked)} />
              本次对话或分工跳过历史、决策和约束，原生连接使用临时会话
            </label>
            <button type="button" disabled={busy} onClick={()=>{
              if (window.confirm("停止传递 Relay 管理的单人及多人历史？聊天记录、群决策、固定约束和原生会话会保留。"))
                void update({action:"forget"});
            }}>断开群对话历史</button>
          </section>
          <section>
            <h4>群决策与固定约束 · {memory.decisions.length}/8</h4>
            <p>决策供参考。固定约束随本群普通对话、分工及团队复核按原文发送，不参与历史压缩。讨论、会商、仅审查和修复与复审均不读取。</p>
            <p>每条最多 1 KiB，合计最多 4 KiB。撤销会断开 Relay 管理的历史，无法收回已发送的内容。</p>
            {memory.decisions.map(item=><div className="row" key={item.id}>
              <span>{item.constraint && <strong>固定约束 · </strong>}{item.text}</span>
              <button type="button" disabled={busy} onClick={()=>{
                if (item.constraint && !window.confirm("撤销固定约束？Relay 会断开本群早前的对话历史。可能收到该约束的成员下次将新开原生会话。两端的聊天记录均保留。")) return;
                void update({action:"revoke",id:item.id,disconnect:item.constraint});
              }}>撤销</button>
            </div>)}
            <form onSubmit={e=>{e.preventDefault(); void update({action:pin ? "pin" : "add",text});}}>
              <textarea value={text} disabled={busy} rows={2} aria-label="新群决策"
                placeholder="例如，统一用已支付订单统计营收" onChange={e=>setText(e.target.value)}/>
              <div className="row">
                <label><input type="checkbox" checked={pin} disabled={busy} onChange={e=>setPin(e.target.checked)}/>固定为约束</label>
                <button className="primary" disabled={busy || !text.trim()}>{pin ? "固定约束" : "记录决策"}</button>
              </div>
            </form>
          </section>
          <section>
            <h4>已验收交付</h4>
            <p>显式选择后，正文和 PPT 页面随下次对话或分工一起发送。原件不含项目文件。带有原件或群决策的团队任务如需写文件，请在本次正文写出相对路径。</p>
            {!memory.deliveries.length && <p>当前授权范围内还没有已验收的团队交付。</p>}
            {memory.deliveries.map(item=><div className="memory-source" key={item.id}>
              <strong>{item.label}</strong>
              <p>@{item.leader} · {new Date(item.createdAt).toLocaleString()}</p>
              <div className="actions">
                <button type="button" disabled={busy} onClick={()=>choose(item,false)}>引用原件</button>
                <button type="button" disabled={busy} onClick={()=>choose(item,true)}>续作 PPT</button>
              </div>
            </div>)}
          </section>
        </>}
      </div>
    </dialog>
  </>;
}
