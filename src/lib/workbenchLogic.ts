import type {
  CreateItemInput,
  DailyItemView,
  FocusSession,
  Item,
  ModuleRecord,
  Priority,
  PulseWidget,
  ReminderTier,
  SignalAction,
  SignalRecord,
  TaskEffort,
  TimeKind,
} from "./types";
import { formatSmartTime } from "./agentMeta";

export function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function parseHhmmToMin(hhmm?: string | null): number | null {
  if (!hhmm) return null;
  const parts = hhmm.trim().split(":").map(Number);
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
  if (parts[0] < 0 || parts[0] > 23 || parts[1] < 0 || parts[1] > 59) return null;
  return parts[0] * 60 + parts[1];
}

/**
 * Sort daily tasks left-to-right:
 * - Timed dailies first, ordered by logical-day offset from configurable `rolloverHour:rolloverMinute`
 *   (e.g. with 03:00 rollover: 08:00 -> 21:30 -> 00:30).
 * - Untimed dailies follow in stable creation order.
 * - Completed dailies stay cleanly in place (no jumping grid on check-in).
 */
export function sortDailyViews(
  dailies: DailyItemView[],
  rolloverHour = 3,
  rolloverMinute = 0,
): DailyItemView[] {
  const rolloverMin = rolloverHour * 60 + rolloverMinute;
  const key = (dv: DailyItemView): [number, number] => {
    const m = parseHhmmToMin(dv.item.recurrence?.start_hhmm);
    if (m === null) return [1, 0];
    const offset = ((m - rolloverMin) % 1440 + 1440) % 1440;
    return [0, offset];
  };
  return [...dailies].sort((a, b) => {
    const [ga, oa] = key(a);
    const [gb, ob] = key(b);
    if (ga !== gb) return ga - gb;
    if (oa !== ob) return oa - ob;
    return a.item.created_at - b.item.created_at;
  });
}

/**
 * Strictly reserves vermilion (`danger`) ONLY for genuinely overdue items.
 * Approaching deadlines (`soon`) and high/critical priorities use warm amber (`warn`).
 */
export function getFlexibleDotTone(
  it: Pick<Item, "status" | "priority">,
  dueState?: "overdue" | "soon" | "normal" | null,
): "danger" | "warn" | null {
  if (it.status === "overdue" || dueState === "overdue") return "danger";
  if (dueState === "soon" || it.priority === "critical" || it.priority === "high") return "warn";
  return null;
}

export function formatSignalActionLabel(action: Pick<SignalAction, "type" | "label">): string {
  const clean = action.label.trim();
  if (action.type === "promote_to_item" && (!clean || clean === "加入今天" || clean === "转入今日")) {
    return "转为待办";
  }
  return clean || "处理";
}

export function isLiveScheduledItem(
  it: Item,
  nowMs: number,
  activeFocusItemId?: string | null,
): boolean {
  if (it.status === "completed" || it.status === "archived" || it.status === "skipped") {
    return false;
  }
  if (activeFocusItemId && activeFocusItemId === it.id) return true;
  if (it.status === "in_progress") return true;
  if (it.time_kind !== "todo" || it.start_at == null || it.due_at == null) return false;
  return nowMs >= it.start_at && nowMs < it.due_at;
}

export function selectHomePulseTiles(
  modules: ModuleRecord[],
  pulseWidgets: PulseWidget[],
  limit = 3,
): PulseWidget[] {
  if (limit <= 0) return [];
  const enabledMods = modules
    .filter((m) => m.enabled)
    .sort((a, b) => a.nav_order - b.nav_order || a.id.localeCompare(b.id));
  const orderMap = new Map<string, number>();
  enabledMods.forEach((m, idx) => orderMap.set(m.id, idx));

  const valid = pulseWidgets
    .filter((w) => orderMap.has(w.module_id))
    .sort((a, b) => (orderMap.get(a.module_id) ?? 999) - (orderMap.get(b.module_id) ?? 999));

  if (valid.length <= limit) return valid;

  const top = valid.slice(0, limit);
  const topIds = new Set(top.map((w) => w.module_id));
  const overflowCritical = valid
    .slice(limit)
    .filter((w) => w.status === "critical" && !topIds.has(w.module_id))
    .sort((a, b) => b.updated_at - a.updated_at)[0];

  if (!overflowCritical) return top;

  for (let i = limit - 1; i >= 0; i--) {
    if (top[i].status !== "critical") {
      top[i] = overflowCritical;
      break;
    }
  }
  return top;
}

