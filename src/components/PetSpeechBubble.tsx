import { Bell, Check, Clock, ExternalLink, Heart, VolumeX, X } from "lucide-react";
import { getAgentStyle } from "../lib/agentMeta";
import { AgentBadge } from "./AgentBadge";
import type { PetBubbleKind, PetPack } from "../lib/types";

export type { PetBubbleKind };

export interface PetDigestEntry {
  id: string;
  moduleLabel: string;
  title: string;
  severity: "info" | "warn" | "critical";
}

export interface PetBubbleState {
  id: string;
  kind: PetBubbleKind;
  /** Primary dialogue / message body */
  message: string;
  /** Optional task or signal title shown inside remind / pout / alert card */
  title?: string;
  /** Secondary time/status note (e.g. "15 分钟后开始") */
  subtitle?: string;
  /** Associated item id for inline complete / snooze / jump-to-detail */
  itemId?: string;
  /** Associated external signal id (for sub-workbench signals) */
  signalId?: string;
  /** Canonical dedup key (`module_id:dedup_key`) for reliable 30m mute matching */
  dedupKey?: string;
  /** Associated sub-workbench module id */
  moduleId?: string;
  /** Clean short module label (e.g. "内容运营", "应用监控") */
  moduleLabel?: string;
  /** Optional status tone for subtle 6px dot on chat/remind bubbles */
  tone?: "ok" | "warn" | "critical" | "neutral";
  /** Optional compact metric readout shown inside alert/chat inset strip */
  metricValue?: string;
  metricDelta?: string;
  /** Collapsed duplicate hit count (renders ×N when > 1) */
  hitCount?: number;
  /** Coalesced digest items (when kind === "digest") */
  digestItems?: PetDigestEntry[];
  /** Custom inline button labels & semantic action types for signal actions */
  primaryLabel?: string;
  secondaryLabel?: string;
  primaryActionType?: string;
  secondaryActionType?: string;
  /** Origin AI agent key (claude / gemini / deepseek / gpt / manual) */
  agent?: string;
  /** Compact overdue duration pill (e.g. "2小时") */
  overdueLabel?: string;
  /** Auto-hide duration in ms (undefined = stays until dismissed/acted) */
  autoHideMs?: number;
}

export type BubblePlacement = "top-left" | "top-right" | "top-center";

interface PetSpeechBubbleProps {
  bubble: PetBubbleState;
  pack: PetPack;
  /** Compact mode for narrower preview cards */
  compact?: boolean;
  /** Stronger opaque-frosted backing when floating over dense workbench cards */
  frosted?: boolean;
  /** Speech bubble emergence direction relative to companion (default: "top-left" for bottom-right pet) */
  placement?: BubblePlacement;
  onClose?: () => void;
  onClickBody?: () => void;
  onComplete?: (itemId: string) => void;
  onSnooze?: (itemId: string, minutes: number) => void;
  onOpenDetail?: (itemId?: string) => void;
  onSoothe?: () => void;
  /** Signal-specific 1-click callbacks (alert / remind / digest) */
  onSignalPrimary?: (bubble: PetBubbleState) => void;
  onSignalMute?: (bubble: PetBubbleState, minutes: number) => void;
  onHoverChange?: (hovered: boolean) => void;
}

/**
 * Architectural neutral liquid-glass speech bubble with seamless curved SVG pointer tail.
 *
 * Strictly monochrome smoked-obsidian / porcelain-daylight glass matching VetroBox's core
 * workbench aesthetic (zero cheap red/pink backgrounds, zero neon glow bars, zero `scale()`
 * transforms so CJK typography remains razor-sharp on Windows WebView2 transparent windows).
 * Real `alert` bubbles communicate urgency strictly via a 2px left vermilion hairline + 6px dot.
 */
