import { useEffect, useRef, useState } from "react";
import { ScanSearch } from "lucide-react";

type Item = Awaited<ReturnType<Window["relay"]["nextReview"]>>["item"];
export function ReviewInbox() {
  const [item,setItem] = useState<Item>(null);
  const [sections,setSections] = useState<string[]>([]);
  const [error,setError] = useState("");
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    let live=true;
    const refresh = () => window.relay.nextReview().then(res=>{
      if (live) setItem(res.item);
    }).catch(()=>{ /* retry on next poll */ });
    void refresh();
    const timer = setInterval(refresh,2500);
    return ()=>{ live=false; clearInterval(timer); };
  },[]);
  if (!item) return null;
  const pending = item.state === "pending";
  const running = item.state === "running";
  const open = async () => {
    setError("");
    setSections([]);
    ref.current?.showModal();
    if (!pending) return;
    try { setSections((await window.relay.reviewScope(item.id)).sections); }
    catch(e) { setError(String(e)); }
  };
  const respond = async (approve:boolean) => {
    try {
      if (approve) {
        const chosen = [...(ref.current?.querySelectorAll<HTMLInputElement>("input:checked") ?? [])].map(el=>Number(el.value));
        if (!chosen.length) throw new Error("请选择审查片段");
        await window.relay.approveReview(item.id,chosen);
      } else await window.relay.closeReview(item.id);
      ref.current?.close();
      setItem((await window.relay.nextReview()).item);
    } catch(e) { setError(String(e)); }
  };
  return <>
    <button className="inbox-trigger" onClick={()=>void open()}>
      <ScanSearch size={16}/>{pending?"核对外部审查请求":running?"Codex 审查中":"查看审查回执"}
    </button>
    <dialog ref={ref} className="review-preview">
      <h3>{pending?"允许 Codex 只读审查所选片段？":running?"正在审查":"审查回执"}</h3>
      <p>{item.workspace}</p><p>{item.requirement}</p>
      {pending && <div className="scope-list">
        {sections.map((section,index)=><label key={index} className="scope-row">
          <input type="checkbox" value={index} aria-label={"分享片段 "+(index+1)} defaultChecked/>
          <pre>{section}</pre>
        </label>)}
      </div>}
      {item.report && <pre>{item.report}</pre>}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button onClick={()=>ref.current?.close()}>稍后</button>
        <button onClick={()=>void respond(false)}>{pending?"拒绝":running?"停止审查":"标为已读"}</button>
        {pending && <button className="primary" disabled={!sections.length} onClick={()=>void respond(true)}>确认并审查</button>}
      </div>
    </dialog>
  </>;
}
