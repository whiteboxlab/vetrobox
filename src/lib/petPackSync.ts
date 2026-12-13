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

/**
 * Deeply compare every pet-facing manifest field (`states`, `event_moods`, avatar/media URLs,
 * name/subtitle/accent, phrase metadata) so hot-reloading the CURRENT active pack via
 * `vb pack install` always re-renders React state instead of stalling on stale `chibiVideoUrl`.
 */
export function hasPetPackChanged(prev: PetPack, next: PetPack): boolean {
  if (prev === next) return false;
  if (
    prev.id !== next.id ||
    prev.schema_version !== next.schema_version ||
    prev.name !== next.name ||
    prev.subtitle !== next.subtitle ||
    prev.accent !== next.accent ||
    prev.accentSecondary !== next.accentSecondary ||
    prev.renderer !== next.renderer ||
    prev.avatarUrl !== next.avatarUrl ||
    prev.chibiUrl !== next.chibiUrl ||
    prev.chibiFocusUrl !== next.chibiFocusUrl ||
    prev.chibiRemindUrl !== next.chibiRemindUrl ||
    prev.chibiSleepUrl !== next.chibiSleepUrl ||
    prev.chibiPoutUrl !== next.chibiPoutUrl ||
    prev.chibiVideoUrl !== next.chibiVideoUrl ||
    prev.chibiFocusVideoUrl !== next.chibiFocusVideoUrl ||
    prev.chibiRemindVideoUrl !== next.chibiRemindVideoUrl ||
    prev.chibiSleepVideoUrl !== next.chibiSleepVideoUrl ||
    prev.chibiPoutVideoUrl !== next.chibiPoutVideoUrl ||
    prev.portraitUrl !== next.portraitUrl ||
    Boolean(prev.has_phrases) !== Boolean(next.has_phrases) ||
    (prev.phrase_count ?? 0) !== (next.phrase_count ?? 0)
  ) {
    return true;
  }

  const prevStates = prev.states ?? {};
  const nextStates = next.states ?? {};
  const prevStateKeys = Object.keys(prevStates);
  const nextStateKeys = Object.keys(nextStates);
  if (prevStateKeys.length !== nextStateKeys.length) return true;
  for (const k of prevStateKeys) {
    if (!Object.prototype.hasOwnProperty.call(nextStates, k)) return true;
    const a = prevStates[k];
    const b = nextStates[k];
    if (
      a?.label !== b?.label ||
      a?.imageUrl !== b?.imageUrl ||
      a?.videoUrl !== b?.videoUrl ||
      a?.fallback !== b?.fallback
    ) {
      return true;
    }
  }

  const prevMoods = prev.event_moods ?? {};
  const nextMoods = next.event_moods ?? {};
  const prevMoodKeys = Object.keys(prevMoods);
  const nextMoodKeys = Object.keys(nextMoods);
  if (prevMoodKeys.length !== nextMoodKeys.length) return true;
  for (const k of prevMoodKeys) {
    if (!Object.prototype.hasOwnProperty.call(nextMoods, k) || prevMoods[k] !== nextMoods[k]) {
      return true;
    }
  }

  return false;
}

export interface SettingsSyncGuard {
  /** Monotonic local mutation counter. */
  epoch(): number;
  /** Record locally mutated setting keys (immediate or debounced). */
  markLocalPatch(patch: Partial<AppSettings>, debounced: boolean): number;
  /** Mark that an async `updateSettings` IPC write has started; returns its write epoch. */
  beginWrite(): number;
  /** Mark that an async `updateSettings` IPC write settled. */
  endWrite(writeEpoch: number): void;
  /** Merge an incoming `getBootstrap().settings` snapshot without rolling back newer local patches. */
  mergeBootstrapSettings(
    current: AppSettings,
    incoming: AppSettings,
    fetchStartEpoch: number,
  ): AppSettings;
  /** Merge an incoming `vetrobox://settings-changed` payload without clobbering uncommitted local patches. */
  mergeSettingsEvent(current: AppSettings, incoming: AppSettings): AppSettings;
  /** True while local settings changes are debouncing or inflight. */
  hasPendingLocalWrites(): boolean;
}

