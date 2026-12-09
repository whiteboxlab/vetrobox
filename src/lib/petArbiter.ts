/**
 * Unified 5-Tier Desktop Pet Notification Arbiter & Exponential Backoff Engine.
 *
 * Unifies ALL 6 reminder / popup sources through one deterministic, clock-injectable state machine:
 *   P0 (0): User-initiated interactive responses (poke, soothe, explicit action feedback)
 *   P1 (1): Critical alerts (sticky, breaks through focus / night / showcase unless module muted)
 *   P2 (2): Scheduled item reminders (FIFO queued so concurrent due items never drop)
 *   P3 (3): Sub-workbench warn/info signals & coalesced digests
 *   P4 (4): Ambient chatter (AI write announcements, `vb notify`, passive overdue pout)
 *
 * Guarantees:
 * - Lower priority NEVER preempts a higher-priority visible bubble.
 * - Hover Lock: while the user hovers any active bubble, incoming P1–P4 bubbles queue cleanly
 *   instead of swapping content beneath the cursor.
 * - Collapse Grace: collapsing from the main window arms a 30s quiet grace window for passive
 *   overdue pouts so users aren't immediately nagged about tasks they just viewed.
 * - Exponential Dismiss Backoff: manually closing (`×`) the same item/dedupKey backs off
 *   15m -> 45m -> 12h (rest of day) so ignored items stop nagging while staying visible on Home.
 */

export type ArbiterPriority = 0 | 1 | 2 | 3 | 4;

export const COLLAPSE_QUIET_GRACE_MS = 30_000;
export const DISMISS_BACKOFF_SCHEDULE_MS = [
  15 * 60_000, // 1st manual dismiss -> 15 min
  45 * 60_000, // 2nd manual dismiss -> 45 min
  12 * 60 * 60_000, // 3rd+ manual dismiss -> 12 hours
] as const;

export interface ArbiterCandidate<T = unknown> {
  id: string;
  dedupKey?: string;
  priority: ArbiterPriority;
  /** True for passive reminders surfaced automatically upon collapsing to pet */
  passiveCollapse?: boolean;
  payload: T;
}

export interface ArbiterSubmitContext {
  shielded: boolean;
}

export type ArbiterDecision<T = unknown> =
  | { action: "show"; candidate: ArbiterCandidate<T> }
  | { action: "queue"; queueSize: number }
  | {
      action: "drop";
      reason: "backed_off" | "collapse_grace" | "shielded" | "lower_priority";
    };

export class PetNotificationArbiter<T = unknown> {
  private active: ArbiterCandidate<T> | null = null;
  private hovered = false;
  private collapsedAtMs = -Infinity;
  private queue: ArbiterCandidate<T>[] = [];
  private dismissCounts = new Map<string, number>();
  private backoffUntil = new Map<string, number>();

  markCollapsedToPet(nowMs: number = Date.now()): void {
    this.collapsedAtMs = nowMs;
  }

  inCollapseGrace(nowMs: number = Date.now()): boolean {
    return nowMs - this.collapsedAtMs < COLLAPSE_QUIET_GRACE_MS;
  }

  isBackedOff(dedupKey: string | undefined, nowMs: number = Date.now()): boolean {
    if (!dedupKey) return false;
    const until = this.backoffUntil.get(dedupKey);
    if (until === undefined) return false;
    if (nowMs >= until) {
      this.backoffUntil.delete(dedupKey);
      return false;
    }
    return true;
  }

  /** Record a manual `×` close on `dedupKey`; returns the applied backoff duration in ms. */
  recordManualDismiss(dedupKey: string | undefined, nowMs: number = Date.now()): number {
    if (!dedupKey) return 0;
    const nextCount = (this.dismissCounts.get(dedupKey) ?? 0) + 1;
    this.dismissCounts.set(dedupKey, nextCount);
    const idx = Math.min(nextCount - 1, DISMISS_BACKOFF_SCHEDULE_MS.length - 1);
    const waitMs = DISMISS_BACKOFF_SCHEDULE_MS[idx];
    this.backoffUntil.set(dedupKey, nowMs + waitMs);
    return waitMs;
  }

  /** Clear backoff when the user actually resolves/acts on an item or explicitly pokes it. */
  clearBackoff(dedupKey: string | undefined): void {
    if (!dedupKey) return;
    this.dismissCounts.delete(dedupKey);
    this.backoffUntil.delete(dedupKey);
  }

  getActive(): ArbiterCandidate<T> | null {
    return this.active;
  }

  getQueueLength(): number {
    return this.queue.length;
  }

  setHovered(hovered: boolean): void {
    this.hovered = hovered;
  }

