import { isTauri } from "./api";
import type { PetMood, ReminderPayload, TransientNotice } from "./types";
import {
  renderPhrasePreview,
  validateGlobalConfig,
  validatePhraseTemplate,
  validateRulePatch,
} from "./reminderLogic";

export type ReminderIntensity = "quiet" | "moderate" | "lively";

export interface ReminderGlobalConfig {
  intensity: ReminderIntensity;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
  quiet_hours_allow_critical: boolean;
  paused_all: boolean;
  focus_suppress_ambient: boolean;
  max_aggregate_items: number;
}

export interface ReminderRuleConfig {
  rule_id: string;
  label: string;
  description: string;
  kind: "conditional" | "general";
  enabled: boolean;
  priority: 1 | 2 | 3 | 4;
  mood: PetMood;
  time_hhmm: string | null;
  threshold_min: number | null;
  threshold_count: number | null;
  threshold_days: number | null;
  cooldown_min: number;
  daily_cap: number;
  template_vars: string[];
  required_vars: string[];
  supports_time: boolean;
  supports_threshold_min: boolean;
  supports_threshold_count: boolean;
  supports_threshold_days: boolean;
}

export interface ReminderSettingsPayload {
  global: ReminderGlobalConfig;
  rules: ReminderRuleConfig[];
}

export interface ReminderRulePatch {
  enabled?: boolean;
  priority?: number;
  time_hhmm?: string | null;
  threshold_min?: number | null;
  threshold_count?: number | null;
  threshold_days?: number | null;
  cooldown_min?: number;
  daily_cap?: number;
}

export interface PhraseCategoryMeta {
  id: string;
  label: string;
  kind: "conditional" | "general";
  allow_add_delete: boolean;
  mood: PetMood;
  vars: string[];
  required_vars: string[];
}

export interface PhraseEntry {
  id: string;
  persona_id: string;
  category_id: string;
  text: string;
  default_text: string | null;
  mood?: PetMood;
  default_mood?: PetMood | null;
  source?: "system" | "pack" | "user" | string;
  is_custom: boolean;
  is_modified: boolean;
  allow_add_delete: boolean;
  vars: string[];
  required_vars: string[];
}

