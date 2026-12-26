import { retainedScope, ScopeList } from "./ScopeList";
import { useEffect, useRef, useState } from "react";
import { ScanSearch } from "lucide-react";

type Item = Awaited<ReturnType<Window["relay"]["nextReview"]>>["item"];
export function ReviewInbox() {
  const [item,setItem] = useState<Item>(null);
  const [sections,setSections] = useState<string[]>([]);
  const [chosen, setChosen] = useState<number[]>([]);
  const [error,setError] = useState("");
  const revision = useRef(0);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    let live=true;
    const refresh = () => window.relay.nextReview().then(res=>{
      if (live && !ref.current?.open) setItem(res.item);
    }).catch(()=>{ /* retry on next poll */ });
    void refresh();
    const timer = setInterval(refresh,2500);
    return ()=>{ live=false; clearInterval(timer); };
  },[]);
  if (!item) return null;
  const pending = item.state === "pending";
  const running = item.state === "running";
  const open = async () => {
    const version = ++revision.current;
    setError("");
    setSections([]);
    setChosen([]);
    ref.current?.showModal();
    if (!pending) return;
    try {
      const { sections } = await window.relay.reviewScope(item.id);
      if (version !== revision.current || !ref.current?.open) return;
      setSections(sections);
      setChosen(retainedScope(sections));
    }
    catch(e) { if (version === revision.current) setError(String(e).replace(/^.*Error: /, "")); }
  };
  const respond = async (approve:boolean) => {
    try {
      if (approve) {
        if (!chosen.length) throw new Error("请选择审查片段");
        await window.relay.approveReview(item.id,chosen);
      } else await window.relay.closeReview(item.id);
      ref.current?.close();
      setItem((await window.relay.nextReview()).item);
    } catch(e) { setError(String(e).replace(/^.*Error: /, "")); }
  };
  return <>
    <button className="inbox-trigger" onClick={()=>void open()}>
      <ScanSearch size={16}/>{pending?"核对外部审查请求":running?"Codex 审查中":"查看审查回执"}
    </button>
    <dialog ref={ref} className="review-preview">
      <h3>{pending?"允许 Codex 只读审查所选片段？":running?"正在审查":"审查回执"}</h3>
      <p>{item.workspace}</p><p>{item.requirement}</p>
      {pending && <ScopeList sections={sections} selected={chosen} onChange={setChosen} />}
      {item.report && <pre>{item.report}</pre>}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button onClick={()=>ref.current?.close()}>稍后</button>
        <button onClick={()=>void respond(false)}>{pending?"拒绝":running?"停止审查":"标为已读"}</button>
        {pending && <button className="primary" disabled={!chosen.length} onClick={()=>void respond(true)}>确认并审查</button>}
      </div>
    </dialog>
  </>;
}