/**
 * Determine which calendar day a Todo item belongs on in 3-day / Week view:
 * - Appointment/future-scheduled tasks (start_at > created_at + 15m) anchor on their `start_at` day.
 * - Immediate-start deadline tasks anchor on their `due_at` day so deadlines don't pile up on creation day.
 */
export function resolveCalendarAnchorMs(it: Item): number | null {
  if (it.is_daily || it.time_kind !== "todo") return null;
  const isFutureScheduled =
    it.start_at != null && it.start_at - it.created_at > 15 * 60_000;
  if (isFutureScheduled) return it.start_at!;
  return it.due_at ?? it.start_at ?? null;
}

export interface UnifiedWorkbenchFeed {
  /** External sub-workbench actionable signals */
  actionableSignals: SignalRecord[];
  /** All started time-bounded todos (start_at <= now), sorted strictly by due_at ASC (overdue first) */
  startedTodos: Item[];
  /** Started todos due within 7 days (including all overdue) */
  startedNearTodos: Item[];
  /** Started todos due > 7 days away (collapsible on Home) */
  startedFarTodos: Item[];
  /** Upcoming time-bounded todos (start_at > now), sorted strictly by start_at ASC */
  upcomingTodos: Item[];
  /** Overdue subset of startedTodos */
  overdueItems: Item[];
  /** Untimed tasks (no deadline): long multi-step + short quick errands */
  untimedItems: Item[];
  untimedLong: Item[];
  untimedShort: Item[];
  /** Items completed on anchorDate */
  completedToday: Item[];
  openTodoCount: number;
  totalTodayActionCount: number;
  completionPct: number;
}

const SEVEN_DAYS_MS = 7 * 86_400_000;

