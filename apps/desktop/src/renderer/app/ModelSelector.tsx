import { useEffect, useMemo, useRef, useState } from "react";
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
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, showSearch]);

  if (models.length === 0) return null;

  const current = value || models[0]!;

  return (
    <div className="model-dropdown" ref={rootRef}>
      <button
        type="button"
        className={`model-trigger ${open ? "open" : ""}`.trim()}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="切换模型"
        title={`当前模型：${current}`}
        disabled={disabled}
        onClick={() => {
          setOpen((v) => !v);
          setFilter("");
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
        <div className="model-menu" role="listbox" aria-label="选择模型">
          {showSearch && (
            <div className="model-menu-search">
              <Search size={13} />
              <input
                ref={searchRef}
                value={filter}
                placeholder="筛选模型…"
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>
          )}
          <div className="model-menu-list scroll">
            {filtered.map((m) => {
              const active = m === current;
              return (
                <button
                  type="button"
                  key={m}
                  role="option"
                  aria-selected={active}
                  className={`model-menu-item ${active ? "active" : ""}`.trim()}
                  onClick={() => {
                    onChange(m);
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
