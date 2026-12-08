import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  dot?: string;
}

interface CustomSelectProps<T extends string> {
  value: T;
  options: SelectOption<T>[];
  onChange: (v: T) => void;
  ariaLabel: string;
  className?: string;
  compact?: boolean;
}

export function CustomSelect<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className = "",
  compact = false,
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const update = () => {
      if (btnRef.current) setRect(btnRef.current.getBoundingClientRect());
    };
    update();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btnRef.current?.contains(t) && !menuRef.current?.contains(t)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  const menuTop = rect
    ? rect.bottom + 220 > window.innerHeight
      ? Math.max(8, rect.top - Math.min(240, options.length * 36 + 12) - 6)
      : rect.bottom + 6
    : 0;
  const menuLeft = rect
    ? Math.min(rect.left, window.innerWidth - Math.max(rect.width, 152) - 10)
    : 0;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex items-center justify-between gap-2 rounded-xl border border-[var(--hairline-strong)] bg-[var(--glass-surface-soft)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] transition-colors whitespace-nowrap cursor-pointer ${
          compact ? "h-8 px-2.5 text-[12px]" : "h-9 px-3 text-[13px]"
        } ${className}`}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
          {selected?.dot && (
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ background: selected.dot }}
            />
          )}
          <span className="truncate">{selected?.label}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>
      {open &&
        rect &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            className="lg-popover anim-fade-up fixed z-[999] rounded-xl p-1.5 min-w-[152px] max-h-[240px] overflow-y-auto glass-scroll"
            style={{
              top: menuTop,
              left: menuLeft,
              width: Math.max(rect.width, 152),
            }}
          >
            {options.map((o) => {
              const active = o.value === value;
              return (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onChange(o.value);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[13px] text-left transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)] font-semibold"
                      : "text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span className="inline-flex items-center gap-2 truncate">
                    {o.dot && (
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ background: o.dot }}
                      />
                    )}
                    <span className="truncate">{o.label}</span>
                  </span>
                  {active && <Check className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
