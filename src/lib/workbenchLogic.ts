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
  TimeKind,
} from "./types";
import { formatHM } from "./agentMeta";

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
 * Strictly reserves vermilion (`danger`) ONLY for genuinely overdue items.
 * Non-overdue approaching deadlines (`soon`) and high/critical priorities use warm amber (`warn`).
 */
export function getFlexibleDotTone(
  it: Pick<Item, "status" | "priority">,
  dueState?: "overdue" | "soon" | "normal" | null,
): "danger" | "warn" | null {
  if (it.status === "overdue" || dueState === "overdue") return "danger";
  if (dueState === "soon" || it.priority === "critical" || it.priority === "high") return "warn";
  return null;
}

/**
 * Inside the unified "今天要做" card, a promote_to_item label saying "加入今天" is redundant;
 * normalize it cleanly to "转为任务" while preserving any other custom action label.
 */
export function formatSignalActionLabel(action: Pick<SignalAction, "type" | "label">): string {
  const clean = action.label.trim();
  if (action.type === "promote_to_item" && (!clean || clean === "加入今天" || clean === "转入今日")) {
    return "转为任务";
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
  if (it.start_at == null) return false;
  if (nowMs < it.start_at) return false;
  if (it.time_kind === "open_day") {
    return sameLocalDay(new Date(it.start_at), new Date(nowMs));
  }
  const endMs = it.end_at ?? it.start_at + (it.planned_min ?? 60) * 60_000;
  return nowMs < endMs;
}

/**
 * Selects up to `limit` (default 3) native monochrome Home Pulse tiles from enabled modules.
 * - Filters out disabled or unknown modules.
 * - Preserves `nav_order` ordering.
 * - If > limit enabled modules exist and an unpinned/overflow module has `status === "critical"`,
 *   bubbles the latest critical overflow module into the last non-critical slot (preferring slot #3).
 *   When all `limit` pinned slots are already `critical`, keeps them stable without thrashing.
 */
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

  // Replace the last non-critical slot (slot #3 when available); stay stable if all 3 are already critical
  for (let i = limit - 1; i >= 0; i--) {
    if (top[i].status !== "critical") {
      top[i] = overflowCritical;
      break;
    }
  }
  return top;
}

export interface UnifiedTodayFeed {
  overdueItems: Item[];
  actionableSignals: SignalRecord[];
  scheduledActive: Item[];
  scheduledDone: Item[];
  flexibleItems: Item[];
  allUnscheduledInboxCount: number;
  hiddenBacklogCount: number;
  completedToday: Item[];
  ongoingItems: Item[];
  openActionCount: number;
  totalActionCount: number;
  completionPct: number;
}

