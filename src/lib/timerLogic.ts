import type { FocusSession } from "./types";

export function isSessionPaused(session: FocusSession): boolean {
  return session.ended_at == null && session.paused_at != null;
}

/**
 * Exact client-side live ticker formula matching api-contract.md §1.1:
 * - Ended (`ended_at != null`): `elapsed_sec`
 * - Paused (`ended_at == null && paused_at != null`):
 *     `Math.max(0, Math.floor((paused_at - started_at - paused_total_ms) / 1000))`
 * - Running (`ended_at == null && paused_at == null`):
 *     `Math.max(0, Math.floor((nowMs - started_at - paused_total_ms) / 1000))`
 */
export function computeSessionElapsedSec(
  session: FocusSession,
  nowMs: number = Date.now(),
): number {
  if (session.ended_at != null) {
    return Number.isFinite(session.elapsed_sec) ? Math.max(0, Math.floor(session.elapsed_sec)) : 0;
  }
  const pausedTotalMs =
    typeof session.paused_total_ms === "number" && Number.isFinite(session.paused_total_ms)
      ? Math.max(0, session.paused_total_ms)
      : 0;
  const refNow = session.paused_at != null ? session.paused_at : nowMs;
  const elapsedMs = refNow - session.started_at - pausedTotalMs;
  if (!Number.isFinite(elapsedMs)) {
    return Number.isFinite(session.elapsed_sec) ? Math.max(0, Math.floor(session.elapsed_sec)) : 0;
  }
  return Math.max(0, Math.floor(elapsedMs / 1000));
}

export function formatStopwatch(totalSec: number): string {
  const safe = Number.isFinite(totalSec) ? Math.max(0, Math.floor(totalSec)) : 0;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatElapsedHuman(totalSec: number): string {
  const sec = Number.isFinite(totalSec) ? Math.max(0, Math.round(totalSec)) : 0;
  if (sec < 60) return `${sec} 秒`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

/**
 * Normalize bootstrap payload's active focus list:
 * prefers `active_focus_sessions` array when present, falls back to `[active_focus]`,
 * deduplicates by session `id`, filters out ended sessions, and orders by `started_at ASC`.
 */
export function normalizeActiveFocuses(
  activeFocusSessions?: FocusSession[] | null,
  legacyActiveFocus?: FocusSession | null,
): FocusSession[] {
  const raw: FocusSession[] = [];
  if (Array.isArray(activeFocusSessions)) {
    raw.push(...activeFocusSessions);
  } else if (legacyActiveFocus) {
    raw.push(legacyActiveFocus);
  }
  const seen = new Set<string>();
  const out: FocusSession[] = [];
  for (const s of raw) {
    if (!s || !s.id || s.ended_at != null || seen.has(s.id)) continue;
    seen.add(s.id);
    out.push(s);
  }
  return out.sort((a, b) => a.started_at - b.started_at || a.id.localeCompare(b.id));
}

/**
 * Resolve which session should be highlighted in "现在做" or floating widget
 * when multiple timers run concurrently.
 */
export function pickPrimaryFocusSession(
  sessions: FocusSession[],
  preferredSessionId: string | null,
): FocusSession | null {
  if (sessions.length === 0) return null;
  if (preferredSessionId) {
    const found = sessions.find((s) => s.id === preferredSessionId);
    if (found) return found;
  }
  // Prefer the most recently started running session; fallback to most recently started paused session
  for (let i = sessions.length - 1; i >= 0; i--) {
    if (!isSessionPaused(sessions[i])) return sessions[i];
  }
  return sessions[sessions.length - 1];
}

export function findFocusSessionForItem(
  sessions: FocusSession[],
  itemId: string | null | undefined,
): FocusSession | null {
  if (!itemId) return null;
  return sessions.find((s) => s.item_id === itemId && s.ended_at == null) ?? null;
}
