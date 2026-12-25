import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { ChatMode } from "./model";

export const MODE_OPTIONS: {
  id: ChatMode;
  label: string;
  desc: string;
}[] = [
  { id: "chat", label: "普通对话", desc: "@ 点名触发回复" },
  { id: "repair_review", label: "修复并审查", desc: "开发修改后自动交接审查" },
  { id: "team", label: "团队协作", desc: "Leader 拆解派单，汇总成员结果" },
  { id: "review_once", label: "只审一次", desc: "只读审查，不修改代码" },
];

export function CollaborationModeSelector({
  value,
  onChange,
}: {
  value: ChatMode;
  onChange: (mode: ChatMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = MODE_OPTIONS.find((m) => m.id === value) ?? MODE_OPTIONS[0]!;

  return (
    <div className="mode-dropdown" ref={rootRef}>
      <button
        type="button"
        className="mode-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{current.label}</span>
        <ChevronDown size={14} className={open ? "rotated" : undefined} />
      </button>

      {open && (
        <div className="mode-menu" role="listbox" aria-label="协作模式">
          {MODE_OPTIONS.map((opt) => (
            <button
              type="button"
              key={opt.id}
              role="option"
              aria-selected={opt.id === value}
              className={`mode-menu-item ${opt.id === value ? "active" : ""}`.trim()}
              onClick={() => {
                onChange(opt.id);
                setOpen(false);
              }}
            >
              <div className="mode-menu-copy">
                <b>{opt.label}</b>
                <small>{opt.desc}</small>
              </div>
              {opt.id === value && <Check size={15} className="mode-check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