export interface PhraseCatalogPayload {
  personas: string[];
  categories: PhraseCategoryMeta[];
  phrases: PhraseEntry[];
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

// ---------------------------------------------------------------------------
// Browser preview fallback storage (so vite preview works end-to-end)
// ---------------------------------------------------------------------------

const REMINDER_PREVIEW_KEY = "vetrobox_reminder_preview_v1";
const PHRASE_PREVIEW_KEY = "vetrobox_phrase_preview_v1";

const DEFAULT_PERSONAS = ["default-prism"];

export const DEFAULT_REMINDER_GLOBAL: ReminderGlobalConfig = {
  intensity: "moderate",
  quiet_hours_enabled: true,
  quiet_hours_start: "00:30",
  quiet_hours_end: "08:00",
  quiet_hours_allow_critical: true,
  paused_all: false,
  focus_suppress_ambient: true,
  max_aggregate_items: 3,
};

export const DEFAULT_REMINDER_RULES: ReminderRuleConfig[] = [
  {
    rule_id: "before_due",
    label: "截止前提醒",
    description: "待办快到截止时间前提前出声提示",
    kind: "conditional",
    enabled: true,
    priority: 1,
    mood: "remind",
    time_hhmm: null,
    threshold_min: 15,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 30,
    daily_cap: 12,
    template_vars: ["title", "minutes"],
    required_vars: ["title"],
    supports_time: false,
    supports_threshold_min: true,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
  {
    rule_id: "due_or_overdue",
    label: "到期与逾期提醒",
    description: "待办到点或已逾期时提醒尽快收口",
    kind: "conditional",
    enabled: true,
    priority: 1,
    mood: "pout",
    time_hhmm: null,
    threshold_min: null,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 45,
    daily_cap: 10,
    template_vars: ["title", "ago", "count"],
    required_vars: [],
    supports_time: false,
    supports_threshold_min: false,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
  {
    rule_id: "untimed_backlog",
    label: "不限时短任务积压",
    description: "不限时短任务攒到一定数量时提醒挑一件清掉",
    kind: "conditional",
    enabled: true,
    priority: 3,
    mood: "remind",
    time_hhmm: null,
    threshold_min: null,
    threshold_count: 5,
    threshold_days: null,
    cooldown_min: 180,
    daily_cap: 3,
    template_vars: ["count", "title"],
    required_vars: ["count"],
    supports_time: false,
    supports_threshold_min: false,
    supports_threshold_count: true,
    supports_threshold_days: false,
  },
  {
    rule_id: "long_task_stale",
    label: "长期任务久未推进",
    description: "长期事项超过设定天数没动静时轻推一下",
    kind: "conditional",
    enabled: true,
    priority: 3,
    mood: "pout",
    time_hhmm: null,
    threshold_min: null,
    threshold_count: null,
    threshold_days: 3,
    cooldown_min: 360,
    daily_cap: 2,
    template_vars: ["title", "days", "count"],
    required_vars: ["title"],
    supports_time: false,
    supports_threshold_min: false,
    supports_threshold_count: false,
    supports_threshold_days: true,
  },
  {
    rule_id: "daily_evening_wrap",
    label: "每日任务晚间收尾",
    description: "到点还有未完成的每日项时提醒收尾",
    kind: "conditional",
    enabled: true,
    priority: 2,
    mood: "remind",
    time_hhmm: "21:30",
    threshold_min: null,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 120,
    daily_cap: 2,
    template_vars: ["count", "title"],
    required_vars: ["count"],
    supports_time: true,
    supports_threshold_min: false,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
  {
    rule_id: "bedtime_gentle",
    label: "睡前轻催",
    description: "夜间提醒准备收尾休息",
    kind: "conditional",
    enabled: true,
    priority: 3,
    mood: "sleep",
    time_hhmm: "23:15",
    threshold_min: null,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 120,
    daily_cap: 1,
    template_vars: ["time", "count"],
    required_vars: [],
    supports_time: true,
    supports_threshold_min: false,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
  {
    rule_id: "bedtime_firm",
    label: "睡前强催",
    description: "深夜还没休息时强提醒早点睡",
    kind: "conditional",
    enabled: true,
    priority: 2,
    mood: "pout",
    time_hhmm: "00:15",
    threshold_min: null,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 90,
    daily_cap: 2,
    template_vars: ["time"],
    required_vars: [],
    supports_time: true,
    supports_threshold_min: false,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
  {
    rule_id: "morning_briefing",
    label: "逻辑日首次简报",
    description: "新一天打开工作台后播报今日任务概览",
    kind: "conditional",
    enabled: true,
    priority: 3,
    mood: "idle",
    time_hhmm: "08:30",
    threshold_min: null,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 480,
    daily_cap: 1,
    template_vars: ["todo_count", "daily_count", "overdue_count"],
    required_vars: [],
    supports_time: true,
    supports_threshold_min: false,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
  {
    rule_id: "focus_too_long",
    label: "连续计时过久",
    description: "单次计时超过设定时长时提醒歇一口气",
    kind: "conditional",
    enabled: true,
    priority: 2,
    mood: "remind",
    time_hhmm: null,
    threshold_min: 90,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 45,
    daily_cap: 6,
    template_vars: ["title", "minutes"],
    required_vars: ["minutes"],
    supports_time: false,
    supports_threshold_min: true,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
  {
    rule_id: "all_clear_celebrate",
    label: "全部清空庆祝",
    description: "今日待办与每日项全部清零时庆祝一下",
    kind: "conditional",
    enabled: true,
    priority: 4,
    mood: "idle",
    time_hhmm: null,
    threshold_min: null,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 240,
    daily_cap: 1,
    template_vars: ["count"],
    required_vars: [],
    supports_time: false,
    supports_threshold_min: false,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
  {
    rule_id: "module_signal",
    label: "子工作台信号",
    description: "已接入的子工作台发来需要关注的事件",
    kind: "conditional",
    enabled: true,
    priority: 2,
    mood: "remind",
    time_hhmm: null,
    threshold_min: null,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 10,
    daily_cap: 20,
    template_vars: ["module", "title", "count"],
    required_vars: ["module"],
    supports_time: false,
    supports_threshold_min: false,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
  {
    rule_id: "external_notify",
    label: "外部 AI 通知",
    description: "Claude、Codex 等助手通过 CLI 发来完工提醒",
    kind: "conditional",
    enabled: true,
    priority: 1,
    mood: "remind",
    time_hhmm: null,
    threshold_min: null,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 0,
    daily_cap: 50,
    template_vars: ["agent", "title", "message"],
    required_vars: [],
    supports_time: false,
    supports_threshold_min: false,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
  {
    rule_id: "sleep_wake_digest",
    label: "唤醒错峰摘要",
    description: "电脑休眠醒来后把漏掉的提醒合成一条播报",
    kind: "conditional",
    enabled: true,
    priority: 2,
    mood: "remind",
    time_hhmm: null,
    threshold_min: null,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 30,
    daily_cap: 6,
    template_vars: ["count", "summary"],
    required_vars: ["count"],
    supports_time: false,
    supports_threshold_min: false,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
  {
    rule_id: "idle_chatter",
    label: "低频闲聊",
    description: "空闲时偶尔冒一句轻松陪伴台词",
    kind: "general",
    enabled: true,
    priority: 4,
    mood: "idle",
    time_hhmm: null,
    threshold_min: null,
    threshold_count: null,
    threshold_days: null,
    cooldown_min: 90,
    daily_cap: 4,
    template_vars: [],
    required_vars: [],
    supports_time: false,
    supports_threshold_min: false,
    supports_threshold_count: false,
    supports_threshold_days: false,
  },
];

export const DEFAULT_PHRASE_CATEGORIES: PhraseCategoryMeta[] = [
  { id: "before_due", label: "截止前提醒", kind: "conditional", allow_add_delete: false, mood: "remind", vars: ["title", "minutes"], required_vars: ["title"] },
  { id: "due_or_overdue", label: "到期与逾期提醒", kind: "conditional", allow_add_delete: false, mood: "pout", vars: ["title", "ago", "count"], required_vars: [] },
  { id: "untimed_backlog", label: "不限时短任务积压", kind: "conditional", allow_add_delete: false, mood: "remind", vars: ["count", "title"], required_vars: ["count"] },
  { id: "long_task_stale", label: "长期任务久未推进", kind: "conditional", allow_add_delete: false, mood: "pout", vars: ["title", "days", "count"], required_vars: ["title"] },
  { id: "daily_evening_wrap", label: "每日任务晚间收尾", kind: "conditional", allow_add_delete: false, mood: "remind", vars: ["count", "title"], required_vars: ["count"] },
  { id: "bedtime_gentle", label: "睡前轻催", kind: "conditional", allow_add_delete: false, mood: "sleep", vars: ["time", "count"], required_vars: [] },
  { id: "bedtime_firm", label: "睡前强催", kind: "conditional", allow_add_delete: false, mood: "pout", vars: ["time"], required_vars: [] },
  { id: "morning_briefing", label: "逻辑日首次简报", kind: "conditional", allow_add_delete: false, mood: "idle", vars: ["todo_count", "daily_count", "overdue_count"], required_vars: [] },
  { id: "focus_too_long", label: "连续计时过久", kind: "conditional", allow_add_delete: false, mood: "remind", vars: ["title", "minutes"], required_vars: ["minutes"] },
  { id: "all_clear_celebrate", label: "全部清空庆祝", kind: "conditional", allow_add_delete: false, mood: "idle", vars: ["count"], required_vars: [] },
  { id: "module_signal", label: "子工作台信号", kind: "conditional", allow_add_delete: false, mood: "remind", vars: ["module", "title", "count"], required_vars: ["module"] },
  { id: "external_notify", label: "外部 AI 通知", kind: "conditional", allow_add_delete: false, mood: "remind", vars: ["agent", "title", "message"], required_vars: [] },
  { id: "sleep_wake_digest", label: "唤醒错峰摘要", kind: "conditional", allow_add_delete: false, mood: "remind", vars: ["count", "summary"], required_vars: ["count"] },
  { id: "idle_chatter", label: "低频闲聊", kind: "general", allow_add_delete: true, mood: "idle", vars: [], required_vars: [] },
  { id: "poke", label: "戳一戳互动", kind: "general", allow_add_delete: true, mood: "idle", vars: [], required_vars: [] },
  { id: "poke_annoyed", label: "连戳生气", kind: "general", allow_add_delete: true, mood: "pout", vars: [], required_vars: [] },
  { id: "easter_egg", label: "深夜 / 整点彩蛋", kind: "general", allow_add_delete: true, mood: "idle", vars: ["hour"], required_vars: [] },
  { id: "soothe", label: "哄一哄回应", kind: "general", allow_add_delete: true, mood: "idle", vars: [], required_vars: [] },
  { id: "pet_say_reply", label: "随口搭话", kind: "general", allow_add_delete: true, mood: "idle", vars: [], required_vars: [] },
];

const PREVIEW_DEFAULT_TEXTS: Record<string, string[]> = {
  before_due: [
    "「{title}」还有 {minutes} 分钟截止，可以先收个尾。",
    "提醒一下，「{title}」离截止只剩 {minutes} 分钟啦。",
  ],
  due_or_overdue: [
    "「{title}」已经到点 {ago} 了，先看一眼吧。",
    "有 {count} 件待办已逾期，「{title}」最需要处理。",
  ],
  untimed_backlog: [
    "不限时短任务攒了 {count} 条，要不要顺手清掉「{title}」？",
  ],
  long_task_stale: [
    "长期事项「{title}」已经 {days} 天没推进了，拆一小步试试？",
  ],
  daily_evening_wrap: [
    "今天还有 {count} 项每日习惯没勾，记得看看「{title}」。",
  ],
  bedtime_gentle: [
    "已经 {time} 了，收收尾准备休息吧。",
  ],
  bedtime_firm: [
    "都 {time} 了还在忙，赶紧去睡觉！",
  ],
  morning_briefing: [
    "早安，今天有 {todo_count} 条待办、{daily_count} 项每日习惯。",
  ],
  focus_too_long: [
    "「{title}」已经连续专注 {minutes} 分钟了，起来喝口水吧。",
  ],
  all_clear_celebrate: [
    "今天的 {count} 件事全清完啦，干得漂亮！",
  ],
  module_signal: [
    "「{module}」发来新动态：{title}。",
  ],
  external_notify: [
    "{agent} 发来消息：{title} — {message}",
  ],
  sleep_wake_digest: [
    "刚才休眠期间攒了 {count} 条提醒：{summary}。",
  ],
  idle_chatter: [
    "桌面安安静静的，有需要随时叫我。",
    "喝口水、眨眨眼，状态会更稳。",
  ],
  poke: [
    "嗯？戳我干嘛呀。",
    "我在呢，今天节奏不错。",
  ],
  poke_annoyed: [
    "再戳我就要收起气泡不理你啦！",
  ],
  easter_egg: [
    "现在是 {hour} 点整，辛苦了。",
  ],
  soothe: [
    "好吧好吧，原谅你了，继续加油。",
  ],
  pet_say_reply: [
    "收到，我会帮你盯着的。",
  ],
};

let previewReminderMem: ReminderSettingsPayload | null = null;
let previewPhraseMem: PhraseCatalogPayload | null = null;

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function buildDefaultReminderPayload(): ReminderSettingsPayload {
  return {
    global: clone(DEFAULT_REMINDER_GLOBAL),
    rules: clone(DEFAULT_REMINDER_RULES),
  };
}

function buildDefaultPhraseCatalog(extraPersonas: string[] = []): PhraseCatalogPayload {
  const personas = Array.from(new Set([...DEFAULT_PERSONAS, ...extraPersonas]));
  const phrases: PhraseEntry[] = [];
  for (const persona_id of personas) {
    for (const cat of DEFAULT_PHRASE_CATEGORIES) {
      const texts = PREVIEW_DEFAULT_TEXTS[cat.id] ?? ["提示消息"];
      texts.forEach((text, i) => {
        phrases.push({
          id: `${persona_id}:${cat.id}:${i + 1}`,
          persona_id,
          category_id: cat.id,
          text,
          default_text: text,
          is_custom: false,
          is_modified: false,
          allow_add_delete: cat.allow_add_delete,
          vars: [...cat.vars],
          required_vars: [...cat.required_vars],
        });
      });
    }
  }
  return {
    personas,
    categories: clone(DEFAULT_PHRASE_CATEGORIES),
    phrases,
  };
}

function loadPreviewReminders(): ReminderSettingsPayload {
  if (previewReminderMem) return previewReminderMem;
  try {
    const raw = localStorage.getItem(REMINDER_PREVIEW_KEY);
    if (raw) {
      previewReminderMem = JSON.parse(raw) as ReminderSettingsPayload;
      return previewReminderMem;
    }
  } catch {
    // ignore corrupted localStorage
  }
  previewReminderMem = buildDefaultReminderPayload();
  savePreviewReminders(previewReminderMem);
  return previewReminderMem;
}

function savePreviewReminders(payload: ReminderSettingsPayload): void {
  previewReminderMem = payload;
  try {
    localStorage.setItem(REMINDER_PREVIEW_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota
  }
}

function loadPreviewPhrases(extraPersona?: string | null): PhraseCatalogPayload {
  if (!previewPhraseMem) {
    try {
      const raw = localStorage.getItem(PHRASE_PREVIEW_KEY);
      if (raw) {
        previewPhraseMem = JSON.parse(raw) as PhraseCatalogPayload;
      }
    } catch {
      // ignore corrupted localStorage
    }
    if (!previewPhraseMem) {
      previewPhraseMem = buildDefaultPhraseCatalog();
      savePreviewPhrases(previewPhraseMem);
    }
  }
  if (extraPersona && !previewPhraseMem.personas.includes(extraPersona)) {
    const extra = buildDefaultPhraseCatalog([extraPersona]);
    const existingIds = new Set(previewPhraseMem.phrases.map((p) => p.id));
    previewPhraseMem.personas = [...previewPhraseMem.personas, extraPersona];
    for (const entry of extra.phrases) {
      if (entry.persona_id === extraPersona && !existingIds.has(entry.id)) {
        previewPhraseMem.phrases.push(entry);
      }
    }
    savePreviewPhrases(previewPhraseMem);
  }
  return previewPhraseMem;
}

function savePreviewPhrases(payload: PhraseCatalogPayload): void {
  previewPhraseMem = payload;
  try {
    localStorage.setItem(PHRASE_PREVIEW_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota
  }
}

export const reminderApi = {
  async getReminderSettings(): Promise<ReminderSettingsPayload> {
    if (isTauri()) {
      return tauriInvoke<ReminderSettingsPayload>("get_reminder_settings");
    }
    return clone(loadPreviewReminders());
  },

  async updateReminderGlobal(config: ReminderGlobalConfig): Promise<ReminderGlobalConfig> {
    const check = validateGlobalConfig(config);
    if (!check.ok) {
      const firstErr = Object.values(check.errors)[0] ?? "总控参数不合法";
      throw new Error(firstErr);
    }
    if (isTauri()) {
      return tauriInvoke<ReminderGlobalConfig>("update_reminder_global", { config });
    }
    const state = clone(loadPreviewReminders());
    state.global = clone(config);
    savePreviewReminders(state);
    return clone(state.global);
  },

  async updateReminderRule(
    ruleId: string,
    patch: ReminderRulePatch,
  ): Promise<ReminderRuleConfig> {
    if (isTauri()) {
      return tauriInvoke<ReminderRuleConfig>("update_reminder_rule", { ruleId, patch });
    }
    const state = clone(loadPreviewReminders());
    const idx = state.rules.findIndex((r) => r.rule_id === ruleId);
    if (idx < 0) throw new Error(`未找到规则：${ruleId}`);
    const cur = state.rules[idx];
    const check = validateRulePatch(cur, patch);
    if (!check.ok) {
      const firstErr = Object.values(check.errors)[0] ?? "规则参数不合法";
      throw new Error(firstErr);
    }
    const next: ReminderRuleConfig = {
      ...cur,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.priority !== undefined
        ? { priority: patch.priority as ReminderRuleConfig["priority"] }
        : {}),
      ...(patch.time_hhmm !== undefined ? { time_hhmm: patch.time_hhmm } : {}),
      ...(patch.threshold_min !== undefined ? { threshold_min: patch.threshold_min } : {}),
      ...(patch.threshold_count !== undefined
        ? { threshold_count: patch.threshold_count }
        : {}),
      ...(patch.threshold_days !== undefined ? { threshold_days: patch.threshold_days } : {}),
      ...(patch.cooldown_min !== undefined ? { cooldown_min: patch.cooldown_min } : {}),
      ...(patch.daily_cap !== undefined ? { daily_cap: patch.daily_cap } : {}),
    };
    state.rules[idx] = next;
    savePreviewReminders(state);
    return clone(next);
  },

  async resetReminderSettings(): Promise<ReminderSettingsPayload> {
    if (isTauri()) {
      return tauriInvoke<ReminderSettingsPayload>("reset_reminder_settings");
    }
    const fresh = buildDefaultReminderPayload();
    savePreviewReminders(fresh);
    return clone(fresh);
  },

  async testReminderRule(
    ruleId: string,
    personaId?: string | null,
  ): Promise<ReminderPayload> {
    if (isTauri()) {
      return tauriInvoke<ReminderPayload>("test_reminder_rule", {
        ruleId,
        personaId: personaId ?? null,
      });
    }
    const state = loadPreviewReminders();
    const rule = state.rules.find((r) => r.rule_id === ruleId);
    const catalog = loadPreviewPhrases(personaId);
    const pid = personaId ?? "default-prism";
    const phrase = catalog.phrases.find(
      (p) => p.persona_id === pid && p.category_id === ruleId,
    );
    const rendered = renderPhrasePreview(phrase?.text ?? `试弹规则：${rule?.label ?? ruleId}`);
    return {
      item_id: "",
      title: rule?.label ?? ruleId,
      subtitle: rendered,
      tier: "bubble",
      agent: "vetrobox",
      has_detail: false,
      is_overdue: ruleId === "due_or_overdue",
      rule_id: ruleId,
      mood: rule?.mood ?? "remind",
      priority: rule?.priority ?? 2,
      level: rule?.priority === 1 ? "warn" : "info",
      is_test: true,
    };
  },

  async listPetPhrases(
    personaId?: string | null,
    categoryId?: string | null,
  ): Promise<PhraseCatalogPayload> {
    if (isTauri()) {
      return tauriInvoke<PhraseCatalogPayload>("list_pet_phrases", {
        personaId: personaId ?? null,
        categoryId: categoryId ?? null,
      });
    }
    const catalog = clone(loadPreviewPhrases(personaId));
    catalog.phrases = catalog.phrases.filter(
      (p) =>
        (!personaId || p.persona_id === personaId) &&
        (!categoryId || p.category_id === categoryId),
    );
    return catalog;
  },

  async addPetPhrase(
    personaId: string,
    categoryId: string,
    text: string,
    mood?: PetMood | null,
  ): Promise<PhraseEntry> {
    if (isTauri()) {
      return tauriInvoke<PhraseEntry>("add_pet_phrase", {
        personaId,
        categoryId,
        text,
        mood: mood ?? null,
      });
    }
    const catalog = clone(loadPreviewPhrases(personaId));
    const cat = catalog.categories.find((c) => c.id === categoryId);
    if (!cat) throw new Error(`未找到语句类别：${categoryId}`);
    if (!cat.allow_add_delete) {
      throw new Error("条件触发类规则只能修改默认语句，不能新增");
    }
    const check = validatePhraseTemplate(text, cat.vars, cat.required_vars);
    if (!check.ok) throw new Error(check.errors[0] ?? "语句格式不合法");
    const resolvedMood = mood?.trim().toLowerCase() || cat.mood;
    const entry: PhraseEntry = {
      id: `${personaId}:${categoryId}:custom-${Date.now().toString(36)}`,
      persona_id: personaId,
      category_id: categoryId,
      text: text.trim(),
      default_text: null,
      mood: resolvedMood,
      default_mood: cat.mood,
      source: "user",
      is_custom: true,
      is_modified: false,
      allow_add_delete: true,
      vars: [...cat.vars],
      required_vars: [...cat.required_vars],
    };
    catalog.phrases.push(entry);
    savePreviewPhrases(catalog);
    return clone(entry);
  },

  async updatePetPhrase(
    phraseId: string,
    text: string,
    mood?: PetMood | null,
  ): Promise<PhraseEntry> {
    if (isTauri()) {
      return tauriInvoke<PhraseEntry>("update_pet_phrase", {
        phraseId,
        text,
        mood: mood ?? null,
      });
    }
    const catalog = clone(loadPreviewPhrases());
    const idx = catalog.phrases.findIndex((p) => p.id === phraseId);
    if (idx < 0) throw new Error("未找到对应语句");
    const cur = catalog.phrases[idx];
    const check = validatePhraseTemplate(text, cur.vars, cur.required_vars);
    if (!check.ok) throw new Error(check.errors[0] ?? "语句格式不合法");
    const trimmed = text.trim();
    const nextMood = mood?.trim().toLowerCase() || cur.mood || "idle";
    const defMood = cur.default_mood ?? cur.mood ?? "idle";
    const next: PhraseEntry = {
      ...cur,
      text: trimmed,
      mood: nextMood,
      source: "user",
      is_modified: !cur.is_custom && (trimmed !== cur.default_text || nextMood !== defMood),
    };
    catalog.phrases[idx] = next;
    savePreviewPhrases(catalog);
    return clone(next);
  },

  async deletePetPhrase(phraseId: string): Promise<boolean> {
    if (isTauri()) {
      return tauriInvoke<boolean>("delete_pet_phrase", { phraseId });
    }
    const catalog = clone(loadPreviewPhrases());
    const idx = catalog.phrases.findIndex((p) => p.id === phraseId);
    if (idx < 0) throw new Error("未找到对应语句");
    const cur = catalog.phrases[idx];
    if (!cur.allow_add_delete) {
      throw new Error("条件触发类规则不能删除语句");
    }
    catalog.phrases.splice(idx, 1);
    savePreviewPhrases(catalog);
    return true;
  },

  async resetPetPhrases(opts: {
    personaId?: string | null;
    categoryId?: string | null;
    phraseId?: string | null;
  }): Promise<number> {
    if (isTauri()) {
      return tauriInvoke<number>("reset_pet_phrases", {
        personaId: opts.personaId ?? null,
        categoryId: opts.categoryId ?? null,
        phraseId: opts.phraseId ?? null,
      });
    }
    const catalog = clone(loadPreviewPhrases(opts.personaId));
    const defaults = buildDefaultPhraseCatalog(catalog.personas);
    let restored = 0;

    if (opts.phraseId) {
      const idx = catalog.phrases.findIndex((p) => p.id === opts.phraseId);
      if (idx >= 0) {
        const cur = catalog.phrases[idx];
        if (cur.default_text !== null && cur.text !== cur.default_text) {
          catalog.phrases[idx] = { ...cur, text: cur.default_text, is_modified: false };
          restored = 1;
        }
      }
      savePreviewPhrases(catalog);
      return restored;
    }

    const matchScope = (p: PhraseEntry) =>
      (!opts.personaId || p.persona_id === opts.personaId) &&
      (!opts.categoryId || p.category_id === opts.categoryId);

    const beforeScope = catalog.phrases.filter(matchScope);
    const defaultScope = defaults.phrases.filter(matchScope);
    const keptOther = catalog.phrases.filter((p) => !matchScope(p));
    restored =
      beforeScope.filter((p) => p.is_custom || p.is_modified).length +
      Math.max(0, defaultScope.length - beforeScope.filter((p) => !p.is_custom).length);
    catalog.phrases = [...keptOther, ...defaultScope];
    savePreviewPhrases(catalog);
    return restored;
  },

  async testPetPhrase(opts: {
    phraseId?: string | null;
    text?: string | null;
    categoryId?: string | null;
    mood?: PetMood | null;
  }): Promise<ReminderPayload> {
    if (isTauri()) {
      return tauriInvoke<ReminderPayload>("test_pet_phrase", {
        phraseId: opts.phraseId ?? null,
        text: opts.text ?? null,
        categoryId: opts.categoryId ?? null,
        mood: opts.mood ?? null,
      });
    }
    const catalog = loadPreviewPhrases();
    const found = opts.phraseId
      ? catalog.phrases.find((p) => p.id === opts.phraseId)
      : undefined;
    const rawText = opts.text ?? found?.text ?? "桌宠试弹消息";
    const rendered = renderPhrasePreview(rawText);
    return {
      item_id: "",
      title: catalog.categories.find((c) => c.id === (opts.categoryId ?? found?.category_id))?.label ?? "桌宠试弹预览",
      subtitle: rendered,
      tier: "bubble",
      agent: "vetrobox",
      has_detail: false,
      is_overdue: opts.mood === "pout" || opts.categoryId === "due_or_overdue",
      rule_id: opts.categoryId ?? found?.category_id ?? "idle_chatter",
      mood: opts.mood ?? "remind",
      priority: 2,
      level: "info",
      is_test: true,
    };
  },

  async petSay(opts: {
    message: string;
    mood?: PetMood | null;
    title?: string | null;
    level?: "info" | "warn" | "critical" | null;
  }): Promise<TransientNotice> {
    if (isTauri()) {
      return tauriInvoke<TransientNotice>("pet_say", {
        message: opts.message,
        mood: opts.mood ?? null,
        title: opts.title ?? null,
        level: opts.level ?? null,
      });
    }
    return {
      id: `say-${Date.now()}`,
      agent: "pet",
      title: opts.title ?? null,
      message: opts.message,
      level: opts.level ?? "info",
      created_at: Date.now(),
    };
  },
};