export function buildUnifiedTodayFeed(args: {
  items: Item[];
  modules: ModuleRecord[];
  signals: SignalRecord[];
  anchorDate: Date;
  nowMs: number;
}): UnifiedWorkbenchFeed {
  const { items, modules, signals, anchorDate, nowMs } = args;
  const moduleMap = new Map(modules.map((m) => [m.id, m]));

  // 1. Actionable external sub-workbench signals
  const sevRank = (s: SignalRecord["severity"]) =>
    s === "critical" ? 0 : s === "warn" ? 1 : 2;
  const actionableSignals = signals
    .filter((sig) => {
      if (sig.status !== "unread" && sig.status !== "acked") return false;
      if (sig.route_hint === "bento_only") return false;
      if (sig.expires_at != null && sig.expires_at <= nowMs) return false;
      if (sig.snoozed_until != null && sig.snoozed_until > nowMs) return false;
      const mod = moduleMap.get(sig.module_id);
      if (mod && (!mod.enabled || mod.notify_level === "bento")) return false;
      return true;
    })
    .sort((a, b) => {
      const ra = sevRank(a.severity);
      const rb = sevRank(b.severity);
      if (ra !== rb) return ra - rb;
      return b.updated_at - a.updated_at;
    });

  // 2. Time-bounded Todo items: split strictly into Started (start_at <= now, due_at ASC)
  //    and Upcoming (start_at > now, start_at ASC).
  const activeTodos = items.filter(
    (i) =>
      !i.deleted_at &&
      !i.is_daily &&
      i.time_kind === "todo" &&
      i.status !== "completed" &&
      i.status !== "skipped" &&
      i.status !== "archived",
  );

  const startedTodos = activeTodos
    .filter((i) => (i.start_at ?? i.created_at) <= nowMs)
    .sort(
      (a, b) =>
        (a.due_at ?? Number.MAX_SAFE_INTEGER) - (b.due_at ?? Number.MAX_SAFE_INTEGER) ||
        a.created_at - b.created_at,
    );

  const nearCutoff = nowMs + SEVEN_DAYS_MS;
  const startedNearTodos = startedTodos.filter(
    (i) => i.due_at == null || i.due_at <= nearCutoff || i.status === "overdue",
  );
  const startedFarTodos = startedTodos.filter(
    (i) => i.due_at != null && i.due_at > nearCutoff && i.status !== "overdue",
  );

  const upcomingTodos = activeTodos
    .filter((i) => (i.start_at ?? i.created_at) > nowMs)
    .sort(
      (a, b) =>
        (a.start_at ?? Number.MAX_SAFE_INTEGER) - (b.start_at ?? Number.MAX_SAFE_INTEGER) ||
        a.created_at - b.created_at,
    );

  const overdueItems = startedTodos.filter(
    (i) => i.status === "overdue" || (i.due_at != null && i.due_at < nowMs),
  );

  // 3. Untimed tasks (no deadline): split into long & short
  const untimedItems = items
    .filter(
      (i) =>
        !i.deleted_at &&
        !i.is_daily &&
        i.time_kind === "untimed" &&
        i.status !== "completed" &&
        i.status !== "skipped" &&
        i.status !== "archived",
    )
    .sort((a, b) => {
      const ea = a.effort === "long" ? 0 : 1;
      const eb = b.effort === "long" ? 0 : 1;
      if (ea !== eb) return ea - eb;
      return b.created_at - a.created_at;
    });
  const untimedLong = untimedItems.filter((i) => i.effort === "long");
  const untimedShort = untimedItems.filter((i) => i.effort !== "long");

  // 4. Completed today (any non-daily item completed on anchorDate)
  const completedToday = items
    .filter(
      (i) =>
        !i.deleted_at &&
        !i.is_daily &&
        i.status === "completed" &&
        i.completed_at != null &&
        sameLocalDay(new Date(i.completed_at), anchorDate),
    )
    .sort((a, b) => (b.completed_at ?? 0) - (a.completed_at ?? 0));

  const openTodoCount = startedTodos.length + upcomingTodos.length;
  const totalTodayActionCount = completedToday.length + startedNearTodos.length + upcomingTodos.length;
  const completionPct =
    totalTodayActionCount > 0
      ? Math.round((completedToday.length / totalTodayActionCount) * 100)
      : 0;

  return {
    actionableSignals,
    startedTodos,
    startedNearTodos,
    startedFarTodos,
    upcomingTodos,
    overdueItems,
    untimedItems,
    untimedLong,
    untimedShort,
    completedToday,
    openTodoCount,
    totalTodayActionCount,
    completionPct,
  };
}

export type FocusCandidate =
  | { kind: "active_focus"; session: FocusSession; item: Item | null; isDaily: boolean; reason: string }
  | { kind: "item"; item: Item; reason: string; urgent?: boolean }
  | { kind: "daily"; daily: DailyItemView; reason: string }
  | { kind: "signal"; signal: SignalRecord; reason: string };

/**
 * Deterministic priority ranking for Row 1 "现在做":
 *   1. Active focus session (always pinned)
 *   2. Overdue time-bounded todos (earliest deadline first)
 *   3. Started near-term todos (earliest deadline first)
 *   4. Timed daily tasks within [-15m, +30m] of `start_hhmm`
 *   5. Critical / warn sub-workbench signals
 *   6. Upcoming todos & long untimed tasks
 */
