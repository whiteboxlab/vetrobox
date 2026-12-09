import { useEffect, useState } from "react";
import { Check, Pause, Play, Timer, X } from "lucide-react";
import type { FocusSession, Item } from "../lib/types";
import {
  computeSessionElapsedSec,
  formatStopwatch,
  isSessionPaused,
  pickPrimaryFocusSession,
} from "../lib/timerLogic";
import { Tooltip } from "./Tooltip";

interface FocusWidgetProps {
  sessions: FocusSession[];
  items: Item[];
  selectedSessionId: string | null;
  onSelectSession: (sessionId: string) => void;
  onPauseSession: (sessionId: string) => void;
  onResumeSession: (sessionId: string) => void;
  onStopSession: (sessionId: string, completed: boolean) => void;
}

export function FocusWidget({
  sessions,
  items,
  selectedSessionId,
  onSelectSession,
  onPauseSession,
  onResumeSession,
  onStopSession,
}: FocusWidgetProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const hasRunning = sessions.some((s) => !isSessionPaused(s));

  useEffect(() => {
    setNowMs(Date.now());
    if (!hasRunning) return;
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [hasRunning, sessions.length]);

  const primary = pickPrimaryFocusSession(sessions, selectedSessionId);
  if (!primary) return null;

  const primaryPaused = isSessionPaused(primary);
  const primaryElapsed = computeSessionElapsedSec(primary, nowMs);
  const primaryItem = primary.item_id
    ? items.find((i) => i.id === primary.item_id) ?? null
    : null;
  const primaryTitle = primaryItem?.title ?? "自由计时";

  return (
    <div
      data-glass-region="focus-bar"
      className="lg-popover anim-drawer fixed bottom-5 left-1/2 -translate-x-1/2 z-[800] max-w-[92vw] rounded-[22px] px-3 py-2 flex flex-col gap-2"
    >
      {sessions.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto glass-scroll pb-0.5">
          <span className="text-[11px] font-semibold text-[var(--text-muted)] px-1.5 whitespace-nowrap shrink-0 tabular">
            {sessions.length} 项计时中
          </span>
          {sessions.map((s) => {
            const active = s.id === primary.id;
            const paused = isSessionPaused(s);
            const sec = computeSessionElapsedSec(s, nowMs);
            const title = s.item_id
              ? items.find((i) => i.id === s.item_id)?.title ?? "任务计时"
              : "自由计时";
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => onSelectSession(s.id)}
                className={`h-6.5 px-2.5 rounded-full text-[11px] inline-flex items-center gap-1.5 border cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? "bg-[var(--glass-active-pill)] border-[var(--rim-bright)] text-[var(--text-primary)] font-semibold"
                    : "bg-[var(--glass-surface-soft)] border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    paused ? "bg-[var(--warn)]" : "bg-[var(--ok)] open-pulse"
                  }`}
                />
                <span className="max-w-[120px] truncate">{title}</span>
                <span className="font-mono tabular text-[11px] text-[var(--text-muted)]">
                  {formatStopwatch(sec)}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="flex items-center gap-2.5">
        <div className="flex items-center gap-2">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              primaryPaused ? "bg-[var(--warn)]" : "bg-[var(--ok)] open-pulse"
            }`}
          />
          <Timer className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
          <span className="tabular font-mono text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
            {formatStopwatch(primaryElapsed)}
          </span>
        </div>

        <span className="text-[12px] text-[var(--text-secondary)] max-w-[200px] truncate">
          {primaryPaused ? `已暂停 · ${primaryTitle}` : primaryTitle}
        </span>

        <button
          type="button"
          onClick={() =>
            primaryPaused ? onResumeSession(primary.id) : onPauseSession(primary.id)
          }
          className="h-8 px-2.5 rounded-full text-[12px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap transition-colors"
        >
          {primaryPaused ? (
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
          onClick={() => onStopSession(primary.id, true)}
          className="h-8 px-3 rounded-full text-[12px] font-semibold inline-flex items-center gap-1 bg-[var(--ok-soft)] text-[var(--ok)] hover:brightness-110 cursor-pointer whitespace-nowrap"
        >
          <Check className="w-3.5 h-3.5 stroke-[2.5]" /> 结束并保存
        </button>

        <Tooltip label="取消本次计时（不保存）" side="top">
          <button
            type="button"
            aria-label="取消本次计时"
            onClick={() => onStopSession(primary.id, false)}
            className="h-8 w-8 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
