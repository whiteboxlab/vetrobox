import type { ItemStatus, Priority, TaskEffort, TimeKind } from "./types";
import { resolveAgent } from "./agentRegistry";

export interface AgentStyle {
  label: string;
  short: string;
  color: string;
  tintDark: string;
  tintLight: string;
}

/**
 * Clean glass-tuned source colors for Analytics donut & compact source markers.
 * Universal open-ended adapter: supports ALL 2026+ AI agent tools, model families,
 * unknown/future model identifiers (deterministic mineral hash), and graceful empty/manual hiding.
 */
const MINERAL_PALETTE: Array<{ color: string; tintDark: string; tintLight: string }> = [
  { color: "#6CA8E8", tintDark: "rgba(108, 168, 232, 0.14)", tintLight: "rgba(37, 99, 235, 0.11)" },
  { color: "#5EEAD4", tintDark: "rgba(94, 234, 212, 0.14)", tintLight: "rgba(13, 148, 136, 0.11)" },
  { color: "#E5A95E", tintDark: "rgba(229, 169, 94, 0.14)", tintLight: "rgba(154, 84, 6, 0.11)" },
  { color: "#A792E6", tintDark: "rgba(167, 146, 230, 0.14)", tintLight: "rgba(124, 58, 237, 0.11)" },
  { color: "#7EC8A4", tintDark: "rgba(126, 200, 164, 0.14)", tintLight: "rgba(15, 118, 110, 0.11)" },
  { color: "#94A3B8", tintDark: "rgba(148, 163, 184, 0.14)", tintLight: "rgba(100, 116, 139, 0.11)" },
];

// Canonical slug -> deterministic mineral palette slot (aligned across Analytics & Badges).
const SLUG_PALETTE_IDX: Record<string, number> = {
  agents: 5,
  antigravity: 5,
  "claude-code": 2,
  codex: 1,
  "grok-build": 5,
  "gemini-cli": 3,
  opencode: 4,
  devin: 1,
  "github-copilot": 0,
  kiro: 3,
  cline: 0,
  "kilo-code": 3,
  openclaw: 2,
  pi: 4,
  hermes: 2,
  openhands: 1,
  continue: 5,
  droid: 4,
  amp: 2,
  goose: 5,
  warp: 0,
  zed: 0,
  augment: 3,
  crush: 2,
  junie: 4,
  orca: 5,
  "t3-code": 5,
  mira: 0,
  conductor: 5,
  paradev: 3,
  "vibe-kanban": 2,
  trae: 1,
  "trae-cn": 1,
  qoder: 0,
  "qoder-cn": 0,
  doubao: 0,
  workbuddy: 4,
  codebuddy: 4,
  zcode: 0,
  "qwen-code": 3,
  "kimi-code": 1,
  "minimax-code": 2,
  dsh: 0,
  comate: 0,
  "codearts-agent": 2,
};

const AGENT_ALIASES: Record<string, { label: string; short: string; paletteIdx: number }> = {
  claude: { label: "Claude", short: "Claude", paletteIdx: 2 },
  "claude-code": { label: "Claude Code", short: "Claude", paletteIdx: 2 },
  deepseek: { label: "DeepSeek", short: "DSH", paletteIdx: 0 },
  gemini: { label: "Gemini", short: "Gemini", paletteIdx: 3 },
  "gemini-cli": { label: "Gemini CLI", short: "Gemini", paletteIdx: 3 },
  gpt: { label: "GPT", short: "Codex", paletteIdx: 1 },
  codex: { label: "Codex", short: "Codex", paletteIdx: 1 },
  "openai-codex": { label: "Codex", short: "Codex", paletteIdx: 1 },
  grok: { label: "Grok", short: "Grok", paletteIdx: 5 },
  "grok-build": { label: "Grok Build", short: "Grok", paletteIdx: 5 },
  cursor: { label: "Grok Build", short: "Grok", paletteIdx: 5 },
  antigravity: { label: "Antigravity", short: "AGY", paletteIdx: 5 },
  agy: { label: "Antigravity", short: "AGY", paletteIdx: 5 },
  windsurf: { label: "Windsurf", short: "Devin", paletteIdx: 1 },
  copilot: { label: "Copilot", short: "Copilot", paletteIdx: 0 },
  "github-copilot": { label: "GitHub Copilot", short: "Copilot", paletteIdx: 0 },
  kiro: { label: "Kiro", short: "Kiro", paletteIdx: 3 },
  opencode: { label: "OpenCode", short: "OpenCode", paletteIdx: 4 },
  openclaw: { label: "OpenClaw", short: "OpenClaw", paletteIdx: 2 },
  cline: { label: "Cline", short: "Cline", paletteIdx: 0 },
  roo: { label: "Kilo Code", short: "Kilo", paletteIdx: 3 },
  "kilo-code": { label: "Kilo Code", short: "Kilo", paletteIdx: 3 },
  droid: { label: "Factory Droid", short: "Droid", paletteIdx: 4 },
  amp: { label: "Amp", short: "Amp", paletteIdx: 2 },
  goose: { label: "Goose", short: "Goose", paletteIdx: 5 },
  trae: { label: "Trae", short: "TRAE", paletteIdx: 1 },
  "trae-cn": { label: "TRAE CN", short: "TRAE CN", paletteIdx: 1 },
  qoder: { label: "Qoder", short: "Qoder", paletteIdx: 0 },
  doubao: { label: "豆包", short: "豆包", paletteIdx: 0 },
  mira: { label: "Mira", short: "Mira", paletteIdx: 0 },
  workbuddy: { label: "WorkBuddy", short: "WorkBud", paletteIdx: 4 },
  codebuddy: { label: "CodeBuddy", short: "CodeBud", paletteIdx: 4 },
  zcode: { label: "ZCode", short: "ZCode", paletteIdx: 0 },
  glm: { label: "ZCode", short: "ZCode", paletteIdx: 0 },
  qwen: { label: "Qwen Code", short: "QwenCode", paletteIdx: 3 },
  "qwen-code": { label: "Qwen Code", short: "QwenCode", paletteIdx: 3 },
  kimi: { label: "Kimi", short: "KimiCode", paletteIdx: 1 },
  "kimi-cli": { label: "Kimi Code CLI", short: "KimiCode", paletteIdx: 1 },
  minimax: { label: "MiniMax Code", short: "MiniMax", paletteIdx: 2 },
};

