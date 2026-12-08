import type {
  Item,
  ModuleNotifyLevel,
  RolloverSummary,
  SignalRecord,
  UnsettledDaily,
} from "./types";

export const NON_CRITICAL_COOLDOWN_MS = 45_000;
export const DIGEST_BURST_WINDOW_MS = 10_000;
export const CRITICAL_DEDUP_COOLDOWN_MS = 15 * 60_000;

export type SignalWithSnooze = SignalRecord & {
  snoozed_until?: number | null;
};

/**
 * Quiet night sleep hours: strictly 01:00–05:59 local time.
 * 00:59 and 06:00 are outside sleep hours and allowed to deliver normal bubbles.
 */
export function isNightSleepHour(dateOrMs: Date | number = Date.now()): boolean {
  const d = dateOrMs instanceof Date ? dateOrMs : new Date(dateOrMs);
  const h = d.getHours();
  return h >= 1 && h < 6;
}

export function canonicalSignalDedupKey(
  sig: Pick<SignalRecord, "id" | "module_id" | "dedup_key">,
): string {
  return `${sig.module_id}:${sig.dedup_key || sig.id}`;
}

/**
 * Shared visibility filter keeping TopBar off-home pill, Home queue, and SubWorkbenchStage
 * 100% consistent: excludes resolved/expired signals, bento-only signals, and currently snoozed signals.
 */
export function isSignalVisibleInQueue(
  sig: SignalWithSnooze,
  nowMs: number = Date.now(),
): boolean {
  if (sig.status !== "unread" && sig.status !== "acked") return false;
  if (sig.route_hint === "bento_only") return false;
  if (sig.expires_at != null && sig.expires_at <= nowMs) return false;
  if (sig.snoozed_until != null && sig.snoozed_until > nowMs) return false;
  return true;
}

export interface OffHomePendingSummary {
  activeSignals: SignalWithSnooze[];
  criticalSignals: SignalWithSnooze[];
  normalSignals: SignalWithSnooze[];
  overdueItems: Item[];
  unsettledDailies: UnsettledDaily[];
  pendingTotal: number;
  hasCritical: boolean;
}

export function computeOffHomePending(
  signals: SignalWithSnooze[],
  rollover: RolloverSummary | null,
  nowMs: number = Date.now(),
): OffHomePendingSummary {
  const activeSignals = signals.filter((s) => isSignalVisibleInQueue(s, nowMs));
  const criticalSignals = activeSignals.filter((s) => s.severity === "critical");
  const normalSignals = activeSignals.filter((s) => s.severity !== "critical");
  const overdueItems = (rollover?.overdue_items ?? []).filter(
    (it) => !it.deleted_at && it.status === "overdue",
  );
  const unsettledDailies = (rollover?.unsettled_occurrences ?? []).filter(
    (u) => u.occurrence.status === "unsettled",
  );
  const pendingTotal =
    activeSignals.length + overdueItems.length + unsettledDailies.length;
  return {
    activeSignals,
    criticalSignals,
    normalSignals,
    overdueItems,
    unsettledDailies,
    pendingTotal,
    hasCritical: criticalSignals.length > 0,
  };
}

export interface PetRouteContext {
  petVisible: boolean;
  focusActive: boolean;
  showcaseActive: boolean;
  /** Optional explicit override for testing; defaults to isNightSleepHour(nowMs) */
  isNight?: boolean;
  moduleNotifyLevel?: ModuleNotifyLevel;
  activeBubbleKind?: "chat" | "remind" | "pout" | "alert" | "digest" | null;
  activeAlertModuleId?: string | null;
  activeAlertSignalId?: string | null;
  activeAlertTitle?: string | null;
}

export type PetRouteDecision =
  | {
      action: "drop";
      reason:
        | "hidden"
        | "expired"
        | "snoozed"
        | "muted"
        | "notify_level"
        | "route_bento_only"
        | "shielded"
        | "critical_throttled";
    }
  | { action: "update_active_alert"; signal: SignalWithSnooze; dedupKey: string }
  | { action: "show_alert"; signal: SignalWithSnooze; dedupKey: string }
  | { action: "enqueue_burst"; waitMs: number; queueSize: number };

export type PetBurstFlushDecision =
  | { action: "none" }
  | { action: "show_single"; signal: SignalWithSnooze; dedupKey: string }
  | { action: "show_digest"; signals: SignalWithSnooze[] };

/**
 * Pure, clock-injectable 4-gate Desktop Pet signal router:
 * 1) Focus / Night (01:00–05:59) / Showcase shield blocks info & warn; ONLY `critical` breaks through.
 * 2) Module `notify_level` ("bento" | "queue") or `route_hint === "bento_only"` blocks non-critical pet popups.
 * 3) Non-critical signals obey a 45s global cooldown + 10s burst coalescing into a single `digest` bubble.
 * 4) Critical signals render sticky `alert` bubbles, respect per-dedupKey 30m mute & 15m repeat throttle.
 */
export class PetSignalRouter {
  private lastNonCriticalAt = -Infinity;
  private burstQueue: SignalWithSnooze[] = [];
  private mutedKeys = new Map<string, number>();
  private criticalAnnounced = new Map<string, number>();

