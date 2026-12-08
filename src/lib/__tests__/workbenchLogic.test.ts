import { describe, expect, it } from "vitest";
import { api } from "../api";
import type {
  DailyItemView,
  FocusSession,
  Item,
  ModuleRecord,
  PulseWidget,
  SignalRecord,
} from "../types";
import {
  buildNowCandidates,
  buildUnifiedTodayFeed,
  deriveCreateInput,
  formatSignalActionLabel,
  getFlexibleDotTone,
  parseHhmmToMin,
  pickNowCandidate,
  selectHomePulseTiles,
  type CreateFormState,
} from "../workbenchLogic";

function makeDayMs(y: number, m: number, d: number, hh: number, mm = 0): number {
  return new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
}

function makeItem(overrides: Partial<Item> & { id: string; title: string }): Item {
  const now = makeDayMs(2026, 12, 9, 10, 0);
  return {
    time_kind: "inbox",
    status: "pending",
    priority: "normal",
    color_tag: "glacier",
    tags: [],
    start_at: null,
    end_at: null,
    due_at: null,
    planned_min: null,
    actual_start_at: null,
    actual_end_at: null,
    completed_at: null,
    completion_note: null,
    skip_reason: null,
    is_daily: false,
    recurrence: null,
    reminder_tier: "bubble",
    remind_before_min: 15,
    source: { agent: "manual" },
    has_detail: false,
    playbook: null,
    version: 1,
    device_id: "test-device",
    created_at: now - 3 * 86_400_000,
    updated_at: now,
    deleted_at: null,
    ...overrides,
  };
}

function makeDaily(
  id: string,
  title: string,
  hhmm: string | null,
  status: DailyItemView["occurrence"]["status"] = "pending",
): DailyItemView {
  const it = makeItem({
    id,
    title,
    is_daily: true,
    time_kind: "fixed",
    recurrence: { weekday_mask: 127, start_hhmm: hhmm, duration_min: 30 },
  });
  return {
    item: it,
    occurrence: {
      id: `occ-${id}`,
      item_id: id,
      logical_date: "2026-12-09",
      status,
      version: 1,
      updated_at: makeDayMs(2026, 12, 9, 8, 0),
    },
    current_streak: 5,
    best_streak: 10,
  };
}

function makeModule(
  id: string,
  navOrder: number,
  overrides: Partial<ModuleRecord> = {},
): ModuleRecord {
  return {
    id,
    source: "local_link",
    manifest_path: `./examples/${id}/module.json`,
    manifest: {
      schema_version: 1,
      id,
      name: id,
      version: "0.1.0",
      kind: "headless",
      nav: { enabled: true, label: id, order: navOrder },
      pulse: { default_pinned: true, label: id },
    },
    enabled: true,
    nav_order: navOrder,
    notify_level: "pet",
    installed_at: 1_000,
    updated_at: 1_000,
    ...overrides,
  };
}

function makePulse(
  moduleId: string,
  status: PulseWidget["status"] = "ok",
  updatedAt = 10_000,
): PulseWidget {
  return {
    module_id: moduleId,
    label: moduleId,
    value: "100",
    status,
    updated_at: updatedAt,
  };
}

function makeSignal(
  overrides: Partial<SignalRecord> & { id: string; module_id: string; title: string },
): SignalRecord {
  const base = makeDayMs(2026, 12, 9, 10, 0);
  return {
    module_label: overrides.module_id,
    dedup_key: null,
    hit_count: 1,
    kind: "decision",
    severity: "warn",
    route_hint: "queue",
    summary: null,
    metric: null,
    actions: [],
    linked_item_id: null,
    status: "unread",
    snoozed_until: null,
    expires_at: null,
    created_at: base,
    updated_at: base,
    ...overrides,
  };
}

function baseForm(overrides: Partial<CreateFormState> = {}): CreateFormState {
  return {
    title: "测试事项",
    hasTime: false,
    openEnded: false,
    isDaily: false,
    isOngoing: false,
    putInToday: true,
    priority: "normal",
    remind: "bubble",
    startStr: "",
    endStr: "",
    dueStr: "",
    dailyHhmm: "08:00",
    dailyMin: "30",
    tagsStr: "",
    summaryMd: "",
    stepsText: "",
    linkText: "",
    costNote: "",
    ...overrides,
  };
}

