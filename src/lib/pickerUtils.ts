const WD_SHORT = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

export interface DateTimeParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  minute: number; // 0..59
}

export interface CalendarCell {
  year: number;
  month: number; // 1..12
  day: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  key: string; // YYYY-MM-DD
}

export interface QuickDateTimePreset {
  id: string;
  label: string;
  value: string; // YYYY-MM-DDTHH:mm
}

export function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0");
}

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export function parseLocalDateTimeValue(val: string | null | undefined): DateTimeParts | null {
  if (!val) return null;
  const m = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  if (month < 1 || month > 12 || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) return null;
  return { year, month, day, hour, minute };
}

export function formatLocalDateTimeValue(parts: DateTimeParts): string {
  const maxDay = daysInMonth(parts.year, parts.month);
  const safeDay = Math.max(1, Math.min(maxDay, parts.day));
  const safeHour = Math.max(0, Math.min(23, parts.hour));
  const safeMin = Math.max(0, Math.min(59, parts.minute));
  return `${parts.year}-${pad2(parts.month)}-${pad2(safeDay)}T${pad2(safeHour)}:${pad2(safeMin)}`;
}

export function datePartsToMs(parts: DateTimeParts): number {
  return new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0).getTime();
}

export function msToDateParts(ms: number): DateTimeParts {
  const d = new Date(ms);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    hour: d.getHours(),
    minute: d.getMinutes(),
  };
}

/**
 * Build an ISO Monday-first 6×7 (42-cell) month grid with seamless previous/next month fill.
 */
export function buildMonthGrid(
  year: number,
  month: number,
  todayRef = new Date(),
): CalendarCell[] {
  const firstDate = new Date(year, month - 1, 1);
  // ISO Monday-first offset: Mon=0 .. Sun=6
  const leadCount = (firstDate.getDay() + 6) % 7;
  const curDays = daysInMonth(year, month);

  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const prevDays = daysInMonth(prevYear, prevMonth);

  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;

  const ty = todayRef.getFullYear();
  const tm = todayRef.getMonth() + 1;
  const td = todayRef.getDate();

  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    let cy: number;
    let cm: number;
    let cd: number;
    let inCurrentMonth: boolean;
    if (i < leadCount) {
      cy = prevYear;
      cm = prevMonth;
      cd = prevDays - leadCount + 1 + i;
      inCurrentMonth = false;
    } else if (i < leadCount + curDays) {
      cy = year;
      cm = month;
      cd = i - leadCount + 1;
      inCurrentMonth = true;
    } else {
      cy = nextYear;
      cm = nextMonth;
      cd = i - (leadCount + curDays) + 1;
      inCurrentMonth = false;
    }
    cells.push({
      year: cy,
      month: cm,
      day: cd,
      inCurrentMonth,
      isToday: cy === ty && cm === tm && cd === td,
      key: `${cy}-${pad2(cm)}-${pad2(cd)}`,
    });
  }
  return cells;
}

export function stepYearMonth(year: number, month: number, deltaMonths: number): { year: number; month: number } {
  const total = year * 12 + (month - 1) + deltaMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return { year: nextYear, month: nextMonth };
}

export function formatFriendlyDateTime(val: string, nowMs = Date.now()): string {
  const p = parseLocalDateTimeValue(val);
  if (!p) return "";
  const targetDay = new Date(p.year, p.month - 1, p.day);
  const now = new Date(nowMs);
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((targetDay.getTime() - todayStart.getTime()) / 86_400_000);
  const hhmm = `${pad2(p.hour)}:${pad2(p.minute)}`;

  if (diffDays === 0) return `今天 · ${hhmm}`;
  if (diffDays === 1) return `明天 · ${hhmm}`;
  if (diffDays === 2) return `后天 · ${hhmm}`;
  if (diffDays === -1) return `昨天 · ${hhmm}`;
  const wd = WD_SHORT[targetDay.getDay()];
  if (p.year === now.getFullYear()) {
    return `${p.month}月${p.day}日 ${wd} · ${hhmm}`;
  }
  return `${p.year}年${p.month}月${p.day}日 · ${hhmm}`;
}