export function buildNowCandidates(args: {
  activeFocus: FocusSession | null;
  items: Item[];
  dailies: DailyItemView[];
  feed: UnifiedWorkbenchFeed;
  anchorDate: Date;
  nowMs: number;
}): FocusCandidate[] {
  const { activeFocus, items, dailies, feed, anchorDate, nowMs } = args;
  if (activeFocus) {
    const found = activeFocus.item_id
      ? items.find((i) => i.id === activeFocus.item_id) ?? null
      : null;
    return [
      {
        kind: "active_focus",
        session: activeFocus,
        item: found,
        isDaily: Boolean(found?.is_daily),
        reason: "计时中",
      },
    ];
  }

  const out: FocusCandidate[] = [];
  const seenItemIds = new Set<string>();
  const nowDate = new Date(nowMs);
  const nowMinOfDay = nowDate.getHours() * 60 + nowDate.getMinutes();

  for (const it of feed.overdueItems) {
    if (!seenItemIds.has(it.id)) {
      seenItemIds.add(it.id);
      out.push({ kind: "item", item: it, reason: "已逾期", urgent: true });
    }
  }

  for (const it of feed.startedNearTodos) {
    if (!seenItemIds.has(it.id)) {
      seenItemIds.add(it.id);
      out.push({ kind: "item", item: it, reason: "已开始" });
    }
  }

  if (sameLocalDay(anchorDate, nowDate)) {
    for (const dv of dailies) {
      if (dv.occurrence.status === "completed" || dv.occurrence.status === "skipped") continue;
      const hMin = parseHhmmToMin(dv.item.recurrence?.start_hhmm);
      if (hMin === null) continue;
      const diff = nowMinOfDay - hMin;
      if (diff >= -15 && diff <= 30) {
        out.push({
          kind: "daily",
          daily: dv,
          reason: `每日任务 · ${dv.item.recurrence?.start_hhmm}`,
        });
      }
    }
  }

  for (const sig of feed.actionableSignals) {
    if (sig.severity === "critical" || sig.severity === "warn") {
      out.push({
        kind: "signal",
        signal: sig,
        reason: sig.module_label || sig.module_id,
      });
    }
  }

  for (const it of feed.upcomingTodos) {
    if (!seenItemIds.has(it.id)) {
      seenItemIds.add(it.id);
      out.push({
        kind: "item",
        item: it,
        reason: it.start_at ? `${formatSmartTime(it.start_at, nowMs, true)} 开始` : "待开始",
      });
    }
  }

  for (const it of feed.untimedLong) {
    if (!seenItemIds.has(it.id)) {
      seenItemIds.add(it.id);
      out.push({ kind: "item", item: it, reason: "不限时 · 长期" });
    }
  }

  return out;
}

export function pickNowCandidate(
  candidates: FocusCandidate[],
  cursor: number,
): FocusCandidate | null {
  if (candidates.length === 0) return null;
  const idx = ((cursor % candidates.length) + candidates.length) % candidates.length;
  return candidates[idx];
}

export type CreateBucket = "todo" | "daily" | "untimed";

export interface CreateFormState {
  title: string;
  bucket: CreateBucket;
  /** Todo: false = start immediately ("now"); true = scheduled future start */
  customStart: boolean;
  startStr: string;
  dueStr: string;
  /** Daily: optional start HH:MM (blank = anytime) */
  dailyHhmm: string;
  dailyMin: string;
  /** Untimed sub-type: short (default) | long */
  effort: TaskEffort;
  priority: Priority;
  remind: ReminderTier;
  tagsStr: string;
  summaryMd: string;
  stepsText: string;
  linkText: string;
  costNote: string;
}

export type DeriveCreateResult =
  | { ok: true; input: CreateItemInput }
  | { ok: false; error: string };