  submit(
    candidate: ArbiterCandidate<T>,
    ctx: ArbiterSubmitContext,
    nowMs: number = Date.now(),
  ): ArbiterDecision<T> {
    // P0 (user interactive response) always wins immediately
    if (candidate.priority === 0) {
      this.active = candidate;
      return { action: "show", candidate };
    }

    // Check exponential backoff on previously dismissed key
    if (this.isBackedOff(candidate.dedupKey, nowMs)) {
      return { action: "drop", reason: "backed_off" };
    }

    // Passive collapse-to-pet nagging suppressed during 30s grace period
    if (candidate.passiveCollapse && this.inCollapseGrace(nowMs)) {
      return { action: "drop", reason: "collapse_grace" };
    }

    // Unified shield gate (focus / night 01:00–05:59 / showcase): ONLY P1 critical penetrates
    if (ctx.shielded && candidate.priority > 1) {
      if (candidate.priority === 2) {
        // Queue scheduled reminders so they aren't silently lost while shielded if needed, or drop low-tier chatter
        this.enqueueUnique(candidate);
        return { action: "queue", queueSize: this.queue.length };
      }
      return { action: "drop", reason: "shielded" };
    }

    // If nothing is currently shown -> show immediately
    if (!this.active) {
      this.active = candidate;
      return { action: "show", candidate };
    }

    // Hover interaction lock: NEVER swap visible bubble while user cursor is hovering over it!
    if (this.hovered) {
      if (candidate.priority <= 2) {
        this.enqueueUnique(candidate);
        return { action: "queue", queueSize: this.queue.length };
      }
      return { action: "drop", reason: "lower_priority" };
    }

    // Priority arbitration against active bubble
    if (candidate.priority < this.active.priority) {
      // Strictly higher priority preempts; preserve preempted P2 reminder back in queue
      if (this.active.priority === 2) {
        this.enqueueUnique(this.active);
      }
      this.active = candidate;
      return { action: "show", candidate };
    }

    // Equal priority P2 (concurrent scheduled reminders) or P1 (second distinct critical alert) -> queue FIFO
    if (candidate.priority <= 2 && candidate.priority === this.active.priority) {
      if (candidate.dedupKey && candidate.dedupKey === this.active.dedupKey) {
        // Update same active item in place
        this.active = candidate;
        return { action: "show", candidate };
      }
      this.enqueueUnique(candidate);
      return { action: "queue", queueSize: this.queue.length };
    }

    // Equal/lower priority P3/P4 never interrupts higher or equal active bubble
    return { action: "drop", reason: "lower_priority" };
  }

  /**
   * Call when the active bubble closes or auto-hides.
   * Returns the highest-priority next queued candidate eligible to display, if any.
   */
  completeActive(
    ctx: ArbiterSubmitContext,
    nowMs: number = Date.now(),
  ): ArbiterCandidate<T> | null {
    this.active = null;
    this.hovered = false;
    return this.popNextEligible(ctx, nowMs);
  }

  /**
   * Call when mouse leaves hover on an active bubble: if a higher-priority P1/P2
   * queued while hovering, promote it smoothly without losing the previous P2.
   */
  flushHigherAfterUnhover(
    ctx: ArbiterSubmitContext,
    nowMs: number = Date.now(),
  ): ArbiterCandidate<T> | null {
    this.hovered = false;
    if (this.queue.length === 0) return null;
    const head = this.queue[0];
    if (!this.active || head.priority < this.active.priority) {
      const next = this.popNextEligible(ctx, nowMs);
      if (next) return next;
    }
    return null;
  }

  private enqueueUnique(candidate: ArbiterCandidate<T>): void {
    const key = candidate.dedupKey || candidate.id;
    const existingIdx = this.queue.findIndex((q) => (q.dedupKey || q.id) === key);
    if (existingIdx >= 0) {
      this.queue[existingIdx] = candidate;
    } else {
      this.queue.push(candidate);
    }
    // Keep highest priority first (stable FIFO within same priority)
    this.queue.sort((a, b) => a.priority - b.priority);
    if (this.queue.length > 8) {
      this.queue.length = 8;
    }
  }

  private popNextEligible(
    ctx: ArbiterSubmitContext,
    nowMs: number,
  ): ArbiterCandidate<T> | null {
    while (this.queue.length > 0) {
      const idx = this.queue.findIndex((c) => {
        if (this.isBackedOff(c.dedupKey, nowMs)) return false;
        if (ctx.shielded && c.priority > 1) return false;
        return true;
      });
      if (idx < 0) return null;
      const [next] = this.queue.splice(idx, 1);
      this.active = next;
      return next;
    }
    return null;
  }
}
