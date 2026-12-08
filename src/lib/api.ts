import type {
  AiInstallResult,
  AiIntegrationStatus,
  AnalyticsReport,
  AppSettings,
  AuditEntry,
  BootstrapPayload,
  CreateItemInput,
  DailyOccurrence,
  DemoSeedResult,
  FocusSession,
  Item,
  ItemStatus,
  PetPack,
  RegistryManifest,
  UpdateItemInput,
} from "./types";
import { createBrowserDemoBootstrap, DEFAULT_PRISM_PACK, DEFAULT_SETTINGS } from "./demoSeed";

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
const PREVIEW_KEY = "vetrobox_preview_state_v1";
let memoryState: BootstrapPayload | null = null;
const undoStack: Array<{ tx_id: string; prev: BootstrapPayload }> = [];

function loadPreviewState(): BootstrapPayload {
  if (memoryState) return memoryState;
  try {
    const raw = localStorage.getItem(PREVIEW_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as BootstrapPayload;
      parsed.settings = { ...DEFAULT_SETTINGS, ...parsed.settings };
      memoryState = parsed;
      return memoryState;
    }
  } catch {
    // ignore corrupted localStorage
  }
  memoryState = createBrowserDemoBootstrap();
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
    (i) => !i.deleted_at && i.time_kind === "ongoing" && i.status !== "completed",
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
    if (isTauri()) return tauriInvoke<BootstrapPayload>("get_bootstrap");
    const s = cloneState(loadPreviewState());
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
    const kind =
      input.time_kind ??
      (input.start_at && input.end_at ? "fixed" : input.start_at ? "open_day" : "inbox");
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
      status: "pending",
      priority: input.priority ?? "normal",
      color_tag: input.color_tag || colorMap[agent] || "glacier",
      tags: input.tags ?? [],
      start_at: kind === "ongoing" ? input.start_at ?? now : input.start_at ?? null,
      end_at: kind === "fixed" ? input.end_at ?? null : null,
      due_at: input.due_at ?? null,
      planned_min:
        input.planned_min ??
        (input.start_at && input.end_at
          ? Math.max(15, Math.round((input.end_at - input.start_at) / 60_000))
          : null),
      is_daily: Boolean(input.is_daily || input.recurrence),
      recurrence: input.recurrence ?? (input.is_daily ? { weekday_mask: 127 } : null),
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
    if (next.time_kind === "fixed" && next.start_at && next.end_at) {
      next.planned_min = Math.max(15, Math.round((next.end_at - next.start_at) / 60_000));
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
      if (cur.time_kind === "fixed") {
        const dur =
          cur.start_at && cur.end_at && cur.end_at > cur.start_at
            ? cur.end_at - cur.start_at
            : (cur.planned_min ?? 60) * 60_000;
        patch.end_at = startAt + dur;
      }
    }
    if (dueAt != null) patch.due_at = dueAt;
    return this.updateItem(id, patch);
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
    return {
      cli_bin_dir: "~/.local/bin",
      cli_installed: true,
      cli_in_path: true,
      cli_source_available: true,
      clients: [
        {
          id: "antigravity",
          name: "Antigravity / 通用 Agent",
          detected: true,
          installed: true,
          up_to_date: true,
          skill_path: "~/.agents/skills/vetrobox/SKILL.md",
        },
        {
          id: "claude",
          name: "Claude Code",
          detected: true,
          installed: false,
          up_to_date: false,
          skill_path: "~/.claude/skills/vetrobox/SKILL.md",
        },
        {
          id: "codex",
          name: "Codex",
          detected: true,
          installed: false,
          up_to_date: false,
          skill_path: "~/.codex/skills/vetrobox/SKILL.md",
        },
        {
          id: "cursor",
          name: "Cursor",
          detected: false,
          installed: false,
          up_to_date: false,
          skill_path: "~/.cursor/skills/vetrobox/SKILL.md",
        },
      ],
    };
  },

  async installAiIntegration(targets: string[] = []): Promise<AiInstallResult> {
    if (isTauri()) return tauriInvoke<AiInstallResult>("install_ai_integration", { targets });
    const st = await this.getAiIntegrationStatus();
    const chosen = targets.length > 0 ? targets : st.clients.filter((c) => c.detected).map((c) => c.id);
    st.clients = st.clients.map((c) =>
      chosen.includes(c.id) ? { ...c, installed: true, up_to_date: true } : c,
    );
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
};
