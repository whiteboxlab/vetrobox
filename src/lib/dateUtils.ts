export const WD_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;

export function startOfLocalDay(base: Date): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate());
}

export function startOfWeekMon(base: Date): Date {
  const d = startOfLocalDay(base);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

/** End of today (23:59 local), falling back to +4h if within 20 minutes of midnight. */
export function defaultTodayDueMs(nowMs = Date.now()): number {
  const d = new Date(nowMs);
  d.setHours(23, 59, 0, 0);
  const ms = d.getTime();
  return ms > nowMs + 20 * 60_000 ? ms : nowMs + 4 * 3_600_000;
}

export function toLocalDateTimeInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatRelativeAgo(tsMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 60) return "刚刚";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m 前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h 前`;
  return `${Math.floor(hrs / 24)}天前`;
}
