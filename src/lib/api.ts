import type {
  AiInstallResult,
  AiIntegrationStatus,
  AnalyticsReport,
  AppSettings,
  AuditEntry,
  BootstrapPayload,
  CreateIdeaInput,
  CreateItemInput,
  DailyOccurrence,
  DemoSeedResult,
  FocusSession,
  Idea,
  Item,
  ItemStatus,
  ModuleHealthProbe,
  ModuleNotifyLevel,
  ModuleRecord,
  PetPack,
  PulseWidget,
  PushSignalInput,
  RegistryManifest,
  SendTestSignalResult,
  SignalActionType,
  SignalActResult,
  SignalRecord,
  SkillSyncReport,
  TaskEffort,
  TimeKind,
  TransientNotice,
  UpdateIdeaInput,
  UpdateItemInput,
  UpsertPulseWidgetInput,
} from "./types";
import {
  createBrowserDemoBootstrap,
  createDemoSubWorkbenches,
  createTestSignalBundle,
  DEFAULT_PRISM_PACK,
  DEFAULT_SETTINGS,
} from "./demoSeed";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

// Standalone browser preview storage (used for web preview & headless ui_audit; Tauri uses Rust SQLite WAL)
const PREVIEW_KEY = "vetrobox_preview_state_v3";
let memoryState: BootstrapPayload | null = null;
let previewAiStatus: AiIntegrationStatus | null = null;
const undoStack: Array<{ tx_id: string; prev: BootstrapPayload }> = [];

function ensureV2Arrays(p: BootstrapPayload): BootstrapPayload {
  p.settings = { ...DEFAULT_SETTINGS, ...p.settings };
  p.modules = Array.isArray(p.modules) ? p.modules : [];
  p.pulse_widgets = Array.isArray(p.pulse_widgets) ? p.pulse_widgets : [];
  p.signals = Array.isArray(p.signals) ? p.signals : [];
  p.ideas = Array.isArray(p.ideas) ? p.ideas : [];
  p.missed_notices = Array.isArray(p.missed_notices) ? p.missed_notices : [];
  return p;
}

function loadPreviewState(): BootstrapPayload {
  if (memoryState) return memoryState;
  const wantDemoModules =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("demo_modules") === "1";
  try {
    const raw = localStorage.getItem(PREVIEW_KEY);
    if (raw) {
      const parsed = ensureV2Arrays(JSON.parse(raw) as BootstrapPayload);
      if (wantDemoModules && parsed.modules.length === 0) {
        const demoMods = createDemoSubWorkbenches();
        parsed.modules = demoMods.modules;
        parsed.pulse_widgets = demoMods.pulse_widgets;
        parsed.signals = demoMods.signals;
      }
      memoryState = parsed;
      return memoryState;
    }
  } catch {
    // ignore corrupted localStorage
  }
  const fresh = createBrowserDemoBootstrap();
  if (wantDemoModules) {
    const demoMods = createDemoSubWorkbenches();
    fresh.modules = demoMods.modules;
    fresh.pulse_widgets = demoMods.pulse_widgets;
    fresh.signals = demoMods.signals;
  }
  memoryState = fresh;
  savePreviewState(memoryState);
  return memoryState;
}

function savePreviewState(s: BootstrapPayload): void {
  memoryState = s;
  try {
    localStorage.setItem(PREVIEW_KEY, JSON.stringify(s));
  } catch {
    // ignore quota errors
  }
}

function cloneState<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function makeUuid(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `vb-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function parseIsoDayMs(ds: string): number {
  const [y, m, d] = ds.split("-").map(Number);
  return Date.UTC(y || 1970, (m || 1) - 1, d || 1);
}

function fmtIsoDayUtc(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function computePreviewStreaks(
  occs: DailyOccurrence[],
  itemId: string,
  todayStr: string,
): [number, number] {
  const rows = occs
    .filter((o) => o.item_id === itemId && o.logical_date <= todayStr)
    .sort((a, b) => a.logical_date.localeCompare(b.logical_date));
  const map = new Map<string, ItemStatus>();
  let best = 0;
  let run = 0;
  let prevMs: number | null = null;
  for (const r of rows) {
    map.set(r.logical_date, r.status);
    const curMs = parseIsoDayMs(r.logical_date);
    if (r.status === "completed") {
      const contiguous = prevMs !== null && Math.round((curMs - prevMs) / 86_400_000) === 1;
      run = contiguous ? run + 1 : 1;
      if (run > best) best = run;
      prevMs = curMs;
    } else if (r.status === "skipped") {
      if (prevMs !== null) {
        if (Math.round((curMs - prevMs) / 86_400_000) === 1) {
          prevMs = curMs;
        } else {
          run = 0;
          prevMs = null;
        }
      }
    } else {
      run = 0;
      prevMs = null;
    }
  }
  let current = 0;
  let cursorMs = parseIsoDayMs(todayStr);
  const todaySt = map.get(todayStr);
  if (!todaySt || todaySt === "pending" || todaySt === "in_progress") {
    cursorMs -= 86_400_000;
  }
  while (true) {
    const st = map.get(fmtIsoDayUtc(cursorMs));
    if (st === "completed") {
      current += 1;
      cursorMs -= 86_400_000;
    } else if (st === "skipped") {
      cursorMs -= 86_400_000;
    } else {
      break;
    }
  }
  if (current > best) best = current;
  return [current, best];
}

function recomputePreviewRollover(s: BootstrapPayload): void {
  const todayStr = s.rollover.logical_today;
  s.rollover.overdue_items = s.items.filter(
    (i) => !i.deleted_at && !i.is_daily && i.status === "overdue",
  );
  s.rollover.unsettled_occurrences = s.occurrences
    .filter((o) => o.status === "unsettled")
    .map((o) => {
      const it = s.items.find((x) => x.id === o.item_id);
      return {
        occurrence: o,
        item_title: it?.title ?? "每日习惯",
        color_tag: it?.color_tag ?? "glacier",
        source_agent: it?.source.agent ?? "manual",
      };
    });
  s.dailies = s.items
    .filter((i) => i.is_daily && !i.deleted_at)
    .map((it) => {
      const occ = s.occurrences.find(
        (o) => o.item_id === it.id && o.logical_date === todayStr,
      ) ?? {
        id: `occ-${it.id.slice(-4)}-${todayStr}`,
        item_id: it.id,
        logical_date: todayStr,
        status: "pending" as ItemStatus,
        version: 1,
        updated_at: Date.now(),
      };
      const [cur, best] = computePreviewStreaks(s.occurrences, it.id, todayStr);
      return {
        item: it,
        occurrence: occ,
        current_streak: cur,
        best_streak: best,
      };
    });
  s.analytics.overdue_items = s.rollover.overdue_items.length;
  s.analytics.ongoing_items = s.items.filter(
    (i) => !i.deleted_at && i.time_kind === "untimed" && i.effort === "long" && i.status !== "completed",
  ).length;
}

function buildPackStreamUrl(packId: string, relPath?: string | null): string | undefined {
  if (!relPath) return undefined;
  const cleanRel = relPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const encPack = encodeURIComponent(packId);
  const isWin = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);
  return isWin
    ? `http://vetropack.localhost/${encPack}/${cleanRel}`
    : `vetropack://localhost/${encPack}/${cleanRel}`;
}

