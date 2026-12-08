import type { ItemStatus, Priority, TimeKind } from "./types";

export interface AgentStyle {
  label: string;
  short: string;
  color: string;
  tintDark: string;
  tintLight: string;
}

/**
 * Clean glass-tuned source colors for Analytics donut & compact source markers.
 * Timetable rails follow monochrome optical state tokens (--rail-*) for universal wallpaper harmony.
 */
const AGENT_MAP: Record<string, AgentStyle> = {
  claude: {
    label: "Claude",
    short: "Claude",
    color: "#E5A95E",
    tintDark: "rgba(229, 169, 94, 0.14)",
    tintLight: "rgba(180, 105, 14, 0.11)",
  },
  deepseek: {
    label: "DeepSeek",
    short: "DeepSeek",
    color: "#6CA8E8",
    tintDark: "rgba(108, 168, 232, 0.14)",
    tintLight: "rgba(37, 99, 235, 0.11)",
  },
  gemini: {
    label: "Gemini",
    short: "Gemini",
    color: "#A792E6",
    tintDark: "rgba(167, 146, 230, 0.14)",
    tintLight: "rgba(124, 58, 237, 0.11)",
  },
  gpt: {
    label: "GPT",
    short: "GPT",
    color: "#5EEAD4",
    tintDark: "rgba(94, 234, 212, 0.14)",
    tintLight: "rgba(13, 148, 136, 0.11)",
  },
  codex: {
    label: "Codex",
    short: "Codex",
    color: "#5EEAD4",
    tintDark: "rgba(94, 234, 212, 0.14)",
    tintLight: "rgba(13, 148, 136, 0.11)",
  },
  antigravity: {
    label: "Antigravity",
    short: "AGY",
    color: "#94A3B8",
    tintDark: "rgba(148, 163, 184, 0.14)",
    tintLight: "rgba(100, 116, 139, 0.11)",
  },
  manual: {
    label: "手动",
    short: "手动",
    color: "#8E94A0",
    tintDark: "rgba(142, 148, 160, 0.12)",
    tintLight: "rgba(96, 102, 114, 0.09)",
  },
};

export function getAgentStyle(agent: string): AgentStyle {
  const key = (agent || "manual").toLowerCase();
  return (
    AGENT_MAP[key] ?? {
      label: agent,
      short: agent.slice(0, 10),
      color: "#8E94A0",
      tintDark: "rgba(142, 148, 160, 0.12)",
      tintLight: "rgba(96, 102, 114, 0.09)",
    }
  );
}

export function isAiAgent(agent: string): boolean {
  const key = (agent || "manual").toLowerCase();
  return key !== "manual" && key !== "human" && key !== "";
}

/**
 * Deterministic 5-slot smoked-glass calendar tint index derived from item ID.
 * Stable across reloads with strong dispersion on sequential UUIDs.
 */
export function getEventPaletteSlot(id: string): 0 | 1 | 2 | 3 | 4 {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return ((h >>> 0) % 5) as 0 | 1 | 2 | 3 | 4;
}

/**
 * Muted mineral rail tones for schedule cards (used ONLY on thin 2.5px rails / subtle indicators).
 */
export function getColorHex(tag: string): string {
  switch (tag) {
    case "sapphire":
      return "#6CA8E8";
    case "violet":
      return "#A792E6";
    case "amber":
      return "#E5A95E";
    case "amethyst":
      return "#94A3B8";
    case "emerald":
      return "#5EEAD4";
    case "rose":
      return "#FF6B57";
    default:
      return "#94A3B8";
  }
}

export function kindLabel(k: TimeKind): string {
  switch (k) {
    case "fixed":
      return "固定时段";
    case "open_day":
      return "当天开始";
    case "ongoing":
      return "长期跟进";
    case "inbox":
      return "待办清单";
  }
}

export function statusLabel(s: ItemStatus): string {
  switch (s) {
    case "pending":
      return "待开始";
    case "in_progress":
      return "进行中";
    case "completed":
      return "已完成";
    case "overdue":
      return "已逾期";
    case "unsettled":
      return "待确认";
    case "missed":
      return "未完成";
    case "skipped":
      return "已跳过";
    case "archived":
      return "已归档";
  }
}

export function priorityLabel(p: Priority): string {
  switch (p) {
    case "critical":
      return "紧急";
    case "high":
      return "高优";
    case "normal":
      return "常规";
    case "low":
      return "低优";
  }
}

export function formatHM(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatDateShort(ms: number): string {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${formatHM(ms)}`;
}

export function formatDueRelative(dueMs: number): {
  text: string;
  urgent: boolean;
  state: "overdue" | "soon" | "normal";
} {
  const diffMin = Math.round((dueMs - Date.now()) / 60_000);
  if (diffMin < 0) {
    const absH = Math.abs(Math.round(diffMin / 60));
    return {
      text: absH >= 24 ? `逾期 ${Math.round(absH / 24)}天` : `逾期 ${Math.max(1, absH)}h`,
      urgent: true,
      state: "overdue",
    };
  }
  if (diffMin < 60) return { text: `${diffMin}m 后`, urgent: true, state: "soon" };
  const h = Math.round(diffMin / 60);
  if (h < 24) return { text: `${h}h 后`, urgent: h <= 4, state: h <= 24 ? "soon" : "normal" };
  return { text: `${Math.round(h / 24)}天后`, urgent: false, state: "normal" };
}

export function daysElapsed(startMs: number): number {
  return Math.max(1, Math.floor((Date.now() - startMs) / 86_400_000) + 1);
}