/**
 * Field-level concurrency guard preventing stale `refresh()` / `packs-changed` / `settings-changed`
 * snapshots from overwriting freshly mutated local settings (such as `active_pack_id` right after
 * installing a pack or `glass_blur` during slider debounce), while still letting unrelated remote
 * changes (e.g. CLI `vb pack use`) apply cleanly.
 */
export function createSettingsSyncGuard(): SettingsSyncGuard {
  let currentEpoch = 0;
  let inflightWrites = 0;
  let hasDebouncedPending = false;
  const dirtyKeys = new Set<keyof AppSettings>();
  const keyEpochs = new Map<keyof AppSettings, number>();

  const applyProtectedKeys = (
    current: AppSettings,
    incoming: AppSettings,
    minEpochExclusive?: number,
  ): AppSettings => {
    const out: AppSettings = { ...incoming };
    const outRec = out as unknown as Record<string, unknown>;
    const curRec = current as unknown as Record<string, unknown>;
    for (const key of dirtyKeys) {
      outRec[key] = curRec[key];
    }
    if (minEpochExclusive !== undefined) {
      for (const [key, ep] of keyEpochs) {
        if (ep > minEpochExclusive) {
          outRec[key] = curRec[key];
        }
      }
    }
    return out;
  };

  return {
    epoch() {
      return currentEpoch;
    },
    markLocalPatch(patch: Partial<AppSettings>, debounced: boolean) {
      currentEpoch += 1;
      for (const rawKey of Object.keys(patch) as Array<keyof AppSettings>) {
        if (patch[rawKey] !== undefined) {
          dirtyKeys.add(rawKey);
          keyEpochs.set(rawKey, currentEpoch);
        }
      }
      if (debounced) {
        hasDebouncedPending = true;
      }
      return currentEpoch;
    },
    beginWrite() {
      hasDebouncedPending = false;
      inflightWrites += 1;
      return currentEpoch;
    },
    endWrite(writeEpoch: number) {
      inflightWrites = Math.max(0, inflightWrites - 1);
      if (inflightWrites === 0 && !hasDebouncedPending && writeEpoch === currentEpoch) {
        dirtyKeys.clear();
      }
    },
    mergeBootstrapSettings(
      current: AppSettings,
      incoming: AppSettings,
      fetchStartEpoch: number,
    ): AppSettings {
      if (
        dirtyKeys.size === 0 &&
        inflightWrites === 0 &&
        !hasDebouncedPending &&
        fetchStartEpoch === currentEpoch
      ) {
        return incoming;
      }
      return applyProtectedKeys(current, incoming, fetchStartEpoch);
    },
    mergeSettingsEvent(current: AppSettings, incoming: AppSettings): AppSettings {
      if (dirtyKeys.size === 0 && inflightWrites === 0 && !hasDebouncedPending) {
        return incoming;
      }
      return applyProtectedKeys(current, incoming);
    },
    hasPendingLocalWrites() {
      return inflightWrites > 0 || hasDebouncedPending || dirtyKeys.size > 0;
    },
  };
}

/**
 * Pure gate for `WallpaperStage` glass-region measurement:
 * skips work while hidden to burn 0 CPU in the background, EXCEPT when `allowWhileHidden` is
 * explicitly set right before `expand_from_pet` maps the main window onto DWM (so frame 0 already
 * holds accurate frosted glass masks in the preserved WebGL2 framebuffer).
 */
export function shouldMeasureGlassRegions(opts: {
  docHidden: boolean;
  allowWhileHidden: boolean;
  viewportW: number;
  viewportH: number;
}): boolean {
  if (opts.viewportW <= 0 || opts.viewportH <= 0) return false;
  if (opts.docHidden && !opts.allowWhileHidden) return false;
  return true;
}