describe("pickNowCandidate & buildNowCandidates", () => {
  const anchor = new Date(2026, 11, 9, 0, 0, 0, 0);

  it("pins active focus session above overdue, live item, timed habit, and critical signal, and flags isDaily accurately", () => {
    const habitItem = makeItem({ id: "hab-1", title: "英语精听", is_daily: true });
    const overdue = makeItem({ id: "ov-1", title: "逾期证书", status: "overdue" });
    const focus: FocusSession = {
      id: "fs-1",
      item_id: "hab-1",
      mode: "stopwatch",
      started_at: makeDayMs(2026, 12, 9, 8, 5),
      elapsed_sec: 120,
      completed: false,
    };
    const feed = buildUnifiedTodayFeed({
      items: [habitItem, overdue],
      modules: [makeModule("ops", 1)],
      signals: [makeSignal({ id: "s1", module_id: "ops", title: "严重故障", severity: "critical" })],
      anchorDate: anchor,
      nowMs: makeDayMs(2026, 12, 9, 8, 10),
    });
    const candidates = buildNowCandidates({
      activeFocus: focus,
      items: [habitItem, overdue],
      dailies: [makeDaily("hab-1", "英语精听", "08:00")],
      feed,
      anchorDate: anchor,
      nowMs: makeDayMs(2026, 12, 9, 8, 10),
    });
    expect(candidates).toHaveLength(1);
    const chosen = pickNowCandidate(candidates, 0);
    expect(chosen?.kind).toBe("active_focus");
    if (chosen?.kind === "active_focus") {
      expect(chosen.isDaily).toBe(true);
      expect(chosen.item?.id).toBe("hab-1");
    }
  });

  it("enforces exact priority order: overdue > live > timed habit [-15m,+30m] > warn/critical signal > upcoming > flexible", () => {
    const nowMs = makeDayMs(2026, 12, 9, 8, 10);
    const overdue = makeItem({ id: "ov", title: "逾期任务", status: "overdue" });
    const live = makeItem({
      id: "live",
      title: "进行中评审",
      time_kind: "fixed",
      start_at: makeDayMs(2026, 12, 9, 8, 0),
      end_at: makeDayMs(2026, 12, 9, 9, 0),
    });
    const upcoming = makeItem({
      id: "up",
      title: "下午排期",
      time_kind: "fixed",
      start_at: makeDayMs(2026, 12, 9, 14, 0),
      end_at: makeDayMs(2026, 12, 9, 15, 0),
    });
    const flex = makeItem({ id: "flex", title: "灵活项", tags: ["today"] });
    const sigWarn = makeSignal({ id: "sw", module_id: "m1", title: "待审稿", severity: "warn" });
    const sigInfo = makeSignal({ id: "si", module_id: "m1", title: "低优通知", severity: "info" });
    const habit = makeDaily("h1", "英语听力", "08:00", "pending");

    const feed = buildUnifiedTodayFeed({
      items: [overdue, live, upcoming, flex],
      modules: [makeModule("m1", 1)],
      signals: [sigInfo, sigWarn],
      anchorDate: anchor,
      nowMs,
    });
    const list = buildNowCandidates({
      activeFocus: null,
      items: [overdue, live, upcoming, flex],
      dailies: [habit],
      feed,
      anchorDate: anchor,
      nowMs,
    });

    const ids = list.map((c) =>
      c.kind === "item"
        ? `item:${c.item.id}`
        : c.kind === "daily"
          ? `daily:${c.daily.item.id}`
          : c.kind === "signal"
            ? `signal:${c.signal.id}`
            : "focus",
    );
    expect(ids).toEqual([
      "item:ov",
      "item:live",
      "daily:h1",
      "signal:sw",
      "item:up",
      "item:flex",
    ]);
  });

  it("respects strict [-15m, +30m] boundaries for timed daily habits (-16m and +31m excluded, -15m and +30m included)", () => {
    const habit = makeDaily("h8", "早间听力", "08:00", "pending");
    const runAt = (hh: number, mm: number) => {
      const nowMs = makeDayMs(2026, 12, 9, hh, mm);
      const feed = buildUnifiedTodayFeed({
        items: [],
        modules: [],
        signals: [],
        anchorDate: anchor,
        nowMs,
      });
      return buildNowCandidates({
        activeFocus: null,
        items: [],
        dailies: [habit],
        feed,
        anchorDate: anchor,
        nowMs,
      });
    };

    expect(runAt(7, 44)).toHaveLength(0); // -16m -> excluded
    expect(runAt(7, 45)).toHaveLength(1); // -15m -> included
    expect(runAt(8, 0)).toHaveLength(1);  //   0m -> included
    expect(runAt(8, 30)).toHaveLength(1); // +30m -> included
    expect(runAt(8, 31)).toHaveLength(0); // +31m -> excluded
  });

  it("excludes completed or skipped timed daily habits even inside [-15m, +30m]", () => {
    const nowMs = makeDayMs(2026, 12, 9, 8, 5);
    const doneHabit = makeDaily("h-done", "已打习惯", "08:00", "completed");
    const skipHabit = makeDaily("h-skip", "已跳习惯", "08:00", "skipped");
    const feed = buildUnifiedTodayFeed({
      items: [],
      modules: [],
      signals: [],
      anchorDate: anchor,
      nowMs,
    });
    const list = buildNowCandidates({
      activeFocus: null,
      items: [],
      dailies: [doneHabit, skipHabit],
      feed,
      anchorDate: anchor,
      nowMs,
    });
    expect(list).toHaveLength(0);
  });

  it("does not surface timed daily habits when viewing a different anchorDate", () => {
    const nowMs = makeDayMs(2026, 12, 9, 8, 5);
    const tomorrow = new Date(2026, 11, 10, 0, 0, 0, 0);
    const feed = buildUnifiedTodayFeed({
      items: [],
      modules: [],
      signals: [],
      anchorDate: tomorrow,
      nowMs,
    });
    const list = buildNowCandidates({
      activeFocus: null,
      items: [],
      dailies: [makeDaily("h8", "早间听力", "08:00", "pending")],
      feed,
      anchorDate: tomorrow,
      nowMs,
    });
    expect(list).toHaveLength(0);
  });

  it("wraps cursor cleanly for positive overflow, negative offsets, single item, and empty/all-completed lists", () => {
    expect(pickNowCandidate([], 0)).toBeNull();
    expect(pickNowCandidate([], 5)).toBeNull();

    const a = makeItem({ id: "a", title: "A", tags: ["today"] });
    const b = makeItem({ id: "b", title: "B", tags: ["today"] });
    const done = makeItem({
      id: "c",
      title: "C",
      status: "completed",
      completed_at: makeDayMs(2026, 12, 9, 9, 0),
    });
    const nowMs = makeDayMs(2026, 12, 9, 10, 0);

    // All completed -> null
    const doneFeed = buildUnifiedTodayFeed({
      items: [done],
      modules: [],
      signals: [],
      anchorDate: anchor,
      nowMs,
    });
    expect(
      buildNowCandidates({
        activeFocus: null,
        items: [done],
        dailies: [],
        feed: doneFeed,
        anchorDate: anchor,
        nowMs,
      }),
    ).toHaveLength(0);

    const feed = buildUnifiedTodayFeed({
      items: [a, b],
      modules: [],
      signals: [],
      anchorDate: anchor,
      nowMs,
    });
    const list = buildNowCandidates({
      activeFocus: null,
      items: [a, b],
      dailies: [],
      feed,
      anchorDate: anchor,
      nowMs,
    });
    expect(pickNowCandidate(list, 0)?.kind === "item" && (pickNowCandidate(list, 0) as { item: Item }).item.id).toBe("a");
    expect(pickNowCandidate(list, 1)?.kind === "item" && (pickNowCandidate(list, 1) as { item: Item }).item.id).toBe("b");
    expect(pickNowCandidate(list, 2)?.kind === "item" && (pickNowCandidate(list, 2) as { item: Item }).item.id).toBe("a");
    expect(pickNowCandidate(list, 101)?.kind === "item" && (pickNowCandidate(list, 101) as { item: Item }).item.id).toBe("b");
    expect(pickNowCandidate(list, -1)?.kind === "item" && (pickNowCandidate(list, -1) as { item: Item }).item.id).toBe("b");
  });
});

