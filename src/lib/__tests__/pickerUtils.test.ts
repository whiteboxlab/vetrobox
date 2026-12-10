import { describe, expect, it } from "vitest";
import {
  buildMonthGrid,
  computePopoverPosition,
  daysInMonth,
  formatDurationLabel,
  formatFriendlyDateTime,
  formatLocalDateTimeValue,
  getDateTimeQuickPresets,
  parseFlexibleTimeInput,
  parseLocalDateTimeValue,
  stepYearMonth,
} from "../pickerUtils";

describe("pickerUtils calendar & date-time math", () => {
  it("builds exact 42-cell ISO Monday-first grids including leap years and year rollovers", () => {
    // Feb 2028 is a leap year (29 days), Feb 1 2028 is Tuesday (leadCount = 1 -> Jan 31)
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(2026, 2)).toBe(28);

    const feb2028 = buildMonthGrid(2028, 2, new Date(2028, 1, 29));
    expect(feb2028).toHaveLength(42);
    expect(feb2028[0]).toMatchObject({ year: 2028, month: 1, day: 31, inCurrentMonth: false });
    expect(feb2028[1]).toMatchObject({ year: 2028, month: 2, day: 1, inCurrentMonth: true });
    expect(feb2028[29]).toMatchObject({
      year: 2028,
      month: 2,
      day: 29,
      inCurrentMonth: true,
      isToday: true,
    });
    expect(feb2028[30]).toMatchObject({ year: 2028, month: 3, day: 1, inCurrentMonth: false });

    // Cross-year stepping Dec -> Jan and Jan -> Dec
    expect(stepYearMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(stepYearMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
  });

  it("parses and formats local datetime strings and rejects impossible dates", () => {
    const ok = parseLocalDateTimeValue("2026-12-10T23:59");
    expect(ok).toEqual({ year: 2026, month: 12, day: 10, hour: 23, minute: 59 });
    expect(formatLocalDateTimeValue(ok!)).toBe("2026-12-10T23:59");

    // Reject impossible calendar dates & invalid times
    expect(parseLocalDateTimeValue("2026-02-29T10:00")).toBeNull();
    expect(parseLocalDateTimeValue("2026-13-01T10:00")).toBeNull();
    expect(parseLocalDateTimeValue("2026-12-10T24:00")).toBeNull();
    expect(parseLocalDateTimeValue("2026-12-10T10:60")).toBeNull();
    expect(parseLocalDateTimeValue("")).toBeNull();
  });

  it("formats friendly date labels across today, tomorrow, day-after, same year, and next year", () => {
    const baseNow = new Date(2026, 11, 10, 14, 0, 0).getTime();
    expect(formatFriendlyDateTime("2026-12-10T23:59", baseNow)).toBe("今天 · 23:59");
    expect(formatFriendlyDateTime("2026-12-11T09:30", baseNow)).toBe("明天 · 09:30");
    expect(formatFriendlyDateTime("2026-12-12T18:00", baseNow)).toBe("后天 · 18:00");
    expect(formatFriendlyDateTime("2026-12-18T14:30", baseNow)).toBe("12月18日 周五 · 14:30");
    expect(formatFriendlyDateTime("2027-01-05T09:00", baseNow)).toBe("2027年1月5日 · 09:00");

    const presets = getDateTimeQuickPresets(baseNow);
    expect(presets).toHaveLength(4);
    expect(presets.every((p) => parseLocalDateTimeValue(p.value) !== null)).toBe(true);
  });

  it("parses flexible time strings including full-width Chinese colons & 3/4-digit shorthand", () => {
    expect(parseFlexibleTimeInput("08:30")?.formatted).toBe("08:30");
    expect(parseFlexibleTimeInput("8:5")?.formatted).toBe("08:05");
    expect(parseFlexibleTimeInput("21：30")?.formatted).toBe("21:30");
    expect(parseFlexibleTimeInput("830")?.formatted).toBe("08:30");
    expect(parseFlexibleTimeInput("2145")?.formatted).toBe("21:45");
    expect(parseFlexibleTimeInput("9")?.formatted).toBe("09:00");

    expect(parseFlexibleTimeInput("24:00")).toBeNull();
    expect(parseFlexibleTimeInput("12:60")).toBeNull();
    expect(parseFlexibleTimeInput("9999")).toBeNull();
    expect(parseFlexibleTimeInput("")).toBeNull();
  });

  it("formats optional durations cleanly without forcing empty strings", () => {
    expect(formatDurationLabel("")).toBe("");
    expect(formatDurationLabel("   ")).toBe("");
    expect(formatDurationLabel("15")).toBe("15 分钟");
    expect(formatDurationLabel("60")).toBe("1 小时");
    expect(formatDurationLabel("90")).toBe("1 小时 30 分");
    expect(formatDurationLabel("120")).toBe("2 小时");
  });

  it("flips popover above anchor near bottom edge and clamps horizontally inside viewport", () => {
    // Near bottom-right corner -> flips up and shifts left inside viewport
    const pos = computePopoverPosition(
      { top: 780, bottom: 816, left: 1200, right: 1400, width: 200 },
      412,
      376,
      1440,
      900,
    );
    expect(pos.top).toBeLessThan(780);
    expect(pos.top).toBeGreaterThanOrEqual(12);
    expect(pos.left + 412).toBeLessThanOrEqual(1440 - 12);

    // Plenty of room below -> stays cleanly below trigger
    const posBelow = computePopoverPosition(
      { top: 200, bottom: 236, left: 300, right: 500, width: 200 },
      256,
      332,
      1440,
      900,
    );
    expect(posBelow.top).toBe(242);
    expect(posBelow.left).toBe(300);
  });
});