function parseDateTimeInput(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const ms = new Date(s).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Pure, deterministic derivation of `CreateItemInput` from the clean 3-bucket creation form:
 * - `todo`: requires `due_at`; `start_at` defaults to `nowMs` unless `customStart` is toggled on.
 * - `daily`: recurring daily task with optional `start_hhmm` and no deadline.
 * - `untimed`: no deadline; carries `effort: "short" | "long"` (`short` default).
 */
export function deriveCreateInput(
  form: CreateFormState,
  nowMs = Date.now(),
): DeriveCreateResult {
  const cleanTitle = form.title.trim();
  if (!cleanTitle) {
    return { ok: false, error: "请输入任务标题" };
  }

  const startParsed = parseDateTimeInput(form.startStr);
  const dueParsed = parseDateTimeInput(form.dueStr);

  const parsedTags = form.tagsStr
    .split(/[,，\s]+/)
    .map((t) => t.trim().replace(/^#/, ""))
    .filter(Boolean);

  const steps = form.stepsText
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((text, i) => ({ id: `st-${nowMs}-${i}`, text, done: false }));
  const links = form.linkText
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((line) => {
      const [label, url] = line.includes("|") ? line.split("|", 2) : [line, line];
      return { label: label.trim(), url: url.trim() };
    });
  const hasPb = Boolean(
    form.summaryMd.trim() || steps.length || links.length || form.costNote.trim(),
  );
  const playbook = hasPb
    ? {
        summary_md: form.summaryMd.trim(),
        steps,
        links,
        local_paths: [],
        copy_snippets: [],
        cost_note: form.costNote.trim() || null,
        materials: [],
      }
    : null;

  if (form.bucket === "daily") {
    const cleanMin = form.dailyMin.trim();
    const plannedMin: number | null =
      cleanMin === ""
        ? null
        : (() => {
            const rawMin = Number(cleanMin);
            return Number.isFinite(rawMin)
              ? Math.max(5, Math.min(480, Math.round(rawMin)))
              : 30;
          })();
    const cleanHhmm = form.dailyHhmm.trim();
    return {
      ok: true,
      input: {
        title: cleanTitle,
        time_kind: "untimed",
        effort: "short",
        priority: form.priority,
        tags: parsedTags,
        start_at: null,
        end_at: null,
        due_at: null,
        planned_min: plannedMin,
        is_daily: true,
        recurrence: {
          weekday_mask: 127,
          start_hhmm: cleanHhmm || null,
          duration_min: plannedMin,
        },
        reminder_tier: form.remind,
        source: { agent: "manual" },
        playbook,
      },
    };
  }

  if (form.bucket === "untimed") {
    const effort: TaskEffort = form.effort === "long" ? "long" : "short";
    return {
      ok: true,
      input: {
        title: cleanTitle,
        time_kind: "untimed",
        effort,
        priority: form.priority,
        tags: parsedTags,
        start_at: effort === "long" ? nowMs : null,
        end_at: null,
        due_at: null,
        is_daily: false,
        recurrence: null,
        reminder_tier: "none",
        source: { agent: "manual" },
        playbook,
      },
    };
  }

  // Bucket === "todo": time-bounded task
  if (dueParsed == null) {
    return { ok: false, error: "待办任务需要设置截止时间" };
  }
  if (form.customStart && startParsed == null) {
    return { ok: false, error: "请填写有效的开始时间" };
  }
  const startAt = form.customStart && startParsed != null ? startParsed : nowMs;
  if (dueParsed <= startAt) {
    return { ok: false, error: "截止时间必须晚于开始时间" };
  }
  const spanMin = Math.round((dueParsed - startAt) / 60_000);
  return {
    ok: true,
    input: {
      title: cleanTitle,
      time_kind: "todo" as TimeKind,
      effort: "short",
      priority: form.priority,
      tags: parsedTags,
      start_at: startAt,
      end_at: null,
      due_at: dueParsed,
      planned_min: spanMin > 0 && spanMin <= 720 ? spanMin : undefined,
      is_daily: false,
      recurrence: null,
      reminder_tier: form.remind,
      source: { agent: "manual" },
      playbook,
    },
  };
}

export type UntimedEmptyFilter = "all" | "long" | "short" | "done";

export interface EmptyStateCopy {
  title: string;
  hint: string;
}

/**
 * Shared empty-state guidance for Untimed Tasks across Home and Plan views,
 * tailored to the currently active filter tab.
 */
export function getUntimedEmptyCopy(filter: UntimedEmptyFilter): EmptyStateCopy {
  switch (filter) {
    case "long":
      return {
        title: "暂无长期任务",
        hint: "跨天推进的大事可以拆成步骤，一点点做完",
      };
    case "short":
      return {
        title: "暂无短期任务",
        hint: "顺手一次就能办完的小事，在上方直接回车速记",
      };
    case "done":
      return {
        title: "还没有已完成的不限时任务",
        hint: "完成后的不限时任务会收纳在这里方便回看",
      };
    case "all":
    default:
      return {
        title: "还没有不限时任务",
        hint: "没有截止日期的事放这里，有空再慢慢做",
      };
  }
}