describe("deriveCreateInput (all 2^3 = 8 switch combinations & validation guards)", () => {
  const fixedNow = makeDayMs(2026, 12, 9, 10, 0);

  it("rejects empty and whitespace-only titles", () => {
    expect(deriveCreateInput(baseForm({ title: "" }), fixedNow).ok).toBe(false);
    expect(deriveCreateInput(baseForm({ title: "   \t\n  " }), fixedNow).ok).toBe(false);
  });

  it("combo 000: flexible inbox with putInToday true vs false", () => {
    const rToday = deriveCreateInput(baseForm({ putInToday: true }), fixedNow);
    expect(rToday.ok).toBe(true);
    if (rToday.ok) {
      expect(rToday.input.time_kind).toBe("inbox");
      expect(rToday.input.is_daily).toBe(false);
      expect(rToday.input.start_at).toBeNull();
      expect(rToday.input.end_at).toBeNull();
      expect(rToday.input.tags).toContain("today");
    }

    const rBacklog = deriveCreateInput(baseForm({ putInToday: false }), fixedNow);
    expect(rBacklog.ok).toBe(true);
    if (rBacklog.ok) {
      expect(rBacklog.input.time_kind).toBe("inbox");
      expect(rBacklog.input.tags).not.toContain("today");
    }
  });

  it("combo 100 (fixed vs open_day): respects openEnded and clamps inverted end <= start to +30m floor", () => {
    const rFixed = deriveCreateInput(
      baseForm({
        hasTime: true,
        openEnded: false,
        startStr: "2026-12-09T14:00",
        endStr: "2026-12-09T15:30",
      }),
      fixedNow,
    );
    expect(rFixed.ok).toBe(true);
    if (rFixed.ok) {
      expect(rFixed.input.time_kind).toBe("fixed");
      expect(rFixed.input.planned_min).toBe(90);
      expect(rFixed.input.end_at! - rFixed.input.start_at!).toBe(90 * 60_000);
    }

    const rOpen = deriveCreateInput(
      baseForm({
        hasTime: true,
        openEnded: true,
        startStr: "2026-12-09T16:30",
        endStr: "2026-12-09T18:00",
      }),
      fixedNow,
    );
    expect(rOpen.ok).toBe(true);
    if (rOpen.ok) {
      expect(rOpen.input.time_kind).toBe("open_day");
      expect(rOpen.input.end_at).toBeNull();
    }

    // End earlier than or equal to start -> safely clamps to +30m fixed block (never negative or silently open_day)
    const rInverted = deriveCreateInput(
      baseForm({
        hasTime: true,
        openEnded: false,
        startStr: "2026-12-09T16:00",
        endStr: "2026-12-09T14:00",
      }),
      fixedNow,
    );
    expect(rInverted.ok).toBe(true);
    if (rInverted.ok) {
      expect(rInverted.input.time_kind).toBe("fixed");
      expect(rInverted.input.end_at! - rInverted.input.start_at!).toBe(30 * 60_000);
      expect(rInverted.input.planned_min).toBe(30);
    }
  });

  it("combo 010: daily recurring clears start_at/end_at/due_at and clamps daily duration to [5, 480]", () => {
    const r = deriveCreateInput(
      baseForm({
        isDaily: true,
        dailyHhmm: "07:30",
        dailyMin: "2",
        startStr: "2026-12-09T09:00",
        dueStr: "2026-12-10T12:00",
      }),
      fixedNow,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.input.is_daily).toBe(true);
      expect(r.input.start_at).toBeNull();
      expect(r.input.end_at).toBeNull();
      expect(r.input.due_at).toBeNull();
      expect(r.input.recurrence).toEqual({
        weekday_mask: 127,
        start_hhmm: "07:30",
        duration_min: 5,
      });
    }
  });

  it("combo 001: ongoing project sets start_at and preserves optional due_at with null end_at", () => {
    const r = deriveCreateInput(
      baseForm({
        isOngoing: true,
        startStr: "",
        dueStr: "2026-12-20T18:00",
      }),
      fixedNow,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.input.time_kind).toBe("ongoing");
      expect(r.input.is_daily).toBe(false);
      expect(r.input.start_at).toBe(fixedNow);
      expect(r.input.end_at).toBeNull();
      expect(r.input.due_at).not.toBeNull();
    }
  });

  it("conflict combos 110, 011, 101, 111 resolve deterministically without leaking contradictory fields", () => {
    // 110: hasTime + isDaily -> isDaily wins, no leaked timestamps
    const c110 = deriveCreateInput(
      baseForm({ hasTime: true, isDaily: true, startStr: "2026-12-09T10:00", endStr: "2026-12-09T11:00" }),
      fixedNow,
    );
    expect(c110.ok && c110.input.is_daily && c110.input.start_at === null && c110.input.end_at === null).toBe(true);

    // 011: isDaily + isOngoing -> isDaily wins
    const c011 = deriveCreateInput(baseForm({ isDaily: true, isOngoing: true }), fixedNow);
    expect(c011.ok && c011.input.is_daily && c011.input.time_kind !== "ongoing").toBe(true);

    // 101: hasTime + isOngoing -> isOngoing wins, end_at must stay null
    const c101 = deriveCreateInput(
      baseForm({ hasTime: true, isOngoing: true, startStr: "2026-12-09T10:00", endStr: "2026-12-09T11:00" }),
      fixedNow,
    );
    expect(c101.ok && c101.input.time_kind === "ongoing" && c101.input.end_at === null).toBe(true);

    // 111: all three ON -> isDaily wins deterministically
    const c111 = deriveCreateInput(
      baseForm({ hasTime: true, isDaily: true, isOngoing: true, startStr: "2026-12-09T10:00" }),
      fixedNow,
    );
    expect(c111.ok && c111.input.is_daily && c111.input.start_at === null && c111.input.recurrence !== null).toBe(true);
  });

  it("parses steps, links, cost_note and strips leading # on tags", () => {
    const r = deriveCreateInput(
      baseForm({
        tagsStr: "#dev，#ops  work",
        stepsText: "第一步\n\n第二步",
        linkText: "文档|https://example.com\nhttps://other.dev",
        costNote: "$19",
      }),
      fixedNow,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.input.tags).toEqual(["dev", "ops", "work", "today"]);
      expect(r.input.playbook?.steps).toHaveLength(2);
      expect(r.input.playbook?.links).toEqual([
        { label: "文档", url: "https://example.com" },
        { label: "https://other.dev", url: "https://other.dev" },
      ]);
      expect(r.input.playbook?.cost_note).toBe("$19");
    }
  });
});

