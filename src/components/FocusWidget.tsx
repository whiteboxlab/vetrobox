import { useEffect, useState } from "react";
import { Check, Pause, Play, Timer, X } from "lucide-react";
import type { FocusSession } from "../lib/types";
import { Tooltip } from "./Tooltip";

interface FocusWidgetProps {
  session: FocusSession;
  itemTitle?: string;
  paused: boolean;
  pausedTotalMs: number;
  pausedAtMs: number | null;
  onTogglePause: () => void;
  onStop: (completed: boolean) => void;
}

function formatStopwatch(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function calcElapsedSec(
  startedAt: number,
  paused: boolean,
  pausedTotalMs: number,
  pausedAtMs: number | null,
): number {
  const effectiveNow = paused && pausedAtMs !== null ? pausedAtMs : Date.now();
  return Math.max(0, Math.floor((effectiveNow - startedAt - pausedTotalMs) / 1000));
}

export function FocusWidget({
  session,
  itemTitle,
  paused,
  pausedTotalMs,
  pausedAtMs,
  onTogglePause,
  onStop,
}: FocusWidgetProps) {
  const [elapsed, setElapsed] = useState(() =>
    calcElapsedSec(session.started_at, paused, pausedTotalMs, pausedAtMs),
  );

  useEffect(() => {
    const sync = () =>
      setElapsed(calcElapsedSec(session.started_at, paused, pausedTotalMs, pausedAtMs));
    sync();
    if (paused) return;
    const t = window.setInterval(sync, 1000);
    return () => window.clearInterval(t);
  }, [session.started_at, paused, pausedTotalMs, pausedAtMs]);

  return (
    <div
      data-glass-region="focus-bar"
      className="lg-popover anim-drawer fixed bottom-5 left-1/2 -translate-x-1/2 z-[800] h-11 pl-3.5 pr-1.5 rounded-full flex items-center gap-2.5"
    >
      <div className="flex items-center gap-2">
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${
            paused ? "bg-[var(--warn)]" : "bg-[var(--ok)] open-pulse"
          }`}
        />
        <Timer className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
        <span className="tabular font-mono text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
          {formatStopwatch(elapsed)}
        </span>
      </div>

      <span className="text-[12px] text-[var(--text-secondary)] max-w-[200px] truncate">
        {paused ? `已暂停${itemTitle ? ` · ${itemTitle}` : ""}` : (itemTitle ?? "正在计时")}
      </span>

      <button
        type="button"
        onClick={onTogglePause}
        className="h-8 px-2.5 rounded-full text-[12px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap transition-colors"
      >
        {paused ? (
          <>
            <Play className="w-3 h-3" /> 继续
          </>
        ) : (
          <>
            <Pause className="w-3 h-3" /> 暂停
          </>
        )}
      </button>

      <button
        type="button"
        onClick={() => onStop(true)}
        className="h-8 px-3 rounded-full text-[12px] font-semibold inline-flex items-center gap-1 bg-[var(--ok-soft)] text-[var(--ok)] hover:brightness-110 cursor-pointer whitespace-nowrap"
      >
        <Check className="w-3.5 h-3.5 stroke-[2.5]" /> 结束并保存
      </button>

      <Tooltip label="取消本次计时（不保存）" side="top">
        <button
          type="button"
          aria-label="取消本次计时"
          onClick={() => onStop(false)}
          className="h-8 w-8 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </Tooltip>
    </div>
  );
}