export function getDateTimeQuickPresets(nowMs = Date.now()): QuickDateTimePreset[] {
  const now = new Date(nowMs);
  const plus1h = new Date(nowMs + 3_600_000);
  // Round +1h smoothly to nearest 5m if close or keep exact minute
  const tonight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 0, 0);
  const tonightSafe = tonight.getTime() > nowMs + 10 * 60_000 ? tonight : new Date(nowMs + 3 * 3_600_000);
  const tomorrow10 = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 10, 0, 0, 0);
  const dow = (now.getDay() + 6) % 7; // Mon=0..Sun=6
  const daysUntilNextMon = 7 - dow;
  const nextMon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysUntilNextMon, 9, 0, 0, 0);

  return [
    { id: "1h", label: "1 小时后", value: formatLocalDateTimeValue(msToDateParts(plus1h.getTime())) },
    { id: "tonight", label: "今晚 23:59", value: formatLocalDateTimeValue(msToDateParts(tonightSafe.getTime())) },
    { id: "tomorrow", label: "明天 10:00", value: formatLocalDateTimeValue(msToDateParts(tomorrow10.getTime())) },
    { id: "next-mon", label: "下周一", value: formatLocalDateTimeValue(msToDateParts(nextMon.getTime())) },
  ];
}

/**
 * Forgiving time parser supporting "08:30", "8:30", "8：30" (CJK colon), "0830", "830", and "9" -> "09:00".
 */
export function parseFlexibleTimeInput(raw: string): { hour: number; minute: number; formatted: string } | null {
  const cleaned = raw.trim().replace(/[：.。]/g, ":");
  if (!cleaned) return null;

  let h: number;
  let m: number;

  if (cleaned.includes(":")) {
    const parts = cleaned.split(":");
    if (parts.length !== 2 || !/^\d{1,2}$/.test(parts[0]) || !/^\d{1,2}$/.test(parts[1])) {
      return null;
    }
    h = Number(parts[0]);
    m = Number(parts[1]);
  } else if (/^\d{1,2}$/.test(cleaned)) {
    h = Number(cleaned);
    m = 0;
  } else if (/^\d{3}$/.test(cleaned)) {
    h = Number(cleaned.slice(0, 1));
    m = Number(cleaned.slice(1, 3));
  } else if (/^\d{4}$/.test(cleaned)) {
    h = Number(cleaned.slice(0, 2));
    m = Number(cleaned.slice(2, 4));
  } else {
    return null;
  }

  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return { hour: h, minute: m, formatted: `${pad2(h)}:${pad2(m)}` };
}

export function formatDurationLabel(raw: string | number | null | undefined): string {
  if (raw == null) return "";
  const str = String(raw).trim();
  if (!str) return "";
  const mins = Number(str);
  if (!Number.isFinite(mins) || mins <= 0) return "";
  const rounded = Math.round(mins);
  if (rounded < 60) return `${rounded} 分钟`;
  const h = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return rem === 0 ? `${h} 小时` : `${h} 小时 ${rem} 分`;
}

export function computePopoverPosition(
  anchor: Pick<DOMRect, "top" | "bottom" | "left" | "right" | "width">,
  panelW: number,
  panelH: number,
  vw: number,
  vh: number,
  margin = 12,
  gap = 6,
): { top: number; left: number } {
  const spaceBelow = vh - anchor.bottom - margin;
  const spaceAbove = anchor.top - margin;
  let top: number;
  if (spaceBelow >= panelH + gap || spaceBelow >= spaceAbove) {
    top = Math.min(anchor.bottom + gap, vh - panelH - margin);
  } else {
    top = Math.max(margin, anchor.top - panelH - gap);
  }
  top = Math.max(margin, Math.min(top, vh - panelH - margin));

  const left = Math.max(margin, Math.min(anchor.left, vw - panelW - margin));
  return { top: Math.round(top), left: Math.round(left) };
}
