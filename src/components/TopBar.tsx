import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  CalendarClock,
  Check,
  ChevronDown,
  Eye,
  FastForward,
  Maximize2,
  Minimize,
  Minimize2,
  X,
} from "lucide-react";
import { PrismMark } from "./PrismOrb";
import { Tooltip } from "./Tooltip";
import { isTauri } from "../lib/api";
import { getAgentStyle, isAiAgent } from "../lib/agentMeta";
import { computeOffHomePending } from "../lib/signalRouter";
import type {
  ModuleRecord,
  RolloverSummary,
  SignalActionType,
  SignalRecord,
  TransientNotice,
} from "../lib/types";

const SKIP_TAGS = ["临时加班", "生病休息", "外出安排", "优先级调整"];

export interface TopBarProps {
  onCollapseToPet: () => void;
  onEnterShowcase: () => void;
  onRequestClose?: () => void;
  leftExtra?: ReactNode;
  /** Hide top pending pill on Home ("今天") to avoid duplicate counts */
  isHome?: boolean;
  /** Currently active sub-workbench module (renders "VetroBox / <name>" breadcrumb) */
  activeModule?: ModuleRecord | null;
  /** Return immediately to Home ("今天") when clicking "VetroBox" */
  onGoHome?: () => void;
  /** Active external / AI signals shown in off-home pending pill */
  signals?: SignalRecord[];
  /** Unsettled yesterday dailies + overdue items shown in off-home pending pill */
  rollover?: RolloverSummary | null;
  rolloverHhmm?: string;
  onActSignal?: (
    signalId: string,
    actionType: SignalActionType,
    actionId?: string | null,
    payload?: Record<string, unknown> | null,
  ) => void;
  onRetroCheckin?: (itemId: string, logicalDate: string) => void;
  onSkipDaily?: (itemId: string, logicalDate: string, reason: string) => void;
  onMissDaily?: (itemId: string, logicalDate: string) => void;
  onCompleteOverdue?: (itemId: string) => void;
  onDeferTomorrow?: (itemId: string) => void;
  onOpenItem?: (itemId: string) => void;
  /** Ephemeral `vb notify` reminders buffered in RAM while minimized to tray */
  missedNotices?: TransientNotice[];
  onClearMissedNotices?: () => void;
}

/**
 * Ultra-airy minimal window chrome:
 * - Left: brand pill (expands cleanly into "VetroBox / <Module>" breadcrumb when inside a sub-workbench)
 * - Middle: unobstructed drag sky over the 2K live wallpaper
 * - Right: off-home pending pill (hidden on Home to prevent duplicate counts; vermilion on critical, amber otherwise) + window controls
 */
