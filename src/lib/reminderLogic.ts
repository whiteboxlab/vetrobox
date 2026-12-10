import type {
  PhraseEntry,
  ReminderGlobalConfig,
  ReminderRuleConfig,
  ReminderRulePatch,
} from "./reminderApi";
import type { PetMood, PetPack, ReminderPayload } from "./types";
import type { PetBubbleState } from "../components/PetSpeechBubble";
import { resolveReminderMood } from "./petPackSync";

export const RULE_LIMITS = {
  cooldown_min: { min: 0, max: 1440 },
  daily_cap: { min: 1, max: 100 },
  threshold_min: { min: 1, max: 720 },
  threshold_count: { min: 1, max: 100 },
  threshold_days: { min: 1, max: 365 },
  max_aggregate_items: { min: 1, max: 20 },
  phrase_max_chars: 200,
} as const;

export const SAMPLE_TEMPLATE_VALUES: Record<string, string> = {
  title: "接口回归验收",
  minutes: "15",
  ago: "20 分钟",
  count: "3",
  days: "4",
  time: "23:15",
  todo_count: "4",
  daily_count: "3",
  overdue_count: "1",
  module: "LedgerGuard",
  agent: "Codex",
  message: "单测已全部跑通",
  summary: "2 条待办即将截止",
  hour: "23",
};

export interface HhmmValidationResult {
  ok: boolean;
  normalized?: string;
  error?: string;
}

export function validateHhmm(raw: string): HhmmValidationResult {
  const trimmed = raw.trim();
  const match = /^(\d{2}):(\d{2})$/.exec(trimmed);
  if (!match) {
    return { ok: false, error: "时间格式需为 HH:MM（例如 08:30）" };
  }
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return { ok: false, error: "时间超出 00:00–23:59 范围" };
  }
  return { ok: true, normalized: trimmed };
}

export function parseHhmmToMinutes(hhmm: string): number | null {
  const res = validateHhmm(hhmm);
  if (!res.ok || !res.normalized) return null;
  const [hh, mm] = res.normalized.split(":").map(Number);
  return hh * 60 + mm;
}

export function isCrossMidnightQuietHours(startHhmm: string, endHhmm: string): boolean {
  const start = parseHhmmToMinutes(startHhmm);
  const end = parseHhmmToMinutes(endHhmm);
  if (start === null || end === null) return false;
  return start > end;
}

/**
 * Checks if `nowMinutes` (0..1439) falls inside `[start, end)`.
 * Supports cross-midnight ranges such as 23:00 -> 08:00.
 * If start === end, the quiet window is empty and returns false.
 */
export function isInQuietHours(
  nowMinutes: number,
  startHhmm: string,
  endHhmm: string,
): boolean {
  if (!Number.isFinite(nowMinutes)) return false;
  const start = parseHhmmToMinutes(startHhmm);
  const end = parseHhmmToMinutes(endHhmm);
  if (start === null || end === null) return false;
  if (start === end) return false;
  const normalizedNow = ((Math.floor(nowMinutes) % 1440) + 1440) % 1440;
  if (start < end) {
    return normalizedNow >= start && normalizedNow < end;
  }
  return normalizedNow >= start || normalizedNow < end;
}

export interface IntValidationResult {
  ok: boolean;
  value?: number;
  error?: string;
}

export function validateIntegerRange(
  raw: string | number,
  min: number,
  max: number,
  label: string,
): IntValidationResult {
  const str = typeof raw === "number" ? String(raw) : raw.trim();
  if (!str) {
    return { ok: false, error: `${label}不能为空` };
  }
  if (!/^-?\d+$/.test(str)) {
    return { ok: false, error: `${label}必须为整数` };
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num)) {
    return { ok: false, error: `${label}数值无效` };
  }
  if (num < min || num > max) {
    return { ok: false, error: `${label}需在 ${min}–${max} 之间` };
  }
  return { ok: true, value: num };
}

