import type { ItemStatus, Priority, TimeKind } from "./types";

export interface AgentStyle {
  label: string;
  short: string;
  color: string;
  tintDark: string;
  tintLight: string;
}

/**
 * Restrained low-saturation mineral palette for technical task sources.
 * Zero character nicknames, zero electric/neon saturation.
 */
const AGENT_MAP: Record<string, AgentStyle> = {
  claude: {
    label: "Claude",
    short: "Claude",
    color: "#B89B72",
    tintDark: "rgba(184, 155, 114, 0.14)",
    tintLight: "rgba(148, 116, 72, 0.11)",
  },
  deepseek: {
    label: "DeepSeek",
    short: "DeepSeek",
    color: "#7B95B2",
    tintDark: "rgba(123, 149, 178, 0.14)",
    tintLight: "rgba(74, 104, 138, 0.11)",
  },
  gemini: {
    label: "Gemini",
    short: "Gemini",
    color: "#968DB0",
    tintDark: "rgba(150, 141, 176, 0.14)",
    tintLight: "rgba(104, 94, 134, 0.11)",
  },
  gpt: {
    label: "GPT",
    short: "GPT",
    color: "#7CA193",
    tintDark: "rgba(124, 161, 147, 0.14)",
    tintLight: "rgba(68, 112, 96, 0.11)",
  },
  codex: {
    label: "Codex",
    short: "Codex",
    color: "#7CA193",
    tintDark: "rgba(124, 161, 147, 0.14)",
    tintLight: "rgba(68, 112, 96, 0.11)",
  },
  antigravity: {
    label: "Antigravity",
    short: "AGY",
    color: "#8C9AA8",
    tintDark: "rgba(140, 154, 168, 0.14)",
    tintLight: "rgba(92, 106, 120, 0.11)",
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
 * Muted mineral rail tones for schedule cards (used ONLY on thin 2.5px rails / subtle indicators).
 */
export function getColorHex(tag: string): string {
  switch (tag) {
    case "sapphire":
      return "#7B95B2";
    case "violet":
      return "#968DB0";
    case "amber":
      return "#B89B72";
    case "amethyst":
      return "#8F98A8";
    case "emerald":
      return "#6EA88E";
    case "rose":
      return "#C27980";
    default:
      return "#8E94A0";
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

export function formatDueRelative(dueMs: number): { text: string; urgent: boolean } {
  const diffMin = Math.round((dueMs - Date.now()) / 60_000);
  if (diffMin < 0) {
    const absH = Math.abs(Math.round(diffMin / 60));
    return {
      text: absH >= 24 ? `逾期 ${Math.round(absH / 24)}天` : `逾期 ${Math.max(1, absH)}h`,
      urgent: true,
    };
  }
  if (diffMin < 60) return { text: `${diffMin}m 后`, urgent: true };
  const h = Math.round(diffMin / 60);
  if (h < 24) return { text: `${h}h 后`, urgent: h <= 4 };
  return { text: `${Math.round(h / 24)}天后`, urgent: false };
}

export function daysElapsed(startMs: number): number {
  return Math.max(1, Math.floor((Date.now() - startMs) / 86_400_000) + 1);
}
