import { useId, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { ProviderBrandAvatar, resolveProviderBrand } from "./providerIcons";

export function ModelSelector({
  models,
  value,
  providerEndpoint,
  providerName,
  disabled = false,
  onChange,
}: {
  models: string[];
  value: string;
  providerEndpoint?: string;
  providerName?: string;
  disabled?: boolean;
  onChange: (model: string) => void;
}) {
  const listId = useId();
  const [index, setIndex] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const hasBrand = resolveProviderBrand(providerEndpoint, providerName) !== null;
  const showSearch = models.length >= 5;

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return models;
    return models.filter((m) => m.toLowerCase().includes(q));
  }, [models, filter]);

  useEffect(() => {
    if (!open) return;
    if (showSearch) {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
    const onDocClick = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && !e.isComposing && e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, showSearch]);

  useEffect(() => {
    if (open) document.getElementById(listId + "-" + index)?.scrollIntoView({ block: "nearest" });
  }, [open, listId, index, filtered]);

  if (models.length === 0) return null;

  const current = value || models[0]!;

  return (
    <div className="model-dropdown" ref={rootRef} onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }} onKeyDown={e => {
      if (e.nativeEvent.isComposing) return;
      if (!open) {
        if (!disabled && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          e.preventDefault();
          setFilter("");
          setIndex(Math.max(0, models.indexOf(current)));
          setOpen(true);
        }
        return;
      }
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Enter") {
          const chosen = filtered[index];
          if (!chosen) return;
          onChange(chosen);
        }
        setOpen(false);
        trigger.current?.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (filtered.length) setIndex(i => (i + (e.key === "ArrowDown" ? 1 : -1) + filtered.length) % filtered.length);
      }
    }}>
      <button
        type="button"
        className={`model-trigger ${open ? "open" : ""}`.trim()}
        ref={trigger}
        aria-haspopup="listbox"
        aria-controls={open ? listId : undefined}
        aria-expanded={open}
        aria-label="切换模型"
        title={`当前模型：${current}`}
        disabled={disabled}
        onClick={() => {
          setOpen((v) => !v);
          setFilter("");
          setIndex(Math.max(0, models.indexOf(current)));
        }}
      >
        {hasBrand && (
          <ProviderBrandAvatar
            endpoint={providerEndpoint}
            name={providerName}
            size={16}
          />
        )}
        <span className="model-trigger-label">{current}</span>
        <ChevronDown size={13} className={open ? "rotated" : undefined} />
      </button>

      {open && (
        <div className="model-menu">
          {showSearch && (
            <div className="model-menu-search">
              <Search size={13} />
              <input
                ref={searchRef}
                value={filter}
                placeholder="筛选模型…"
                role="combobox"
                aria-expanded="true"
                aria-label="筛选模型"
                aria-controls={listId}
                aria-activedescendant={filtered[index] ? listId + "-" + index : undefined}
                onChange={(e) => { setFilter(e.target.value); setIndex(0); }}
              />
            </div>
          )}
          <div className="model-menu-list scroll" id={listId} role="listbox" aria-label="选择模型">
            {filtered.map((m, i) => {
              const active = m === current;
              return (
                <button
                  type="button"
                  key={m}
                  role="option"
                  id={listId + "-" + i}
                  title={m}
                  tabIndex={-1}
                  data-highlighted={index === i}
                  onMouseMove={() => setIndex(i)}
                  aria-selected={active}
                  className={`model-menu-item ${active ? "active" : ""}`.trim()}
                  onClick={() => {
                    onChange(m);
                    trigger.current?.focus();
                    setOpen(false);
                  }}
                >
                  <span className="model-menu-name">{m}</span>
                  {active && <Check size={14} className="mode-check" />}
                </button>
              );
            })}
            {filtered.length === 0 && (
              <div className="model-menu-empty">无匹配模型</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
