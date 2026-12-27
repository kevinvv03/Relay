import { BookOpen, X } from "lucide-react";
import { useRef, useState } from "react";
import type { GroupDelivery, GroupMemory, GroupMemoryAction } from "./model";
import "./groupMemory.css";

export function GroupMemoryButton({groupId,sending,fresh,onFresh,onSelect}: {
  groupId:string;
  sending:boolean;
  fresh:boolean;
  onFresh:(value:boolean)=>void;
  onSelect:(item:GroupDelivery, slides:boolean)=>void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [memory,setMemory] = useState<GroupMemory>();
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  const [error,setError] = useState("");
  const [text,setText] = useState("");

  const update = async (action:GroupMemoryAction) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await window.relay.chatMemory({...action,groupId,scope:memory?.scope});
      setMemory(data);
      if (action.action === "add") setText("");
      if (action.action === "forget") setNotice("已停止传递早前的群对话，原生会话、群决策与已验收交付保留。");
      if (action.action === "revoke") setNotice("已撤销决策并停止传递早前的群对话。其他原生会话不变。");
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
            <p>单独点名时，API 成员和无项目群的 Antigravity 只读成员可接续本群同一授权下自己的最近 6 轮纯文本，合计最多 16 KiB。多人点名时仅依次共享本轮公开发言，不读写个人历史。</p>
            <label>
              <input type="checkbox" checked={fresh} onChange={e=>onFresh(e.target.checked)} />
              本次对话或分工不用历史与决策，原生连接使用临时会话
            </label>
            <button type="button" disabled={busy} onClick={()=>{
              if (window.confirm("停止向 API 成员和无项目群的 Antigravity 只读成员传递早前对话？聊天记录和原生会话会保留。"))
                void update({action:"forget"});
            }}>断开群对话历史</button>
          </section>
          <section>
            <h4>群决策 · {memory.decisions.length}/8</h4>
            <p>后续对话与分工共享，最多 4 KiB。讨论、会商、独立审查与修复流程不读取。撤销会停止向上述成员传递早前对话，其他原生会话不变。已发送的内容无法收回。</p>
            {memory.decisions.map(item=><div className="row" key={item.id}>
              <span>{item.text}</span>
              <button type="button" disabled={busy} onClick={()=>void update({action:"revoke",id:item.id})}>撤销</button>
            </div>)}
            <form className="row" onSubmit={e=>{e.preventDefault(); void update({action:"add",text});}}>
              <input value={text} disabled={busy} aria-label="新群决策" placeholder="例如，统一用已支付订单统计营收"
                onChange={e=>setText(e.target.value)}/>
              <button className="primary" disabled={busy || !text.trim()}>记录决策</button>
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
