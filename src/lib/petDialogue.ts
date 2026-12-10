/**
 * Neutral fallback companion voice & time formatting for VetroBox.
 *
 * All character-specific dialogue lives inside each character pack's own `phrases.json`
 * overlaid with user SQLite overrides (3-Layer Phrase Engine in `vetrobox-core`).
 * Zero third-party or community personas are hardcoded in the MIT main repository.
 */

import type { PhraseEntry } from "./reminderApi";

export interface CharacterVoice {
  overdue: (ago: string) => string;
  skipped: (title: string) => string;
  pokedTooMuch: string;
  sootheReply: string;
  pokes: string[];
  focusLine: string;
  sleepLine: string;
  remindLead: string;
  idleHint: string;
  alertLead: (moduleLabel: string) => string;
  digestLead: (count: number) => string;
  celebrateLead: (moduleLabel: string) => string;
  signalRemindLead: (moduleLabel: string) => string;
}

const DEFAULT_VOICE: CharacterVoice = {
  overdue: (ago) => `有一条待办已逾期${ago}，建议优先确认处理。`,
  skipped: (t) => `已将「${t}」记为跳过，原因已写入本地记录。`,
  pokedTooMuch: "别一直戳啦，先去把眼前的事推进一点吧。",
  sootheReply: "好吧，这次先原谅你，继续按自己的节奏来。",
  pokes: [
    "我在桌面帮你盯着待办呢，单击就能切回工作台。",
    "所有 AI 会话与工作台同步的新消息都会第一时间在这里提醒。",
  ],
  focusLine: "专注计时进行中，保持当前节奏。",
  sleepLine: "夜间静音待命中，早点休息。",
  remindLead: "约定的时间到了，顺手确认一下吧。",
  idleHint: "左键展开工作台 · 右键戳一戳",
  alertLead: (m) => `${m} 报告紧急异常，请尽快排查处理。`,
  digestLead: (n) => `最近收到 ${n} 条新动态，已自动合并提示。`,
  celebrateLead: (m) => `${m} 同步了一条新进展。`,
  signalRemindLead: (m) => `${m} 有一条事项等待你确认。`,
};

/**
 * Build a live CharacterVoice by overlaying backend 3-layer phrases (pack `phrases.json`
 * + user SQLite overrides) onto neutral system defaults.
 */
export function getCharacterVoice(
  _packId: string,
  phrases?: PhraseEntry[] | null,
): CharacterVoice {
  if (!phrases || phrases.length === 0) {
    return DEFAULT_VOICE;
  }
  const byCat = new Map<string, PhraseEntry[]>();
  for (const p of phrases) {
    const arr = byCat.get(p.category_id) ?? [];
    arr.push(p);
    byCat.set(p.category_id, arr);
  }
  const textsOf = (cat: string) =>
    (byCat.get(cat) ?? []).map((p) => p.text.trim()).filter(Boolean);

  const pokes = textsOf("poke");
  const annoyed = textsOf("poke_annoyed");
  const soothe = textsOf("soothe");
  const chatter = textsOf("idle_chatter");
  const gentleSleep = textsOf("bedtime_gentle");

  return {
    ...DEFAULT_VOICE,
    pokes: pokes.length > 0 ? pokes : chatter.length > 0 ? chatter : DEFAULT_VOICE.pokes,
    pokedTooMuch: annoyed[0] ?? DEFAULT_VOICE.pokedTooMuch,
    sootheReply: soothe[0] ?? DEFAULT_VOICE.sootheReply,
    sleepLine:
      gentleSleep[0]?.replace(/\{time\}/g, "夜深").replace(/\{count\}/g, "几") ??
      DEFAULT_VOICE.sleepLine,
  };
}

export function formatOverdueAgo(
  dueMs: number | null | undefined,
  nowMs = Date.now(),
): string {
  if (!dueMs || !Number.isFinite(dueMs)) return "一会儿";
  const mins = Math.max(1, Math.floor((nowMs - dueMs) / 60_000));
  if (mins < 60) return `${mins}分钟`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) {
    const rem = mins % 60;
    return rem > 0 ? `${hrs}小时${rem}分` : `${hrs}小时`;
  }
  const days = Math.floor(hrs / 24);
  return `${days}天`;
}
