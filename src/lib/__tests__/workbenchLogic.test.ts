import { describe, expect, it } from "vitest";
import {
  buildNowCandidates,
  buildUnifiedTodayFeed,
  deriveCreateInput,
  formatSignalActionLabel,
  getFlexibleDotTone,
  pickNowCandidate,
  resolveCalendarAnchorMs,
  selectHomePulseTiles,
  sortDailyViews,
  type CreateFormState,
} from "../workbenchLogic";
import { formatSmartTime } from "../agentMeta";
import type {
  DailyItemView,
  FocusSession,
  Item,
  ModuleRecord,
  PulseWidget,
  SignalRecord,
} from "../types";

const BASE_NOW = new Date(2026, 11, 10, 14, 0, 0).getTime(); // 2026-12-10 14:00 local

function makeItem(overrides: Partial<Item> = {}): Item {
  return {
    id: "item-1",
    title: "测试任务",
    time_kind: "todo",
    effort: "short",
    status: "pending",
    priority: "normal",
    color_tag: "sapphire",
    tags: [],
    start_at: BASE_NOW - 3_600_000,
    end_at: null,
    due_at: BASE_NOW + 4 * 3_600_000,
    is_daily: false,
    reminder_tier: "bubble",
    remind_before_min: 15,
    source: { agent: "claude" },
    has_detail: false,
    version: 1,
    device_id: "test",
    created_at: BASE_NOW - 3_600_000,
    updated_at: BASE_NOW - 3_600_000,
    ...overrides,
  };
}

function makeDaily(id: string, title: string, hhmm: string | null, status: "pending" | "completed" = "pending"): DailyItemView {
  return {
    item: makeItem({
      id,
      title,
      time_kind: "untimed",
      is_daily: true,
      start_at: null,
      due_at: null,
      recurrence: { weekday_mask: 127, start_hhmm: hhmm, duration_min: 30 },
    }),
    occurrence: {
      id: `occ-${id}`,
      item_id: id,
      logical_date: "2026-12-10",
      status,
      version: 1,
      updated_at: BASE_NOW,
    },
    current_streak: 5,
    best_streak: 10,
  };
}

function makeModule(id: string, nav_order: number, enabled = true): ModuleRecord {
  return {
    id,
    source: "local_link",
    manifest: { schema_version: 1, id, name: id, version: "0.1.0", kind: "headless" },
    enabled,
    nav_order,
    notify_level: "pet",
    installed_at: BASE_NOW,
    updated_at: BASE_NOW,
  };
}

function makeWidget(module_id: string, status: PulseWidget["status"], updated_at = BASE_NOW): PulseWidget {
  return {
    module_id,
    label: module_id,
    value: "42",
    status,
    updated_at,
  };
}

function makeSignal(overrides: Partial<SignalRecord> = {}): SignalRecord {
  return {
    id: "sig-1",
    module_id: "mod-a",
    module_label: "监控",
    hit_count: 1,
    kind: "decision",
    severity: "warn",
    route_hint: "queue",
    title: "测试提醒",
    actions: [{ id: "a1", label: "加入今天", type: "promote_to_item" }],
    status: "unread",
    created_at: BASE_NOW,
    updated_at: BASE_NOW,
    ...overrides,
  };
}

function baseForm(overrides: Partial<CreateFormState> = {}): CreateFormState {
  return {
    title: "默认标题",
    bucket: "todo",
    customStart: false,
    startStr: "",
    dueStr: "2026-12-10T20:00",
    dailyHhmm: "",
    dailyMin: "30",
    effort: "short",
    priority: "normal",
    remind: "bubble",
    tagsStr: "",
    summaryMd: "",
    stepsText: "",
    linkText: "",
    costNote: "",
    ...overrides,
  };
}