export function buildUnifiedTodayFeed(args: {
  items: Item[];
  modules: ModuleRecord[];
  signals: SignalRecord[];
  anchorDate: Date;
  nowMs: number;
}): UnifiedTodayFeed {
  const { items, modules, signals, anchorDate, nowMs } = args;
  const nowDate = new Date(nowMs);
  const moduleMap = new Map(modules.map((m) => [m.id, m]));

  // 1. Overdue items (excluding dailies & ongoing)
  const overdueItems = items
    .filter(
      (i) =>
        !i.deleted_at &&
        !i.is_daily &&
        i.status === "overdue" &&
        i.time_kind !== "ongoing",
    )
    .sort((a, b) => (a.due_at ?? a.created_at) - (b.due_at ?? b.created_at));
  const overdueIds = new Set(overdueItems.map((i) => i.id));

  // 2. Actionable external signals (filter out expired, snoozed, dismissed/resolved, bento_only, disabled modules)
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

  // 3. Scheduled items on anchorDate (deduplicated against overdueItems)
  const dayScheduled = items
    .filter(
      (i) =>
        !i.deleted_at &&
        !i.is_daily &&
        (i.time_kind === "fixed" || i.time_kind === "open_day") &&
        i.start_at != null &&
        i.status !== "archived" &&
        !overdueIds.has(i.id) &&
        sameLocalDay(new Date(i.start_at), anchorDate),
    )
    .sort((a, b) => (a.start_at ?? 0) - (b.start_at ?? 0));

  const scheduledDone = dayScheduled.filter((i) => i.status === "completed");
  const scheduledActive = dayScheduled.filter(
    (i) => i.status !== "completed" && i.status !== "skipped",
  );

  // 4. Unscheduled flexible items for today
  const prioScore = (p: Item["priority"]) =>
    p === "critical" ? 0 : p === "high" ? 1 : p === "normal" ? 2 : 3;
  const allUnscheduled = items
    .filter(
      (i) =>
        !i.deleted_at &&
        i.time_kind === "inbox" &&
        !i.is_daily &&
        i.status !== "completed" &&
        i.status !== "archived" &&
        i.status !== "skipped" &&
        i.status !== "overdue" &&
        !overdueIds.has(i.id),
    )
    .sort((a, b) => {
      const pa = prioScore(a.priority);
      const pb = prioScore(b.priority);
      if (pa !== pb) return pa - pb;
      return (a.due_at ?? Number.MAX_SAFE_INTEGER) - (b.due_at ?? Number.MAX_SAFE_INTEGER);
    });

  const horizonMs = nowMs + 48 * 3_600_000;
  const flexibleItems = allUnscheduled.filter((i) => {
    if (i.tags.includes("today")) return true;
    if (i.priority === "critical" || i.priority === "high") return true;
    if (i.due_at != null && i.due_at <= horizonMs) return true;
    if (sameLocalDay(new Date(i.created_at), nowDate)) return true;
    return false;
  });

  // 5. Completed today (scheduledDone + inbox completed on anchorDate, deduplicated)
  const completedMap = new Map<string, Item>();
  for (const it of scheduledDone) completedMap.set(it.id, it);
  for (const it of items) {
    if (
      !it.deleted_at &&
      !it.is_daily &&
      it.time_kind === "inbox" &&
      it.status === "completed" &&
      it.completed_at != null &&
      sameLocalDay(new Date(it.completed_at), anchorDate)
    ) {
      completedMap.set(it.id, it);
    }
  }
  const completedToday = Array.from(completedMap.values());

  // 6. Ongoing cross-day items
  const ongoingItems = items
    .filter(
      (i) =>
        !i.deleted_at &&
        i.time_kind === "ongoing" &&
        i.status !== "completed" &&
        i.status !== "archived" &&
        i.status !== "skipped",
    )
    .sort((a, b) => (a.start_at ?? a.created_at) - (b.start_at ?? b.created_at));

  const openActionCount =
    overdueItems.length +
    actionableSignals.length +
    scheduledActive.length +
    flexibleItems.length;
  const totalActionCount = completedToday.length + openActionCount;
  const completionPct =
    totalActionCount > 0 ? Math.round((completedToday.length / totalActionCount) * 100) : 0;

  return {
    overdueItems,
    actionableSignals,
    scheduledActive,
    scheduledDone,
    flexibleItems,
    allUnscheduledInboxCount: allUnscheduled.length,
    hiddenBacklogCount: Math.max(0, allUnscheduled.length - flexibleItems.length),
    completedToday,
    ongoingItems,
    openActionCount,
    totalActionCount,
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
 *   1. Active focus session (always pinned when running)
 *   2. Overdue items
 *   3. Currently live / in-progress scheduled items
 *   4. Timed daily habits within [-15m, +30m] of `start_hhmm` (unchecked, logical today only)
 *   5. Critical / warn actionable external signals
 *   6. Remaining scheduled items for today
 *   7. Today flexible items
 */
export function buildNowCandidates(args: {
  activeFocus: FocusSession | null;
  items: Item[];
  dailies: DailyItemView[];
  feed: UnifiedTodayFeed;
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
        reason: "专注计时中",
      },
    ];
  }

  const out: FocusCandidate[] = [];
  const seenItemIds = new Set<string>();
  const nowDate = new Date(nowMs);
  const nowMinOfDay = nowDate.getHours() * 60 + nowDate.getMinutes();

  // 1. Overdue items
  for (const it of feed.overdueItems) {
    if (!seenItemIds.has(it.id)) {
      seenItemIds.add(it.id);
      out.push({ kind: "item", item: it, reason: "已逾期，优先处理", urgent: true });
    }
  }

  // 2. Currently live / in-progress scheduled items
  for (const it of feed.scheduledActive) {
    if (isLiveScheduledItem(it, nowMs, null) && !seenItemIds.has(it.id)) {
      seenItemIds.add(it.id);
      out.push({ kind: "item", item: it, reason: "正在进行" });
    }
  }

  // 3. Timed daily habits within [-15m, +30m] inclusive of start_hhmm (unchecked, today only)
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
          reason: `每日习惯 · ${dv.item.recurrence?.start_hhmm}`,
        });
      }
    }
  }

  // 4. Critical / warn external signals
  for (const sig of feed.actionableSignals) {
    if (sig.severity === "critical" || sig.severity === "warn") {
      out.push({
        kind: "signal",
        signal: sig,
        reason: `${sig.module_label || sig.module_id} · ${sig.severity === "critical" ? "紧急故障" : "待确认"}`,
      });
    }
  }

  // 5. Upcoming / remaining scheduled items today
  for (const it of feed.scheduledActive) {
    if (!seenItemIds.has(it.id)) {
      seenItemIds.add(it.id);
      out.push({
        kind: "item",
        item: it,
        reason: it.start_at ? `${formatHM(it.start_at)} 开始` : "今日日程",
      });
    }
  }

  // 6. Flexible today items
  for (const it of feed.flexibleItems) {
    if (!seenItemIds.has(it.id)) {
      seenItemIds.add(it.id);
      out.push({ kind: "item", item: it, reason: "今天要做" });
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

export interface CreateFormState {
  title: string;
  hasTime: boolean;
  openEnded: boolean;
  isDaily: boolean;
  isOngoing: boolean;
  putInToday: boolean;
  priority: Priority;
  remind: ReminderTier;
  startStr: string;
  endStr: string;
  dueStr: string;
  dailyHhmm: string;
  dailyMin: string;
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
 * Pure, deterministic derivation of `CreateItemInput` from the 3-switch modal form.
 * Handles all 2^3 = 8 switch combinations deterministically without silent field corruption:
 * - Precedence when multiple flags are passed: `isDaily` > `isOngoing` > `hasTime` > flexible inbox
 * - Rejects blank / whitespace-only titles
 * - Guards fixed blocks where `end <= start` by clamping a safe 30-minute floor
 */
export function deriveCreateInput(
  form: CreateFormState,
  nowMs = Date.now(),
): DeriveCreateResult {
  const cleanTitle = form.title.trim();
  if (!cleanTitle) {
    return { ok: false, error: "请输入事项标题" };
  }

  const startParsed = parseDateTimeInput(form.startStr);
  const endParsed = parseDateTimeInput(form.endStr);
  const dueParsed = parseDateTimeInput(form.dueStr);

  // Exclusive mode resolution across all 8 boolean combinations
  const modeDaily = Boolean(form.isDaily);
  const modeOngoing = !modeDaily && Boolean(form.isOngoing);
  const modeTimed = !modeDaily && !modeOngoing && Boolean(form.hasTime);

  let derivedKind: TimeKind = "inbox";
  let startAt: number | null = null;
  let endAt: number | null = null;
  let dueAt: number | null = null;
  let plannedMin: number | undefined;

  if (modeDaily) {
    derivedKind = "fixed";
    startAt = null;
    endAt = null;
    dueAt = null;
    const rawMin = Number(form.dailyMin);
    plannedMin = Number.isFinite(rawMin) ? Math.max(5, Math.min(480, Math.round(rawMin))) : 30;
  } else if (modeOngoing) {
    derivedKind = "ongoing";
    startAt = startParsed ?? nowMs;
    endAt = null;
    dueAt = dueParsed;
  } else if (modeTimed) {
    startAt = startParsed ?? nowMs;
    if (form.openEnded) {
      derivedKind = "open_day";
      endAt = null;
    } else {
      derivedKind = "fixed";
      // Guard end <= start by clamping a minimum 30-minute window
      endAt = endParsed != null && endParsed > startAt ? endParsed : startAt + 30 * 60_000;
      plannedMin = Math.max(15, Math.round((endAt - startAt) / 60_000));
    }
    dueAt = dueParsed;
  } else {
    derivedKind = "inbox";
    startAt = null;
    endAt = null;
    dueAt = dueParsed;
  }

  const parsedTags = form.tagsStr
    .split(/[,，\s]+/)
    .map((t) => t.trim().replace(/^#/, ""))
    .filter(Boolean);
  if (!modeDaily && !modeOngoing && !modeTimed && form.putInToday && !parsedTags.includes("today")) {
    parsedTags.push("today");
  }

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

  return {
    ok: true,
    input: {
      title: cleanTitle,
      time_kind: derivedKind,
      priority: form.priority,
      tags: parsedTags,
      start_at: startAt,
      end_at: endAt,
      due_at: dueAt,
      planned_min: plannedMin,
      is_daily: modeDaily,
      recurrence: modeDaily
        ? {
            weekday_mask: 127,
            start_hhmm: form.dailyHhmm.trim() || null,
            duration_min: plannedMin ?? 30,
          }
        : null,
      reminder_tier: form.remind,
      source: { agent: "manual" },
      playbook: hasPb
        ? {
            summary_md: form.summaryMd.trim(),
            steps,
            links,
            local_paths: [],
            copy_snippets: [],
            cost_note: form.costNote.trim() || null,
            materials: [],
          }
        : null,
    },
  };
}
