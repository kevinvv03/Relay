import {
  Archive, ArchiveRestore, Copy, Eraser, MoreHorizontal, Pencil, Pin, PinOff, SlidersHorizontal, Trash2, X,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Conversation, ConversationAction, ConversationPreview, ConversationRequest } from "./model";

const labels = {
  rename: "重命名", archive: "归档", restore: "恢复", delete: "删除",
  clear: "清空历史", instructions: "会话指令",
};
const icons = {rename:Pencil, archive:Archive, restore:ArchiveRestore, delete:Trash2,
  clear:Eraser, instructions:SlidersHorizontal};
type Position = {x:number;y:number};
type Selection = {item:Conversation;action:ConversationAction};

export function ConversationRow({item, selected, pinned, pin, duplicate, busy, choose, children}: {
  item:Conversation; selected?:boolean; pinned?:boolean; pin?:()=>void; duplicate?:()=>void;
  busy:boolean; choose:(selection:Selection)=>void; children:ReactNode;
}) {
  const [position,setPosition] = useState<Position>();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = () => {
    setPosition(undefined);
    trigger.current?.focus({preventScroll:true});
  };
  const toggle = () => {
    const rect = trigger.current!.getBoundingClientRect();
    setPosition(position ? undefined : {x:rect.left,y:rect.bottom+4});
  };
  useLayoutEffect(()=>{
    if (!position) return;
    const el = menu.current!;
    el.style.left = Math.max(8,Math.min(position.x,innerWidth-el.offsetWidth-8))+"px";
    el.style.top = Math.max(8,Math.min(position.y,innerHeight-el.offsetHeight-8))+"px";
    el.querySelector("button")?.focus({preventScroll:true});
    const dismiss = (e:Event) => {
      const target = e.target as Node;
      if (!el.contains(target) && !trigger.current?.contains(target)) setPosition(undefined);
    };
    const hide = () => setPosition(undefined);
    document.addEventListener("pointerdown",dismiss,true);
    document.addEventListener("focusin",dismiss,true);
    window.addEventListener("resize",hide);
    window.addEventListener("blur",hide);
    return ()=>{
      document.removeEventListener("pointerdown",dismiss,true);
      document.removeEventListener("focusin",dismiss,true);
      window.removeEventListener("resize",hide);
      window.removeEventListener("blur",hide);
    };
  },[position]);
  const actions:ConversationAction[] = item.archivedAt ? ["restore","delete"] :
    item.kind === "direct" ? ["rename","instructions","archive","clear","delete"] :
      ["rename","archive","delete"];
  const PinIcon = pinned ? PinOff : Pin;
  return <div className={["conv-item-wrap",selected && "selected",pinned && "pinned"].filter(Boolean).join(" ")}
    onContextMenu={e=>{
      e.preventDefault();
      if (!busy && !menu.current?.contains(e.target as Node)) setPosition({x:e.clientX,y:e.clientY});
    }}
    onKeyDown={e=>{
      if (!busy && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
        e.preventDefault();
        toggle();
      }
    }}>
    {children}
    <button type="button" ref={trigger} className="conv-more-btn" title="会话操作"
      aria-label={"会话操作 " + item.title} aria-haspopup="menu" aria-expanded={Boolean(position)}
      aria-controls={position ? id : undefined} disabled={busy} onClick={toggle}>
      <MoreHorizontal size={16} />
    </button>
    {position && createPortal(<div role="menu" id={id} ref={menu} className="conversation-menu"
      aria-label={item.title} onKeyDown={e=>{
        const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "Escape" || e.key === "Tab") {
          if (e.key === "Escape") e.preventDefault();
          e.stopPropagation();
          close();
        } else if (["ArrowDown","ArrowUp","Home","End"].includes(e.key)) {
          e.preventDefault();
          const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length-1 :
            (index+(e.key==="ArrowDown" ? 1 : -1)+buttons.length)%buttons.length;
          buttons[next].focus();
        }
      }}>
      {pin && <button type="button" role="menuitem" tabIndex={-1} onClick={()=>{close();pin();}}>
        <PinIcon size={15} />{pinned ? "取消置顶" : "置顶"}
      </button>}
      {duplicate && <button type="button" role="menuitem" tabIndex={-1} onClick={()=>{close();duplicate();}}>
        <Copy size={15} />复制群聊
      </button>}
      {actions.map(action=>{
        const Icon = icons[action];
        return <button key={action} type="button" role="menuitem" tabIndex={-1}
          className={action==="delete" ? "danger" : ""}
          onClick={()=>{close();choose({item,action});}}>
          <Icon size={15} />{labels[action]}
        </button>;
      })}
    </div>,document.body)}
  </div>;
}