export function validateGlobalConfig(config: ReminderGlobalConfig): {
  ok: boolean;
  errors: Record<string, string>;
} {
  const errors: Record<string, string> = {};
  if (!["quiet", "moderate", "lively"].includes(config.intensity)) {
    errors.intensity = "强度档不合法";
  }
  const startCheck = validateHhmm(config.quiet_hours_start);
  if (!startCheck.ok) {
    errors.quiet_hours_start = startCheck.error ?? "开始时间不合法";
  }
  const endCheck = validateHhmm(config.quiet_hours_end);
  if (!endCheck.ok) {
    errors.quiet_hours_end = endCheck.error ?? "结束时间不合法";
  }
  const aggCheck = validateIntegerRange(
    config.max_aggregate_items,
    RULE_LIMITS.max_aggregate_items.min,
    RULE_LIMITS.max_aggregate_items.max,
    "合并上限",
  );
  if (!aggCheck.ok) {
    errors.max_aggregate_items = aggCheck.error ?? "合并上限不合法";
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

export function validateRulePatch(
  rule: Pick<
    ReminderRuleConfig,
    | "supports_time"
    | "supports_threshold_min"
    | "supports_threshold_count"
    | "supports_threshold_days"
  >,
  patch: ReminderRulePatch,
): { ok: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};

  if (patch.time_hhmm !== undefined && patch.time_hhmm !== null) {
    if (!rule.supports_time) {
      errors.time_hhmm = "该规则不支持设定固定时间";
    } else {
      const t = validateHhmm(patch.time_hhmm);
      if (!t.ok) errors.time_hhmm = t.error ?? "时间不合法";
    }
  }

  if (patch.threshold_min !== undefined && patch.threshold_min !== null) {
    if (!rule.supports_threshold_min) {
      errors.threshold_min = "该规则不支持分钟阈值";
    } else {
      const r = validateIntegerRange(
        patch.threshold_min,
        RULE_LIMITS.threshold_min.min,
        RULE_LIMITS.threshold_min.max,
        "时长阈值",
      );
      if (!r.ok) errors.threshold_min = r.error ?? "时长阈值不合法";
    }
  }

  if (patch.threshold_count !== undefined && patch.threshold_count !== null) {
    if (!rule.supports_threshold_count) {
      errors.threshold_count = "该规则不支持数量阈值";
    } else {
      const r = validateIntegerRange(
        patch.threshold_count,
        RULE_LIMITS.threshold_count.min,
        RULE_LIMITS.threshold_count.max,
        "数量阈值",
      );
      if (!r.ok) errors.threshold_count = r.error ?? "数量阈值不合法";
    }
  }

  if (patch.threshold_days !== undefined && patch.threshold_days !== null) {
    if (!rule.supports_threshold_days) {
      errors.threshold_days = "该规则不支持天数阈值";
    } else {
      const r = validateIntegerRange(
        patch.threshold_days,
        RULE_LIMITS.threshold_days.min,
        RULE_LIMITS.threshold_days.max,
        "天数阈值",
      );
      if (!r.ok) errors.threshold_days = r.error ?? "天数阈值不合法";
    }
  }

  if (patch.cooldown_min !== undefined) {
    const r = validateIntegerRange(
      patch.cooldown_min,
      RULE_LIMITS.cooldown_min.min,
      RULE_LIMITS.cooldown_min.max,
      "冷却时间",
    );
    if (!r.ok) errors.cooldown_min = r.error ?? "冷却时间不合法";
  }

  if (patch.daily_cap !== undefined) {
    const r = validateIntegerRange(
      patch.daily_cap,
      RULE_LIMITS.daily_cap.min,
      RULE_LIMITS.daily_cap.max,
      "每日上限",
    );
    if (!r.ok) errors.daily_cap = r.error ?? "每日上限不合法";
  }

  if (patch.priority !== undefined) {
    const r = validateIntegerRange(patch.priority, 1, 4, "优先级");
    if (!r.ok) errors.priority = r.error ?? "优先级不合法";
  }

  return { ok: Object.keys(errors).length === 0, errors };
}

export interface PhraseValidationResult {
  ok: boolean;
  errors: string[];
  foundVars: string[];
  unknownVars: string[];
  missingRequiredVars: string[];
}

export function validatePhraseTemplate(
  text: string,
  allowedVars: string[],
  requiredVars: string[],
): PhraseValidationResult {
  const errors: string[] = [];
  const trimmed = text.trim();
  const allowedSet = new Set(allowedVars);
  const foundVars: string[] = [];
  const foundSet = new Set<string>();
  const unknownVars: string[] = [];
  const unknownSet = new Set<string>();

  if (!trimmed) {
    errors.push("台词不能为空");
    return {
      ok: false,
      errors,
      foundVars,
      unknownVars,
      missingRequiredVars: [...requiredVars],
    };
  }

  const charCount = [...trimmed].length;
  if (charCount > RULE_LIMITS.phrase_max_chars) {
    errors.push(`台词不能超过 ${RULE_LIMITS.phrase_max_chars} 字（当前 ${charCount} 字）`);
  }

  let hasBraceError = false;
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === "{") {
      const closeIdx = trimmed.indexOf("}", i + 1);
      const nextOpenIdx = trimmed.indexOf("{", i + 1);
      if (closeIdx === -1 || (nextOpenIdx !== -1 && nextOpenIdx < closeIdx)) {
        hasBraceError = true;
        break;
      }
      const rawName = trimmed.slice(i + 1, closeIdx);
      if (!/^[a-z][a-z0-9_]*$/.test(rawName)) {
        hasBraceError = true;
        break;
      }
      if (!foundSet.has(rawName)) {
        foundSet.add(rawName);
        foundVars.push(rawName);
      }
      if (!allowedSet.has(rawName) && !unknownSet.has(rawName)) {
        unknownSet.add(rawName);
        unknownVars.push(rawName);
      }
      i = closeIdx + 1;
    } else if (ch === "}") {
      hasBraceError = true;
      break;
    } else {
      i += 1;
    }
  }

  if (hasBraceError) {
    errors.push("模板花括号格式有误，请保持完整变量如 {title} 且不要留孤立花括号");
  }

  if (unknownVars.length > 0) {
    errors.push(
      `包含不支持的变量：${unknownVars.map((v) => `{${v}}`).join("、")}`,
    );
  }

  const missingRequiredVars = requiredVars.filter((v) => !foundSet.has(v));
  if (missingRequiredVars.length > 0) {
    errors.push(
      `缺少必填变量：${missingRequiredVars.map((v) => `{${v}}`).join("、")}`,
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    foundVars,
    unknownVars,
    missingRequiredVars,
  };
}