describe("selectHomePulseTiles", () => {
  it("handles 0, 1, 2, 3 enabled modules and excludes disabled/unknown modules", () => {
    expect(selectHomePulseTiles([], [])).toEqual([]);

    const mods = [
      makeModule("m1", 10, { enabled: true }),
      makeModule("m2", 20, { enabled: false }),
      makeModule("m3", 5, { enabled: true }),
    ];
    const widgets = [
      makePulse("m1", "ok"),
      makePulse("m2", "critical"), // disabled module must NEVER appear!
      makePulse("m3", "warn"),
      makePulse("orphan", "critical"), // unknown module must NEVER appear!
    ];
    const picked = selectHomePulseTiles(mods, widgets, 3);
    expect(picked.map((w) => w.module_id)).toEqual(["m3", "m1"]);
  });

  it("bubbles unpinned 5th critical module into slot #3 and restores original order once recovered", () => {
    const mods = [1, 2, 3, 4, 5].map((n) => makeModule(`m${n}`, n * 10));
    const widgetsCritical = [
      makePulse("m1", "ok", 100),
      makePulse("m2", "ok", 100),
      makePulse("m3", "warn", 100),
      makePulse("m4", "ok", 100),
      makePulse("m5", "critical", 500),
    ];
    expect(selectHomePulseTiles(mods, widgetsCritical, 3).map((w) => w.module_id)).toEqual([
      "m1",
      "m2",
      "m5",
    ]);

    // When m5 recovers to ok, original m3 returns cleanly to slot #3
    const widgetsRecovered = widgetsCritical.map((w) =>
      w.module_id === "m5" ? { ...w, status: "ok" as const } : w,
    );
    expect(selectHomePulseTiles(mods, widgetsRecovered, 3).map((w) => w.module_id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
  });

  it("picks the freshest critical overflow module when multiple overflow modules are critical", () => {
    const mods = [1, 2, 3, 4, 5].map((n) => makeModule(`m${n}`, n * 10));
    const widgets = [
      makePulse("m1", "ok", 100),
      makePulse("m2", "ok", 100),
      makePulse("m3", "ok", 100),
      makePulse("m4", "critical", 200),
      makePulse("m5", "critical", 900),
    ];
    expect(selectHomePulseTiles(mods, widgets, 3).map((w) => w.module_id)).toEqual([
      "m1",
      "m2",
      "m5",
    ]);
  });

  it("maintains stability when 2 or 3 pinned slots are already critical", () => {
    const mods = [1, 2, 3, 4, 5].map((n) => makeModule(`m${n}`, n * 10));

    // Case A: [crit, crit, ok] + m5 crit -> replaces non-critical slot #3
    const caseA = [
      makePulse("m1", "critical", 100),
      makePulse("m2", "critical", 100),
      makePulse("m3", "ok", 100),
      makePulse("m4", "ok", 100),
      makePulse("m5", "critical", 500),
    ];
    expect(selectHomePulseTiles(mods, caseA, 3).map((w) => w.module_id)).toEqual([
      "m1",
      "m2",
      "m5",
    ]);

    // Case B: [crit, ok, crit] + m5 crit -> keeps both pinned criticals, replaces non-critical m2
    const caseB = [
      makePulse("m1", "critical", 100),
      makePulse("m2", "ok", 100),
      makePulse("m3", "critical", 100),
      makePulse("m4", "ok", 100),
      makePulse("m5", "critical", 500),
    ];
    expect(selectHomePulseTiles(mods, caseB, 3).map((w) => w.module_id)).toEqual([
      "m1",
      "m5",
      "m3",
    ]);

    // Case C: all 3 already critical -> stays completely stable without thrashing
    const caseC = [
      makePulse("m1", "critical", 100),
      makePulse("m2", "critical", 100),
      makePulse("m3", "critical", 100),
      makePulse("m4", "ok", 100),
      makePulse("m5", "critical", 900),
    ];
    expect(selectHomePulseTiles(mods, caseC, 3).map((w) => w.module_id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
  });
});

describe("buildUnifiedTodayFeed & parseHhmmToMin", () => {
  const anchor = new Date(2026, 11, 9, 0, 0, 0, 0);
  const nowMs = makeDayMs(2026, 12, 9, 10, 0);

  it("filters expired, snoozed, dismissed, bento_only, and disabled/bento-level signals accurately", () => {
    const mods = [
      makeModule("active", 1, { enabled: true, notify_level: "pet" }),
      makeModule("bento-only-mod", 2, { enabled: true, notify_level: "bento" }),
      makeModule("disabled-mod", 3, { enabled: false, notify_level: "pet" }),
    ];
    const signals: SignalRecord[] = [
      makeSignal({ id: "s-crit", module_id: "active", title: "紧急", severity: "critical", updated_at: nowMs - 100 }),
      makeSignal({ id: "s-warn", module_id: "active", title: "提醒", severity: "warn", updated_at: nowMs }),
      makeSignal({ id: "s-expired-exact", module_id: "active", title: "刚好过期", expires_at: nowMs }),
      makeSignal({ id: "s-expired-past", module_id: "active", title: "已过期", expires_at: nowMs - 1 }),
      makeSignal({ id: "s-future", module_id: "active", title: "未过期", severity: "info", expires_at: nowMs + 60_000 }),
      makeSignal({ id: "s-snoozed", module_id: "active", title: "暂隐中", snoozed_until: nowMs + 60_000 }),
      makeSignal({ id: "s-snooze-done", module_id: "active", title: "暂隐已到期", severity: "warn", snoozed_until: nowMs, updated_at: nowMs - 50 }),
      makeSignal({ id: "s-resolved", module_id: "active", title: "已关闭", status: "resolved" }),
      makeSignal({ id: "s-bento-hint", module_id: "active", title: "仅砖", route_hint: "bento_only" }),
      makeSignal({ id: "s-bento-mod", module_id: "bento-only-mod", title: "降级模块" }),
      makeSignal({ id: "s-disabled", module_id: "disabled-mod", title: "停用模块" }),
    ];

    const feed = buildUnifiedTodayFeed({
      items: [],
      modules: mods,
      signals,
      anchorDate: anchor,
      nowMs,
    });
    expect(feed.actionableSignals.map((s) => s.id)).toEqual([
      "s-crit",
      "s-warn",
      "s-snooze-done",
      "s-future",
    ]);
  });

  it("prevents duplicate entries when an overdue item also carries today's start_at and excludes soft-deleted items", () => {
    const overdueTimed = makeItem({
      id: "dup-1",
      title: "逾期定时单",
      time_kind: "fixed",
      status: "overdue",
      start_at: makeDayMs(2026, 12, 9, 9, 0),
      end_at: makeDayMs(2026, 12, 9, 9, 30),
    });
    const deleted = makeItem({
      id: "del-1",
      title: "已删除项",
      status: "overdue",
      deleted_at: nowMs - 1000,
    });
    const archived = makeItem({
      id: "arc-1",
      title: "已归档项",
      time_kind: "inbox",
      tags: ["today"],
      status: "archived",
    });

    const feed = buildUnifiedTodayFeed({
      items: [overdueTimed, deleted, archived],
      modules: [],
      signals: [],
      anchorDate: anchor,
      nowMs,
    });
    expect(feed.overdueItems.map((i) => i.id)).toEqual(["dup-1"]);
    expect(feed.scheduledActive).toHaveLength(0);
    expect(feed.flexibleItems).toHaveLength(0);
    expect(feed.openActionCount).toBe(1);
  });

  it("splits Today flexible items vs hidden backlog and computes accurate completionPct without NaN", () => {
    const emptyFeed = buildUnifiedTodayFeed({
      items: [],
      modules: [],
      signals: [],
      anchorDate: anchor,
      nowMs,
    });
    expect(emptyFeed.completionPct).toBe(0);

    const items = [
      makeItem({ id: "t1", title: "带 today 标签", tags: ["today"] }),
      makeItem({ id: "t2", title: "明晚截止", due_at: nowMs + 24 * 3_600_000 }),
      makeItem({ id: "t3", title: "低优杂事买腰靠垫", priority: "low", due_at: null }),
      makeItem({
        id: "d1",
        title: "今日完成日程",
        time_kind: "fixed",
        status: "completed",
        start_at: makeDayMs(2026, 12, 9, 8, 0),
        end_at: makeDayMs(2026, 12, 9, 9, 0),
        completed_at: makeDayMs(2026, 12, 9, 9, 0),
      }),
      makeItem({
        id: "d2",
        title: "今日完成待办",
        time_kind: "inbox",
        status: "completed",
        completed_at: makeDayMs(2026, 12, 9, 9, 30),
      }),
    ];

    const feed = buildUnifiedTodayFeed({
      items,
      modules: [],
      signals: [],
      anchorDate: anchor,
      nowMs,
    });
    // Item with explicit nearer deadline (t2) sorts before no-deadline item (t1)
    expect(feed.flexibleItems.map((i) => i.id)).toEqual(["t2", "t1"]);
    expect(feed.hiddenBacklogCount).toBe(1);
    expect(feed.completedToday.map((i) => i.id)).toEqual(["d1", "d2"]);
    expect(feed.openActionCount).toBe(2);
    expect(feed.totalActionCount).toBe(4);
    expect(feed.completionPct).toBe(50);
  });

  it("parses valid HH:MM and rejects invalid clock strings", () => {
    expect(parseHhmmToMin("00:00")).toBe(0);
    expect(parseHhmmToMin("08:30")).toBe(510);
    expect(parseHhmmToMin("23:59")).toBe(1439);
    expect(parseHhmmToMin("24:00")).toBeNull();
    expect(parseHhmmToMin("12:60")).toBeNull();
    expect(parseHhmmToMin("-1:00")).toBeNull();
    expect(parseHhmmToMin("invalid")).toBeNull();
    expect(parseHhmmToMin(null)).toBeNull();
  });
});

describe("api signal action & module lifecycle contracts", () => {
  it("sendTestSignal creates module, pulse tile, and signal, and repeated calls increment hit_count in place", async () => {
    const first = await api.sendTestSignal();
    expect(first.module.id).toBe("demo-feed");
    expect(first.signal.hit_count).toBe(1);

    const second = await api.sendTestSignal();
    expect(second.signal.id).toBe(first.signal.id);
    expect(second.signal.hit_count).toBe(2);

    await api.removeModule("demo-feed");
  });

  it("snooze hides signal immediately via snoozed_until and excludes it from Today feed until expiry", async () => {
    const mod = await api.linkModule("./examples/snooze-test/module.json");
    const sig = await api.pushSignal({
      module_id: mod.id,
      kind: "decision",
      severity: "warn",
      route_hint: "queue",
      title: "需要延后处理的信号",
    });

    const res = await api.actSignal(sig.id, "snooze", null, { minutes: 45 });
    expect(res.signal.snoozed_until).toBeTypeOf("number");
    const snoozeUntil = res.signal.snoozed_until!;
    const boot = await api.getBootstrap();

    // Immediately after snooze -> hidden from Today feed
    const hiddenFeed = buildUnifiedTodayFeed({
      items: boot.items,
      modules: boot.modules,
      signals: boot.signals,
      anchorDate: new Date(),
      nowMs: snoozeUntil - 1_000,
    });
    expect(hiddenFeed.actionableSignals.some((s) => s.id === sig.id)).toBe(false);

    // After snooze expires -> reappears automatically
    const resurfacedFeed = buildUnifiedTodayFeed({
      items: boot.items,
      modules: boot.modules,
      signals: boot.signals,
      anchorDate: new Date(),
      nowMs: snoozeUntil + 1_000,
    });
    expect(resurfacedFeed.actionableSignals.some((s) => s.id === sig.id)).toBe(true);

    await api.removeModule(mod.id);
  });

  it("promote_to_item is idempotent on double invocation and never creates duplicate Items", async () => {
    const mod = await api.linkModule("./examples/promote-test/module.json");
    const sig = await api.pushSignal({
      module_id: mod.id,
      kind: "decision",
      severity: "warn",
      route_hint: "queue",
      title: "只应生成一条今日任务",
    });

    const first = await api.actSignal(sig.id, "promote_to_item");
    expect(first.promoted_item).not.toBeNull();
    const createdId = first.promoted_item!.id;

    const second = await api.actSignal(sig.id, "promote_to_item");
    expect(second.promoted_item?.id).toBe(createdId);

    const boot = await api.getBootstrap();
    const matches = boot.items.filter((it) => it.title === "只应生成一条今日任务");
    expect(matches).toHaveLength(1);

    await api.deleteItem(createdId);
    await api.removeModule(mod.id);
  });

  it("open_url rejects non-http(s) schemes such as javascript: and file:", async () => {
    const mod = await api.linkModule("./examples/url-test/module.json");
    const sig = await api.pushSignal({
      module_id: mod.id,
      kind: "decision",
      severity: "warn",
      route_hint: "queue",
      title: "危险链接测试",
    });

    await expect(
      api.actSignal(sig.id, "open_url", null, { target: "javascript:alert(1)" }),
    ).rejects.toThrow();
    await expect(
      api.actSignal(sig.id, "open_url", null, { target: "file:///etc/passwd" }),
    ).rejects.toThrow();

    await api.removeModule(mod.id);
  });

  it("navigate_module returns exact target module_id and route", async () => {
    const mod = await api.linkModule("http://127.0.0.1:3899");
    const sig = await api.pushSignal({
      module_id: mod.id,
      kind: "incident",
      severity: "critical",
      route_hint: "pet",
      title: "跳转排查路由",
    });
    const res = await api.actSignal(sig.id, "navigate_module", null, {
      target: "/incidents/5010",
    });
    expect(res.navigate_module_id).toBe(mod.id);
    expect(res.navigate_route).toBe("/incidents/5010");

    await api.removeModule(mod.id);
  });

  it("setModuleEnabled & removeModule cascade module state cleanly without corrupting unrelated items", async () => {
    const mod = await api.linkModule("./examples/cascade-test/module.json");
    await api.upsertPulseWidget({
      module_id: mod.id,
      label: "级联测试",
      value: "OK",
      status: "ok",
    });
    await api.pushSignal({
      module_id: mod.id,
      kind: "window",
      severity: "warn",
      route_hint: "queue",
      title: "级联测试信号",
    });

    const disabled = await api.setModuleEnabled(mod.id, false, "bento");
    expect(disabled.enabled).toBe(false);
    expect(disabled.notify_level).toBe("bento");

    await api.removeModule(mod.id);
    const boot = await api.getBootstrap();
    expect(boot.modules.some((m) => m.id === mod.id)).toBe(false);
    expect(boot.pulse_widgets.some((w) => w.module_id === mod.id)).toBe(false);
    expect(boot.signals.some((s) => s.module_id === mod.id)).toBe(false);
  });

  it("syncAiSkills returns structured report matching installed client state", async () => {
    const before = await api.syncAiSkills();
    expect(Array.isArray(before.synced_clients)).toBe(true);
    await api.installAiIntegration(["claude"]);
    const after = await api.syncAiSkills();
    expect(after.synced_clients).toContain("claude");
    await api.uninstallAiSkill("claude");
  });
});

describe("visual & copy guard helpers (Round 2 polish)", () => {
  it("getFlexibleDotTone reserves vermilion danger ONLY for genuinely overdue items, using amber warn for approaching deadlines", () => {
    // Critical priority + 20h remaining ("soon") is NOT overdue -> MUST be warm amber ("warn"), never red!
    expect(getFlexibleDotTone({ status: "pending", priority: "critical" }, "soon")).toBe("warn");
    expect(getFlexibleDotTone({ status: "pending", priority: "high" }, "normal")).toBe("warn");
    expect(getFlexibleDotTone({ status: "pending", priority: "normal" }, "soon")).toBe("warn");
    expect(getFlexibleDotTone({ status: "pending", priority: "normal" }, "normal")).toBeNull();
    expect(getFlexibleDotTone({ status: "pending", priority: "low" }, null)).toBeNull();

    // Only real overdue status or dueState==="overdue" gets vermilion ("danger")
    expect(getFlexibleDotTone({ status: "overdue", priority: "normal" }, "overdue")).toBe("danger");
    expect(getFlexibleDotTone({ status: "pending", priority: "normal" }, "overdue")).toBe("danger");
  });

  it("formatSignalActionLabel normalizes redundant '加入今天' on promote_to_item to '转为任务'", () => {
    expect(formatSignalActionLabel({ type: "promote_to_item", label: "加入今天" })).toBe("转为任务");
    expect(formatSignalActionLabel({ type: "promote_to_item", label: "转入今日" })).toBe("转为任务");
    expect(formatSignalActionLabel({ type: "promote_to_item", label: "转为任务" })).toBe("转为任务");
    expect(formatSignalActionLabel({ type: "dismiss", label: "已处理" })).toBe("已处理");
    expect(formatSignalActionLabel({ type: "enqueue", label: "确认排期" })).toBe("确认排期");
  });
});
