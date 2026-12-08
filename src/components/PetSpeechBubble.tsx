import { Bell, Check, Clock, ExternalLink, Heart, X } from "lucide-react";
import { getAgentStyle } from "../lib/agentMeta";
import type { PetPack } from "../lib/types";

export type PetBubbleKind = "chat" | "remind" | "pout";

export interface PetBubbleState {
  id: string;
  kind: PetBubbleKind;
  /** Primary dialogue / message body */
  message: string;
  /** Optional task title shown inside remind / pout inset card */
  title?: string;
  /** Secondary time/status note (e.g. "15 分钟后开始") */
  subtitle?: string;
  /** Associated item id for inline complete / snooze / jump-to-detail */
  itemId?: string;
  /** Origin AI agent key (claude / gemini / deepseek / gpt / manual) */
  agent?: string;
  /** Compact overdue duration pill (e.g. "2小时") */
  overdueLabel?: string;
  /** Auto-hide duration in ms (undefined = stays until dismissed/acted) */
  autoHideMs?: number;
}

interface PetSpeechBubbleProps {
  bubble: PetBubbleState;
  pack: PetPack;
  /** Compact mode for narrower preview cards */
  compact?: boolean;
  onClose?: () => void;
  onClickBody?: () => void;
  onComplete?: (itemId: string) => void;
  onSnooze?: (itemId: string, minutes: number) => void;
  onOpenDetail?: (itemId?: string) => void;
  onSoothe?: () => void;
  onHoverChange?: (hovered: boolean) => void;
}

/**
 * Architectural neutral liquid-glass speech bubble with seamless curved SVG pointer tail.
 *
 * Strictly monochrome smoked-obsidian / porcelain-daylight glass matching VetroBox's core
 * workbench aesthetic (zero harsh warning red borders, zero neon glow bars, zero `scale()`
 * transforms so CJK typography remains razor-sharp on Windows WebView2 transparent windows).
 */