export interface PhraseToken {
  kind: "text" | "var" | "invalid";
  value: string;
  varName?: string;
}

export function tokenizePhraseTemplate(
  text: string,
  allowedVars: string[],
): PhraseToken[] {
  const allowedSet = new Set(allowedVars);
  const tokens: PhraseToken[] = [];
  let textBuf = "";
  let i = 0;

  const flushText = () => {
    if (textBuf) {
      tokens.push({ kind: "text", value: textBuf });
      textBuf = "";
    }
  };

  while (i < text.length) {
    const ch = text[i];
    if (ch === "{") {
      const closeIdx = text.indexOf("}", i + 1);
      const nextOpenIdx = text.indexOf("{", i + 1);
      if (closeIdx === -1 || (nextOpenIdx !== -1 && nextOpenIdx < closeIdx)) {
        flushText();
        tokens.push({ kind: "invalid", value: "{" });
        i += 1;
        continue;
      }
      const rawName = text.slice(i + 1, closeIdx);
      const rawToken = text.slice(i, closeIdx + 1);
      flushText();
      if (/^[a-z][a-z0-9_]*$/.test(rawName) && allowedSet.has(rawName)) {
        tokens.push({ kind: "var", value: rawToken, varName: rawName });
      } else {
        tokens.push({ kind: "invalid", value: rawToken });
      }
      i = closeIdx + 1;
    } else if (ch === "}") {
      flushText();
      tokens.push({ kind: "invalid", value: "}" });
      i += 1;
    } else {
      textBuf += ch;
      i += 1;
    }
  }
  flushText();
  return tokens;
}

