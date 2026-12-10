import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  Minus,
  Plus,
  Timer,
  X,
} from "lucide-react";
import {
  buildMonthGrid,
  computePopoverPosition,
  formatDurationLabel,
  formatFriendlyDateTime,
  formatLocalDateTimeValue,
  getDateTimeQuickPresets,
  msToDateParts,
  pad2,
  parseFlexibleTimeInput,
  parseLocalDateTimeValue,
  stepYearMonth,
  type DateTimeParts,
} from "../lib/pickerUtils";

const HOURS_24 = Array.from({ length: 24 }, (_, i) => i);
const MINUTES_60 = Array.from({ length: 60 }, (_, i) => i);
const WEEKDAY_HEADERS = ["一", "二", "三", "四", "五", "六", "日"] as const;

const POPOVER_GLASS_STYLE: React.CSSProperties = {
  background: "var(--glass-popover)",
  border: "1px solid var(--bubble-border)",
  boxShadow: "var(--shadow-popover), inset 0 1px 0 0 var(--bubble-top-sheen)",
  backdropFilter: "blur(28px) saturate(1.35)",
};

/**
 * Shared floating portal hook: auto-reposition on scroll/resize, click-outside close,
 * and capture-phase Escape interception so Esc closes ONLY the active picker popover.
 */
function useFloatingPopover(
  open: boolean,
  setOpen: (v: boolean) => void,
  triggerRef: React.RefObject<HTMLElement | null>,
  panelRef: React.RefObject<HTMLElement | null>,
  panelW: number,
  panelH: number,
) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const reposition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos(computePopoverPosition(rect, panelW, panelH, window.innerWidth, window.innerHeight));
  }, [triggerRef, panelW, panelH]);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    reposition();
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!triggerRef.current?.contains(target) && !panelRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open, setOpen, triggerRef, panelRef, reposition]);

  return pos;
}

/**
 * Reusable silky dual scroll columns (00..23 hours + 00..59 minutes) with auto-centering on open.
 */