  muteKey(dedupKey: string, minutes: number, nowMs: number = Date.now()): void {
    const clampedMin = Math.max(1, minutes);
    this.mutedKeys.set(dedupKey, nowMs + clampedMin * 60_000);
  }

  isKeyMuted(dedupKey: string, nowMs: number = Date.now()): boolean {
    const until = this.mutedKeys.get(dedupKey);
    if (until === undefined) return false;
    if (nowMs >= until) {
      this.mutedKeys.delete(dedupKey);
      return false;
    }
    return true;
  }

  getBurstQueueLength(): number {
    return this.burstQueue.length;
  }

  evaluateIncoming(
    sig: SignalWithSnooze,
    ctx: PetRouteContext,
    nowMs: number = Date.now(),
  ): PetRouteDecision {
    if (!ctx.petVisible) {
      return { action: "drop", reason: "hidden" };
    }
    if (sig.expires_at != null && sig.expires_at <= nowMs) {
      return { action: "drop", reason: "expired" };
    }
    if (sig.snoozed_until != null && sig.snoozed_until > nowMs) {
      return { action: "drop", reason: "snoozed" };
    }

    const dedupKey = canonicalSignalDedupKey(sig);
    if (this.isKeyMuted(dedupKey, nowMs)) {
      return { action: "drop", reason: "muted" };
    }

    const notifyLevel = ctx.moduleNotifyLevel ?? "pet";

    // Critical breakthrough path (only `critical` bypasses Focus / Night / Showcase / 45s cooldown)
    if (sig.severity === "critical") {
      // Respect explicit user downgrade to bento-only or queue-only even for module notify_level
      if (notifyLevel !== "pet") {
        return { action: "drop", reason: "notify_level" };
      }

      const sameActiveAlert =
        ctx.activeBubbleKind === "alert" &&
        ctx.activeAlertModuleId === sig.module_id &&
        (ctx.activeAlertSignalId === sig.id || ctx.activeAlertTitle === sig.title);

      if (sameActiveAlert) {
        return { action: "update_active_alert", signal: sig, dedupKey };
      }

      const lastCrit = this.criticalAnnounced.get(dedupKey);
      if (lastCrit !== undefined && nowMs - lastCrit < CRITICAL_DEDUP_COOLDOWN_MS) {
        return { action: "drop", reason: "critical_throttled" };
      }
      this.criticalAnnounced.set(dedupKey, nowMs);
      return { action: "show_alert", signal: sig, dedupKey };
    }

    // Non-critical gate 1: module permission & route_hint
    if (sig.route_hint === "bento_only") {
      return { action: "drop", reason: "route_bento_only" };
    }
    if (notifyLevel !== "pet") {
      return { action: "drop", reason: "notify_level" };
    }

    // Non-critical gate 2: Focus / Night (01:00–05:59) / Showcase shield
    const night = ctx.isNight ?? isNightSleepHour(nowMs);
    if (ctx.focusActive || night || ctx.showcaseActive) {
      return { action: "drop", reason: "shielded" };
    }

    // Deduplicate inside burst queue
    const existingIdx = this.burstQueue.findIndex(
      (x) =>
        x.id === sig.id ||
        (Boolean(sig.dedup_key) &&
          x.module_id === sig.module_id &&
          x.dedup_key === sig.dedup_key),
    );
    if (existingIdx >= 0) {
      this.burstQueue[existingIdx] = sig;
    } else {
      this.burstQueue.push(sig);
    }

    const elapsedSinceLast = nowMs - this.lastNonCriticalAt;
    const waitMs =
      elapsedSinceLast < NON_CRITICAL_COOLDOWN_MS
        ? Math.max(DIGEST_BURST_WINDOW_MS, NON_CRITICAL_COOLDOWN_MS - elapsedSinceLast)
        : this.burstQueue.length >= 2
          ? 800
          : 1200;

    return { action: "enqueue_burst", waitMs, queueSize: this.burstQueue.length };
  }

  flushBurst(ctx: PetRouteContext, nowMs: number = Date.now()): PetBurstFlushDecision {
    const queued = this.burstQueue.splice(0, this.burstQueue.length);
    if (queued.length === 0 || !ctx.petVisible) {
      return { action: "none" };
    }
    if (ctx.activeBubbleKind === "alert") {
      return { action: "none" };
    }
    const night = ctx.isNight ?? isNightSleepHour(nowMs);
    if (ctx.focusActive || night || ctx.showcaseActive) {
      return { action: "none" };
    }

    // Enforce 45s cooldown even if flush was invoked prematurely
    if (nowMs - this.lastNonCriticalAt < NON_CRITICAL_COOLDOWN_MS) {
      this.burstQueue.unshift(...queued);
      return { action: "none" };
    }

    this.lastNonCriticalAt = nowMs;
    if (queued.length === 1) {
      const sig = queued[0];
      return {
        action: "show_single",
        signal: sig,
        dedupKey: canonicalSignalDedupKey(sig),
      };
    }

    return { action: "show_digest", signals: queued };
  }
}