export function TopBar({
  onCollapseToPet,
  onEnterShowcase,
  onRequestClose,
  leftExtra,
  isHome = true,
  activeModule = null,
  onGoHome,
  signals = [],
  rollover = null,
  rolloverHhmm = "03:00",
  onActSignal,
  onRetroCheckin,
  onSkipDaily,
  onMissDaily,
  onCompleteOverdue,
  onDeferTomorrow,
  onOpenItem,
  missedNotices = [],
  onClearMissedNotices,
}: TopBarProps) {
  const [pendingOpen, setPendingOpen] = useState(false);
  const [noticesOpen, setNoticesOpen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [reasonPicker, setReasonPicker] = useState<string | null>(null);
  const [popPos, setPopPos] = useState<{ right: number; top: number } | null>(null);
  const [noticePos, setNoticePos] = useState<{ right: number; top: number } | null>(null);
  const pillBtnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const noticeBtnRef = useRef<HTMLButtonElement>(null);
  const noticePopRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    if (isTauri()) {
      import("@tauri-apps/api/window")
        .then(async ({ getCurrentWindow }) => {
          const win = getCurrentWindow();
          const syncMax = async () => {
            try {
              const m = await win.isMaximized();
              if (alive) setIsMaximized(m);
            } catch {
              // ignore
            }
          };
          await syncMax();
          unlisten = await win.onResized(() => {
            void syncMax();
          });
        })
        .catch(() => {});
    } else {
      const onFs = () => setIsMaximized(Boolean(document.fullscreenElement));
      document.addEventListener("fullscreenchange", onFs);
      return () => document.removeEventListener("fullscreenchange", onFs);
    }
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  useLayoutEffect(() => {
    if (!noticesOpen) return;
    const sync = () => {
      const r = noticeBtnRef.current?.getBoundingClientRect();
      if (!r) return;
      setNoticePos({
        right: Math.max(16, Math.round(window.innerWidth - r.right)),
        top: Math.round(r.bottom + 8),
      });
    };
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, [noticesOpen]);

  useEffect(() => {
    if (!noticesOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!noticeBtnRef.current?.contains(t) && !noticePopRef.current?.contains(t)) {
        setNoticesOpen(false);
        onClearMissedNotices?.();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setNoticesOpen(false);
        onClearMissedNotices?.();
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [noticesOpen, onClearMissedNotices]);

  const handleToggleMaximize = async () => {
    if (isTauri()) {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        await win.toggleMaximize();
        setIsMaximized(await win.isMaximized());
      } catch {
        // ignore
      }
    } else if (typeof document !== "undefined") {
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen();
        } else {
          await document.documentElement.requestFullscreen();
        }
      } catch {
        // ignore
      }
    }
  };

  const pending = useMemo(
    () => computeOffHomePending(signals, rollover),
    [signals, rollover],
  );
  const {
    criticalSignals,
    normalSignals,
    overdueItems,
    unsettledDailies,
    pendingTotal,
    hasCritical,
  } = pending;
  const showOffHomePill = !isHome && pendingTotal > 0;

  useEffect(() => {
    if (!showOffHomePill && pendingOpen) {
      setPendingOpen(false);
    }
  }, [showOffHomePill, pendingOpen]);

  useLayoutEffect(() => {
    if (!pendingOpen) return;
    const sync = () => {
      const r = pillBtnRef.current?.getBoundingClientRect();
      if (!r) return;
      const right = Math.max(16, Math.round(window.innerWidth - r.right));
      setPopPos({ right, top: Math.round(r.bottom + 8) });
    };
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, [pendingOpen]);

  useEffect(() => {
    if (!pendingOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!pillBtnRef.current?.contains(t) && !popRef.current?.contains(t)) {
        setPendingOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPendingOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [pendingOpen]);

  const handleClose = async () => {
    if (onRequestClose) {
      onRequestClose();
      return;
    }
    if (isTauri()) {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    }
  };

  const moduleName = activeModule
    ? activeModule.manifest.nav?.label || activeModule.manifest.name
    : null;
  const canClickHome = Boolean(onGoHome && (!isHome || activeModule));

  return (
    <header className="tauri-drag shrink-0 px-5 pt-4 pb-2.5 flex items-center justify-between gap-3 z-30">
      <div className="tauri-no-drag flex items-center gap-2.5 shrink-0 min-w-0">
        <div
          data-glass-region="brand-pill"
          className="lg-bar rounded-full h-9 px-3.5 flex items-center gap-2 text-[var(--text-primary)] min-w-0"
        >
          {canClickHome ? (
            <Tooltip label="返回今天首页" side="bottom">
              <button
                type="button"
                onClick={onGoHome}
                className="inline-flex items-center gap-2 text-[13px] font-semibold tracking-[-0.01em] whitespace-nowrap text-[var(--text-primary)] hover:opacity-80 cursor-pointer transition-opacity"
              >
                <PrismMark size={18} />
                <span>VetroBox</span>
              </button>
            </Tooltip>
          ) : (
            <div className="inline-flex items-center gap-2 text-[13px] font-semibold tracking-[-0.01em] whitespace-nowrap">
              <PrismMark size={18} />
              <span>VetroBox</span>
            </div>
          )}

          {moduleName && (
            <>
              <span className="text-[var(--text-muted)] opacity-55 text-[12px] select-none">
                /
              </span>
              <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate max-w-[200px]">
                {moduleName}
              </span>
            </>
          )}
        </div>

        {leftExtra}
      </div>

      {/* Right side: Off-home pending pill + Pure wallpaper showcase + window controls */}
      <div className="tauri-no-drag flex items-center gap-2 shrink-0">
        {showOffHomePill && (
          <Tooltip
            label={
              hasCritical
                ? `有 ${criticalSignals.length} 项紧急异常，共 ${pendingTotal} 项待处理`
                : `当前有 ${pendingTotal} 项待处理`
            }
            side="bottom"
            disabled={pendingOpen}
          >
            <button
              ref={pillBtnRef}
              type="button"
              data-glass-region="top-pending-pill"
              aria-expanded={pendingOpen}
              onClick={() => setPendingOpen((v) => !v)}
              className="lg-bar h-9 px-3.5 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer transition-colors whitespace-nowrap"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  hasCritical ? "bg-[var(--danger)]" : "bg-[var(--warn)]"
                }`}
              />
              <span className="tabular">待处理 {pendingTotal}</span>
              <ChevronDown
                className={`w-3 h-3 text-[var(--text-muted)] transition-transform ${
                  pendingOpen ? "rotate-180" : ""
                }`}
              />
            </button>
          </Tooltip>
        )}

        {missedNotices.length > 0 && (
          <Tooltip label="托盘期间收到的 AI 提醒" side="bottom" disabled={noticesOpen}>
            <button
              ref={noticeBtnRef}
              type="button"
              onClick={() => setNoticesOpen((v) => !v)}
              className="lg-bar h-9 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer transition-colors whitespace-nowrap"
            >
              <Bell className="w-3.5 h-3.5 text-[var(--warn)] shrink-0" />
              <span className="tabular">提醒 {missedNotices.length}</span>
            </button>
          </Tooltip>
        )}

        <div
          data-glass-region="win-pill"
          className="lg-bar rounded-full h-9 px-1.5 flex items-center gap-0.5 shrink-0"
        >
          <Tooltip label="纯享壁纸（Esc 退出）" side="bottom">
            <button
              type="button"
              aria-label="纯享壁纸"
              onClick={onEnterShowcase}
              className="h-7 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap transition-colors"
            >
              <Eye className="w-3.5 h-3.5 shrink-0" />
              <span>纯享壁纸</span>
            </button>
          </Tooltip>
          <span className="w-px h-3.5 bg-[var(--hairline-strong)] mx-0.5" />
          <Tooltip label="收起为桌宠" side="bottom">
            <button
              type="button"
              aria-label="收起为桌宠"
              onClick={onCollapseToPet}
              className="h-7 w-7 rounded-full inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
            >
              <Minimize2 className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
          <Tooltip label={isMaximized ? "还原窗口" : "全屏窗口"} side="bottom">
            <button
              type="button"
              aria-label={isMaximized ? "还原窗口" : "全屏窗口"}
              onClick={() => void handleToggleMaximize()}
              className="h-7 w-7 rounded-full inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
            >
              {isMaximized ? (
                <Minimize className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
          </Tooltip>
          {isTauri() && (
            <Tooltip label="关闭窗口" side="bottom">
              <button
                type="button"
                aria-label="关闭窗口"
                onClick={handleClose}
                className="h-7 w-7 rounded-full inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--danger)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Ephemeral missed notices popover (cleared once viewed, never persisted) */}
      {noticesOpen &&
        noticePos &&
        missedNotices.length > 0 &&
        createPortal(
          <div
            ref={noticePopRef}
            className="lg-popover anim-fade-up fixed w-[min(360px,calc(100vw-32px))] rounded-2xl p-3.5 z-[1500] flex flex-col gap-2"
            style={{ right: noticePos.right, top: noticePos.top }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                刚刚收到的提醒
              </span>
              <button
                type="button"
                onClick={() => {
                  setNoticesOpen(false);
                  onClearMissedNotices?.();
                }}
                className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                已读清空
              </button>
            </div>
            <div className="flex flex-col gap-1.5 max-h-[280px] overflow-y-auto glass-scroll">
              {missedNotices.map((n) => {
                const ag = getAgentStyle(n.agent);
                return (
                  <div
                    key={n.id}
                    className="rounded-xl px-3 py-2 bg-[var(--glass-sub-bg)] border border-[var(--hairline)] flex flex-col gap-0.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                      <span className="font-medium text-[var(--text-secondary)]">
                        {n.title || ag.label}
                      </span>
                      <span className="font-mono">{ag.short}</span>
                    </div>
                    <div className="text-[12px] leading-snug text-[var(--text-primary)]">
                      {n.message}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>,
          document.body,
        )}

      {/* Off-home unified pending popover */}
      {pendingOpen &&
        popPos &&
        createPortal(
          <div
            ref={popRef}
            className="lg-popover anim-fade-up fixed w-[min(560px,calc(100vw-32px))] rounded-2xl p-4 z-[1500]"
            style={{ right: popPos.right, top: popPos.top }}
          >
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                  待处理事项
                </span>
                <span className="text-[11.5px] text-[var(--text-muted)] tabular">
                  共 {pendingTotal} 项
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {onGoHome && (
                  <button
                    type="button"
                    onClick={() => {
                      setPendingOpen(false);
                      onGoHome();
                    }}
                    className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
                  >
                    <ArrowLeft className="w-3 h-3" />
                    回到今天
                  </button>
                )}
                <Tooltip label="关闭" side="left">
                  <button
                    type="button"
                    aria-label="关闭"
                    onClick={() => setPendingOpen(false)}
                    className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </Tooltip>
              </div>
            </div>

            <div className="flex flex-col gap-3 max-h-[380px] overflow-y-auto glass-scroll pr-1">
              {/* Section 1: Critical Incidents */}
              {criticalSignals.length > 0 && (
                <div>
                  <div className="text-[11px] font-semibold text-[var(--danger)] mb-1.5">
                    紧急异常
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {criticalSignals.map((sig) => (
                      <div
                        key={sig.id}
                        className="lg-sub rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--danger)] shrink-0" />
                            <span className="font-medium text-[var(--danger)]">
                              {sig.module_label || sig.module_id}
                            </span>
                            {sig.hit_count > 1 && (
                              <span className="font-mono tabular">×{sig.hit_count}</span>
                            )}
                            {sig.metric?.value && (
                              <span className="font-mono tabular text-[var(--danger)]">
                                {sig.metric.value}
                              </span>
                            )}
                          </div>
                          <div className="text-[13px] font-semibold text-[var(--text-primary)] truncate mt-0.5">
                            {sig.title}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {sig.actions.slice(0, 2).map((act, idx) => (
                            <button
                              key={act.id}
                              type="button"
                              onClick={() => {
                                onActSignal?.(sig.id, act.type, act.id, act.payload ?? null);
                                if (act.type === "navigate_module") setPendingOpen(false);
                              }}
                              className={
                                idx === 0
                                  ? "h-7 px-2.5 rounded-lg text-[11.5px] font-semibold bg-[var(--text-primary)] text-[var(--bg-base)] hover:opacity-90 cursor-pointer whitespace-nowrap"
                                  : "h-7 px-2.5 rounded-lg text-[11.5px] font-medium bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                              }
                            >
                              {act.label}
                            </button>
                          ))}
                          {sig.actions.length === 0 && onActSignal && (
                            <button
                              type="button"
                              onClick={() => onActSignal(sig.id, "dismiss")}
                              className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                            >
                              知道了
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Section 2: Actionable Sub-Workbench / AI Signals */}
              {normalSignals.length > 0 && (
                <div>
                  <div className="text-[11px] font-medium text-[var(--text-muted)] mb-1.5">
                    外部与子工作台消息
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {normalSignals.map((sig) => (
                      <div
                        key={sig.id}
                        className="lg-sub rounded-xl px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                sig.severity === "warn" ? "bg-[var(--warn)]" : "bg-[var(--ok)]"
                              }`}
                            />
                            <span>{sig.module_label || sig.module_id}</span>
                            {sig.hit_count > 1 && (
                              <span className="font-mono tabular">×{sig.hit_count}</span>
                            )}
                          </div>
                          <div className="text-[13px] font-medium text-[var(--text-primary)] truncate mt-0.5">
                            {sig.title}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {sig.actions.slice(0, 2).map((act, idx) => (
                            <button
                              key={act.id}
                              type="button"
                              onClick={() => {
                                onActSignal?.(sig.id, act.type, act.id, act.payload ?? null);
                                if (act.type === "navigate_module") setPendingOpen(false);
                              }}
                              className={
                                idx === 0
                                  ? "h-7 px-2.5 rounded-lg text-[11.5px] font-semibold bg-[var(--text-primary)] text-[var(--bg-base)] hover:opacity-90 cursor-pointer whitespace-nowrap"
                                  : "h-7 px-2.5 rounded-lg text-[11.5px] font-medium bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                              }
                            >
                              {act.label}
                            </button>
                          ))}
                          {sig.actions.length === 0 && onActSignal && (
                            <button
                              type="button"
                              onClick={() => onActSignal(sig.id, "dismiss")}
                              className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                            >
                              已处理
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Section 3: Overdue Items */}
              {overdueItems.length > 0 && (
                <div>
                  <div className="text-[11px] font-medium text-[var(--text-muted)] mb-1.5">
                    已逾期
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {overdueItems.map((it) => (
                      <div
                        key={it.id}
                        className="lg-sub rounded-xl px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onOpenItem?.(it.id);
                            setPendingOpen(false);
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
                          {onCompleteOverdue && (
                            <button
                              type="button"
                              onClick={() => onCompleteOverdue(it.id)}
                              className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1 bg-[var(--ok-soft)] text-[var(--ok)] hover:brightness-110 cursor-pointer whitespace-nowrap"
                            >
                              <Check className="w-3 h-3" /> 已完成
                            </button>
                          )}
                          {onDeferTomorrow && (
                            <button
                              type="button"
                              onClick={() => onDeferTomorrow(it.id)}
                              className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-hover)] text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                            >
                              <CalendarClock className="w-3 h-3" /> 顺延明天
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Section 4: Yesterday Unsettled Daily Habits */}
              {unsettledDailies.length > 0 && (
                <div>
                  <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)] mb-1.5">
                    <span>昨日未打卡</span>
                    <span className="tabular">每日 {rolloverHhmm} 重置</span>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {unsettledDailies.map((u) => {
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
                              {onRetroCheckin && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onRetroCheckin(u.occurrence.item_id, u.occurrence.logical_date)
                                  }
                                  className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1 bg-[var(--ok-soft)] text-[var(--ok)] hover:brightness-110 cursor-pointer whitespace-nowrap"
                                >
                                  <Check className="w-3 h-3" /> 补打卡
                                </button>
                              )}
                              {onSkipDaily && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReasonPicker(reasonPicker === key ? null : key)
                                  }
                                  className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                                >
                                  <FastForward className="w-3 h-3" /> 跳过
                                </button>
                              )}
                              {onMissDaily && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onMissDaily(u.occurrence.item_id, u.occurrence.logical_date)
                                  }
                                  className="h-7 px-2 rounded-lg text-[11.5px] text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer whitespace-nowrap"
                                >
                                  未完成
                                </button>
                              )}
                            </div>
                          </div>
                          {reasonPicker === key && onSkipDaily && (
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
            </div>
          </div>,
          document.body,
        )}
    </header>
  );
}