function DualTimeColumns({
  hour,
  minute,
  scrollTargetHour,
  scrollTargetMinute,
  open,
  heightClass = "h-[206px]",
  onSelectHour,
  onSelectMinute,
}: {
  hour: number | null;
  minute: number | null;
  scrollTargetHour: number;
  scrollTargetMinute: number;
  open: boolean;
  heightClass?: string;
  onSelectHour: (h: number) => void;
  onSelectMinute: (m: number) => void;
}) {
  const hourListRef = useRef<HTMLDivElement>(null);
  const minListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const ROW_PITCH = 30; // 28px (h-7) + 2px (gap-0.5)
    const centerItem = (box: HTMLDivElement | null, selector: string) => {
      if (!box) return;
      const item = box.querySelector<HTMLElement>(selector);
      if (!item) return;
      const rawTop = Math.max(0, item.offsetTop - box.clientHeight / 2 + item.clientHeight / 2);
      // Snap strictly to whole-row pitch so top/bottom digits are NEVER sliced in half at rest
      box.scrollTop = Math.round(rawTop / ROW_PITCH) * ROW_PITCH;
    };
    const raf = requestAnimationFrame(() => {
      centerItem(hourListRef.current, `[data-hour="${scrollTargetHour}"]`);
      centerItem(minListRef.current, `[data-minute="${scrollTargetMinute}"]`);
    });
    return () => cancelAnimationFrame(raf);
    // Center strictly when opening so clicking an item doesn't jerk the scroll list mid-click
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <div className="grid grid-cols-2 gap-1.5 min-h-0">
      <div className="flex flex-col min-h-0">
        <div className="text-center text-[11px] font-medium text-[var(--text-muted)] pb-1">时</div>
        <div
          ref={hourListRef}
          className={`relative ${heightClass} overflow-y-auto glass-scroll flex flex-col gap-0.5 pr-0.5 snap-y`}
        >
          {HOURS_24.map((h) => {
            const active = hour !== null && h === hour;
            return (
              <button
                key={h}
                type="button"
                data-hour={h}
                onClick={() => onSelectHour(h)}
                className={`h-7 shrink-0 rounded-lg font-mono tabular text-[12.5px] transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--accent)] text-[var(--text-on-accent)] font-semibold"
                    : "text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {pad2(h)}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col min-h-0">
        <div className="text-center text-[11px] font-medium text-[var(--text-muted)] pb-1">分</div>
        <div
          ref={minListRef}
          className={`relative ${heightClass} overflow-y-auto glass-scroll flex flex-col gap-0.5 pr-0.5 snap-y`}
        >
          {MINUTES_60.map((m) => {
            const active = minute !== null && m === minute;
            const isQuarter = m % 15 === 0;
            return (
              <button
                key={m}
                type="button"
                data-minute={m}
                onClick={() => onSelectMinute(m)}
                className={`h-7 shrink-0 rounded-lg font-mono tabular text-[12.5px] transition-colors cursor-pointer relative ${
                  active
                    ? "bg-[var(--accent)] text-[var(--text-on-accent)] font-semibold"
                    : isQuarter
                      ? "text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--glass-surface-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {pad2(m)}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 1. GlassDateTimePicker — Silky Month Calendar + Smooth Dual Time Columns
// ============================================================================

export interface GlassDateTimePickerProps {
  value: string; // "YYYY-MM-DDTHH:mm" or ""
  onChange: (next: string) => void;
  ariaLabel: string;
  placeholder?: string;
  clearable?: boolean;
  disabled?: boolean;
  className?: string;
}

export function GlassDateTimePicker({
  value,
  onChange,
  ariaLabel,
  placeholder = "选择日期与时间",
  clearable = false,
  disabled = false,
  className = "",
}: GlassDateTimePickerProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const parsed = useMemo(() => parseLocalDateTimeValue(value), [value]);
  const fallbackParts = useMemo<DateTimeParts>(() => parsed ?? msToDateParts(Date.now()), [parsed]);

  const [viewYM, setViewYM] = useState<{ year: number; month: number }>({
    year: fallbackParts.year,
    month: fallbackParts.month,
  });
  const [timeDraft, setTimeDraft] = useState(`${pad2(fallbackParts.hour)}:${pad2(fallbackParts.minute)}`);
  const [timeInvalid, setTimeInvalid] = useState(false);

  useEffect(() => {
    if (!open) return;
    const base = parseLocalDateTimeValue(value) ?? msToDateParts(Date.now());
    setViewYM({ year: base.year, month: base.month });
    setTimeDraft(`${pad2(base.hour)}:${pad2(base.minute)}`);
    setTimeInvalid(false);
  }, [open, value]);

  const pos = useFloatingPopover(open, setOpen, triggerRef, panelRef, 412, 376);
  const grid = useMemo(() => buildMonthGrid(viewYM.year, viewYM.month), [viewYM.year, viewYM.month]);
  const presets = useMemo(() => (open ? getDateTimeQuickPresets() : []), [open]);

  const commitParts = (next: DateTimeParts) => {
    onChange(formatLocalDateTimeValue(next));
    setTimeDraft(`${pad2(next.hour)}:${pad2(next.minute)}`);
    setTimeInvalid(false);
  };

  const commitTypedTime = () => {
    const t = parseFlexibleTimeInput(timeDraft);
    if (!t) {
      setTimeInvalid(true);
      return;
    }
    commitParts({ ...fallbackParts, hour: t.hour, minute: t.minute });
  };

  const displayLabel = value ? formatFriendlyDateTime(value) : "";

  return (
    <>
      <div
        ref={triggerRef}
        className={`relative flex items-center rounded-xl border transition-colors ${
          open
            ? "border-[var(--rim-bright)] bg-[var(--glass-surface-hover)]"
            : "border-[var(--hairline-strong)] bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-surface-hover)]"
        } ${disabled ? "opacity-45 pointer-events-none" : ""} ${className}`}
      >
        <button
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => setOpen((o) => !o)}
          className="flex-1 min-w-0 h-9 px-3 inline-flex items-center gap-2 text-left cursor-pointer"
        >
          <CalendarClock className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          <span
            className={`tabular text-[12.5px] truncate ${
              displayLabel ? "text-[var(--text-primary)] font-medium" : "text-[var(--text-muted)]"
            }`}
          >
            {displayLabel || placeholder}
          </span>
        </button>
        {clearable && value && !disabled && (
          <button
            type="button"
            aria-label={`清空${ariaLabel}`}
            onClick={(e) => {
              e.stopPropagation();
              onChange("");
            }}
            className="w-7 h-7 mr-1 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={ariaLabel}
            className="anim-fade-up fixed z-[1100] w-[412px] max-w-[calc(100vw-24px)] rounded-[22px] overflow-hidden text-[var(--text-primary)] select-none"
            style={{ top: pos.top, left: pos.left, ...POPOVER_GLASS_STYLE }}
          >
            {/* Top Quick Presets Strip */}
            <div className="px-3.5 py-2.5 border-b border-[var(--hairline)] flex items-center gap-1.5 flex-wrap">
              {presets.map((pr) => {
                const isMatch = value === pr.value;
                return (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() => {
                      onChange(pr.value);
                      const p = parseLocalDateTimeValue(pr.value);
                      if (p) {
                        setViewYM({ year: p.year, month: p.month });
                        setTimeDraft(`${pad2(p.hour)}:${pad2(p.minute)}`);
                      }
                      setOpen(false);
                    }}
                    className={`h-6.5 px-2.5 rounded-full text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      isMatch
                        ? "bg-[var(--accent)] text-[var(--text-on-accent)] font-semibold"
                        : "bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                    }`}
                  >
                    {pr.label}
                  </button>
                );
              })}
            </div>

            {/* Body: Calendar (Left) + Dual Time Columns (Right) */}
            <div className="grid grid-cols-12">
              {/* Calendar Side */}
              <div className="col-span-8 p-3.5 flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="tabular text-[13.5px] font-bold tracking-tight text-[var(--text-primary)]">
                      {viewYM.year}年 {viewYM.month}月
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const now = new Date();
                        setViewYM({ year: now.getFullYear(), month: now.getMonth() + 1 });
                        commitParts({
                          ...fallbackParts,
                          year: now.getFullYear(),
                          month: now.getMonth() + 1,
                          day: now.getDate(),
                        });
                      }}
                      className="px-1.5 py-0.5 rounded-md text-[11px] font-medium bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                    >
                      今天
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="上个月"
                      onClick={() => setViewYM((v) => stepYearMonth(v.year, v.month, -1))}
                      className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="下个月"
                      onClick={() => setViewYM((v) => stepYearMonth(v.year, v.month, 1))}
                      className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Weekday Headers */}
                <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-[var(--text-muted)]">
                  {WEEKDAY_HEADERS.map((w) => (
                    <span key={w} className="h-5 leading-5">
                      {w}
                    </span>
                  ))}
                </div>

                {/* 6×7 Exact Square Day Grid */}
                <div className="grid grid-cols-7 gap-1">
                  {grid.map((cell) => {
                    const isSelected =
                      parsed != null &&
                      parsed.year === cell.year &&
                      parsed.month === cell.month &&
                      parsed.day === cell.day;
                    return (
                      <button
                        key={cell.key}
                        type="button"
                        onClick={() => {
                          if (!cell.inCurrentMonth) {
                            setViewYM({ year: cell.year, month: cell.month });
                          }
                          commitParts({
                            year: cell.year,
                            month: cell.month,
                            day: cell.day,
                            hour: fallbackParts.hour,
                            minute: fallbackParts.minute,
                          });
                        }}
                        className={`relative h-8 w-full rounded-lg tabular text-[12px] inline-flex items-center justify-center transition-colors cursor-pointer ${
                          isSelected
                            ? "bg-[var(--accent)] text-[var(--text-on-accent)] font-bold shadow-xs"
                            : cell.isToday
                              ? "ring-1 ring-[var(--rim-bright)] bg-[var(--glass-surface-soft)] text-[var(--text-primary)] font-semibold hover:bg-[var(--glass-surface-hover)]"
                              : cell.inCurrentMonth
                                ? "text-[var(--text-primary)] font-medium hover:bg-[var(--glass-surface-hover)]"
                                : "text-[var(--text-muted)] opacity-65 hover:opacity-100 hover:bg-[var(--glass-surface-soft)]"
                        }`}
                      >
                        {cell.day}
                        {cell.isToday && !isSelected && (
                          <span
                            aria-hidden="true"
                            className="absolute bottom-1 w-1 h-1 rounded-full bg-[var(--accent)]"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Time Side */}
              <div className="col-span-4 border-l border-[var(--hairline)] p-3 flex flex-col gap-2">
                <input
                  type="text"
                  aria-label="直接输入时间"
                  value={timeDraft}
                  onChange={(e) => {
                    setTimeDraft(e.target.value);
                    if (timeInvalid) setTimeInvalid(false);
                  }}
                  onBlur={commitTypedTime}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitTypedTime();
                    }
                  }}
                  placeholder="HH:MM"
                  className={`w-full h-7.5 px-2 rounded-lg text-center font-mono tabular text-[12.5px] font-semibold bg-[var(--glass-surface-soft)] border text-[var(--text-primary)] focus:outline-none ${
                    timeInvalid
                      ? "border-[var(--danger)]"
                      : "border-[var(--hairline-strong)] focus:border-[var(--accent)]"
                  }`}
                />
                <DualTimeColumns
                  hour={fallbackParts.hour}
                  minute={fallbackParts.minute}
                  scrollTargetHour={fallbackParts.hour}
                  scrollTargetMinute={fallbackParts.minute}
                  open={open}
                  heightClass="h-[208px]"
                  onSelectHour={(h) => commitParts({ ...fallbackParts, hour: h })}
                  onSelectMinute={(m) => commitParts({ ...fallbackParts, minute: m })}
                />
              </div>
            </div>

            {/* Bottom Footer */}
            <div className="px-3.5 py-2.5 border-t border-[var(--hairline)] bg-[var(--glass-surface-soft)] flex items-center justify-between gap-2">
              <span className="tabular text-[11.5px] text-[var(--text-muted)] truncate">
                {displayLabel || "未选择时间"}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {clearable && value && (
                  <button
                    type="button"
                    onClick={() => {
                      onChange("");
                      setOpen(false);
                    }}
                    className="h-7 px-2.5 rounded-full text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                  >
                    清空
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (!value) {
                      commitParts(fallbackParts);
                    }
                    setOpen(false);
                  }}
                  className="h-7 px-3.5 rounded-full text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer"
                >
                  确定
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

// ============================================================================
// 2. GlassTimePicker — Optional/Clearable HH:MM Picker (Zero Native Clock!)
// ============================================================================

export interface GlassTimePickerProps {
  value: string; // "HH:MM" or ""
  onChange: (next: string) => void;
  ariaLabel: string;
  placeholder?: string;
  clearable?: boolean;
  clearLabel?: string;
  compact?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  presets?: string[];
  className?: string;
}

const DEFAULT_TIME_PRESETS = ["08:00", "12:30", "18:00", "21:30"];

export function GlassTimePicker({
  value,
  onChange,
  ariaLabel,
  placeholder = "不限时间",
  clearable = false,
  clearLabel = "不限时间",
  compact = false,
  disabled = false,
  invalid = false,
  presets = DEFAULT_TIME_PRESETS,
  className = "",
}: GlassTimePickerProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const parsed = useMemo(() => parseFlexibleTimeInput(value), [value]);
  const selectedHour = parsed?.hour ?? null;
  const selectedMinute = parsed?.minute ?? null;
  const browseHour = parsed?.hour ?? 8;
  const browseMinute = parsed?.minute ?? 0;

  const [draft, setDraft] = useState(parsed?.formatted ?? "");
  const [draftInvalid, setDraftInvalid] = useState(false);

  useEffect(() => {
    if (!open) return;
    const p = parseFlexibleTimeInput(value);
    setDraft(p?.formatted ?? "");
    setDraftInvalid(false);
  }, [open, value]);

  const pos = useFloatingPopover(open, setOpen, triggerRef, panelRef, 256, 304);

  const commitHM = (h: number, m: number) => {
    const formatted = `${pad2(h)}:${pad2(m)}`;
    onChange(formatted);
    setDraft(formatted);
    setDraftInvalid(false);
  };

  const commitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      if (clearable) {
        onChange("");
        setDraftInvalid(false);
      }
      return;
    }
    const p = parseFlexibleTimeInput(trimmed);
    if (!p) {
      setDraftInvalid(true);
      return;
    }
    commitHM(p.hour, p.minute);
  };

  return (
    <>
      <div
        ref={triggerRef}
        className={`relative flex items-center rounded-xl border transition-colors ${
          invalid
            ? "border-[var(--danger)] bg-[var(--glass-surface-soft)]"
            : open
              ? "border-[var(--rim-bright)] bg-[var(--glass-surface-hover)]"
              : "border-[var(--hairline-strong)] bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-surface-hover)]"
        } ${disabled ? "opacity-45 pointer-events-none" : ""} ${className}`}
      >
        <button
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => setOpen((o) => !o)}
          className={`flex-1 min-w-0 inline-flex items-center gap-2 text-left cursor-pointer ${
            compact ? "h-8 px-2.5" : "h-9 px-3"
          }`}
        >
          <Clock className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          <span
            className={`tabular truncate ${compact ? "text-[12px]" : "text-[12.5px]"} ${
              parsed
                ? "font-mono font-medium text-[var(--text-primary)]"
                : "text-[var(--text-muted)]"
            }`}
          >
            {parsed ? parsed.formatted : placeholder}
          </span>
        </button>

        {clearable && parsed && !disabled && (
          <button
            type="button"
            aria-label={`清空${ariaLabel}`}
            onClick={(e) => {
              e.stopPropagation();
              onChange("");
            }}
            className="w-6.5 h-6.5 mr-1 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={ariaLabel}
            className="anim-fade-up fixed z-[1100] w-[256px] rounded-[20px] overflow-hidden text-[var(--text-primary)] select-none"
            style={{ top: pos.top, left: pos.left, ...POPOVER_GLASS_STYLE }}
          >
            {/* Quick-pick time chips — clean single 4-column row */}
            {presets.length > 0 && (
              <div className="px-3 pt-2.5 pb-2 border-b border-[var(--hairline)] grid grid-cols-4 gap-1.5">
                {presets.slice(0, 4).map((t) => {
                  const isMatch = parsed?.formatted === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        onChange(t);
                        setDraft(t);
                        setOpen(false);
                      }}
                      className={`h-6.5 rounded-full font-mono tabular text-[11px] font-medium transition-colors cursor-pointer ${
                        isMatch
                          ? "bg-[var(--accent)] text-[var(--text-on-accent)] font-semibold"
                          : "bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                      }`}
                    >
                      {t}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Editable Digital Readout + Dual Smooth Columns */}
            <div className="p-3 flex flex-col gap-2">
              <input
                type="text"
                aria-label="输入时间 HH:MM"
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  if (draftInvalid) setDraftInvalid(false);
                }}
                onBlur={commitDraft}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitDraft();
                    if (!draftInvalid) setOpen(false);
                  }
                }}
                placeholder="输入如 08:30 或 2130"
                className={`w-full h-8 px-2.5 rounded-xl text-center font-mono tabular text-[13px] font-semibold bg-[var(--glass-surface-soft)] border text-[var(--text-primary)] placeholder:text-[var(--text-muted)] placeholder:font-sans placeholder:font-normal placeholder:text-[11.5px] focus:outline-none ${
                  draftInvalid
                    ? "border-[var(--danger)]"
                    : "border-[var(--hairline-strong)] focus:border-[var(--accent)]"
                }`}
              />

              <DualTimeColumns
                hour={selectedHour}
                minute={selectedMinute}
                scrollTargetHour={browseHour}
                scrollTargetMinute={browseMinute}
                open={open}
                heightClass="h-[178px]"
                onSelectHour={(h) => commitHM(h, parsed ? parsed.minute : 0)}
                onSelectMinute={(m) => commitHM(parsed ? parsed.hour : 8, m)}
              />
            </div>

            {/* Footer */}
            <div className="px-3 py-2 border-t border-[var(--hairline)] bg-[var(--glass-surface-soft)] flex items-center justify-between gap-2">
              {clearable ? (
                <button
                  type="button"
                  onClick={() => {
                    onChange("");
                    setOpen(false);
                  }}
                  className="h-7 px-2.5 rounded-full text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                >
                  {clearLabel}
                </button>
              ) : (
                <span className="text-[11px] text-[var(--text-muted)] font-mono tabular">
                  {parsed?.formatted ?? "24 小时制"}
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  if (draft.trim()) {
                    commitDraft();
                  } else if (!clearable && !parsed) {
                    commitHM(browseHour, browseMinute);
                  }
                  setOpen(false);
                }}
                className="h-7 px-3.5 rounded-full text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer"
              >
                完成
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

// ============================================================================
// 3. GlassDurationInput — Optional Duration Presets + Tactile Stepper (No Spin Arrows!)
// ============================================================================

export interface GlassDurationInputProps {
  value: string; // minute count as string, or "" when left empty
  onChange: (next: string) => void;
  ariaLabel: string;
  placeholder?: string;
  clearable?: boolean;
  min?: number;
  max?: number;
  step?: number;
  className?: string;
}

const DURATION_PRESETS = [
  { min: 5, label: "5 分" },
  { min: 10, label: "10 分" },
  { min: 15, label: "15 分" },
  { min: 20, label: "20 分" },
  { min: 30, label: "30 分" },
  { min: 45, label: "45 分" },
  { min: 60, label: "1 小时" },
  { min: 120, label: "2 小时" },
];

export function GlassDurationInput({
  value,
  onChange,
  ariaLabel,
  placeholder = "不设时长",
  clearable = true,
  min = 5,
  max = 480,
  step = 5,
  className = "",
}: GlassDurationInputProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const pos = useFloatingPopover(open, setOpen, triggerRef, panelRef, 256, 234);

  const numVal = useMemo(() => {
    const t = value.trim();
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  }, [value]);

  const [customDraft, setCustomDraft] = useState(numVal != null ? String(numVal) : "");

  useEffect(() => {
    if (!open) return;
    setCustomDraft(numVal != null ? String(numVal) : "");
  }, [open, numVal]);

  const applyClamped = (next: number) => {
    const clamped = Math.max(min, Math.min(max, Math.round(next)));
    onChange(String(clamped));
    setCustomDraft(String(clamped));
  };

  const label = formatDurationLabel(value);

  return (
    <>
      <div
        ref={triggerRef}
        className={`relative flex items-center rounded-xl border transition-colors ${
          open
            ? "border-[var(--rim-bright)] bg-[var(--glass-surface-hover)]"
            : "border-[var(--hairline-strong)] bg-[var(--glass-surface-soft)] hover:bg-[var(--glass-surface-hover)]"
        } ${className}`}
      >
        <button
          type="button"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => setOpen((o) => !o)}
          className="flex-1 min-w-0 h-9 px-3 inline-flex items-center gap-2 text-left cursor-pointer"
        >
          <Timer className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          <span
            className={`tabular text-[12.5px] truncate ${
              label ? "text-[var(--text-primary)] font-medium" : "text-[var(--text-muted)]"
            }`}
          >
            {label || placeholder}
          </span>
        </button>

        {clearable && numVal != null && (
          <button
            type="button"
            aria-label={`清空${ariaLabel}`}
            onClick={(e) => {
              e.stopPropagation();
              onChange("");
            }}
            className="w-6.5 h-6.5 mr-1 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={ariaLabel}
            className="anim-fade-up fixed z-[1100] w-[256px] rounded-[20px] overflow-hidden text-[var(--text-primary)] select-none"
            style={{ top: pos.top, left: pos.left, ...POPOVER_GLASS_STYLE }}
          >
            <div className="p-3 flex flex-col gap-3">
              {/* 2×4 Quick Duration Chips */}
              <div className="grid grid-cols-4 gap-1.5">
                {DURATION_PRESETS.map((p) => {
                  const active = numVal === p.min;
                  return (
                    <button
                      key={p.min}
                      type="button"
                      onClick={() => {
                        onChange(String(p.min));
                        setOpen(false);
                      }}
                      className={`h-8 rounded-xl tabular text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? "bg-[var(--accent)] text-[var(--text-on-accent)] font-semibold"
                          : "bg-[var(--glass-surface-soft)] border border-[var(--hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)]"
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>

              {/* Tactile Stepper Row (Zero Browser Spin Arrows) */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="减少分钟"
                  onClick={() => applyClamped((numVal ?? 15) - step)}
                  className="w-8 h-8 rounded-xl inline-flex items-center justify-center bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <div className="flex-1 min-w-0 h-8 px-2.5 rounded-xl bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] flex items-center gap-1.5 focus-within:border-[var(--accent)]">
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="自定义分钟数"
                    value={customDraft}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/[^\d]/g, "");
                      setCustomDraft(digits);
                      if (!digits) {
                        onChange("");
                      } else {
                        onChange(digits);
                      }
                    }}
                    onBlur={() => {
                      if (!customDraft.trim()) return;
                      const n = Number(customDraft);
                      if (Number.isFinite(n)) applyClamped(n);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (customDraft.trim()) {
                          const n = Number(customDraft);
                          if (Number.isFinite(n)) applyClamped(n);
                        }
                        setOpen(false);
                      }
                    }}
                    placeholder="自定义"
                    className="w-full min-w-0 bg-transparent border-0 text-center font-mono tabular text-[12.5px] font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] placeholder:font-sans placeholder:font-normal focus:outline-none"
                  />
                  <span className="text-[11px] text-[var(--text-muted)] shrink-0">分钟</span>
                </div>
                <button
                  type="button"
                  aria-label="增加分钟"
                  onClick={() => applyClamped((numVal ?? 0) + step)}
                  className="w-8 h-8 rounded-xl inline-flex items-center justify-center bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="px-3 py-2 border-t border-[var(--hairline)] bg-[var(--glass-surface-soft)] flex items-center justify-between gap-2">
              {clearable ? (
                <button
                  type="button"
                  onClick={() => {
                    onChange("");
                    setOpen(false);
                  }}
                  className="h-7 px-2.5 rounded-full text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                >
                  不设时长
                </button>
              ) : (
                <span className="text-[11px] text-[var(--text-muted)]">
                  {min}–{max} 分钟
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  if (customDraft.trim()) {
                    const n = Number(customDraft);
                    if (Number.isFinite(n)) applyClamped(n);
                  }
                  setOpen(false);
                }}
                className="h-7 px-3.5 rounded-full text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer"
              >
                确定
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