const instructions = {
  archive:"保留聊天记录，可从「已归档」恢复。",
  restore:"会话将回到原列表。",
  delete:"永久删除这段聊天和全部消息，不影响项目文件。",
  clear:"永久清空消息，保留会话指令。下次将重新开始对话。",
  instructions:"仅对之后的私聊生效。原记录保留，下次可能会新开对话。",
};

export function ConversationDialog({selection,close,changed}: {
  selection:Selection; close:()=>void; changed:(request:ConversationRequest)=>void;
}) {
  const {action,item:{kind,id,title}} = selection;
  const [preview,setPreview] = useState<ConversationPreview>();
  const [value,setValue] = useState("");
  const [sync,setSync] = useState(false);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState("");
  const [retry,setRetry] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
  const editor = action === "rename" || action === "instructions";
  const canSync = action === "archive" || action === "restore" || action === "delete";
  const destructive = action === "delete" || action === "clear";
  const group = kind === "group";
  const verb = labels[action];
  const clean = (err:unknown) => String(err).replace(/^.*Error: /,"");
  useEffect(()=>{
    const el = dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    let disposed = false;
    window.relay.conversationPreview({kind,id,action}).then(result=>{
      if (disposed) return;
      setPreview(result);
      setValue(action === "rename" ? result.title : result.instructions ?? "");
      requestAnimationFrame(()=>{
        const field = dialog.current?.querySelector<HTMLInputElement>("input[type=text],textarea");
        if (field) { field.focus(); if (action==="rename") field.select(); }
        else dialog.current?.querySelector<HTMLButtonElement>(".actions button")?.focus();
      });
    }).catch(e=>{if (!disposed) setError(clean(e));});
    return ()=>{disposed=true;};
  },[kind,id,action,retry]);
  const submit = async () => {
    if (!preview || saving) return;
    setSaving(true);
    try {
      await window.relay.changeConversation({kind,id,action,version:preview.version,sync,value});
      close();
      changed({kind,id,action});
    } catch (err) {
      setSaving(false);
      setError(clean(err));
      setPreview(undefined);
      setSync(false);
    }
  };
  return createPortal(<dialog ref={dialog} className="modal conversation-dialog"
    aria-labelledby={label} onCancel={e=>{e.preventDefault();if (!saving) close();}}>
    <div className="modal-head">
      <h3 id={label}>{verb}{canSync || action==="rename" ? (group ? "群聊" : "私聊") : ""}</h3>
      <button type="button" className="icon-btn-subtle" aria-label="关闭" disabled={saving} onClick={close}>
        <X size={16}/>
      </button>
    </div>
    <form className="modal-body" onSubmit={e=>{e.preventDefault();void submit();}}>
      {action !== "rename" && <><b>{preview?.title ?? title}</b><p>{instructions[action]}</p></>}
      {error && <p role="alert">{error}</p>}
      {!preview && !error && <p role="status">正在核对会话…</p>}
      {preview && editor && (action === "rename" ?
        <input aria-label="新名称" type="text" required value={value} disabled={saving} maxLength={group ? 120 : 80}
          onChange={e=>setValue(e.target.value)} /> :
        <textarea rows={5} maxLength={8000} aria-label="会话指令" value={value} disabled={saving}
          placeholder="例如，先给出结论，再列出依据。" onChange={e=>setValue(e.target.value)} />)}
      {preview && canSync && <div className="conversation-sync">
        {preview.eligible.length > 0 && <>
          <label><input type="checkbox" checked={sync}
            disabled={saving} onChange={e=>setSync(e.target.checked)} />
            同时在 Codex {verb}关联会话（{preview.eligible.length}）
          </label>
          {sync && <small>{preview.eligible.join("、")}
            {action === "archive" && "。子会话也将尝试归档。"}
            {action === "delete" && "。这些会话及其子会话将被永久删除。"}
          </small>}
          {!sync && action === "restore" && <small>仅恢复到 Relay 时，已归档的 Codex 会话将不再续聊。</small>}
        </>}
        {preview.excluded.length > 0 && <details>
          <summary>仅在 Relay {verb}{group && `（${preview.excluded.length} 位成员）`}</summary>
          <small>{preview.excluded.join("\n")}</small>
        </details>}
      </div>}
      <div className="actions">
        <button type="button" disabled={saving} onClick={close}>取消</button>
        {error ? <button type="button" onClick={()=>{setError("");setRetry(n=>n+1);}}>重新核对</button> :
          <button type="submit" className={destructive ? "confirm-danger" : "primary"}
            disabled={!preview || saving || (action==="rename" && !value.trim())}>
            {saving ? "处理中…" : editor ? "保存" : action==="clear" ? "确认清空" : "确认"+verb}
          </button>}
      </div>
    </form>
  </dialog>,document.body);
}