describe("3-workspace feed splitting & sorting", () => {
  it("splits todos into Started (due_at ASC, >7d folded) and Upcoming (start_at ASC)", () => {
    const overdue = makeItem({
      id: "t-ov",
      status: "overdue",
      start_at: BASE_NOW - 10 * 3_600_000,
      due_at: BASE_NOW - 2 * 3_600_000,
    });
    const soonDue = makeItem({
      id: "t-soon",
      start_at: BASE_NOW - 1 * 3_600_000,
      due_at: BASE_NOW + 3 * 3_600_000,
    });
    const midDue = makeItem({
      id: "t-mid",
      start_at: BASE_NOW - 5 * 3_600_000,
      due_at: BASE_NOW + 48 * 3_600_000,
    });
    const farDue = makeItem({
      id: "t-far",
      start_at: BASE_NOW - 3_600_000,
      due_at: BASE_NOW + 12 * 86_400_000,
    });
    const upLate = makeItem({
      id: "t-up2",
      start_at: BASE_NOW + 30 * 3_600_000,
      due_at: BASE_NOW + 32 * 3_600_000,
    });
    const upEarly = makeItem({
      id: "t-up1",
      start_at: BASE_NOW + 2 * 3_600_000,
      due_at: BASE_NOW + 4 * 3_600_000,
    });

    const feed = buildUnifiedTodayFeed({
      items: [farDue, midDue, upLate, soonDue, upEarly, overdue],
      modules: [],
      signals: [],
      anchorDate: new Date(BASE_NOW),
      nowMs: BASE_NOW,
    });

    expect(feed.startedTodos.map((i) => i.id)).toEqual(["t-ov", "t-soon", "t-mid", "t-far"]);
    expect(feed.startedNearTodos.map((i) => i.id)).toEqual(["t-ov", "t-soon", "t-mid"]);
    expect(feed.startedFarTodos.map((i) => i.id)).toEqual(["t-far"]);
    expect(feed.upcomingTodos.map((i) => i.id)).toEqual(["t-up1", "t-up2"]);
    expect(feed.overdueItems.map((i) => i.id)).toEqual(["t-ov"]);
  });

  it("separates untimed tasks cleanly into long and short without leaking into todos", () => {
    const longTask = makeItem({
      id: "u-long",
      time_kind: "untimed",
      effort: "long",
      due_at: null,
    });
    const shortTask = makeItem({
      id: "u-short",
      time_kind: "untimed",
      effort: "short",
      start_at: null,
      due_at: null,
    });

    const feed = buildUnifiedTodayFeed({
      items: [shortTask, longTask],
      modules: [],
      signals: [],
      anchorDate: new Date(BASE_NOW),
      nowMs: BASE_NOW,
    });

    expect(feed.startedTodos).toHaveLength(0);
    expect(feed.upcomingTodos).toHaveLength(0);
    expect(feed.untimedLong.map((i) => i.id)).toEqual(["u-long"]);
    expect(feed.untimedShort.map((i) => i.id)).toEqual(["u-short"]);
    expect(feed.untimedItems.map((i) => i.id)).toEqual(["u-long", "u-short"]);
  });

  it("sorts daily tasks across midnight rollover boundary (03:00 -> 08:00, 21:30, 00:30, anytime)", () => {
    const d1 = makeDaily("d1", "随时喝水", null);
    const d2 = makeDaily("d2", "睡前复盘", "00:30");
    const d3 = makeDaily("d3", "晚间训练", "21:30");
    const d4 = makeDaily("d4", "晨间听力", "08:00", "completed");

    const sorted = sortDailyViews([d1, d2, d3, d4], 3, 0);
    expect(sorted.map((d) => d.item.title)).toEqual(["晨间听力", "晚间训练", "睡前复盘", "随时喝水"]);
  });

  it("anchors appointment todos on start_at day and immediate deadline todos on due_at day", () => {
    const deadlineTodo = makeItem({
      created_at: BASE_NOW,
      start_at: BASE_NOW,
      due_at: BASE_NOW + 3 * 86_400_000,
    });
    const meetingTodo = makeItem({
      created_at: BASE_NOW,
      start_at: BASE_NOW + 2 * 86_400_000,
      due_at: BASE_NOW + 2 * 86_400_000 + 3_600_000,
    });
    expect(resolveCalendarAnchorMs(deadlineTodo)).toBe(deadlineTodo.due_at);
    expect(resolveCalendarAnchorMs(meetingTodo)).toBe(meetingTodo.start_at);
  });
});

describe("formatSmartTime exact day prefixes", () => {
  it("renders same-day, yesterday, tomorrow, day-after-tomorrow, and calendar dates accurately", () => {
    expect(formatSmartTime(new Date(2026, 11, 10, 19, 30).getTime(), BASE_NOW, false)).toBe("19:30");
    expect(formatSmartTime(new Date(2026, 11, 10, 19, 30).getTime(), BASE_NOW, true)).toBe("今天 19:30");
    expect(formatSmartTime(new Date(2026, 11, 9, 18, 0).getTime(), BASE_NOW)).toBe("昨天 18:00");
    expect(formatSmartTime(new Date(2026, 11, 11, 10, 0).getTime(), BASE_NOW)).toBe("明天 10:00");
    expect(formatSmartTime(new Date(2026, 11, 12, 14, 0).getTime(), BASE_NOW)).toBe("后天 14:00");
    expect(formatSmartTime(new Date(2026, 11, 18, 9, 15).getTime(), BASE_NOW)).toBe("12/18 09:15");
  });
});

