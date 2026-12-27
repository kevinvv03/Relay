import { Check, Copy, TextSearch, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { agentKindLabels, type AgentInput, type AgentInputRequest, type AgentKind } from "./model";
import "./agentInput.css";

type Part = AgentInput["messages"][number];
const roles = {
  system: "系统指令",
  developer: "开发者指令",
  user: "用户输入",
  assistant: "助手回复",
  schema: "输出格式约束",
};

function heading(part: Part) {
  return roles[part.role] + (part.imageCount ? " · 图片 " + part.imageCount + " 张" : "");
}

export function inputText(input: AgentInput) {
  return input.messages.map(part =>
    "【" + heading(part) + "】\n" + part.content,
  ).join("\n\n");
}

export function InputDetails({ input }: { input: AgentInput | null }) {
  if (!input?.messages.length) {
    return <p role="status">这条回复没有可用的输入记录。旧消息或未发起调用的消息可能没有记录。</p>;
  }
  const name = Object.hasOwn(agentKindLabels, input.agentKind)
    ? agentKindLabels[input.agentKind as AgentKind] : "其他连接";
  return <>
    <div className="agent-input-meta">
      <strong>{name}</strong>
      {input.model && <span>{input.model}</span>}
      {input.resumed && <span>续聊</span>}
      <span>{input.redacted ? "已脱敏" : "未脱敏"}</span>
    </div>
    <p>仅展示 Relay 本次调用的输入，无法确认模型是否收到。不含宿主自行添加的历史和上下文，图片仅显示数量。分享前请核对敏感信息。</p>
    {input.messages.map((part, index) => (
      <section key={index} className="agent-input-part" data-role={part.role}>
        <h4>{heading(part)} <span lang="en">{part.role}</span></h4>
        {part.content && <pre>{part.content}</pre>}
      </section>
    ))}
  </>;
}

function InputDialog({ kind, ownerId, messageId, close }: AgentInputRequest & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [input, setInput] = useState<AgentInput | null>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [copy, setCopy] = useState<"done" | "failed">();

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    let current = true;
    window.relay.agentInput({ kind, ownerId, messageId }).then(
      result => { if (current) setInput(result.input); },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [kind, ownerId, messageId, retry]);

  const copyAll = async () => {
    if (!input) return;
    try {
      await navigator.clipboard.writeText(inputText(input));
      setCopy("done");
    } catch {
      setCopy("failed");
    }
  };

  return createPortal(
    <dialog className="modal wide agent-input" aria-label="查看输入" ref={dialog} onClose={close}>
      <div className="modal-head">
        <h3>查看输入</h3>
        <div className="actions">
          {!!input?.messages.length && <button type="button" onClick={() => void copyAll()} aria-live="polite">
            {copy === "done" ? <><Check size={14} />已复制</> : <><Copy size={14} />复制全部</>}
          </button>}
          <button type="button" className="icon-btn-subtle" aria-label="关闭输入" onClick={() => dialog.current?.close()}>
            <X size={17} />
          </button>
        </div>
      </div>
      {copy === "failed" && <p role="alert">复制失败，请手动选择文字复制。</p>}
      <div className="modal-body" role="region" tabIndex={0} aria-label="调用输入">
        {failed ? <div role="alert">
          读取输入失败。<button type="button" onClick={() => { setFailed(false); setRetry(n => n + 1); }}>重试</button>
        </div> : input === undefined ? <p role="status">正在读取输入…</p> : <InputDetails input={input} />}
      </div>
    </dialog>,
    document.body,
  );
}

export function AgentInputButton(props: AgentInputRequest) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="agent-input-trigger" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <TextSearch size={13} />查看输入
    </button>
    {open && <InputDialog {...props} close={() => setOpen(false)} />}
  </>;
}
