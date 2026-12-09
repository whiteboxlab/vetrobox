import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  CalendarClock,
  Check,
  ChevronDown,
  FastForward,
  X,
} from "lucide-react";
import type { RolloverSummary } from "../lib/types";
import { getAgentStyle, isAiAgent } from "../lib/agentMeta";
import { Tooltip } from "./Tooltip";

interface RolloverPillProps {
  rollover: RolloverSummary;
  rolloverHhmm: string;
  onRetroCheckin: (itemId: string, logicalDate: string) => void;
  onSkipDaily: (itemId: string, logicalDate: string, reason: string) => void;
  onMissDaily: (itemId: string, logicalDate: string) => void;
  onCompleteOverdue: (itemId: string) => void;
  onDeferTomorrow: (itemId: string) => void;
  onOpenItem: (itemId: string) => void;
}

const SKIP_TAGS = ["临时加班", "生病休息", "外出安排", "优先级调整"];

export function RolloverPill({
  rollover,
  rolloverHhmm,
  onRetroCheckin,
  onSkipDaily,
  onMissDaily,
  onCompleteOverdue,
  onDeferTomorrow,
  onOpenItem,
}: RolloverPillProps) {
  const [open, setOpen] = useState(false);
  const [reasonPicker, setReasonPicker] = useState<string | null>(null);
  const [anchorPos, setAnchorPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const uCount = rollover.unsettled_occurrences.length;
  const oCount = rollover.overdue_items.length;
  const total = uCount + oCount;

  useLayoutEffect(() => {
    if (!open) return;
    const sync = () => {
      const r = btnRef.current?.getBoundingClientRect();
      if (!r) return;
      const popW = Math.min(580, window.innerWidth - 32);
      const left = Math.max(16, Math.min(r.left, window.innerWidth - popW - 16));
      setAnchorPos({ left: Math.round(left), top: Math.round(r.bottom + 8) });
    };
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btnRef.current?.contains(t) && !popRef.current?.contains(t)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (total === 0) return null;

  return (
    <>
      <Tooltip label={`昨日未打卡 ${uCount} 项 · 已逾期 ${oCount} 项`} side="bottom" disabled={open}>
        <button
          ref={btnRef}
          type="button"
          data-glass-region="rollover-pill"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="lg-bar h-9 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer transition-colors whitespace-nowrap"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--warn)] shrink-0" />
          <span className="tabular">待处理 {total}</span>
          <ChevronDown
            className={`w-3 h-3 text-[var(--text-muted)] transition-transform ${
              open ? "rotate-180" : ""
            }`}
          />
        </button>
      </Tooltip>

      {open &&
        anchorPos &&
        createPortal(
          <div
            ref={popRef}
            className="lg-popover anim-fade-up fixed w-[min(580px,calc(100vw-32px))] rounded-2xl p-4 z-[1500]"
            style={{ left: anchorPos.left, top: anchorPos.top }}
          >
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                  待处理事项
                </span>
                <span className="text-[11.5px] text-[var(--text-muted)] tabular">
                  每日 {rolloverHhmm} 重置 · {rollover.logical_today}
                </span>
              </div>
              <Tooltip label="关闭" side="left">
                <button
                  type="button"
                  aria-label="关闭"
                  onClick={() => setOpen(false)}
                  className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </Tooltip>
            </div>

            <div className="flex flex-col gap-3 max-h-[340px] overflow-y-auto glass-scroll pr-1">
              {uCount > 0 && (
                <div>
                  <div className="text-[11px] font-medium text-[var(--text-muted)] mb-1.5">
                    昨日未打卡
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {rollover.unsettled_occurrences.map((u) => {
                      const key = `${u.occurrence.item_id}:${u.occurrence.logical_date}`;
                      return (
                        <div key={key} className="lg-sub rounded-xl px-3 py-2 flex flex-col gap-2">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="tabular text-[11px] px-1.5 py-0.5 rounded bg-[var(--glass-surface-hover)] text-[var(--text-secondary)]">
                                {u.occurrence.logical_date}
                              </span>
                              <span className="text-[13px] font-medium truncate">
                                {u.item_title}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  onRetroCheckin(u.occurrence.item_id, u.occurrence.logical_date)
                                }
                                className="h-7 px-2.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1 bg-[var(--ok-soft)] text-[var(--ok)] hover:brightness-110 cursor-pointer whitespace-nowrap"
                              >
                                <Check className="w-3 h-3" /> 补打卡
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setReasonPicker(reasonPicker === key ? null : key)
                                }
                                className="h-7 px-2.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                              >
                                <FastForward className="w-3 h-3" /> 跳过
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onMissDaily(u.occurrence.item_id, u.occurrence.logical_date)
                                }
                                className="h-7 px-2 rounded-lg text-[12px] text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer whitespace-nowrap"
                              >
                                未完成
                              </button>
                            </div>
                          </div>
                          {reasonPicker === key && (
                            <div className="flex items-center gap-1.5 flex-wrap pl-1">
                              <span className="text-[11px] text-[var(--text-muted)]">原因：</span>
                              {SKIP_TAGS.map((tag) => (
                                <button
                                  key={tag}
                                  type="button"
                                  onClick={() => {
                                    onSkipDaily(
                                      u.occurrence.item_id,
                                      u.occurrence.logical_date,
                                      tag,
                                    );
                                    setReasonPicker(null);
                                  }}
                                  className="px-2 py-0.5 rounded-md text-[11px] bg-[var(--glass-active-pill)] text-[var(--text-primary)] hover:brightness-110 cursor-pointer"
                                >
                                  {tag}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {oCount > 0 && (
                <div>
                  <div className="text-[11px] font-medium text-[var(--text-muted)] mb-1.5">
                    已逾期
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {rollover.overdue_items.map((it) => (
                      <div
                        key={it.id}
                        className="lg-sub rounded-xl px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onOpenItem(it.id);
                            setOpen(false);
                          }}
                          className="flex items-center gap-2 min-w-0 text-left cursor-pointer hover:text-[var(--text-primary)]"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[var(--warn)]" />
                          <span className="text-[13px] font-medium truncate">{it.title}</span>
                          {isAiAgent(it.source.agent) && (
                            <span className="text-[11px] font-mono text-[var(--text-muted)]">
                              {getAgentStyle(it.source.agent).short}
                            </span>
                          )}
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onCompleteOverdue(it.id)}
                            className="h-7 px-2.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1 bg-[var(--ok-soft)] text-[var(--ok)] hover:brightness-110 cursor-pointer whitespace-nowrap"
                          >
                            <Check className="w-3 h-3" /> 已完成
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeferTomorrow(it.id)}
                            className="h-7 px-2.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-hover)] text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                          >
                            <CalendarClock className="w-3 h-3" /> 推迟到明天
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