describe("deriveCreateInput 3-bucket strict validation", () => {
  it("rejects empty title, missing due on todo, and due <= start", () => {
    expect(deriveCreateInput(baseForm({ title: "   " }), BASE_NOW).ok).toBe(false);
    expect(deriveCreateInput(baseForm({ dueStr: "" }), BASE_NOW).ok).toBe(false);
    expect(
      deriveCreateInput(
        baseForm({ customStart: true, startStr: "2026-12-10T21:00", dueStr: "2026-12-10T20:00" }),
        BASE_NOW,
      ).ok,
    ).toBe(false);
  });

  it("derives immediate todo (start=now), future todo, daily, and untimed short/long cleanly", () => {
    const t1 = deriveCreateInput(baseForm({ title: "审 PR", dueStr: "2026-12-10T20:00" }), BASE_NOW);
    expect(t1.ok).toBe(true);
    if (t1.ok) {
      expect(t1.input.time_kind).toBe("todo");
      expect(t1.input.start_at).toBe(BASE_NOW);
      expect(t1.input.due_at).toBe(new Date("2026-12-10T20:00").getTime());
    }

    const d1 = deriveCreateInput(baseForm({ bucket: "daily", dailyHhmm: "07:30", dailyMin: "25" }), BASE_NOW);
    expect(d1.ok).toBe(true);
    if (d1.ok) {
      expect(d1.input.is_daily).toBe(true);
      expect(d1.input.recurrence?.start_hhmm).toBe("07:30");
      expect(d1.input.due_at).toBeNull();
    }

    const uShort = deriveCreateInput(baseForm({ bucket: "untimed", effort: "short" }), BASE_NOW);
    expect(uShort.ok).toBe(true);
    if (uShort.ok) {
      expect(uShort.input.time_kind).toBe("untimed");
      expect(uShort.input.effort).toBe("short");
      expect(uShort.input.due_at).toBeNull();
    }

    const uLong = deriveCreateInput(baseForm({ bucket: "untimed", effort: "long" }), BASE_NOW);
    expect(uLong.ok).toBe(true);
    if (uLong.ok) {
      expect(uLong.input.time_kind).toBe("untimed");
      expect(uLong.input.effort).toBe("long");
      expect(uLong.input.start_at).toBe(BASE_NOW);
    }
  });
});

describe("Now candidates, pulse tiles & helpers", () => {
  it("pins active focus session first and bubbles critical overflow pulse tile into slot #3", () => {
    const focus: FocusSession = {
      id: "fs-1",
      item_id: "t-1",
      mode: "stopwatch",
      started_at: BASE_NOW - 60_000,
      elapsed_sec: 60,
      completed: false,
    };
    const item = makeItem({ id: "t-1" });
    const feed = buildUnifiedTodayFeed({
      items: [item],
      modules: [],
      signals: [],
      anchorDate: new Date(BASE_NOW),
      nowMs: BASE_NOW,
    });
    const cands = buildNowCandidates({
      activeFocus: focus,
      items: [item],
      dailies: [],
      feed,
      anchorDate: new Date(BASE_NOW),
      nowMs: BASE_NOW,
    });
    expect(cands).toHaveLength(1);
    expect(cands[0].kind).toBe("active_focus");
    expect(pickNowCandidate(cands, 3)?.kind).toBe("active_focus");

    const mods = [makeModule("m1", 1), makeModule("m2", 2), makeModule("m3", 3), makeModule("m4", 4)];
    const widgets = [
      makeWidget("m1", "ok"),
      makeWidget("m2", "ok"),
      makeWidget("m3", "warn"),
      makeWidget("m4", "critical"),
    ];
    expect(selectHomePulseTiles(mods, widgets, 3).map((w) => w.module_id)).toEqual(["m1", "m2", "m4"]);
    expect(getFlexibleDotTone({ status: "overdue", priority: "low" }, "overdue")).toBe("danger");
    expect(getFlexibleDotTone({ status: "pending", priority: "critical" }, "soon")).toBe("warn");
    expect(formatSignalActionLabel({ type: "promote_to_item", label: "加入今天" })).toBe("转为待办");
    const expiredSig = makeSignal({ id: "s-exp", expires_at: BASE_NOW - 1 });
    const snoozedSig = makeSignal({ id: "s-snz", snoozed_until: BASE_NOW + 60_000 });
    const activeSig = makeSignal({ id: "s-live" });
    const sigFeed = buildUnifiedTodayFeed({
      items: [],
      modules: [makeModule("mod-a", 1)],
      signals: [expiredSig, snoozedSig, activeSig],
      anchorDate: new Date(BASE_NOW),
      nowMs: BASE_NOW,
    });
    expect(sigFeed.actionableSignals.map((s) => s.id)).toEqual(["s-live"]);
  });
});
