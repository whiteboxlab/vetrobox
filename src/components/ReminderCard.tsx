import { BellRing, Check, Clock, ExternalLink, Flame, X } from "lucide-react";
import type { PetPack, ReminderPayload } from "../lib/types";
import { getAgentStyle } from "../lib/agentMeta";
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
  if (!reminder) return null;
  const ag = getAgentStyle(reminder.agent);
  const isOverdue = Boolean(reminder.is_overdue);
  const mediaVideo = isOverdue
    ? pack.chibiPoutVideoUrl ?? pack.chibiRemindVideoUrl ?? pack.chibiVideoUrl
    : pack.chibiRemindVideoUrl ?? pack.chibiVideoUrl;
  const mediaImg = isOverdue
    ? pack.chibiPoutUrl ?? pack.chibiRemindUrl ?? pack.chibiUrl
    : pack.chibiRemindUrl ?? pack.chibiUrl;

  return (
    <div className="fixed inset-0 z-[1050] flex items-center justify-center p-4 bg-black/55">
      <div className="lg-popover anim-fade-up w-full max-w-[600px] rounded-[28px] overflow-hidden grid grid-cols-1 sm:grid-cols-12">
        {/* Left live animated companion showcase (remind bell or overdue pout) */}
        <div className="sm:col-span-5 relative flex flex-col items-center justify-center p-4 min-h-[220px] bg-[var(--glass-surface-soft)]">
          <PetMedia
            videoUrl={mediaVideo}
            imageUrl={mediaImg}
            alt={pack.name}
            active={true}
            width={186}
            height={186}
            orbSize={126}
          />
        </div>

        {/* Right actionable message */}
        <div className="sm:col-span-7 p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              {isOverdue ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--warn-soft)] text-[var(--warn)]">
                  <Flame className="w-3 h-3" /> 逾期提醒
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--warn-soft)] text-[var(--warn)]">
                  <BellRing className="w-3 h-3" /> 日程提醒
                </span>
              )}
              <button
                type="button"
                aria-label="关闭提醒"
                onClick={onDismiss}
                className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-[12px] text-[var(--text-muted)]">
              来源 · <span className="font-mono text-[var(--text-secondary)]">{ag.short}</span>
            </div>
            <h2 className="text-[19px] font-bold leading-snug mt-1.5 mb-1 text-[var(--text-primary)]">
              {reminder.title}
            </h2>
            <p className="text-[13px] text-[var(--text-secondary)] m-0">{reminder.subtitle}</p>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onComplete(reminder.item_id);
                  onDismiss();
                }}
                className="flex-1 h-10 rounded-xl text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 bg-[var(--ok-soft)] text-[var(--ok)] hover:brightness-110 cursor-pointer whitespace-nowrap"
              >
                <Check className="w-4 h-4 stroke-[2.5]" /> 已完成
              </button>
              <button
                type="button"
                onClick={() => {
                  onOpenDetail(reminder.item_id);
                  onDismiss();
                }}
                className="h-10 px-3.5 rounded-xl text-[12px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-hover)] text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" /> 查看详情
              </button>
            </div>
            <div className="flex items-center gap-1.5 text-[11px]">
              <Clock className="w-3 h-3 text-[var(--text-muted)]" />
              <span className="text-[var(--text-muted)]">推迟：</span>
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
                  className="px-2.5 py-1 rounded-lg bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] cursor-pointer whitespace-nowrap"
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