export const api = {
  async getBootstrap(): Promise<BootstrapPayload> {
    if (isTauri()) {
      const data = await tauriInvoke<BootstrapPayload>("get_bootstrap");
      return ensureV2Arrays(data);
    }
    const s = cloneState(loadPreviewState());
    const now = Date.now();
    // Auto-expire time-window signals without marking overdue
    s.signals = s.signals.map((sig) =>
      sig.expires_at && sig.expires_at < now && (sig.status === "unread" || sig.status === "acked")
        ? { ...sig, status: "expired" }
        : sig,
    );
    recomputePreviewRollover(s);
    return s;
  },

  async createItem(input: CreateItemInput): Promise<Item> {
    if (isTauri()) return tauriInvoke<Item>("create_item", { input });
    const title = input.title.trim();
    if (!title) throw new Error("标题不能为空");
    const s = cloneState(loadPreviewState());
    const txId = makeUuid();
    undoStack.push({ tx_id: txId, prev: cloneState(s) });
    const now = Date.now();
    const agent = input.source?.agent || "manual";
    const isDaily = Boolean(input.is_daily || input.recurrence);
    const rawDue = input.due_at ?? input.end_at ?? null;
    const kind: TimeKind = isDaily ? "untimed" : input.time_kind ?? (rawDue != null ? "todo" : "untimed");
    const effort: TaskEffort = isDaily || kind === "todo" ? "short" : input.effort ?? "short";
    const startAt = isDaily
      ? null
      : kind === "todo"
        ? input.start_at ?? (rawDue != null && rawDue <= now ? rawDue - 3_600_000 : now)
        : effort === "long"
          ? input.start_at ?? now
          : null;
    const dueAt = isDaily || kind === "untimed" ? null : rawDue;
    const colorMap: Record<string, string> = {
      deepseek: "sapphire",
      gemini: "violet",
      claude: "amber",
      gpt: "amethyst",
      codex: "amethyst",
    };
    const it: Item = {
      id: makeUuid(),
      title,
      time_kind: kind,
      effort,
      status: !isDaily && kind === "todo" && dueAt != null && dueAt < now ? "overdue" : "pending",
      priority: input.priority ?? "normal",
      color_tag: input.color_tag || colorMap[agent] || "glacier",
      tags: input.tags ?? [],
      start_at: startAt,
      end_at: null,
      due_at: dueAt,
      planned_min:
        input.planned_min ??
        (startAt && dueAt && dueAt > startAt && dueAt - startAt <= 12 * 3_600_000
          ? Math.max(15, Math.round((dueAt - startAt) / 60_000))
          : null),
      is_daily: isDaily,
      recurrence: input.recurrence ?? (isDaily ? { weekday_mask: 127 } : null),
      reminder_tier: input.reminder_tier ?? "bubble",
      remind_before_min: input.remind_before_min ?? 15,
      source: input.source ?? { agent },
      has_detail: Boolean(
        input.playbook &&
          (input.playbook.summary_md?.trim() ||
            input.playbook.steps?.length ||
            input.playbook.links?.length ||
            input.playbook.copy_snippets?.length ||
            input.playbook.cost_note?.trim()),
      ),
      playbook: input.playbook ?? null,
      version: 1,
      device_id: "local-preview",
      created_at: now,
      updated_at: now,
    };
    s.items.push(it);
    if (it.is_daily) {
      s.occurrences.push({
        id: makeUuid(),
        item_id: it.id,
        logical_date: s.rollover.logical_today,
        status: "pending",
        version: 1,
        updated_at: now,
      });
    }
    s.audit.unshift({
      tx_id: txId,
      seq: (s.audit[0]?.seq ?? 0) + 1,
      actor: agent,
      session_id: input.source?.session_id ?? null,
      action: "create",
      entity_type: "item",
      entity_id: it.id,
      summary: `创建「${it.title}」(${it.time_kind})`,
      undone: false,
      created_at: now,
    });
    recomputePreviewRollover(s);
    savePreviewState(s);
    return it;
  },

  async updateItem(id: string, patch: UpdateItemInput): Promise<Item> {
    if (isTauri()) return tauriInvoke<Item>("update_item", { id, patch });
    const s = cloneState(loadPreviewState());
    const idx = s.items.findIndex((x) => x.id === id);
    if (idx < 0) throw new Error("未找到对应条目");
    const txId = makeUuid();
    undoStack.push({ tx_id: txId, prev: cloneState(s) });
    const now = Date.now();
    const cur = s.items[idx];
    const next: Item = {
      ...cur,
      ...patch,
      version: cur.version + 1,
      updated_at: now,
    };
    if (patch.playbook !== undefined) {
      const p = patch.playbook;
      next.has_detail = Boolean(
        p &&
          (p.summary_md?.trim() ||
            p.steps?.length ||
            p.links?.length ||
            p.local_paths?.length ||
            p.copy_snippets?.length ||
            p.cost_note?.trim() ||
            p.materials?.length),
      );
    }
    if (next.time_kind === "todo" && next.due_at && next.due_at > now && next.status === "overdue") {
      next.status = "pending";
    }
    if (next.time_kind === "untimed") {
      next.due_at = null;
      next.end_at = null;
      if (next.effort === "long" && !next.start_at) next.start_at = now;
      if (next.status === "overdue") next.status = "pending";
    }
    if (patch.status === "completed") {
      next.completed_at = next.completed_at ?? now;
      next.actual_end_at = next.actual_end_at ?? now;
    } else if (patch.status === "pending" || patch.status === "in_progress") {
      next.completed_at = null;
      next.skip_reason = null;
    }
    s.items[idx] = next;
    s.audit.unshift({
      tx_id: txId,
      seq: (s.audit[0]?.seq ?? 0) + 1,
      actor: "manual",
      action: "update",
      entity_type: "item",
      entity_id: next.id,
      summary: `更新「${next.title}」`,
      undone: false,
      created_at: now,
    });
    recomputePreviewRollover(s);
    savePreviewState(s);
    return next;
  },

  async completeItem(id: string, note?: string): Promise<Item> {
    if (isTauri()) return tauriInvoke<Item>("complete_item", { id, note: note ?? null });
    return this.updateItem(id, {
      status: "completed",
      ...(note?.trim() ? { completion_note: note.trim() } : {}),
    });
  },

  async skipItem(id: string, reason?: string): Promise<Item> {
    if (isTauri()) return tauriInvoke<Item>("skip_item", { id, reason: reason ?? null });
    return this.updateItem(id, {
      status: "skipped",
      skip_reason: reason?.trim() || "主动跳过",
    });
  },

  async deferItem(id: string, startAt?: number | null, dueAt?: number | null): Promise<Item> {
    if (isTauri()) {
      return tauriInvoke<Item>("defer_item", {
        id,
        startAt: startAt ?? null,
        dueAt: dueAt ?? null,
      });
    }
    const s = loadPreviewState();
    const cur = s.items.find((x) => x.id === id);
    if (!cur) throw new Error("未找到条目");
    const patch: UpdateItemInput = { status: "pending" };
    if (startAt != null) {
      patch.start_at = startAt;
      if (cur.time_kind === "todo" && dueAt == null && cur.due_at && cur.due_at <= startAt) {
        const dur =
          cur.start_at && cur.due_at > cur.start_at
            ? cur.due_at - cur.start_at
            : (cur.planned_min ?? 60) * 60_000;
        patch.due_at = startAt + Math.max(30 * 60_000, dur);
      }
    }
    if (dueAt != null) patch.due_at = dueAt;
    return this.updateItem(id, patch);
  },

  async createIdea(input: CreateIdeaInput): Promise<Idea> {
    if (isTauri()) return tauriInvoke<Idea>("create_idea", { input });
    const content = input.content.trim();
    if (!content) throw new Error("灵感内容不能为空");
    const s = cloneState(loadPreviewState());
    const now = Date.now();
    const idea: Idea = {
      id: makeUuid(),
      content,
      tags: input.tags ?? [],
      source_agent: input.source_agent ?? "manual",
      pinned: Boolean(input.pinned),
      created_at: now,
      updated_at: now,
    };
    s.ideas = [idea, ...(s.ideas ?? [])];
    savePreviewState(s);
    return idea;
  },

  async updateIdea(id: string, patch: UpdateIdeaInput): Promise<Idea> {
    if (isTauri()) return tauriInvoke<Idea>("update_idea", { id, patch });
    const s = cloneState(loadPreviewState());
    const idx = (s.ideas ?? []).findIndex((x) => x.id === id);
    if (idx < 0) throw new Error("未找到对应灵感");
    const cur = s.ideas[idx];
    const next: Idea = {
      ...cur,
      ...(patch.content !== undefined ? { content: patch.content.trim() } : {}),
      ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      updated_at: Date.now(),
    };
    s.ideas[idx] = next;
    s.ideas.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.created_at - a.created_at);
    savePreviewState(s);
    return next;
  },

  async deleteIdea(id: string): Promise<Idea> {
    if (isTauri()) return tauriInvoke<Idea>("delete_idea", { id });
    const s = cloneState(loadPreviewState());
    const idx = (s.ideas ?? []).findIndex((x) => x.id === id);
    if (idx < 0) throw new Error("未找到对应灵感");
    const [removed] = s.ideas.splice(idx, 1);
    savePreviewState(s);
    return removed;
  },

  async promoteIdea(
    id: string,
    targetKind: TimeKind,
    effort?: TaskEffort | null,
    startAt?: number | null,
    dueAt?: number | null,
  ): Promise<Item> {
    if (isTauri()) {
      return tauriInvoke<Item>("promote_idea", {
        id,
        targetKind,
        effort: effort ?? null,
        startAt: startAt ?? null,
        dueAt: dueAt ?? null,
      });
    }
    const s = loadPreviewState();
    const idea = (s.ideas ?? []).find((x) => x.id === id);
    if (!idea) throw new Error("未找到对应灵感");
    const created = await this.createItem({
      title: idea.content.slice(0, 220),
      time_kind: targetKind,
      effort: effort ?? "short",
      tags: idea.tags,
      start_at: startAt ?? null,
      due_at: dueAt ?? null,
      source: { agent: idea.source_agent || "manual" },
    });
    await this.deleteIdea(id);
    return created;
  },

  async drainMissedNotices(): Promise<TransientNotice[]> {
    if (isTauri()) return tauriInvoke<TransientNotice[]>("drain_missed_notices");
    return [];
  },

  async deleteItem(id: string): Promise<Item> {
    if (isTauri()) return tauriInvoke<Item>("delete_item", { id });
    const s = cloneState(loadPreviewState());
    const idx = s.items.findIndex((x) => x.id === id);
    if (idx < 0) throw new Error("未找到条目");
    const txId = makeUuid();
    undoStack.push({ tx_id: txId, prev: cloneState(s) });
    const [removed] = s.items.splice(idx, 1);
    s.audit.unshift({
      tx_id: txId,
      seq: (s.audit[0]?.seq ?? 0) + 1,
      actor: "manual",
      action: "delete",
      entity_type: "item",
      entity_id: removed.id,
      summary: `删除「${removed.title}」`,
      undone: false,
      created_at: Date.now(),
    });
    recomputePreviewRollover(s);
    savePreviewState(s);
    return removed;
  },

  async settleDaily(
    itemId: string,
    logicalDate: string,
    status: ItemStatus,
    note?: string,
    skipReason?: string,
  ): Promise<DailyOccurrence> {
    if (isTauri()) {
      return tauriInvoke<DailyOccurrence>("settle_daily", {
        itemId,
        logicalDate,
        status,
        note: note ?? null,
        skipReason: skipReason ?? null,
      });
    }
    const s = cloneState(loadPreviewState());
    const txId = makeUuid();
    undoStack.push({ tx_id: txId, prev: cloneState(s) });
    const now = Date.now();
    let occ = s.occurrences.find(
      (o) => o.item_id === itemId && o.logical_date === logicalDate,
    );
    if (!occ) {
      occ = {
        id: makeUuid(),
        item_id: itemId,
        logical_date: logicalDate,
        status,
        version: 1,
        updated_at: now,
      };
      s.occurrences.push(occ);
    } else {
      occ.status = status;
      occ.version += 1;
      occ.updated_at = now;
    }
    occ.completed_at = status === "completed" ? now : null;
    occ.completion_note = note?.trim() || occ.completion_note || null;
    occ.skip_reason = status === "skipped" ? skipReason?.trim() || "主动跳过" : null;
    occ.settled_at = status === "pending" ? null : now;
    const it = s.items.find((x) => x.id === itemId);
    s.audit.unshift({
      tx_id: txId,
      seq: (s.audit[0]?.seq ?? 0) + 1,
      actor: "manual",
      action: "settle_daily",
      entity_type: "daily_occurrence",
      entity_id: occ.id,
      summary: `每日项「${it?.title ?? ""}」(${logicalDate}) → ${status}`,
      undone: false,
      created_at: now,
    });
    recomputePreviewRollover(s);
    savePreviewState(s);
    return occ;
  },

  async startFocus(
    itemId?: string | null,
    mode: "pomodoro" | "stopwatch" = "stopwatch",
    targetMin?: number | null,
  ): Promise<FocusSession> {
    if (isTauri()) {
      return tauriInvoke<FocusSession>("start_focus", {
        itemId: itemId ?? null,
        mode,
        targetMin: targetMin ?? null,
      });
    }
    const s = cloneState(loadPreviewState());
    const fs: FocusSession = {
      id: makeUuid(),
      item_id: itemId ?? null,
      mode,
      target_min: targetMin ?? null,
      started_at: Date.now(),
      ended_at: null,
      elapsed_sec: 0,
      completed: false,
    };
    s.active_focus = fs;
    if (itemId) {
      const it = s.items.find((x) => x.id === itemId);
      if (it && it.status === "pending") it.status = "in_progress";
    }
    savePreviewState(s);
    return fs;
  },

  async stopFocus(
    completed: boolean,
    note?: string,
    elapsedSec?: number | null,
  ): Promise<FocusSession | null> {
    if (isTauri()) {
      return tauriInvoke<FocusSession | null>("stop_focus", {
        completed,
        note: note ?? null,
        elapsedSec: elapsedSec != null ? Math.max(0, Math.round(elapsedSec)) : null,
      });
    }
    const s = cloneState(loadPreviewState());
    const cur = s.active_focus;
    if (!cur) return null;
    const elapsed =
      elapsedSec != null
        ? Math.max(0, Math.round(elapsedSec))
        : Math.max(1, Math.floor((Date.now() - cur.started_at) / 1000));
    cur.ended_at = Date.now();
    cur.elapsed_sec = elapsed;
    cur.completed = completed;
    cur.note = note ?? null;
    if (completed) {
      s.analytics.total_focus_min += Math.floor(elapsed / 60);
    }
    s.active_focus = null;
    savePreviewState(s);
    return cur;
  },

  async getAnalytics(rangeDays: number): Promise<AnalyticsReport> {
    if (isTauri()) return tauriInvoke<AnalyticsReport>("get_analytics", { rangeDays });
    const s = cloneState(loadPreviewState());
    s.analytics.range_days = rangeDays;
    return s.analytics;
  },

  async undo(txId?: string): Promise<AuditEntry> {
    if (isTauri()) return tauriInvoke<AuditEntry>("undo_action", { txId: txId ?? null });
    const snap = txId
      ? undoStack.splice(undoStack.findIndex((x) => x.tx_id === txId), 1)[0]
      : undoStack.pop();
    if (!snap) throw new Error("没有可撤回的近期操作");
    const restored = cloneState(snap.prev);
    const entry: AuditEntry = {
      tx_id: snap.tx_id,
      seq: Date.now(),
      actor: "manual",
      action: "undo",
      entity_type: "item",
      entity_id: "",
      summary: "已撤回上一步变更",
      undone: true,
      created_at: Date.now(),
    };
    savePreviewState(restored);
    return entry;
  },

  async updateSettings(settings: AppSettings): Promise<AppSettings> {
    if (isTauri()) return tauriInvoke<AppSettings>("update_settings", { settings });
    const s = cloneState(loadPreviewState());
    s.settings = settings;
    savePreviewState(s);
    return settings;
  },

  async listPacks(): Promise<PetPack[]> {
    const list: PetPack[] = [DEFAULT_PRISM_PACK];
    if (isTauri()) {
      try {
        const manifests = await tauriInvoke<
          Array<{
            id: string;
            name: string;
            subtitle: string;
            accent: string;
            accent_secondary?: string | null;
            renderer: PetPack["renderer"];
            credit: string;
            license: string;
            chibi?: string | null;
            avatar?: string | null;
            chibi_focus?: string | null;
            chibi_remind?: string | null;
            chibi_sleep?: string | null;
            chibi_pout?: string | null;
            chibi_video?: string | null;
            chibi_focus_video?: string | null;
            chibi_remind_video?: string | null;
            chibi_sleep_video?: string | null;
            chibi_pout_video?: string | null;
            portrait?: string | null;
            backgrounds: Array<{
              id: string;
              label: string;
              file: string;
              video?: string | null;
              object_position?: string | null;
            }>;
            root_dir?: string | null;
          }>
        >("list_local_packs");
        for (const m of manifests) {
          const urlOf = (rel?: string | null) => buildPackStreamUrl(m.id, rel);
          const bgs = (m.backgrounds ?? []).map((b) => ({
            id: b.id,
            label: b.label,
            file: b.file,
            video: b.video ?? null,
            objectPosition: b.object_position ?? undefined,
            url: urlOf(b.file),
            videoUrl: urlOf(b.video),
          }));
          list.push({
            id: m.id,
            name: m.name,
            subtitle: m.subtitle || "本地自定义形象包",
            accent: m.accent || "#9AA1AE",
            accentSecondary: m.accent_secondary || "#6B7280",
            renderer: m.renderer || "image",
            credit: m.credit || "Local Pack",
            license: m.license || "Custom",
            chibiUrl: urlOf(m.chibi),
            avatarUrl: urlOf(m.avatar),
            chibiFocusUrl: urlOf(m.chibi_focus),
            chibiRemindUrl: urlOf(m.chibi_remind),
            chibiSleepUrl: urlOf(m.chibi_sleep),
            chibiPoutUrl: urlOf(m.chibi_pout),
            chibiVideoUrl: urlOf(m.chibi_video),
            chibiFocusVideoUrl: urlOf(m.chibi_focus_video),
            chibiRemindVideoUrl: urlOf(m.chibi_remind_video),
            chibiSleepVideoUrl: urlOf(m.chibi_sleep_video),
            chibiPoutVideoUrl: urlOf(m.chibi_pout_video),
            portraitUrl: urlOf(m.portrait),
            backgrounds: bgs,
            root_dir: m.root_dir,
          });
        }
      } catch {
        // graceful fallback to built-in prism pack
      }
      return list;
    }

    // In local Vite preview, probe optional gitignored `/local-packs/index.json`
    try {
      const resp = await fetch("/local-packs/index.json", { cache: "no-store" });
      if (resp.ok) {
        const extras = (await resp.json()) as PetPack[];
        list.push(...extras);
      }
    } catch {
      // No local packs present (clean open-source checkout) -> default prism only!
    }
    return list;
  },

  async openExternal(target: string): Promise<void> {
    if (isTauri()) {
      await tauriInvoke<void>("open_external_safe", { target });
    } else if (target.startsWith("http://") || target.startsWith("https://")) {
      window.open(target, "_blank", "noopener,noreferrer");
    }
  },

  async exportIcs(): Promise<string> {
    if (isTauri()) return tauriInvoke<string>("export_ics_text");
    const s = loadPreviewState();
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//WhiteBox//VetroBox 0.1//EN",
      ...s.items.map((it) => `BEGIN:VTODO\r\nSUMMARY:${it.title}\r\nEND:VTODO`),
      "END:VCALENDAR",
    ];
    return lines.join("\r\n");
  },

  async getSkillMd(): Promise<string> {
    if (isTauri()) return tauriInvoke<string>("get_skill_md");
    return "# VetroBox AI Skill\n自动接入后，直接对你的 AI 助手说「帮我记到 VetroBox」或「查一下我今天 VetroBox 还有什么待办」即可。";
  },

  async getAiIntegrationStatus(): Promise<AiIntegrationStatus> {
    if (isTauri()) return tauriInvoke<AiIntegrationStatus>("get_ai_integration_status");
    if (!previewAiStatus) {
      previewAiStatus = {
        cli_bin_dir: "~/.local/bin",
        cli_installed: true,
        cli_in_path: true,
        cli_source_available: true,
        clients: [
          {
            id: "antigravity",
            name: "通用标准 (~/.agents) · Antigravity",
            category: "universal",
            custom: false,
            detected: true,
            installed: false,
            up_to_date: false,
            skill_path: "~/.agents/skills/vetrobox/SKILL.md",
          },
          {
            id: "claude",
            name: "Claude Code",
            category: "global",
            custom: false,
            detected: true,
            installed: false,
            up_to_date: false,
            skill_path: "~/.claude/skills/vetrobox/SKILL.md",
          },
          {
            id: "codex",
            name: "OpenAI Codex",
            category: "global",
            custom: false,
            detected: true,
            installed: false,
            up_to_date: false,
            skill_path: "~/.codex/skills/vetrobox/SKILL.md",
          },
          {
            id: "grok-build",
            name: "Grok Build (原 Cursor)",
            category: "global",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.cursor/skills/vetrobox/SKILL.md",
          },
          {
            id: "windsurf",
            name: "Windsurf",
            category: "global",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.codeium/windsurf/skills/vetrobox/SKILL.md",
          },
          {
            id: "copilot",
            name: "GitHub Copilot",
            category: "global",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.copilot/skills/vetrobox/SKILL.md",
          },
          {
            id: "gemini-cli",
            name: "Gemini CLI",
            category: "global",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.gemini/skills/vetrobox/SKILL.md",
          },
          {
            id: "kiro",
            name: "Kiro",
            category: "global",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.kiro/skills/vetrobox/SKILL.md",
          },
          {
            id: "opencode",
            name: "OpenCode",
            category: "global",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.config/opencode/skills/vetrobox/SKILL.md",
          },
          {
            id: "openclaw",
            name: "OpenClaw",
            category: "global",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.openclaw/skills/vetrobox/SKILL.md",
          },
          {
            id: "trae",
            name: "Trae / Trae CN",
            category: "domestic",
            custom: false,
            detected: true,
            installed: false,
            up_to_date: false,
            skill_path: "~/.trae/skills/vetrobox/SKILL.md",
          },
          {
            id: "qoder",
            name: "Qoder / QoderWork",
            category: "domestic",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.qoder/skills/vetrobox/SKILL.md",
          },
          {
            id: "workbuddy",
            name: "WorkBuddy",
            category: "domestic",
            custom: false,
            detected: true,
            installed: false,
            up_to_date: false,
            skill_path: "~/.workbuddy/skills/vetrobox/SKILL.md",
          },
          {
            id: "codebuddy",
            name: "CodeBuddy",
            category: "domestic",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.codebuddy/skills/vetrobox/SKILL.md",
          },
          {
            id: "zcode",
            name: "ZCode (智谱)",
            category: "domestic",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.zcode/skills/vetrobox/SKILL.md",
          },
          {
            id: "qwen",
            name: "通义灵码 / Qwen Code",
            category: "domestic",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.qwen/skills/vetrobox/SKILL.md",
          },
          {
            id: "kimi",
            name: "Kimi Code CLI",
            category: "domestic",
            custom: false,
            detected: false,
            installed: false,
            up_to_date: false,
            skill_path: "~/.kimi/skills/vetrobox/SKILL.md",
          },
        ],
      };
    }
    return cloneState(previewAiStatus);
  },

  async installAiIntegration(targets: string[] = []): Promise<AiInstallResult> {
    if (isTauri()) return tauriInvoke<AiInstallResult>("install_ai_integration", { targets });
    const st = await this.getAiIntegrationStatus();
    const chosen = targets.length > 0 ? targets : st.clients.filter((c) => c.detected).map((c) => c.id);
    st.clients = st.clients.map((c) =>
      chosen.includes(c.id) ? { ...c, installed: true, up_to_date: true } : c,
    );
    previewAiStatus = cloneState(st);
    return {
      cli_installed_now: true,
      path_updated: false,
      installed_clients: chosen,
      notes: [],
      status: st,
    };
  },

  async uninstallAiSkill(targetId: string): Promise<AiIntegrationStatus> {
    if (isTauri()) return tauriInvoke<AiIntegrationStatus>("uninstall_ai_skill", { targetId });
    const st = await this.getAiIntegrationStatus();
    st.clients = st.clients.map((c) =>
      c.id === targetId ? { ...c, installed: false, up_to_date: false } : c,
    );
    previewAiStatus = cloneState(st);
    return st;
  },

  async syncAiSkills(): Promise<SkillSyncReport> {
    if (isTauri()) return tauriInvoke<SkillSyncReport>("sync_ai_skills");
    const st = await this.getAiIntegrationStatus();
    const synced = st.clients.filter((c) => c.installed).map((c) => c.id);
    const skipped = st.clients.filter((c) => !c.installed).map((c) => c.id);
    return {
      modules_hash: `preview-${loadPreviewState().modules.length}`,
      synced_clients: synced,
      skipped_clients: skipped,
      warnings: [],
    };
  },

  async addCustomAiSkillDir(dirPath: string): Promise<AiIntegrationStatus> {
    if (isTauri()) {
      return tauriInvoke<AiIntegrationStatus>("add_custom_ai_skill_dir", { dirPath });
    }
    const clean = dirPath.trim();
    if (!clean) throw new Error("目录路径不能为空");
    const st = await this.getAiIntegrationStatus();
    const id = `custom:${clean}`;
    if (!st.clients.some((c) => c.id === id)) {
      const folder = clean.split(/[\\/]/).filter(Boolean).pop() || "自定义目录";
      st.clients.push({
        id,
        name: `自定义 · ${folder}`,
        category: "custom",
        custom: true,
        detected: true,
        installed: true,
        up_to_date: true,
        skill_path: `${clean.replace(/[\\/]+$/, "")}/vetrobox/SKILL.md`,
      });
    }
    previewAiStatus = cloneState(st);
    return st;
  },

  async removeCustomAiSkillDir(dirPath: string): Promise<AiIntegrationStatus> {
    if (isTauri()) {
      return tauriInvoke<AiIntegrationStatus>("remove_custom_ai_skill_dir", { dirPath });
    }
    const id = `custom:${dirPath.trim()}`;
    const st = await this.getAiIntegrationStatus();
    st.clients = st.clients.filter((c) => c.id !== id);
    previewAiStatus = cloneState(st);
    return st;
  },

  async fetchPackRegistry(registryUrl?: string): Promise<RegistryManifest> {
    if (isTauri()) {
      return tauriInvoke<RegistryManifest>("fetch_pack_registry", {
        registryUrl: registryUrl?.trim() || null,
      });
    }
    return {
      schema_version: 1,
      registry_name: "WhiteBox 社区扩展形象包（预览）",
      license_notice: "社区角色包采用 CC BY-NC-SA 4.0 协议独立分发，与 MIT 主程序隔离。",
      packs: [],
    };
  },

  async installPackFromUrl(
    packId: string,
    downloadUrl: string,
    expectedSha256?: string,
  ): Promise<string> {
    if (isTauri()) {
      return tauriInvoke<string>("install_pack_from_url", {
        packId,
        downloadUrl,
        expectedSha256: expectedSha256 || null,
      });
    }
    throw new Error("在线下载扩展包仅在桌面端支持");
  },

  async installPackFromZip(zipPath: string): Promise<string> {
    if (isTauri()) return tauriInvoke<string>("install_pack_from_zip", { zipPath });
    throw new Error("本地导入扩展包仅在桌面端支持");
  },

  async removeLocalPack(packId: string): Promise<void> {
    if (isTauri()) return tauriInvoke<void>("remove_local_pack", { packId });
    throw new Error("卸载本地扩展包仅在桌面端支持");
  },

  async seedDemoData(): Promise<DemoSeedResult> {
    if (isTauri()) return tauriInvoke<DemoSeedResult>("seed_demo_data");
    const cur = cloneState(loadPreviewState());
    const userItems = cur.items.filter(
      (i) => !i.tags.some((t) => t.toLowerCase() === "demo"),
    );
    const clearedPrevious = cur.items.length - userItems.length;
    const userItemIds = new Set(userItems.map((i) => i.id));
    const userOccs = cur.occurrences.filter((o) => userItemIds.has(o.item_id));
    const userAudit = cur.audit.filter((a) => !a.tx_id.startsWith("tx-a00") && userItemIds.has(a.entity_id));
    const fresh = createBrowserDemoBootstrap();
    fresh.settings = { ...cur.settings };
    fresh.items = [...userItems, ...fresh.items];
    fresh.occurrences = [...userOccs, ...fresh.occurrences];
    fresh.audit = [...userAudit, ...fresh.audit];
    recomputePreviewRollover(fresh);
    savePreviewState(fresh);
    return {
      items_created: fresh.items.length - userItems.length,
      occurrences_created: fresh.occurrences.length - userOccs.length,
      focus_sessions_created: 4,
      cleared_previous: clearedPrevious,
    };
  },

  async clearDemoData(): Promise<number> {
    if (isTauri()) return tauriInvoke<number>("clear_demo_data");
    const cur = cloneState(loadPreviewState());
    const kept = cur.items.filter(
      (i) => !i.tags.some((t) => t.toLowerCase() === "demo"),
    );
    const removed = cur.items.length - kept.length;
    const keptIds = new Set(kept.map((i) => i.id));
    cur.items = kept;
    cur.occurrences = cur.occurrences.filter((o) => keptIds.has(o.item_id));
    cur.audit = cur.audit.filter((a) => !a.tx_id.startsWith("tx-a00") && keptIds.has(a.entity_id));
    if (kept.length === 0) {
      cur.analytics.total_items = 0;
      cur.analytics.completed_items = 0;
      cur.analytics.overdue_items = 0;
      cur.analytics.ongoing_items = 0;
      cur.analytics.daily_completion_rate = 0;
      cur.analytics.total_focus_min = 0;
      cur.analytics.best_active_streak = 0;
      cur.analytics.by_agent = [];
      cur.analytics.by_tag = [];
      cur.analytics.skip_reasons = [];
      cur.analytics.heatmap = cur.analytics.heatmap.map((h) => ({
        ...h,
        completed: 0,
        missed: 0,
        skipped: 0,
        focus_min: 0,
      }));
    }
    recomputePreviewRollover(cur);
    savePreviewState(cur);
    return removed;
  },

  async collapseToPet(): Promise<void> {
    if (isTauri()) await tauriInvoke("collapse_to_pet");
  },

  async hideToTray(): Promise<void> {
    if (isTauri()) await tauriInvoke("hide_to_tray");
  },

  async quitApp(): Promise<void> {
    if (isTauri()) await tauriInvoke("quit_app");
  },

  async expandFromPet(itemId?: string): Promise<void> {
    if (isTauri()) await tauriInvoke("expand_from_pet", { itemId: itemId ?? null });
  },

  async savePetPosition(): Promise<void> {
    if (isTauri()) await tauriInvoke("save_pet_position");
  },

  async setPetPassthrough(ignore: boolean): Promise<void> {
    if (isTauri()) await tauriInvoke("set_pet_passthrough", { ignore });
  },

  async getPetCursorLocal(): Promise<{ inside: boolean; x: number; y: number } | null> {
    if (!isTauri()) return null;
    return tauriInvoke<{ inside: boolean; x: number; y: number }>("get_pet_cursor_local");
  },

  async getWallpaper(): Promise<{ path: string | null; data_url: string | null }> {
    if (isTauri()) return tauriInvoke("get_wallpaper");
    return { path: null, data_url: null };
  },

  // ==================== VetroBox 2.0: Modules, Pulse Widgets & Signals ====================

  async listModules(): Promise<ModuleRecord[]> {
    if (isTauri()) return tauriInvoke<ModuleRecord[]>("list_modules");
    return cloneState(loadPreviewState().modules);
  },

  async linkModule(manifestPath: string): Promise<ModuleRecord> {
    const clean = manifestPath.trim();
    if (!clean) throw new Error("请输入 module.json 路径或本地服务地址");
    if (isTauri()) return tauriInvoke<ModuleRecord>("link_module", { manifestPath: clean });
    const s = cloneState(loadPreviewState());
    const now = Date.now();
    const isUrl = clean.startsWith("http://127.0.0.1") || clean.startsWith("http://localhost");
    const slug = isUrl
      ? `local-${clean.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(-12).toLowerCase()}`
      : clean
          .replace(/\\/g, "/")
          .replace(/\/module\.json$/i, "")
          .split("/")
          .filter(Boolean)
          .pop()
          ?.toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-") || `mod-${now.toString(36)}`;
    const mod: ModuleRecord = {
      id: slug.slice(0, 32),
      source: "local_link",
      manifest_path: clean,
      manifest: {
        schema_version: 1,
        id: slug.slice(0, 32),
        name: isUrl ? `本地服务 (${new URL(clean).port || "80"})` : slug,
        short_label: slug.slice(0, 2).toUpperCase(),
        version: "0.1.0",
        description: "已挂载的本地子工作台",
        category: "dev",
        icon: "layers",
        kind: isUrl ? "local_app" : "headless",
        nav: { enabled: isUrl, label: slug, order: (s.modules.length + 1) * 10 },
        pulse: { default_pinned: true, label: slug },
        surface: isUrl ? { type: "local_app", url: clean, transparent: true } : null,
        permissions: { signals: true, pulse: true, items_write: true, pet_bubble: true },
      },
      enabled: true,
      nav_order: (s.modules.length + 1) * 10,
      notify_level: "pet",
      granted_perms: { signals: true, pulse: true, items_write: true, pet_bubble: true },
      installed_at: now,
      updated_at: now,
    };
    const idx = s.modules.findIndex((m) => m.id === mod.id);
    if (idx >= 0) s.modules[idx] = mod;
    else s.modules.push(mod);
    savePreviewState(s);
    return mod;
  },

  async setModuleEnabled(
    moduleId: string,
    enabled: boolean,
    notifyLevel?: ModuleNotifyLevel,
  ): Promise<ModuleRecord> {
    if (isTauri()) {
      return tauriInvoke<ModuleRecord>("set_module_enabled", {
        moduleId,
        enabled,
        notifyLevel: notifyLevel ?? null,
      });
    }
    const s = cloneState(loadPreviewState());
    const mod = s.modules.find((m) => m.id === moduleId);
    if (!mod) throw new Error(`未找到模块 ${moduleId}`);
    mod.enabled = enabled;
    if (notifyLevel) mod.notify_level = notifyLevel;
    mod.updated_at = Date.now();
    savePreviewState(s);
    return mod;
  },

  async removeModule(moduleId: string): Promise<void> {
    if (isTauri()) return tauriInvoke<void>("remove_module", { moduleId });
    const s = cloneState(loadPreviewState());
    s.modules = s.modules.filter((m) => m.id !== moduleId);
    s.pulse_widgets = s.pulse_widgets.filter((w) => w.module_id !== moduleId);
    s.signals = s.signals.filter((sig) => sig.module_id !== moduleId);
    savePreviewState(s);
  },

  async upsertPulseWidget(input: UpsertPulseWidgetInput): Promise<PulseWidget> {
    if (isTauri()) return tauriInvoke<PulseWidget>("upsert_pulse_widget", { input });
    const s = cloneState(loadPreviewState());
    const next: PulseWidget = { ...input, updated_at: Date.now() };
    const idx = s.pulse_widgets.findIndex((w) => w.module_id === input.module_id);
    if (idx >= 0) s.pulse_widgets[idx] = next;
    else s.pulse_widgets.push(next);
    savePreviewState(s);
    return next;
  },

  async pushSignal(input: PushSignalInput): Promise<SignalRecord> {
    if (isTauri()) return tauriInvoke<SignalRecord>("push_signal", { input });
    const s = cloneState(loadPreviewState());
    const now = Date.now();
    const existing = input.dedup_key
      ? s.signals.find(
          (x) =>
            x.module_id === input.module_id &&
            x.dedup_key === input.dedup_key &&
            (x.status === "unread" || x.status === "acked"),
        )
      : undefined;
    if (existing) {
      existing.hit_count += 1;
      existing.title = input.title;
      existing.summary = input.summary ?? existing.summary;
      existing.severity = input.severity;
      existing.metric = input.metric ?? existing.metric;
      existing.actions = input.actions ?? existing.actions;
      existing.updated_at = now;
      savePreviewState(s);
      return existing;
    }
    const created: SignalRecord = {
      id: makeUuid(),
      module_id: input.module_id,
      module_label: input.module_label ?? input.module_id,
      dedup_key: input.dedup_key ?? null,
      hit_count: 1,
      kind: input.kind,
      severity: input.severity,
      route_hint: input.route_hint,
      title: input.title,
      summary: input.summary ?? null,
      metric: input.metric ?? null,
      actions: input.actions ?? [],
      linked_item_id: null,
      status: "unread",
      expires_at: input.expires_at ?? null,
      created_at: now,
      updated_at: now,
    };
    s.signals.unshift(created);
    savePreviewState(s);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("vetrobox:preview-signal", { detail: created }));
    }
    return created;
  },

  async actSignal(
    signalId: string,
    actionType: SignalActionType,
    actionId?: string | null,
    payload?: Record<string, unknown> | null,
  ): Promise<SignalActResult> {
    if (isTauri()) {
      return tauriInvoke<SignalActResult>("act_signal", {
        signalId,
        actionType,
        actionId: actionId ?? null,
        payload: payload ?? null,
      });
    }
    const s = cloneState(loadPreviewState());
    const sig = s.signals.find((x) => x.id === signalId);
    if (!sig) throw new Error("未找到对应信号");
    const now = Date.now();
    let promotedItem: Item | null = null;
    let navigateModuleId: string | null = null;
    let navigateRoute: string | null = null;
    let openedUrl: string | null = null;
    let message: string | null = null;
    const matchedAction = actionId ? sig.actions.find((a) => a.id === actionId) : undefined;

    if (actionType === "dismiss") {
      sig.status = "resolved";
      sig.updated_at = now;
      message = `已处理「${sig.title}」`;
    } else if (actionType === "snooze") {
      const rawMins = Number(payload?.minutes ?? matchedAction?.minutes ?? 30);
      const mins = Math.max(1, Math.min(1440, Number.isFinite(rawMins) ? Math.round(rawMins) : 30));
      sig.status = "acked";
      sig.snoozed_until = now + mins * 60_000;
      sig.updated_at = now;
      message = `已延后 ${mins} 分钟提醒`;
    } else if (actionType === "enqueue" || actionType === "webhook") {
      sig.status = actionType === "enqueue" ? "resolved" : "acked";
      sig.updated_at = now;
      message = `已将操作写入「${sig.module_label || sig.module_id}」待执行队列`;
    } else if (actionType === "open_url") {
      const target = String(payload?.target ?? matchedAction?.target ?? "").trim();
      if (target) {
        if (!(target.startsWith("https://") || target.startsWith("http://"))) {
          throw new Error("仅支持打开 http:// 或 https:// 链接");
        }
        openedUrl = target;
        await this.openExternal(target);
      }
      sig.status = "acked";
      sig.updated_at = now;
    } else if (actionType === "navigate_module") {
      navigateModuleId = sig.module_id;
      navigateRoute = String(payload?.target ?? matchedAction?.target ?? "");
      sig.status = "acked";
      sig.updated_at = now;
    } else if (actionType === "promote_to_item") {
      // Idempotent guard: never create a duplicate Item if already promoted
      if (sig.linked_item_id) {
        promotedItem = s.items.find((it) => it.id === sig.linked_item_id) ?? null;
        sig.status = "resolved";
        sig.updated_at = now;
        message = `已在今天任务中「${sig.title}」`;
      } else {
        const newItem: Item = {
          id: makeUuid(),
          title: sig.title,
          time_kind: "todo",
          effort: "short",
          status: "pending",
          priority: sig.severity === "critical" ? "critical" : "high",
          color_tag: "amber",
          tags: [sig.module_id],
          start_at: now,
          due_at: now + 4 * 3_600_000,
          is_daily: false,
          reminder_tier: "bubble",
          remind_before_min: 15,
          source: { agent: `mod:${sig.module_id}`, project: sig.module_label ?? sig.module_id },
          has_detail: Boolean(sig.summary),
          playbook: sig.summary
            ? {
                summary_md: sig.summary,
                steps: [],
                links: [],
                local_paths: [],
                copy_snippets: [],
                materials: [],
              }
            : null,
          version: 1,
          device_id: "local-preview",
          created_at: now,
          updated_at: now,
        };
        s.items.push(newItem);
        sig.linked_item_id = newItem.id;
        sig.status = "resolved";
        sig.updated_at = now;
        promotedItem = newItem;
        message = `已加入今天任务「${sig.title}」`;
      }
    } else {
      sig.status = "acked";
      sig.updated_at = now;
      message = "已执行操作";
    }

    // Recompute pending_count on the module's pulse tile in preview (exclude expired & snoozed)
    const w = s.pulse_widgets.find((x) => x.module_id === sig.module_id);
    if (w) {
      w.pending_count = s.signals.filter(
        (x) =>
          x.module_id === sig.module_id &&
          (x.status === "unread" || x.status === "acked") &&
          (x.expires_at == null || x.expires_at > now) &&
          (x.snoozed_until == null || x.snoozed_until <= now),
      ).length;
      if (w.pending_count === 0 && sig.module_id === "demo-feed") {
        w.footer_text = "测试链路已验证 · 暂无待确认";
      }
      w.updated_at = now;
    }

    recomputePreviewRollover(s);
    savePreviewState(s);
    return {
      signal: sig,
      promoted_item: promotedItem,
      navigate_module_id: navigateModuleId,
      navigate_route: navigateRoute,
      opened_url: openedUrl,
      message,
    };
  },

  async sendTestSignal(): Promise<SendTestSignalResult> {
    if (isTauri()) return tauriInvoke<SendTestSignalResult>("send_test_signal");
    const s = cloneState(loadPreviewState());
    const bundle = createTestSignalBundle();
    const mIdx = s.modules.findIndex((m) => m.id === bundle.module.id);
    if (mIdx >= 0) s.modules[mIdx] = bundle.module;
    else s.modules.push(bundle.module);
    const wIdx = s.pulse_widgets.findIndex((w) => w.module_id === bundle.widget.module_id);
    if (wIdx >= 0) s.pulse_widgets[wIdx] = bundle.widget;
    else s.pulse_widgets.push(bundle.widget);
    const existing = s.signals.find(
      (x) =>
        x.module_id === bundle.signal.module_id &&
        x.dedup_key === bundle.signal.dedup_key &&
        (x.status === "unread" || x.status === "acked"),
    );
    let finalSig = bundle.signal;
    if (existing) {
      existing.hit_count += 1;
      existing.updated_at = Date.now();
      finalSig = existing;
    } else {
      s.signals.unshift(bundle.signal);
    }
    savePreviewState(s);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("vetrobox:preview-signal", { detail: finalSig }));
    }
    return { module: bundle.module, widget: bundle.widget, signal: finalSig };
  },

  async probeModuleHealth(moduleId: string): Promise<ModuleHealthProbe> {
    if (isTauri()) return tauriInvoke<ModuleHealthProbe>("probe_module_health", { moduleId });
    return {
      module_id: moduleId,
      reachable: false,
      status_code: null,
      latency_ms: null,
      error: "本地服务尚未启动（浏览器预览态）",
      checked_at: Date.now(),
    };
  },
};
