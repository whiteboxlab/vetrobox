import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Copy } from "lucide-react";

export interface CopyPromptButtonProps {
  /** Exact text copied to clipboard */
  text: string;
  /** Visible button label (explicit about what is being copied) */
  label: string;
  /** Short human description shown in hover preview header ("将复制：<summary>") */
  summary: string;
  /** Optional custom preview snippet; defaults to trimmed first lines of `text` */
  preview?: string;
  /** Visual variant */
  variant?: "primary" | "subtle" | "ghost";
  /** Optional custom icon (defaults to Copy) */
  icon?: ReactNode;
  /** Extra button className */
  className?: string;
  /** Tooltip/preview placement side */
  side?: "top" | "bottom" | "left" | "right";
  /** Callback after copy succeeds */
  onCopied?: (msg: string) => void;
  /** Callback if clipboard API fails */
  onError?: (msg: string) => void;
  disabled?: boolean;
}

export function buildCopyPreviewSnippet(text: string, maxLines = 5, maxChars = 240): string {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";
  const lines = normalized.split("\n").slice(0, maxLines);
  let joined = lines.join("\n");
  const truncatedByLines = normalized.split("\n").length > maxLines;
  if (joined.length > maxChars) {
    joined = `${joined.slice(0, maxChars).trimEnd()}…`;
  } else if (truncatedByLines) {
    joined = `${joined}\n…`;
  }
  return joined;
}

/**
 * Copy button with explicit label and viewport-clamped hover preview popover.
 * Guarantees users always know what will be copied before clicking,
 * and surfaces clipboard failures visibly instead of swallowing errors.
 */
export function CopyPromptButton({
  text,
  label,
  summary,
  preview,
  variant = "subtle",
  icon,
  className = "",
  side = "top",
  onCopied,
  onError,
  disabled = false,
}: CopyPromptButtonProps) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number; ready: boolean }>({
    left: -9999,
    top: -9999,
    ready: false,
  });
  const wrapRef = useRef<HTMLSpanElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<number | null>(null);
  const copiedTimer = useRef<number | null>(null);

  const clearHoverTimer = () => {
    if (hoverTimer.current !== null) {
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearHoverTimer();
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    };
  }, []);

  const showPreview = () => {
    if (disabled) return;
    clearHoverTimer();
    hoverTimer.current = window.setTimeout(() => setOpen(true), 180);
  };

  const hidePreview = () => {
    clearHoverTimer();
    setOpen(false);
    setCoords((c) => (c.ready ? { ...c, ready: false } : c));
  };

  useLayoutEffect(() => {
    if (!open || !wrapRef.current || !popRef.current) return;
    const anchor = wrapRef.current.getBoundingClientRect();
    const pop = popRef.current.getBoundingClientRect();
    const gap = 8;
    const margin = 12;

    let left = anchor.left + (anchor.width - pop.width) / 2;
    let top = anchor.top - pop.height - gap;

    if (side === "bottom" || (side === "top" && top < margin)) {
      top = anchor.bottom + gap;
      if (top + pop.height > window.innerHeight - margin) {
        top = Math.max(margin, anchor.top - pop.height - gap);
      }
    } else if (side === "right") {
      left = anchor.right + gap;
      top = anchor.top + (anchor.height - pop.height) / 2;
      if (left + pop.width > window.innerWidth - margin) {
        left = anchor.left - pop.width - gap;
      }
    } else if (side === "left") {
      left = anchor.left - pop.width - gap;
      top = anchor.top + (anchor.height - pop.height) / 2;
      if (left < margin) {
        left = anchor.right + gap;
      }
    }

    left = Math.max(margin, Math.min(window.innerWidth - pop.width - margin, left));
    top = Math.max(margin, Math.min(window.innerHeight - pop.height - margin, top));
    setCoords({ left: Math.round(left), top: Math.round(top), ready: true });
  }, [open, side, summary, preview, text]);

  const handleCopy = async () => {
    if (disabled) return;
    hidePreview();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      onCopied?.(`已复制：${summary}`);
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      onError?.(`复制失败（${summary}），请手动选中内容复制`);
    }
  };

  const snippet = preview ?? buildCopyPreviewSnippet(text);

  const variantClass =
    variant === "primary"
      ? "h-8 px-3 rounded-xl text-[12px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90"
      : variant === "ghost"
        ? "h-7 px-2.5 rounded-lg text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
        : "h-8 px-3 rounded-xl text-[12px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]";

  return (
    <span
      ref={wrapRef}
      className="inline-flex items-center"
      onMouseEnter={showPreview}
      onMouseLeave={hidePreview}
      onFocus={(e) => {
        if ((e.target as HTMLElement)?.matches?.(":focus-visible")) showPreview();
      }}
      onBlur={hidePreview}
    >
      <button
        type="button"
        disabled={disabled}
        onClick={() => void handleCopy()}
        className={`inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap transition-[opacity,background-color,color] disabled:opacity-45 ${variantClass} ${className}`}
      >
        {copied ? (
          <Check className="w-3.5 h-3.5 text-[var(--ok)] stroke-[2.5] shrink-0" />
        ) : (
          icon ?? <Copy className="w-3.5 h-3.5 shrink-0" />
        )}
        <span>{copied ? "已复制" : label}</span>
      </button>

      {open &&
        !disabled &&
        createPortal(
          <div
            ref={popRef}
            role="tooltip"
            className="lg-popover anim-fade-up fixed z-[2000] pointer-events-none w-[320px] max-w-[84vw] rounded-2xl p-3 flex flex-col gap-1.5"
            style={{
              left: coords.left,
              top: coords.top,
              opacity: coords.ready ? undefined : 0,
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold text-[var(--text-primary)] truncate">
                将复制：{summary}
              </span>
              <span className="text-[11px] font-mono tabular text-[var(--text-muted)] shrink-0">
                {text.length} 字
              </span>
            </div>
            {snippet && (
              <pre className="m-0 p-2 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[11px] font-mono leading-[1.45] text-[var(--text-secondary)] whitespace-pre-wrap break-words max-h-[120px] overflow-hidden">
                {snippet}
              </pre>
            )}
          </div>,
          document.body,
        )}
    </span>
  );
}