export function renderPhrasePreview(
  text: string,
  sampleOverrides?: Record<string, string | number>,
): string {
  const values: Record<string, string | number> = {
    ...SAMPLE_TEMPLATE_VALUES,
    ...(sampleOverrides ?? {}),
  };
  return text.replace(/\{([a-z][a-z0-9_]*)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match,
  );
}

export interface PhraseOverrideRecord {
  id: string;
  persona_id: string;
  category_id: string;
  text: string;
  is_custom: boolean;
  deleted?: boolean;
}

/**
 * Pure merge of built-in default phrases with user overrides.
 * Enforces conditional-category safety: conditional defaults cannot be deleted,
 * and custom additions targeting non-addable categories are ignored.
 */
export function mergePhraseEntries(
  defaults: PhraseEntry[],
  overrides: PhraseOverrideRecord[],
  categoryMetaById?: Record<
    string,
    { allow_add_delete: boolean; vars: string[]; required_vars: string[] }
  >,
): PhraseEntry[] {
  const overrideMap = new Map<string, PhraseOverrideRecord>();
  for (const ov of overrides) {
    overrideMap.set(ov.id, ov);
  }

  const result: PhraseEntry[] = [];
  const seenIds = new Set<string>();

  for (const def of defaults) {
    seenIds.add(def.id);
    const ov = overrideMap.get(def.id);
    if (!ov) {
      result.push({ ...def, is_modified: false });
      continue;
    }
    if (ov.deleted && def.allow_add_delete) {
      continue;
    }
    const nextText = ov.text.trim() || def.text;
    result.push({
      ...def,
      text: nextText,
      is_modified: def.default_text !== null && nextText !== def.default_text,
    });
  }

  for (const ov of overrides) {
    if (seenIds.has(ov.id) || ov.deleted || !ov.is_custom) continue;
    const meta = categoryMetaById?.[ov.category_id];
    if (meta && !meta.allow_add_delete) continue;
    result.push({
      id: ov.id,
      persona_id: ov.persona_id,
      category_id: ov.category_id,
      text: ov.text.trim(),
      default_text: null,
      is_custom: true,
      is_modified: false,
      allow_add_delete: true,
      vars: meta ? [...meta.vars] : [],
      required_vars: meta ? [...meta.required_vars] : [],
    });
  }

  return result;
}

export const CORE_STATE_ORDER = ["idle", "focus", "remind", "pout", "sleep"] as const;

export const CORE_STATE_LABELS: Record<string, string> = {
  idle: "待机",
  focus: "专注",
  remind: "提醒",
  pout: "傲娇",
  sleep: "休息",
};

export interface PackStateOption {
  value: string;
  label: string;
  isCustom: boolean;
}

/**
 * Return ordered state options for a pack: core 5 slots first, followed by any custom states
 * declared in `pack.states`. Works cleanly for both v1 and v2 packs.
 */
export function getPackStateOptions(pack?: PetPack | null): PackStateOption[] {
  const coreSet = new Set<string>(CORE_STATE_ORDER);
  const out: PackStateOption[] = CORE_STATE_ORDER.map((k) => ({
    value: k,
    label: pack?.states?.[k]?.label?.trim() || CORE_STATE_LABELS[k] || k,
    isCustom: false,
  }));
  if (pack?.states) {
    const customKeys = Object.keys(pack.states)
      .map((k) => k.trim().toLowerCase())
      .filter((k) => k && !coreSet.has(k))
      .sort();
    for (const k of customKeys) {
      const spec = pack.states[k];
      out.push({
        value: k,
        label: spec?.label?.trim() || k,
        isCustom: true,
      });
    }
  }
  return out;
}

export function getMoodDisplayLabel(pack: PetPack | null | undefined, mood: string): string {
  const key = (mood || "idle").trim().toLowerCase();
  const fromPack = pack?.states?.[key]?.label?.trim();
  if (fromPack) return fromPack;
  return CORE_STATE_LABELS[key] || key || "待机";
}

/**
 * Resolve media (`imageUrl`, `videoUrl`) for ANY requested core or custom state key.
 * Follows `pack.states[cur].fallback` with cycle protection before falling back to legacy v1
 * fields and finally `idle`.
 */
export function resolvePackMediaForMood(
  pack: PetPack,
  mood: PetMood,
): { imageUrl?: string; videoUrl?: string; resolvedState?: string } {
  const req = (mood || "idle").trim().toLowerCase();
  const idleFallbackImg = pack.states?.idle?.imageUrl ?? pack.chibiUrl;
  const idleFallbackVid = pack.states?.idle?.videoUrl ?? pack.chibiVideoUrl;

  if (pack.states && Object.keys(pack.states).length > 0) {
    const visited = new Set<string>();
    let cur = req;
    for (let hop = 0; hop < 16; hop++) {
      if (!cur || visited.has(cur)) break;
      visited.add(cur);
      const spec = Object.prototype.hasOwnProperty.call(pack.states, cur)
        ? pack.states[cur]
        : undefined;
      if (spec && (spec.imageUrl || spec.videoUrl)) {
        return {
          imageUrl: spec.imageUrl ?? idleFallbackImg,
          videoUrl: spec.videoUrl ?? (spec.imageUrl ? undefined : idleFallbackVid),
          resolvedState: cur,
        };
      }
      if (spec?.fallback) {
        cur = spec.fallback.trim().toLowerCase();
        continue;
      }
      break;
    }
  }

  // Legacy v1 flat chibi fields fallback
  const imageUrl =
    req === "focus"
      ? pack.chibiFocusUrl ?? idleFallbackImg
      : req === "remind"
        ? pack.chibiRemindUrl ?? idleFallbackImg
        : req === "sleep"
          ? pack.chibiSleepUrl ?? idleFallbackImg
          : req === "pout"
            ? pack.chibiPoutUrl ?? idleFallbackImg
            : idleFallbackImg;

  const videoUrl =
    req === "focus"
      ? pack.chibiFocusVideoUrl ?? (pack.chibiFocusUrl ? undefined : idleFallbackVid)
      : req === "remind"
        ? pack.chibiRemindVideoUrl ?? (pack.chibiRemindUrl ? undefined : idleFallbackVid)
        : req === "sleep"
          ? pack.chibiSleepVideoUrl ?? (pack.chibiSleepUrl ? undefined : idleFallbackVid)
          : req === "pout"
            ? pack.chibiPoutVideoUrl ?? (pack.chibiPoutUrl ? undefined : idleFallbackVid)
            : idleFallbackVid;

  return { imageUrl, videoUrl, resolvedState: req };
}

export function buildLivePreviewBubble(
  payload: ReminderPayload,
  pack: PetPack,
  fallbackMood: PetMood,
  previewId: string,
): { mood: PetMood; bubble: PetBubbleState } {
  const mood: PetMood = resolveReminderMood(payload.mood, payload.is_overdue, fallbackMood);
  const text = (payload.subtitle || payload.title || "").trim() || "桌宠试弹预览";

  if (mood === "pout" || payload.is_overdue) {
    return {
      mood,
      bubble: {
        id: previewId,
        kind: "pout",
        title: payload.title && payload.title !== text ? payload.title : undefined,
        message: text,
        overdueLabel: payload.is_overdue ? "15分钟" : undefined,
      },
    };
  }

  if (payload.rule_id === "before_due") {
    return {
      mood,
      bubble: {
        id: previewId,
        kind: "remind",
        title: payload.title || "截止前提醒",
        subtitle: text,
        message: text,
      },
    };
  }

  return {
    mood,
    bubble: {
      id: previewId,
      kind: "chat",
      moduleLabel: payload.title ? `${pack.name} · ${payload.title}` : pack.name,
      message: text,
      tone: payload.level === "warn" ? "warn" : "neutral",
    },
  };
}