function hashStringIdx(s: string, mod: number): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % mod;
}

function sanitizeAgentLabel(raw: string): string {
  // Strip control chars, bidi overrides, angle brackets and collapse whitespace
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF<>`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  // Humanize lowercase ASCII slugs like "future-model-2027" -> "Future Model 2027"
  if (/^[a-z0-9._:/-]+$/.test(cleaned)) {
    const stripped = cleaned.replace(/^(mod|agent|tool|cli):/i, "");
    return stripped
      .split(/[-_/]+/)
      .filter(Boolean)
      .map((part) => (part.length <= 3 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
      .join(" ");
  }
  return cleaned;
}

export function getAgentStyle(agent?: string | null): AgentStyle {
  const resolved = resolveAgent(agent);
  if (resolved.isManual) {
    return {
      label: "手动",
      short: "手动",
      color: "#8E94A0",
      tintDark: "rgba(142, 148, 160, 0.12)",
      tintLight: "rgba(96, 102, 114, 0.09)",
    };
  }

  const raw = (agent ?? "").trim();
  const key = raw.toLowerCase();

  // Preserve exact legacy display labels where existing callers/tests expect them.
  const direct = AGENT_ALIASES[key];
  if (direct) {
    const pal = MINERAL_PALETTE[direct.paletteIdx];
    return { label: direct.label, short: direct.short, ...pal };
  }

  // Unified 2026-12 registry match (covers all 38 canonical harnesses, aliases, versioned slugs & model maps).
  if (resolved.known) {
    const palIdx =
      SLUG_PALETTE_IDX[resolved.slug] ?? hashStringIdx(resolved.slug, MINERAL_PALETTE.length);
    const pal = MINERAL_PALETTE[palIdx];
    return { label: resolved.label, short: resolved.short, ...pal };
  }

  const pretty = sanitizeAgentLabel(raw) || resolved.label || "AI";
  const pal = MINERAL_PALETTE[hashStringIdx(key, MINERAL_PALETTE.length)];
  const short = pretty.length <= 14 ? pretty : `${pretty.slice(0, 13)}…`;
  return { label: pretty, short, ...pal };
}

export function isAiAgent(agent?: string | null): boolean {
  return !resolveAgent(agent).isManual;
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

export function kindLabel(k: TimeKind, effort?: TaskEffort, isDaily?: boolean): string {
  if (isDaily) return "每日任务";
  if (k === "todo") return "待办任务";
  return effort === "long" ? "不限时 · 长期" : "不限时 · 短期";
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

/**
 * Context-aware timestamp formatter with exact day prefixes:
 * same local day -> "19:30", yesterday -> "昨天 18:00", tomorrow -> "明天 10:00",
 * day after tomorrow -> "后天 14:00", other days -> "12/14 14:00".
 */
export function formatSmartTime(ms: number, nowMs = Date.now(), showTodayPrefix = false): string {
  const d = new Date(ms);
  const now = new Date(nowMs);
  const dDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const nDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayDiff = Math.round((dDay - nDay) / 86_400_000);
  const hm = formatHM(ms);
  if (dayDiff === 0) return showTodayPrefix ? `今天 ${hm}` : hm;
  if (dayDiff === -1) return `昨天 ${hm}`;
  if (dayDiff === 1) return `明天 ${hm}`;
  if (dayDiff === 2) return `后天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  }
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

export function formatDueRelative(dueMs: number, nowMs = Date.now()): {
  text: string;
  urgent: boolean;
  state: "overdue" | "soon" | "normal";
} {
  const diffMin = Math.round((dueMs - nowMs) / 60_000);
  if (diffMin < 0) {
    const absMin = Math.abs(diffMin);
    if (absMin < 60) {
      return { text: `已逾期 ${Math.max(1, absMin)}m`, urgent: true, state: "overdue" };
    }
    const absH = Math.round(absMin / 60);
    return {
      text: absH >= 24 ? `已逾期 ${Math.round(absH / 24)}天` : `已逾期 ${Math.max(1, absH)}h`,
      urgent: true,
      state: "overdue",
    };
  }
  if (diffMin < 60) return { text: `${Math.max(1, diffMin)}m 后截止`, urgent: true, state: "soon" };
  const h = Math.round(diffMin / 60);
  if (h < 24) return { text: `${h}h 后截止`, urgent: h <= 4, state: "soon" };
  return { text: `${Math.round(h / 24)}天后截止`, urgent: false, state: "normal" };
}

export function daysElapsed(startMs: number): number {
  return Math.max(1, Math.floor((Date.now() - startMs) / 86_400_000) + 1);
}
