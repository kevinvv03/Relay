import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, MessagesSquare, ScanSearch, Wrench, UsersRound } from "lucide-react";
import type { ChatMode } from "./model";

const modeIcons = { chat:MessagesSquare, review_once:ScanSearch, repair_review:Wrench, team:UsersRound };
export const MODE_OPTIONS: {
  id: ChatMode;
  label: string;
  desc: string;
}[] = [
  { id: "chat", label: "对话", desc: "@ 成员回复，按角色权限执行" },
  { id: "review_once", label: "仅审查", desc: "预览当前改动，由审查者只读核对" },
  { id: "repair_review", label: "修复与复审", desc: "在独立工作树修复，交接审查并自动返修" },
  { id: "team", label: "团队协作", desc: "逐一讨论，或由 Leader 分工复核。可 @ 其他成员负责" },
];

export function CollaborationModeSelector({
  value,
  onChange,
}: {
  value: ChatMode;
  onChange: (mode: ChatMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); }
      if (["ArrowDown","ArrowUp","Home","End"].includes(e.key)) {
        const buttons = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
        if (!buttons.length || !rootRef.current?.contains(document.activeElement)) return;
        e.preventDefault();
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length-1 :
          (i + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    };
    rootRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = MODE_OPTIONS.find((m) => m.id === value) ?? MODE_OPTIONS[0]!;

  const Icon = modeIcons[current.id];
  return (
    <div className="mode-dropdown" ref={rootRef} onBlur={event=>{
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button
        type="button"
        ref={trigger}
        className="mode-trigger"
        title={current.desc}
        onKeyDown={e=>{if(!open && ["ArrowDown","ArrowUp"].includes(e.key)){e.preventDefault();setOpen(true);}}}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon size={15} /><span>{current.label}</span>
        <ChevronDown size={14} className={open ? "rotated" : undefined} />
      </button>

      {open && (
        <div className="mode-menu" role="listbox" aria-label="协作模式">
          {MODE_OPTIONS.map((opt) => {
            const ItemIcon = modeIcons[opt.id];
            return (
            <button
              type="button"
              key={opt.id}
              role="option"
              aria-selected={opt.id === value}
              className={`mode-menu-item ${opt.id === value ? "active" : ""}`.trim()}
              onClick={() => {
                onChange(opt.id);
                trigger.current?.focus();
                setOpen(false);
              }}
            >
              <ItemIcon size={17} />
              <div className="mode-menu-copy">
                <b>{opt.label}</b>
                <small>{opt.desc}</small>
              </div>
              {opt.id === value && <Check size={15} className="mode-check" />}
            </button>
          );})}
        </div>
      )}
    </div>
  );
}