export function PetSpeechBubble({
  bubble,
  pack,
  compact = false,
  frosted = false,
  placement = "top-left",
  onClose,
  onClickBody,
  onComplete,
  onSnooze,
  onOpenDetail,
  onSoothe,
  onSignalPrimary,
  onSignalMute,
  onHoverChange,
}: PetSpeechBubbleProps) {
  const isPout = bubble.kind === "pout";
  const isRemind = bubble.kind === "remind";
  const isChat = bubble.kind === "chat";
  const isAlert = bubble.kind === "alert";
  const isDigest = bubble.kind === "digest";
  const isPrism = pack.id === "default-prism";
  const avatarSrc = pack.avatarUrl || (isPrism ? "/favicon.png" : undefined);

  const renderAvatar = (ringTone: "none" | "warn" | "danger" = "none") => {
    if (avatarSrc) {
      const ring =
        ringTone === "danger"
          ? "0 0 0 1.25px var(--danger)"
          : ringTone === "warn"
            ? "0 0 0 1.25px var(--warn)"
            : "0 0 0 1px rgba(255,255,255,0.18)";
      return (
        <img
          src={avatarSrc}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="w-[22px] h-[22px] rounded-full object-cover shrink-0 select-none"
          style={{ boxShadow: ring }}
        />
      );
    }
    const dotBg =
      ringTone === "danger"
        ? "var(--danger)"
        : ringTone === "warn"
          ? "var(--warn)"
          : "var(--text-secondary)";
    return (
      <span
        aria-hidden="true"
        className="w-1.5 h-1.5 rounded-full shrink-0"
        style={{ background: dotBg, opacity: ringTone === "none" ? 0.75 : 1 }}
      />
    );
  };

  const renderToneDot = (tone?: "ok" | "warn" | "critical" | "neutral") => {
    if (!tone || tone === "neutral") return null;
    const bg =
      tone === "critical" ? "var(--danger)" : tone === "warn" ? "var(--warn)" : "var(--ok)";
    return (
      <span
        aria-hidden="true"
        className="w-1.5 h-1.5 rounded-full shrink-0"
        style={{ background: bg }}
      />
    );
  };

  const widthClass = isChat
    ? compact
      ? "max-w-[264px]"
      : "max-w-[286px]"
    : compact
      ? "w-[286px] max-w-full"
      : "w-[304px] max-w-[316px]";

  const displayModuleLabel = (() => {
    const raw = bubble.moduleLabel?.trim();
    if (!raw) return null;
    const aiPref = raw.match(/^AI\s*[·:]\s*(.+)$/i);
    if (aiPref) {
      return `AI 确认 · ${getAgentStyle(aiPref[1]).label}`;
    }
    return raw;
  })();

  const renderActionIcon = (actionType?: string, label?: string, isSecondary = false) => {
    if (actionType === "enqueue" || actionType === "promote_to_item" || actionType === "webhook") {
      return <Check className="w-3.5 h-3.5 stroke-[2.4]" />;
    }
    if (actionType === "dismiss") {
      return <X className="w-3.5 h-3.5" />;
    }
    if (actionType === "snooze") {
      return <Clock className="w-3 h-3" />;
    }
    if (actionType === "open_url" || actionType === "navigate_module") {
      return <ExternalLink className="w-3 h-3" />;
    }
    const text = (label ?? "").trim();
    if (/放行|确认|批准|完成|同意|通过/.test(text)) {
      return <Check className="w-3.5 h-3.5 stroke-[2.4]" />;
    }
    if (/暂不|拒绝|取消|忽略|跳过/.test(text)) {
      return <X className="w-3.5 h-3.5" />;
    }
    if (/延后|静音|\d+m$/i.test(text)) {
      return <Clock className="w-3 h-3" />;
    }
    return isSecondary ? <Clock className="w-3 h-3" /> : <ExternalLink className="w-3 h-3" />;
  };

  return (
    <div
      key={bubble.id}
      onMouseEnter={() => onHoverChange?.(true)}
      onMouseLeave={() => onHoverChange?.(false)}
      onClick={(e) => e.stopPropagation()}
      className={`relative anim-bubble-in select-none ${widthClass}`}
      style={{ marginBottom: placement === "top-center" ? 4 : 0 }}
    >
      {/* Pure architectural neutral smoked-glass bubble surface */}
      <div
        onClick={isChat ? onClickBody : undefined}
        className={`relative rounded-[18px] text-[var(--text-primary)] overflow-hidden ${
          isChat && onClickBody ? "cursor-pointer" : ""
        }`}
        style={{
          background: frosted ? "var(--glass-popover)" : "var(--bubble-bg)",
          border: "1px solid var(--bubble-border)",
          boxShadow: frosted
            ? "var(--shadow-popover), inset 0 1px 0 0 var(--bubble-top-sheen)"
            : "var(--bubble-shadow), inset 0 1px 0 0 var(--bubble-top-sheen)",
          ...(frosted ? { backdropFilter: "blur(24px) saturate(1.3)" } : {}),
        }}
      >
        {/* Mode 1: Lightweight chat / poke / positive milestone toast */}
        {isChat && (
          <div className="px-3.5 py-2.5 flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {renderAvatar("none")}
                {renderToneDot(bubble.tone)}
                <span className="text-[11.5px] font-semibold tracking-wide text-[var(--text-secondary)] truncate">
                  {bubble.moduleLabel || pack.name}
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
                  className="w-7 h-7 -mr-1.5 inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <p className="m-0 text-[12.5px] leading-[1.52] text-[var(--text-primary)] break-words">
              {bubble.message}
            </p>
            {(bubble.title || bubble.metricValue) && (
              <div
                className="px-2.5 py-1.5 rounded-xl border border-[var(--hairline)] flex items-center justify-between gap-2"
                style={{ background: "var(--bubble-inset-bg)" }}
              >
                <span className="text-[11.5px] font-medium text-[var(--text-secondary)] truncate">
                  {bubble.title || bubble.moduleLabel}
                </span>
                {bubble.metricValue && (
                  <span className="text-[11.5px] font-semibold tabular-nums shrink-0 text-[var(--ok)]">
                    {bubble.metricValue}
                    {bubble.metricDelta ? ` ${bubble.metricDelta}` : ""}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Mode 2: Actionable Schedule or Sub-Workbench Reminder Bubble */}
        {isRemind && (
          <div className="p-3.5 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {avatarSrc ? (
                  renderAvatar("none")
                ) : (
                  <Bell className="w-3.5 h-3.5 text-[var(--text-primary)] opacity-85 shrink-0" />
                )}
                {renderToneDot(bubble.tone ?? (bubble.signalId ? "warn" : undefined))}
                <span className="text-[11.5px] font-semibold text-[var(--text-primary)] truncate">
                  {displayModuleLabel
                    ? displayModuleLabel
                    : isPrism
                      ? "日程提醒"
                      : pack.name}
                </span>
                {!bubble.moduleLabel && !isPrism && (
                  <span className="text-[11px] text-[var(--text-muted)] shrink-0">提醒</span>
                )}
                {bubble.agent && (
                  <AgentBadge agent={bubble.agent} size="xs" disableTooltip />
                )}
                {bubble.hitCount && bubble.hitCount > 1 && (
                  <span className="px-1.5 py-0.5 rounded-md text-[11px] font-mono tabular-nums bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-muted)] shrink-0">
                    ×{bubble.hitCount}
                  </span>
                )}
              </div>
              {onClose && (
                <button
                  type="button"
                  aria-label="关闭提醒气泡"
                  onClick={onClose}
                  className="w-7 h-7 -mr-1.5 inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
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
              {bubble.signalId && onSignalPrimary ? (
                <>
                  <button
                    type="button"
                    onClick={() => onSignalPrimary(bubble)}
                    className="flex-1 h-7.5 px-3 rounded-xl text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 bg-[var(--text-primary)] text-[var(--bg-base)] hover:opacity-90 cursor-pointer whitespace-nowrap transition-opacity"
                  >
                    {renderActionIcon(bubble.primaryActionType, bubble.primaryLabel, false)}
                    {bubble.primaryLabel || "去处理"}
                  </button>
                  {onSignalMute && (
                    <button
                      type="button"
                      onClick={() => onSignalMute(bubble, 15)}
                      className="h-7.5 px-2.5 rounded-xl text-[11.5px] font-medium inline-flex items-center justify-center gap-1 bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap tabular-nums"
                    >
                      {renderActionIcon(bubble.secondaryActionType, bubble.secondaryLabel, true)}
                      {bubble.secondaryLabel || "15m"}
                    </button>
                  )}
                </>
              ) : (
                <>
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
                </>
              )}
            </div>
          </div>
        )}

        {/* Mode 3: Tsundere Overdue / Pout Bubble — Pure Architectural Monochrome Glass */}
        {isPout && (
          <div className="p-3.5 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {renderAvatar("warn")}
                <span className="text-[11.5px] font-semibold text-[var(--text-primary)] shrink-0">
                  {isPrism ? "待办已逾期" : pack.name}
                </span>
                {bubble.overdueLabel && (
                  <span className="px-1.5 py-0.5 rounded-md text-[11px] font-medium bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-muted)] tabular-nums truncate">
                    已逾期 {bubble.overdueLabel}
                  </span>
                )}
              </div>
              {onClose && (
                <button
                  type="button"
                  aria-label="关闭气泡"
                  onClick={onClose}
                  className="w-7 h-7 -mr-1.5 inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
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
                {bubble.agent && (
                  <AgentBadge agent={bubble.agent} size="xs" disableTooltip />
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

        {/* Mode 4: Critical Alert Bubble — Clean symmetrical monochrome glass + status dot */}
        {isAlert && (
          <div className="p-3.5 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {renderAvatar("danger")}
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ background: "var(--danger)" }}
                />
                <span className="text-[11.5px] font-semibold text-[var(--text-primary)] truncate">
                  {displayModuleLabel || "系统告警"}
                </span>
                <span
                  className="text-[11px] font-semibold shrink-0"
                  style={{ color: "color-mix(in srgb, var(--danger) 82%, var(--text-primary))" }}
                >
                  异常
                </span>
                {bubble.hitCount && bubble.hitCount > 1 && (
                  <span className="px-1.5 py-0.5 rounded-md text-[11px] font-mono tabular-nums bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-primary)] shrink-0">
                    ×{bubble.hitCount}
                  </span>
                )}
              </div>
              {onClose && (
                <button
                  type="button"
                  aria-label="关闭异常提醒"
                  onClick={onClose}
                  className="w-7 h-7 -mr-1.5 inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <p className="m-0 text-[12px] leading-[1.48] text-[var(--text-secondary)]">
              {bubble.message}
            </p>

            {(bubble.title || bubble.subtitle || bubble.metricValue) && (
              <div
                className="px-2.5 py-2 rounded-xl border border-[var(--hairline)] flex flex-col gap-1"
                style={{ background: "var(--bubble-inset-bg)" }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                    {bubble.title || "检测到紧急异常"}
                  </span>
                  {bubble.metricValue && (
                    <span
                      className="text-[12px] font-mono font-semibold tabular-nums shrink-0"
                      style={{ color: "color-mix(in srgb, var(--danger) 82%, var(--text-primary))" }}
                    >
                      {bubble.metricValue}
                    </span>
                  )}
                </div>
                {bubble.subtitle && (
                  <span className="text-[11px] leading-[1.4] text-[var(--text-muted)] line-clamp-2">
                    {bubble.subtitle}
                  </span>
                )}
              </div>
            )}

            <div className="flex items-center gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() =>
                  onSignalPrimary ? onSignalPrimary(bubble) : onOpenDetail?.(bubble.itemId)
                }
                className="flex-1 h-7.5 px-3 rounded-xl text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 bg-[var(--text-primary)] text-[var(--bg-base)] hover:opacity-90 cursor-pointer whitespace-nowrap transition-opacity"
              >
                <ExternalLink className="w-3 h-3" />
                {bubble.primaryLabel || "立即排查"}
              </button>
              <button
                type="button"
                onClick={() =>
                  onSignalMute ? onSignalMute(bubble, 30) : onClose?.()
                }
                className="h-7.5 px-2.5 rounded-xl text-[11.5px] font-medium inline-flex items-center justify-center gap-1 bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap tabular-nums"
              >
                <VolumeX className="w-3 h-3" />
                {bubble.secondaryLabel || "静音 30m"}
              </button>
            </div>
          </div>
        )}

        {/* Mode 5: Anti-Flood Coalesced Digest Bubble */}
        {isDigest && (
          <div className="p-3.5 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {renderAvatar("none")}
                <span className="text-[11.5px] font-semibold text-[var(--text-primary)] truncate">
                  {isPrism ? "消息汇总" : pack.name}
                </span>
                {bubble.digestItems && bubble.digestItems.length > 0 && (
                  <span className="px-1.5 py-0.5 rounded-md text-[11px] font-mono tabular-nums bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-muted)] shrink-0">
                    {bubble.digestItems.length} 条
                  </span>
                )}
              </div>
              {onClose && (
                <button
                  type="button"
                  aria-label="关闭消息汇总"
                  onClick={onClose}
                  className="w-7 h-7 -mr-1.5 inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <p className="m-0 text-[12px] leading-[1.48] text-[var(--text-secondary)]">
              {bubble.message}
            </p>

            {bubble.digestItems && bubble.digestItems.length > 0 && (
              <div
                className="px-2.5 py-2 rounded-xl border border-[var(--hairline)] flex flex-col gap-1.5"
                style={{ background: "var(--bubble-inset-bg)" }}
              >
                {bubble.digestItems.slice(0, 3).map((entry) => {
                  const dotColor =
                    entry.severity === "critical"
                      ? "var(--danger)"
                      : entry.severity === "warn"
                        ? "var(--warn)"
                        : "var(--ok)";
                  return (
                    <div key={entry.id} className="flex items-center gap-2 min-w-0">
                      <span
                        aria-hidden="true"
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ background: dotColor }}
                      />
                      <span className="text-[11px] font-medium text-[var(--text-muted)] shrink-0">
                        {entry.moduleLabel}
                      </span>
                      <span className="text-[11.5px] text-[var(--text-primary)] truncate">
                        {entry.title}
                      </span>
                    </div>
                  );
                })}
                {bubble.digestItems.length > 3 && (
                  <div className="text-[11px] text-[var(--text-muted)] tabular-nums pl-3.5">
                    还有 {bubble.digestItems.length - 3} 条新动态
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => onOpenDetail?.()}
                className="flex-1 h-7.5 px-3 rounded-xl text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 bg-[var(--text-primary)] text-[var(--bg-base)] hover:opacity-90 cursor-pointer whitespace-nowrap transition-opacity"
              >
                <ExternalLink className="w-3 h-3" />
                展开查看
              </button>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="h-7.5 px-2.5 rounded-xl text-[11.5px] font-medium inline-flex items-center justify-center gap-1 bg-[var(--bubble-inset-bg)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
                >
                  知道了
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Seamless curved SVG speech pointer tail — sweeps diagonally toward companion */}
      {placement === "top-center" ? (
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
      ) : (
        <svg
          aria-hidden="true"
          width="28"
          height="14"
          viewBox="0 0 28 14"
          className={`pointer-events-none block -mt-[2px] relative z-10 ${
            placement === "top-left" ? "ml-auto mr-5" : "mr-auto ml-5 -scale-x-100"
          }`}
        >
          <path d="M 1.5 0.5 L 23.5 0.5 L 23.5 2.4 L 1.5 2.4 Z" style={{ fill: frosted ? "var(--glass-popover)" : "var(--bubble-bg)" }} />
          <path
            d="M 2.0 1.6 C 9.2 1.8, 16.5 5.4, 24.5 12.6 C 21.6 7.8, 20.6 4.2, 22.8 1.6 Z"
            style={{ fill: frosted ? "var(--glass-popover)" : "var(--bubble-bg)" }}
          />
          <path
            d="M 1.5 1.5 C 9.0 1.8, 16.5 5.4, 24.5 12.6 C 21.6 7.8, 20.6 4.2, 22.9 1.5"
            fill="none"
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ stroke: "var(--bubble-border)" }}
          />
        </svg>
      )}
    </div>
  );
}
