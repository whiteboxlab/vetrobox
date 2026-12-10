import { DEFAULT_PRISM_PACK } from "./demoSeed";
import type { AppSettings, PetMood, PetPack } from "./types";

/**
 * Resolve the active character pack without ever silently degrading a valid installed pack
 * back to `default-prism` on a transient reload race or partial pack scan.
 *
 * Rules:
 * 1. If the user explicitly selected `"default-prism"`, always return `DEFAULT_PRISM_PACK`.
 * 2. If `packs` contains `activePackId`, return that exact manifest.
 * 3. If `activePackId` is temporarily absent from `packs` (e.g. atomic hot-upgrade mid-rename
 *    or partial scan) AND `previousPack` already holds that exact non-prism pack, preserve
 *    `previousPack` instead of clobbering the pet back to optical prism.
 * 4. Otherwise (pack was genuinely uninstalled or never installed), fall back cleanly to
 *    `DEFAULT_PRISM_PACK`.
 */
export function resolveActivePackSafely(
  packs: readonly PetPack[],
  activePackId: string | null | undefined,
  previousPack?: PetPack | null,
): PetPack {
  const targetId = (activePackId ?? "").trim();
  if (!targetId || targetId === DEFAULT_PRISM_PACK.id) {
    return DEFAULT_PRISM_PACK;
  }

  const found = packs.find((p) => p.id === targetId);
  if (found) {
    return found;
  }

  if (previousPack && previousPack.id === targetId && previousPack.id !== DEFAULT_PRISM_PACK.id) {
    return previousPack;
  }

  return DEFAULT_PRISM_PACK;
}

/**
 * Safely resolve a reminder's visual mood, treating empty / whitespace-only strings
 * (such as Rust `String::new()`) as unset rather than falling into JS's `"" ?? fallback` trap.
 */
export function resolveReminderMood(
  payloadMood: string | null | undefined,
  isOverdue: boolean | undefined,
  fallbackMood: PetMood = "remind",
): PetMood {
  const trimmed = typeof payloadMood === "string" ? payloadMood.trim().toLowerCase() : "";
  if (trimmed) return trimmed;
  if (isOverdue) return "pout";
  const fb = typeof fallbackMood === "string" ? fallbackMood.trim().toLowerCase() : "";
  return fb || "remind";
}

/**
 * Runtime type guard for `vetrobox://settings-changed` event payloads.
 * Several Rust reminder/phrase commands also emit `vetrobox://settings-changed` with non-AppSettings
 * payloads (e.g. `ReminderGlobalConfig`, `ReminderRuleConfig`, `PhraseEntry`, `usize`).
 */
export function isAppSettingsPayload(value: unknown): value is AppSettings {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.active_pack_id === "string" &&
    typeof obj.theme === "string" &&
    typeof obj.rollover_hour === "number" &&
    typeof obj.bg_opacity === "number" &&
    typeof obj.pure_mode === "boolean"
  );
}

export interface LatestWinsGate {
  /** Issue a monotonically increasing sequence token for an async request. */
  begin(): number;
  /** Returns true iff `seq` is still the newest issued token. */
  isLatest(seq: number): boolean;
  /** Current highest sequence token. */
  current(): number;
}

/**
 * Monotonic sequence gate ensuring overlapping async IPC responses (e.g. `syncPack`,
 * `listPetPhrases`, `reloadPacks`) NEVER overwrite newer state with older out-of-order data.
 */
export function createLatestWinsGate(): LatestWinsGate {
  let seq = 0;
  return {
    begin() {
      seq += 1;
      return seq;
    },
    isLatest(token: number) {
      return token === seq;
    },
    current() {
      return seq;
    },
  };
}

export interface CoalescedSyncRunner {
  /** Trigger a sync. If one is already running, schedules at most ONE trailing rerun. */
  trigger(): Promise<void>;
  /** True while a sync pass is currently executing. */
  isRunning(): boolean;
}

/**
 * Single-flight coalescing runner: prevents concurrent burst storms (such as clicking
 * `已完成` + `db-changed` + `settings-changed` within 5ms) from hammering SQLite with
 * parallel overlapping reads while guaranteeing the final state is ALWAYS observed.
 */
export function createCoalescedSyncRunner(task: () => Promise<void>): CoalescedSyncRunner {
  let running = false;
  let rerunPending = false;
  let activePromise: Promise<void> | null = null;

  const runLoop = async (): Promise<void> => {
    running = true;
    try {
      do {
        rerunPending = false;
        await task();
      } while (rerunPending);
    } finally {
      running = false;
      activePromise = null;
    }
  };

  return {
    trigger() {
      if (running && activePromise) {
        rerunPending = true;
        return activePromise;
      }
      activePromise = runLoop();
      return activePromise;
    },
    isRunning() {
      return running;
    },
  };
}
