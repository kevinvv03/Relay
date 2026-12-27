import { Pencil, Undo2, X } from "lucide-react";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AgentInputButton } from "./AgentInputButton";
import type { LastTurn, OriginalMessage, RevisionAction } from "./model";
import "./turnRevision.css";

type Owner = { kind:"group" | "direct"; ownerId:string };
const problem = (cause:unknown) => String(cause).replace(/^.*Error: /,"");

export function TurnActions({kind,ownerId,turn,content,onRevised,fresh}:Owner & {
  fresh?:boolean;
  turn?:LastTurn;
  content:string;
  onRevised:(removed:string[])=>Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft,setDraft] = useState<{action:RevisionAction; source:LastTurn; text:string}>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const open = (action:RevisionAction) => {
    if (!turn) return;
    setError("");
    setDraft({action,source:turn,text:content});
    dialog.current?.showModal();
  };
  const submit = async () => {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await window.relay.reviseTurn(kind,{
        ...(kind === "group" ? {groupId:ownerId} : {threadId:ownerId}),
        messageId:draft.source.messageId,version:draft.source.version,action:draft.action,
        content:draft.action === "edit" ? draft.text.trim() : undefined,
        fresh,
      });
      dialog.current?.close();
      await onRevised(result.removed ?? []);
    } catch (cause) {
      setError(problem(cause));
    } finally {
      setBusy(false);
    }
  };
  if (!turn && !draft) return null;
  const editing = draft?.action === "edit";
  const label = editing ? "编辑后重发" : "撤回上一轮";
  return <>
    {turn?.editable && <button type="button" onClick={()=>open("edit")}
      title="编辑后重发" aria-label="编辑后重发" aria-haspopup="dialog"><Pencil size={14}/></button>}
    {turn && <button type="button" onClick={()=>open("withdraw")}
      title="撤回上一轮" aria-label="撤回上一轮" aria-haspopup="dialog"><Undo2 size={14}/></button>}
    {createPortal(<dialog ref={dialog} className="modal turn-dialog" aria-label={label}
      onCancel={event=>{ if (busy) event.preventDefault(); }} onClose={()=>setDraft(undefined)}>
      <div className="modal-head">
        <h3>{label}</h3>
        <button type="button" disabled={busy} className="icon-btn-subtle" aria-label="关闭"
          onClick={()=>dialog.current?.close()}><X size={16}/></button>
      </div>
      <div className="modal-body">
        {editing && draft ? <>
          <textarea autoFocus aria-label="编辑上一条消息" value={draft.text} disabled={busy} rows={6}
            onChange={event=>setDraft({...draft,text:event.target.value})}/>
          <p>仅重发框内文字，当前输入草稿和附件会保留。</p>
          {kind==="group" && <p>按编辑后的 @ 点名重新发送，成员仍可使用当前授权的工具。{(fresh || draft.source.fresh) && "本次跳过群记忆。"}</p>}
        </> : <>
          <p>确认撤回这条消息和本轮所有回复？</p>
          <blockquote>{draft?.text || "图片消息"}</blockquote>
          {draft && !draft.source.editable && <p>涉及附件或特殊上下文。如需重发，请重新选择发送内容。</p>}
        </>}
        <p>原消息和回复将保留在本机供查阅，不再作为对话历史发送。涉及的原生会话将断开续聊，可能需要补充早前上下文。</p>
        <p>不会删除其他应用里的消息、恢复文件或撤销已经执行的操作。</p>
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="modal-foot">
        <button type="button" disabled={busy} onClick={()=>dialog.current?.close()}>取消</button>
        <button type="button" className="primary" disabled={busy || editing && !draft?.text.trim()}
          onClick={()=>void submit()}>{busy?"处理中…":editing?"确认重发":"确认撤回"}</button>
      </div>
    </dialog>,document.body)}
  </>;
}

export function RevisedTurn({kind,ownerId,messageId,label}:Owner & {messageId:string; label:string}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [messages,setMessages] = useState<OriginalMessage[]>();
  const [error,setError] = useState("");
  const open = async () => {
    dialog.current?.showModal();
    setError("");
    try { setMessages((await window.relay.originalTurn({kind,ownerId,messageId})).messages); }
    catch (cause) { setError(problem(cause)); }
  };
  return <>
    <div className="turn-marker">{label}
      <button type="button" aria-haspopup="dialog" onClick={()=>void open()}>查看原记录</button>
    </div>
    {createPortal(<dialog ref={dialog} className="modal wide turn-dialog" aria-label="原始对话记录"
      onClose={()=>setMessages(undefined)}>
      <div className="modal-head">
        <h3>原始对话记录</h3>
        <button type="button" className="icon-btn-subtle" aria-label="关闭"
          onClick={()=>dialog.current?.close()}><X size={16}/></button>
      </div>
      <div className="modal-body">
        {error ? <p role="alert">{error}</p> : !messages ? <p role="status">正在读取…</p> : messages.map(message=>
          <section key={message.id}>
            <div className="msg-head agent">
              <strong>{message.role==="user"?"你":message.role==="system"?"Relay":message.name || "Agent"}</strong>
              {["assistant","agent"].includes(message.role) &&
                <AgentInputButton kind={kind} ownerId={ownerId} messageId={message.id}/>}
            </div>
            <pre>{message.content}</pre>
            {message.imageCount>0 && <p>原消息包含 {message.imageCount} 张图片</p>}
            {message.error && <p role="alert">{message.error}</p>}
          </section>)}
      </div>
    </dialog>,document.body)}
  </>;
}
