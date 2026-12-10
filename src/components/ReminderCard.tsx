import { useEffect } from "react";
import { Check, Clock, ExternalLink, X } from "lucide-react";
import type { PetPack, ReminderPayload } from "../lib/types";
import { AgentBadge } from "./AgentBadge";
import { PetMedia } from "./PetMedia";

interface ReminderCardProps {
  reminder: ReminderPayload | null;
  pack: PetPack;
  onDismiss: () => void;
  onComplete: (itemId: string) => void;
  onSnooze: (itemId: string, minutes: number) => void;
  onOpenDetail: (itemId: string) => void;
}

export function ReminderCard({
  reminder,
  pack,
  onDismiss,
  onComplete,
  onSnooze,
  onOpenDetail,
}: ReminderCardProps) {
  useEffect(() => {
    if (!reminder) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reminder, onDismiss]);

  if (!reminder) return null;
  const isOverdue = Boolean(reminder.is_overdue);
  const mediaVideo = isOverdue
    ? pack.chibiPoutVideoUrl ?? pack.chibiRemindVideoUrl ?? pack.chibiVideoUrl
    : pack.chibiRemindVideoUrl ?? pack.chibiVideoUrl;
  const mediaImg = isOverdue
    ? pack.chibiPoutUrl ?? pack.chibiRemindUrl ?? pack.chibiUrl
    : pack.chibiRemindUrl ?? pack.chibiUrl;

  const statusDotColor = isOverdue ? "var(--danger)" : "var(--warn)";
  const statusLabel = isOverdue ? "待办已逾期" : "临近截止";
  const showSourceBadge = Boolean(
    reminder.agent && reminder.agent !== "vetrobox" && reminder.agent !== "reminder",
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={reminder.title || statusLabel}
      onClick={onDismiss}
      className="fixed inset-0 z-[1050] flex items-center justify-center p-5 bg-black/38 backdrop-blur-[4px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="lg-sheen anim-fade-up relative w-full max-w-[476px] rounded-[26px] overflow-hidden text-[var(--text-primary)]"
        style={{
          background: "var(--bubble-bg)",
          border: "1px solid var(--bubble-border)",
          boxShadow: "var(--shadow-popover), inset 0 1px 0 0 var(--bubble-top-sheen)",
          backdropFilter: "blur(28px) saturate(1.35)",
        }}
      >
        {/* Top utility bar */}
        <div className="relative z-10 px-5 pt-4 pb-2 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span
              aria-hidden="true"
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                background: statusDotColor,
                boxShadow: `0 0 10px ${statusDotColor}`,
              }}
            />
            <span className="text-[12px] font-semibold tracking-wide text-[var(--text-secondary)]">
              {statusLabel}
            </span>
            {showSourceBadge && (
              <>
                <span className="w-px h-3 bg-[var(--hairline-strong)] shrink-0" />
                <AgentBadge agent={reminder.agent} showManual size="xs" disableTooltip />
              </>
            )}
          </div>
          <button
            type="button"
            aria-label="关闭提醒"
            onClick={onDismiss}
            className="w-7 h-7 rounded-full inline-flex items-center justify-center bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-surface-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Unified hero companion + title + frosted spoken line */}
        <div className="relative z-10 px-5 pt-1.5 pb-4 flex items-center gap-4">
          <div className="relative shrink-0 w-[108px] h-[108px] flex items-center justify-center">
            <div
              aria-hidden="true"
              className="absolute inset-2 rounded-full pointer-events-none"
              style={{
                background:
                  "radial-gradient(circle, rgba(255,255,255,0.11) 0%, rgba(255,255,255,0.03) 48%, transparent 74%)",
              }}
            />
            <PetMedia
              videoUrl={mediaVideo}
              imageUrl={mediaImg}
              alt={pack.name}
              active={true}
              width={108}
              height={108}
              orbSize={82}
            />
          </div>

          <div className="flex-1 min-w-0 flex flex-col gap-2">
            <h2 className="m-0 text-[17.5px] font-bold leading-snug tracking-[-0.015em] text-[var(--text-primary)] line-clamp-2">
              {reminder.title}
            </h2>
            {reminder.subtitle && (
              <p className="m-0 rounded-2xl px-3.5 py-2.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[12.5px] leading-[1.55] text-[var(--text-secondary)] break-words">
                {reminder.subtitle}
              </p>
            )}
          </div>
        </div>

        {/* Primary / secondary action dock */}
        <div className="relative z-10 px-5 pb-4 flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              onComplete(reminder.item_id);
              onDismiss();
            }}
            className="flex-1 h-10 rounded-xl text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-92 active:opacity-85 transition-opacity cursor-pointer whitespace-nowrap shadow-xs"
          >
            <Check className="w-4 h-4 stroke-[2.5]" />
            已完成
          </button>
          <button
            type="button"
            onClick={() => {
              onOpenDetail(reminder.item_id);
              onDismiss();
            }}
            className="h-10 px-4 rounded-xl text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer whitespace-nowrap"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            查看详情
          </button>
        </div>

        {/* Balanced 3-column snooze footer */}
        <div className="relative z-10 px-5 py-3 border-t border-[var(--hairline)] bg-[var(--glass-surface-soft)] flex items-center gap-3">
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-muted)] shrink-0">
            <Clock className="w-3.5 h-3.5" />
            <span>稍后提醒</span>
          </div>
          <div className="flex-1 grid grid-cols-3 gap-1.5">
            {[
              { label: "15 分钟", min: 15 },
              { label: "1 小时", min: 60 },
              { label: "明天", min: 24 * 60 },
            ].map((s) => (
              <button
                key={s.min}
                type="button"
                onClick={() => {
                  onSnooze(reminder.item_id, s.min);
                  onDismiss();
                }}
                className="h-8 rounded-lg text-[12px] font-medium tabular bg-[var(--glass-sub-bg)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] hover:border-[var(--hairline-strong)] transition-colors cursor-pointer whitespace-nowrap"
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
