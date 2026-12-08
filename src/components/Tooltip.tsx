import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface TooltipProps {
  label: string;
  shortcut?: string;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  delay?: number;
  disabled?: boolean;
}

/**
 * Precision frosted micro-tooltip rendered via body Portal with viewport-edge clamping.
 * Suppresses cleanly when trigger popover is open or after click focus.
 */
export function Tooltip({
  label,
  shortcut,
  children,
  side = "bottom",
  delay = 160,
  disabled = false,
}: TooltipProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number; ready: boolean }>({
    left: -9999,
    top: -9999,
    ready: false,
  });
  const timer = useRef<number | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  const clearTimer = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };

  const show = () => {
    if (disabled) return;
    clearTimer();
    timer.current = window.setTimeout(() => {
      setOpen(true);
    }, delay);
  };

  const hide = () => {
    clearTimer();
    setOpen(false);
    setCoords((c) => (c.ready ? { ...c, ready: false } : c));
  };

  useEffect(() => {
    if (disabled) hide();
  }, [disabled]);

  useEffect(() => () => clearTimer(), []);

  useLayoutEffect(() => {
    if (!open || !wrapRef.current || !tipRef.current) return;
    const anchor = wrapRef.current.getBoundingClientRect();
    const tip = tipRef.current.getBoundingClientRect();
    const gap = 8;
    const margin = 10;

    let left = 0;
    let top = 0;

    if (side === "right") {
      left = anchor.right + gap;
      top = anchor.top + (anchor.height - tip.height) / 2;
      if (left + tip.width > window.innerWidth - margin) {
        left = anchor.left - tip.width - gap;
      }
    } else if (side === "left") {
      left = anchor.left - tip.width - gap;
      top = anchor.top + (anchor.height - tip.height) / 2;
      if (left < margin) {
        left = anchor.right + gap;
      }
    } else if (side === "top") {
      left = anchor.left + (anchor.width - tip.width) / 2;
      top = anchor.top - tip.height - gap;
      if (top < margin) {
        top = anchor.bottom + gap;
      }
    } else {
      left = anchor.left + (anchor.width - tip.width) / 2;
      top = anchor.bottom + gap;
      if (top + tip.height > window.innerHeight - margin) {
        top = anchor.top - tip.height - gap;
      }
    }

    left = Math.max(margin, Math.min(window.innerWidth - tip.width - margin, left));
    top = Math.max(margin, Math.min(window.innerHeight - tip.height - margin, top));
    setCoords({ left: Math.round(left), top: Math.round(top), ready: true });
  }, [open, side, label, shortcut]);

  return (
    <span
      ref={wrapRef}
      className="inline-flex items-center"
      onMouseEnter={show}
      onMouseLeave={hide}
      onMouseDown={hide}
      onFocus={(e) => {
        if ((e.target as HTMLElement)?.matches?.(":focus-visible")) show();
      }}
      onBlur={hide}
    >
      {children}
      {open &&
        !disabled &&
        createPortal(
          <div
            ref={tipRef}
            role="tooltip"
            className="lg-popover anim-tip fixed z-[2000] pointer-events-none px-2.5 py-1.5 rounded-[10px] text-[11.5px] font-medium leading-none text-[var(--text-primary)] whitespace-nowrap inline-flex items-center gap-2 shadow-[0_12px_28px_-10px_rgba(0,0,0,0.48)]"
            style={{
              left: coords.left,
              top: coords.top,
              opacity: coords.ready ? undefined : 0,
            }}
          >
            <span>{label}</span>
            {shortcut && (
              <kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded-[5px] bg-[var(--glass-surface-hover)] border border-[var(--hairline-strong)] text-[var(--text-secondary)]">
                {shortcut}
              </kbd>
            )}
          </div>,
          document.body,
        )}
    </span>
  );
}