export function PetSpeechBubble({
  bubble,
  pack,
  compact = false,
  onClose,
  onClickBody,
  onComplete,
  onSnooze,
  onOpenDetail,
  onSoothe,
  onHoverChange,
}: PetSpeechBubbleProps) {
  const isPout = bubble.kind === "pout";
  const isRemind = bubble.kind === "remind";
  const isChat = bubble.kind === "chat";
  const isPrism = pack.id === "default-prism";
  const ag = bubble.agent ? getAgentStyle(bubble.agent) : null;
  const avatarSrc = pack.avatarUrl || (isPrism ? "/favicon.png" : undefined);

  const renderAvatar = (showOverdueRing = false) => {
    if (avatarSrc) {
      return (
        <img
          src={avatarSrc}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="w-[22px] h-[22px] rounded-full object-cover shrink-0 select-none"
          style={{
            boxShadow: showOverdueRing
              ? "0 0 0 1.25px var(--warn)"
              : "0 0 0 1px rgba(255,255,255,0.18)",
          }}
        />
      );
    }
    return (
      <span
        aria-hidden="true"
        className="w-1.5 h-1.5 rounded-full shrink-0"
        style={{ background: showOverdueRing ? "var(--warn)" : "var(--text-secondary)", opacity: showOverdueRing ? 1 : 0.75 }}
      />
    );
  };

  const widthClass = isChat
    ? compact
      ? "max-w-[264px]"
      : "max-w-[280px]"
    : compact
      ? "w-[286px] max-w-full"
      : "w-[316px] max-w-[334px]";

  return (
    <div
      key={bubble.id}
      onMouseEnter={() => onHoverChange?.(true)}
      onMouseLeave={() => onHoverChange?.(false)}
      onClick={(e) => e.stopPropagation()}
      className={`relative anim-bubble-in select-none ${widthClass}`}
      style={{ marginBottom: 4 }}
    >
      {/* Pure architectural neutral smoked-glass bubble surface */}
      <div
        onClick={isChat ? onClickBody : undefined}
        className={`relative rounded-[18px] text-[var(--text-primary)] overflow-hidden ${
          isChat && onClickBody ? "cursor-pointer" : ""
        }`}
        style={{
          background: "var(--bubble-bg)",
          border: "1px solid var(--bubble-border)",
          boxShadow: "var(--bubble-shadow), inset 0 1px 0 0 var(--bubble-top-sheen)",
        }}
      >
        {/* Mode 1: Lightweight chat / poke / sync toast */}
        {isChat && (
          <div className="px-3.5 py-2.5 flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {renderAvatar(false)}
                <span className="text-[11.5px] font-semibold tracking-wide text-[var(--text-secondary)] truncate">
                  {pack.name}
                </span>
              </div>
              {onClose && (
                <button
                  type="button"
                  aria-label="关闭气泡"
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose();
                  }}
                  className="p-0.5 -mr-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <p className="m-0 text-[12.5px] leading-[1.52] text-[var(--text-primary)] break-words">
              {bubble.message}
            </p>
          </div>
        )}

        {/* Mode 2: Actionable Schedule Reminder Bubble */}
        {isRemind && (
          <div className="p-3.5 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {avatarSrc ? (
                  renderAvatar(false)
                ) : (
                  <Bell className="w-3.5 h-3.5 text-[var(--text-primary)] opacity-85 shrink-0" />
                )}
                <span className="text-[11.5px] font-semibold text-[var(--text-primary)] shrink-0">
                  {isPrism ? "日程提醒" : pack.name}
                </span>
                <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                  {isPrism ? "" : "提醒"}
                </span>
                {ag && (
                  <span className="px-1.5 py-0.5 rounded-md text-[10.5px] font-mono bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-muted)] truncate">
                    {ag.short}
                  </span>
                )}
              </div>
              {onClose && (
                <button
                  type="button"
                  aria-label="关闭提醒气泡"
                  onClick={onClose}
                  className="p-1 -mr-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="min-w-0">
              {bubble.title ? (
                <>
                  <div className="text-[13.5px] font-semibold leading-snug text-[var(--text-primary)] line-clamp-2">
                    {bubble.title}
                  </div>
                  <p className="m-0 mt-1 text-[11.5px] leading-[1.45] text-[var(--text-muted)]">
                    {bubble.subtitle || bubble.message}
                  </p>
                </>
              ) : (
                <p className="m-0 text-[12.5px] leading-[1.52] text-[var(--text-primary)]">
                  {bubble.message}
                </p>
              )}
            </div>

            <div className="flex items-center gap-1.5 pt-0.5">
              {bubble.itemId && onComplete && (
                <button
                  type="button"
                  onClick={() => onComplete(bubble.itemId!)}
                  className="flex-1 h-7.5 px-3 rounded-xl text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 bg-[var(--text-primary)] text-[var(--bg-base)] hover:opacity-90 cursor-pointer whitespace-nowrap transition-opacity"
                >
                  <Check className="w-3.5 h-3.5 stroke-[2.4]" />
                  已完成
                </button>
              )}
              {bubble.itemId && onSnooze && (
                <button
                  type="button"
                  onClick={() => onSnooze(bubble.itemId!, 15)}
                  className="h-7.5 px-2.5 rounded-xl text-[11.5px] font-medium inline-flex items-center justify-center gap-1 bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap tabular-nums"
                >
                  <Clock className="w-3 h-3" />
                  15m
                </button>
              )}
              {onOpenDetail && (
                <button
                  type="button"
                  onClick={() => onOpenDetail(bubble.itemId)}
                  className="h-7.5 px-2.5 rounded-xl text-[11.5px] font-medium inline-flex items-center justify-center gap-1 bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
                >
                  <ExternalLink className="w-3 h-3" />
                  详情
                </button>
              )}
            </div>
          </div>
        )}

        {/* Mode 3: Tsundere Overdue / Pout Bubble — Pure Architectural Monochrome Glass */}
        {isPout && (
          <div className="p-3.5 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {renderAvatar(true)}
                <span className="text-[11.5px] font-semibold text-[var(--text-primary)] shrink-0">
                  {isPrism ? "待办已逾期" : pack.name}
                </span>
                {bubble.overdueLabel && (
                  <span className="px-1.5 py-0.5 rounded-md text-[10.5px] font-medium bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-muted)] tabular-nums truncate">
                    已逾期 {bubble.overdueLabel}
                  </span>
                )}
              </div>
              {onClose && (
                <button
                  type="button"
                  aria-label="关闭气泡"
                  onClick={onClose}
                  className="p-1 -mr-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <p className="m-0 text-[12.5px] leading-[1.52] text-[var(--text-primary)]">
              {bubble.message}
            </p>

            {bubble.title && (
              <div
                className="px-2.5 py-1.5 rounded-xl border border-[var(--hairline)] flex items-center justify-between gap-2"
                style={{ background: "var(--bubble-inset-bg)" }}
              >
                <span className="text-[11.5px] font-medium text-[var(--text-secondary)] truncate">
                  {bubble.title}
                </span>
                {ag && (
                  <span className="text-[10.5px] font-mono text-[var(--text-muted)] shrink-0">
                    {ag.short}
                  </span>
                )}
              </div>
            )}

            <div className="flex items-center gap-1.5 pt-0.5">
              {onOpenDetail && (
                <button
                  type="button"
                  onClick={() => onOpenDetail(bubble.itemId)}
                  className="flex-1 h-7.5 px-3 rounded-xl text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 bg-[var(--text-primary)] text-[var(--bg-base)] hover:opacity-90 cursor-pointer whitespace-nowrap transition-opacity"
                >
                  <ExternalLink className="w-3 h-3" />
                  马上处理
                </button>
              )}
              {bubble.itemId && onSnooze && (
                <button
                  type="button"
                  onClick={() => onSnooze(bubble.itemId!, 15)}
                  className="h-7.5 px-2.5 rounded-xl text-[11.5px] font-medium inline-flex items-center justify-center gap-1 bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap tabular-nums"
                >
                  <Clock className="w-3 h-3" />
                  15m
                </button>
              )}
              {onSoothe && (
                <button
                  type="button"
                  onClick={onSoothe}
                  className="h-7.5 px-2.5 rounded-xl text-[11.5px] font-medium inline-flex items-center justify-center gap-1 bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
                >
                  {isPrism ? <Check className="w-3 h-3" /> : <Heart className="w-3 h-3" />}
                  {isPrism ? "知道了" : "先哄哄"}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Seamless curved SVG speech pointer tail anchored centered at bottom */}
      <svg
        aria-hidden="true"
        width="26"
        height="12"
        viewBox="0 0 26 12"
        className="pointer-events-none block mx-auto -mt-[2px] relative z-10"
      >
        <path d="M 2.5 0.5 L 23.5 0.5 L 23.5 2.4 L 2.5 2.4 Z" style={{ fill: "var(--bubble-bg)" }} />
        <path
          d="M 2.2 1.6 C 7.6 1.6, 10.4 5.8, 13 11 C 15.6 5.8, 18.4 1.6, 23.8 1.6 Z"
          style={{ fill: "var(--bubble-bg)" }}
        />
        <path
          d="M 1.6 1.5 C 7.4 1.5, 10.4 5.8, 13 11 C 15.6 5.8, 18.6 1.5, 24.4 1.5"
          fill="none"
          strokeWidth="1.15"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ stroke: "var(--bubble-border)" }}
        />
      </svg>
    </div>
  );
}
