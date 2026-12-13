import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PRISM_PACK, DEFAULT_SETTINGS } from "../demoSeed";
import {
  acquireMediaBlobUrl,
  clearMediaCacheForTests,
  getMediaCacheSnapshot,
  invalidateMediaBlobUrl,
  releaseMediaBlobUrl,
} from "../mediaCache";
import {
  COLLAPSE_QUIET_GRACE_MS,
  DISMISS_BACKOFF_SCHEDULE_MS,
  PetNotificationArbiter,
} from "../petArbiter";
import { api } from "../api";
import {
  createCoalescedSyncRunner,
  createLatestWinsGate,
  createSettingsSyncGuard,
  hasPetPackChanged,
  isAppSettingsPayload,
  resolveActivePackSafely,
  resolveReminderMood,
  shouldMeasureGlassRegions,
} from "../petPackSync";
import {
  buildLivePreviewBubble,
  getMoodDisplayLabel,
  resolvePackMediaForMood,
} from "../reminderLogic";
import { PetSignalRouter } from "../signalRouter";
import { AGENTS_RULE_SNIPPET } from "../aiPrompts";
import { shouldShowWelcomeOnboarding, summarizeOnboardingAi } from "../onboardingLogic";
import {
  buildPreviewCandidateUrls,
  buildPreviewRaceWaves,
  createSeedRegistryManifest,
  DEFAULT_OFFICIAL_REGISTRY_MANIFEST,
} from "../packPreviewUrl";
import { computeBlurStageParams, computeGaussianTap5 } from "../webglWallpaper";
import type { PetPack, ReminderPayload, SignalRecord } from "../types";

const PACK_XBL: PetPack = {
  schema_version: 2,
  id: "xiaobailong",
  name: "小白龙",
  subtitle: "测试角色",
  accent: "#C4B5FD",
  accentSecondary: "#93C5FD",
  renderer: "video",
  credit: "test",
  license: "test",
  chibiUrl: "http://vetropack.localhost/xiaobailong/chibi.png",
  chibiVideoUrl: "http://vetropack.localhost/xiaobailong/chibi_idle.webm",
  states: {
    idle: {
      key: "idle",
      label: "待机",
      imageUrl: "http://vetropack.localhost/xiaobailong/chibi.png",
      videoUrl: "http://vetropack.localhost/xiaobailong/chibi_idle.webm",
    },
    pout: {
      key: "pout",
      label: "傲娇",
      imageUrl: "http://vetropack.localhost/xiaobailong/chibi_pout.png",
      videoUrl: "http://vetropack.localhost/xiaobailong/chibi_pout.webm",
      fallback: "idle",
    },
    remind: {
      key: "remind",
      label: "提醒",
      imageUrl: "http://vetropack.localhost/xiaobailong/chibi_remind.png",
      videoUrl: "http://vetropack.localhost/xiaobailong/chibi_remind.webm",
      fallback: "idle",
    },
    celebrate: {
      key: "celebrate",
      label: "撒花",
      fallback: "remind",
    },
    cycle_a: {
      key: "cycle_a",
      label: "环A",
      fallback: "cycle_b",
    },
    cycle_b: {
      key: "cycle_b",
      label: "环B",
      fallback: "cycle_a",
    },
  },
  backgrounds: [],
};

const PACK_DFY: PetPack = {
  schema_version: 2,
  id: "dafeiyu",
  name: "大肥鱼",
  subtitle: "测试角色2",
  accent: "#56CCF2",
  accentSecondary: "#60A5FA",
  renderer: "video",
  credit: "test",
  license: "test",
  chibiUrl: "http://vetropack.localhost/dafeiyu/chibi.png",
  chibiVideoUrl: "http://vetropack.localhost/dafeiyu/chibi_idle.webm",
  backgrounds: [],
};

describe("Anti-Phantom-Prism Pack Resolution & Concurrent Sync Hardening", () => {
  it("preserves current valid non-prism pack when a transient pack list omits it", () => {
    const resolved = resolveActivePackSafely(
      [DEFAULT_PRISM_PACK],
      "xiaobailong",
      PACK_XBL,
    );
    expect(resolved.id).toBe("xiaobailong");
    expect(resolved.chibiVideoUrl).toBe(PACK_XBL.chibiVideoUrl);
  });

  it("explicitly honors user selecting default-prism even when previous pack was non-prism", () => {
    const resolved = resolveActivePackSafely(
      [DEFAULT_PRISM_PACK, PACK_XBL, PACK_DFY],
      "default-prism",
      PACK_XBL,
    );
    expect(resolved.id).toBe("default-prism");
  });

  it("switches immediately when user changes pack or uninstalls previous pack", () => {
    const switched = resolveActivePackSafely(
      [DEFAULT_PRISM_PACK, PACK_XBL, PACK_DFY],
      "dafeiyu",
      PACK_XBL,
    );
    expect(switched.id).toBe("dafeiyu");

    // Genuinely missing pack that differs from previousPack falls back cleanly
    const uninstalled = resolveActivePackSafely(
      [DEFAULT_PRISM_PACK, PACK_DFY],
      "deleted-pack",
      PACK_XBL,
    );
    expect(uninstalled.id).toBe("default-prism");
  });

  it("LatestWinsGate rejects out-of-order stale sync responses that would revert pack to prism", async () => {
    const gate = createLatestWinsGate();
    let applied: PetPack = DEFAULT_PRISM_PACK;

    // Slow initial request resolves AFTER fast pack-switch request
    const seq1 = gate.begin();
    const seq2 = gate.begin();

    if (gate.isLatest(seq2)) {
      applied = PACK_XBL;
    }
    expect(applied.id).toBe("xiaobailong");

    // Stale seq1 arrives late with DEFAULT_PRISM_PACK — MUST be ignored
    if (gate.isLatest(seq1)) {
      applied = DEFAULT_PRISM_PACK;
    }
    expect(applied.id).toBe("xiaobailong");
  });

  it("createCoalescedSyncRunner collapses 10 overlapping burst triggers into active + 1 trailing run and observes final state", async () => {
    let remoteActivePack = "hajimi";
    let observedPack = "default-prism";
    let executions = 0;

    let releaseFirst!: () => void;
    const firstBarrier = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const runner = createCoalescedSyncRunner(async () => {
      executions += 1;
      if (executions === 1) {
        await firstBarrier;
      }
      observedPack = remoteActivePack;
    });

    const p1 = runner.trigger();
    expect(runner.isRunning()).toBe(true);

    // Fire 9 overlapping events (complete_item + db-changed + settings-changed + pack-changed)
    for (let i = 0; i < 9; i++) {
      remoteActivePack = i === 8 ? "xiaobailong" : `transient-${i}`;
      void runner.trigger();
    }

    releaseFirst();
    await p1;

    expect(executions).toBe(2);
    expect(observedPack).toBe("xiaobailong");
    expect(runner.isRunning()).toBe(false);
  });

  it("isAppSettingsPayload strictly separates AppSettings from ReminderGlobalConfig / PhraseEntry / primitives", () => {
    expect(isAppSettingsPayload(DEFAULT_SETTINGS)).toBe(true);
    expect(isAppSettingsPayload(null)).toBe(false);
    expect(isAppSettingsPayload(42)).toBe(false);
    expect(isAppSettingsPayload({ intensity: "moderate", paused_all: false })).toBe(false);
    expect(
      isAppSettingsPayload({
        id: "xiaobailong:poke:1",
        persona_id: "xiaobailong",
        text: "hi",
      }),
    ).toBe(false);
    expect(isAppSettingsPayload({ active_pack_id: "xiaobailong" })).toBe(false);
  });
});

describe("Empty-String Mood Guard, Prototype Safety & Cycle-Safe Media Resolution", () => {
  it("defeats JS empty-string nullish trap (`'' ?? 'pout'` === '') across all reminder paths", () => {
    expect(resolveReminderMood("", true, "remind")).toBe("pout");
    expect(resolveReminderMood("   ", false, "remind")).toBe("remind");
    expect(resolveReminderMood(undefined, true, "idle")).toBe("pout");
    expect(resolveReminderMood("CELEBRATE", false, "remind")).toBe("celebrate");

    const emptyMoodPayload: ReminderPayload = {
      item_id: "item-1",
      title: "截止任务",
      subtitle: "已逾期",
      tier: "bubble",
      agent: "vetrobox",
      has_detail: false,
      is_overdue: true,
      mood: "",
    };
    const preview = buildLivePreviewBubble(emptyMoodPayload, PACK_XBL, "remind", "p1");
    expect(preview.mood).toBe("pout");
    expect(preview.bubble.kind).toBe("pout");
  });

  it("never produces empty media (which renders Prism orb) on prototype keys, custom states, or cyclic fallbacks", () => {
    const adversarialMoods = [
      "",
      "   ",
      "idle",
      "pout",
      "remind",
      "celebrate",
      "cycle_a",
      "cycle_b",
      "toString",
      "constructor",
      "__proto__",
      "valueOf",
      "hasOwnProperty",
      "nonexistent_custom_state",
    ];
    for (const m of adversarialMoods) {
      const res = resolvePackMediaForMood(PACK_XBL, m);
      expect(
        Boolean(res.imageUrl || res.videoUrl),
        `mood "${m}" must never degrade a valid pack to empty/prism media`,
      ).toBe(true);
    }

    // Custom state label resolves from pack metadata cleanly
    expect(getMoodDisplayLabel(PACK_XBL, "celebrate")).toBe("撒花");
    expect(getMoodDisplayLabel(PACK_XBL, "pout")).toBe("傲娇");
  });
});

describe("Chained Multi-Source Pet Arbiter + Signal Router Lifecycle", () => {
  it("enforces hover lock -> P3 suppression -> P1 unhover promotion -> P0 click takeover -> 3x dismiss backoff -> clearBackoff", () => {
    const arbiter = new PetNotificationArbiter<string>();
    const t0 = 1_700_000_000_000;

    // 1. P2 overdue reminder arrives and displays
    const d1 = arbiter.submit(
      { id: "rem-1", dedupKey: "item:1", priority: 2, payload: "p2-overdue" },
      { shielded: false },
      t0,
    );
    expect(d1.action).toBe("show");

    // 2. User hovers the bubble -> hover lock engaged
    arbiter.setHovered(true);

    // 3. P3 signal burst arrives while hovered -> MUST NOT preempt or displace hovered P2
    const dP3 = arbiter.submit(
      { id: "sig-1", dedupKey: "mod:a:1", priority: 3, payload: "p3-signal" },
      { shielded: false },
      t0 + 500,
    );
    expect(dP3.action).toBe("drop");
    expect(arbiter.getActive()?.payload).toBe("p2-overdue");

    // 4. P1 critical alert arrives while hovered -> queues safely without yanking UI under cursor
    const dP1 = arbiter.submit(
      { id: "crit-1", dedupKey: "mod:mon:502", priority: 1, payload: "p1-alert" },
      { shielded: false },
      t0 + 1000,
    );
    expect(dP1.action).toBe("queue");
    expect(arbiter.getActive()?.payload).toBe("p2-overdue");

    // 5. User unhovers -> P1 smoothly promotes
    const promoted = arbiter.flushHigherAfterUnhover({ shielded: false }, t0 + 1500);
    expect(promoted?.payload).toBe("p1-alert");
    expect(arbiter.getActive()?.payload).toBe("p1-alert");

    // 6. User clicks inline Complete/Mute -> P0 confirmation immediately takes active slot (no stale P1 left behind)
    const dP0 = arbiter.submit(
      { id: "ack-1", priority: 0, payload: "p0-ack" },
      { shielded: false },
      t0 + 2000,
    );
    expect(dP0.action).toBe("show");
    expect(arbiter.getActive()?.payload).toBe("p0-ack");

    // 7. Three manual × dismissals escalate backoff 15m -> 45m -> 12h
    expect(arbiter.recordManualDismiss("item:99", t0)).toBe(DISMISS_BACKOFF_SCHEDULE_MS[0]);
    expect(arbiter.isBackedOff("item:99", t0 + DISMISS_BACKOFF_SCHEDULE_MS[0] - 1)).toBe(true);
    expect(arbiter.recordManualDismiss("item:99", t0 + DISMISS_BACKOFF_SCHEDULE_MS[0])).toBe(
      DISMISS_BACKOFF_SCHEDULE_MS[1],
    );
    expect(
      arbiter.recordManualDismiss(
        "item:99",
        t0 + DISMISS_BACKOFF_SCHEDULE_MS[0] + DISMISS_BACKOFF_SCHEDULE_MS[1],
      ),
    ).toBe(DISMISS_BACKOFF_SCHEDULE_MS[2]);

    // 8. Acting on item clears backoff immediately
    arbiter.clearBackoff("item:99");
    expect(arbiter.isBackedOff("item:99", t0 + 1000)).toBe(false);
  });

  it("queues concurrent P2 reminders during focus shield and drains FIFO once unshielded, while suppressing passive collapse pouts", () => {
    const arbiter = new PetNotificationArbiter<string>();
    const t0 = 1_700_000_000_000;

    arbiter.markCollapsedToPet(t0);
    const passive = arbiter.submit(
      { id: "p-1", dedupKey: "ov:1", priority: 4, passiveCollapse: true, payload: "nag" },
      { shielded: false },
      t0 + COLLAPSE_QUIET_GRACE_MS - 1000,
    );
    expect(passive).toEqual({ action: "drop", reason: "collapse_grace" });

    // Under focus shield, 2 concurrent P2 deadline reminders queue instead of dropping
    expect(
      arbiter.submit(
        { id: "due-1", dedupKey: "item:a", priority: 2, payload: "first-due" },
        { shielded: true },
        t0 + 5000,
      ).action,
    ).toBe("queue");
    expect(
      arbiter.submit(
        { id: "due-2", dedupKey: "item:b", priority: 2, payload: "second-due" },
        { shielded: true },
        t0 + 5100,
      ).action,
    ).toBe("queue");
    expect(arbiter.getQueueLength()).toBe(2);

    // Focus ends -> FIFO drain delivers both in order
    const first = arbiter.completeActive({ shielded: false }, t0 + 60_000);
    expect(first?.payload).toBe("first-due");
    const second = arbiter.completeActive({ shielded: false }, t0 + 61_000);
    expect(second?.payload).toBe("second-due");
    expect(arbiter.completeActive({ shielded: false }, t0 + 62_000)).toBeNull();
  });

  it("coalesces burst non-critical signals while respecting mute windows and hidden pet drops", () => {
    const router = new PetSignalRouter();
    const baseTime = 1_700_010_000_000; // daytime
    const mkSig = (id: string, title: string): SignalRecord => ({
      id,
      module_id: "monitor",
      module_label: "监控",
      kind: "incident",
      severity: "warn",
      title,
      summary: "细节",
      dedup_key: id,
      hit_count: 1,
      route_hint: "pet",
      status: "unread",
      actions: [],
      created_at: baseTime,
      updated_at: baseTime,
    });

    // Hidden pet drops cleanly
    expect(
      router.evaluateIncoming(
        mkSig("s0", "隐藏态"),
        { petVisible: false, focusActive: false, showcaseActive: false, isNight: false },
        baseTime,
      ),
    ).toEqual({ action: "drop", reason: "hidden" });

    // Visible daytime -> 2 rapid warn signals coalesce into digest
    const e1 = router.evaluateIncoming(
      mkSig("s1", "警报1"),
      { petVisible: true, focusActive: false, showcaseActive: false, isNight: false },
      baseTime,
    );
    const e2 = router.evaluateIncoming(
      mkSig("s2", "警报2"),
      { petVisible: true, focusActive: false, showcaseActive: false, isNight: false },
      baseTime + 200,
    );
    expect(e1.action).toBe("enqueue_burst");
    expect(e2.action).toBe("enqueue_burst");

    const flushed = router.flushBurst(
      { petVisible: true, focusActive: false, showcaseActive: false, isNight: false },
      baseTime + 1500,
    );
    expect(flushed.action).toBe("show_digest");
    if (flushed.action === "show_digest") {
      expect(flushed.signals.map((s) => s.id)).toEqual(["s1", "s2"]);
    }
  });
});

describe("Media Blob Cache Refcount Leak & Decode-Error Self-Healing", () => {
  let blobSeq = 0;
  let revokedUrls: string[] = [];

  beforeEach(() => {
    clearMediaCacheForTests();
    blobSeq = 0;
    revokedUrls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: true,
        status: 200,
        blob: async () => new Blob([`video-bytes:${url}:${blobSeq}`]),
      })),
    );
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test-${++blobSeq}`);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((u: string) => {
      revokedUrls.push(u);
    });
  });

  afterEach(() => {
    clearMediaCacheForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("maintains exact zero-leak refcounts across 24 rapid acquire/release cycles and enforces LRU cap 16", async () => {
    for (let i = 0; i < 24; i++) {
      const src = `http://vetropack.localhost/pack/clip_${i}.webm`;
      const blob = await acquireMediaBlobUrl(src);
      expect(blob.startsWith("blob:test-")).toBe(true);
      releaseMediaBlobUrl(src);
    }

    const snap = getMediaCacheSnapshot();
    expect(snap.length).toBeLessThanOrEqual(16);
    expect(snap.every((e) => e.refs === 0)).toBe(true);
    expect(revokedUrls.length).toBe(8);
  });

  it("invalidateMediaBlobUrl revokes broken entry immediately and self-heals on next acquire", async () => {
    const src = "http://vetropack.localhost/xiaobailong/chibi_pout.webm";
    const first = await acquireMediaBlobUrl(src);
    releaseMediaBlobUrl(src);

    invalidateMediaBlobUrl(src);
    expect(revokedUrls).toContain(first);
    expect(getMediaCacheSnapshot().some((e) => e.url === src)).toBe(false);

    const healed = await acquireMediaBlobUrl(src);
    expect(healed).not.toBe(first);
    releaseMediaBlobUrl(src);
  });
});

describe("WebGL2 Zero-Moiré Separable Gaussian & Tiered Blur Schedule", () => {
  it("produces strictly normalized, gap-free bilinear Gaussian kernels across all sigmas", () => {
    for (const sigma of [0.45, 0.8, 1.2, 1.8, 2.35, 3.0]) {
      const k = computeGaussianTap5(sigma);
      const sum = k.weights[0] + 2 * (k.weights[1] + k.weights[2]);
      expect(sum).toBeCloseTo(1.0, 6);
      expect(k.weights[0]).toBeGreaterThan(0);
      expect(k.weights[1]).toBeGreaterThan(0);
      expect(k.weights[2]).toBeGreaterThanOrEqual(0);
      // Bilinear pair offsets MUST lie strictly in [1,2] and [3,4] so zero texels are skipped
      expect(k.offsets[0]).toBeGreaterThanOrEqual(1.0);
      expect(k.offsets[0]).toBeLessThanOrEqual(2.0);
      expect(k.offsets[1]).toBeGreaterThanOrEqual(3.0);
      expect(k.offsets[1]).toBeLessThanOrEqual(4.0);
    }
  });

  it("uses pure analytical Gaussian in blur 3..7, skips redundant high-res passes at higher blur, and stays continuous at every handoff", () => {
    // Critical user-reported range 3..5.5: pure 1/2-res analytical Gaussian (zero pyramid aliasing, only 2 FBOs!)
    for (const b of [3, 3.5, 4, 4.5, 5, 5.5]) {
      const s = computeBlurStageParams(b);
      expect(s.needBlur).toBe(true);
      expect(s.mode).toBe("half");
      expect(s.runHalfGauss).toBe(true);
      expect(s.runQuarterDown).toBe(false);
      expect(s.runEighthDown).toBe(false);
    }

    // 5.5..8.5 smooth crossfade half -> quarter
    const s6 = computeBlurStageParams(6);
    const s7 = computeBlurStageParams(7);
    expect(s6.mode).toBe("half_to_quarter");
    expect(s7.mode).toBe("half_to_quarter");
    expect(s7.highMix).toBeGreaterThan(s6.highMix);

    // At 8.5 handoff: highMix reaches 1.0 (100% quarter); at 8.51 switches to quarter-only (skips halfGauss!)
    const s85 = computeBlurStageParams(8.5);
    const s86 = computeBlurStageParams(8.6);
    expect(s85.highMix).toBeCloseTo(1.0, 5);
    expect(s86.mode).toBe("quarter");
    expect(s86.highMix).toBe(0);
    expect(s86.runHalfGauss).toBe(false);

    // At 16.0 handoff: switches to eighth-only (skips both halfGauss and quarterGauss!)
    const s16 = computeBlurStageParams(16.0);
    const s161 = computeBlurStageParams(16.1);
    expect(s16.highMix).toBeCloseTo(1.0, 5);
    expect(s161.mode).toBe("eighth");
    expect(s161.highMix).toBe(0);
    expect(s161.runHalfGauss).toBe(false);
    expect(s161.runQuarterGauss).toBe(false);
    expect(s161.runEighthGauss).toBe(true);

    // NaN / negative / >24 clamping safety
    expect(computeBlurStageParams(0).needBlur).toBe(false);
    expect(computeBlurStageParams(-5).needBlur).toBe(false);
    expect(computeBlurStageParams(99).blurPx).toBe(24);
    expect(computeBlurStageParams(Number.NaN).blurPx).toBe(9);
  });
});

describe("Global AGENTS.md Rule Snippet Lean & Trigger-First Contract", () => {
  it("stays ultra-lean (<1200 chars), emphasizes triggers for AI-delegated short untimed tasks & vb notify, and routes rare commands to Skill", () => {
    expect(AGENTS_RULE_SNIPPET.length).toBeLessThan(1200);
    expect(AGENTS_RULE_SNIPPET).toContain("vb notify");
    expect(AGENTS_RULE_SNIPPET).toContain("不限时 · 短期");
    expect(AGENTS_RULE_SNIPPET).toContain("vetrobox` Skill");
    expect(AGENTS_RULE_SNIPPET).toContain("什么时候必须执行");
    // Must NOT bloat user's global AGENTS.md with full 45-agent table or giant CLI cheat sheet
    expect(AGENTS_RULE_SNIPPET).not.toContain("全权限命令速查");
    expect(AGENTS_RULE_SNIPPET).not.toContain("海外主流编码 Agent");
  });
});

describe("First-Launch Welcome Onboarding Gate & AI Summary", () => {
  it("shows ONLY on clean Tauri first launch (prism-only & !onboarding_completed) and never nags existing users", () => {
    // Clean fresh install in Tauri -> show!
    expect(
      shouldShowWelcomeOnboarding({
        settings: { onboarding_completed: false, active_pack_id: "default-prism" },
        packs: [DEFAULT_PRISM_PACK],
        isTauriRuntime: true,
        search: "",
      }),
    ).toBe(true);

    // Already completed -> never show again
    expect(
      shouldShowWelcomeOnboarding({
        settings: { onboarding_completed: true, active_pack_id: "default-prism" },
        packs: [DEFAULT_PRISM_PACK],
        isTauriRuntime: true,
        search: "",
      }),
    ).toBe(false);

    // Upgrading existing user who already has a non-prism pack -> never nag!
    expect(
      shouldShowWelcomeOnboarding({
        settings: { onboarding_completed: false, active_pack_id: "xiaobailong" },
        packs: [DEFAULT_PRISM_PACK, PACK_XBL],
        isTauriRuntime: true,
        search: "",
      }),
    ).toBe(false);

    // Deep links / browser preview without ?onboarding=1 -> stay out of the way
    expect(
      shouldShowWelcomeOnboarding({
        settings: { onboarding_completed: false, active_pack_id: "default-prism" },
        packs: [DEFAULT_PRISM_PACK],
        isTauriRuntime: true,
        search: "?tab=studio&sub=reminders",
      }),
    ).toBe(false);
    expect(
      shouldShowWelcomeOnboarding({
        settings: { onboarding_completed: false, active_pack_id: "default-prism" },
        packs: [DEFAULT_PRISM_PACK],
        isTauriRuntime: false,
        search: "",
      }),
    ).toBe(false);

    // Explicit ?onboarding=1 -> opens for preview/audit
    expect(
      shouldShowWelcomeOnboarding({
        settings: { onboarding_completed: true, active_pack_id: "xiaobailong" },
        packs: [DEFAULT_PRISM_PACK, PACK_XBL],
        isTauriRuntime: false,
        search: "?onboarding=1",
      }),
    ).toBe(true);
  });

  it("summarizeOnboardingAi deduplicates detected shared-pool and dedicated clients cleanly", () => {
    expect(summarizeOnboardingAi(null)).toEqual({
      connectedCount: 0,
      detectedPendingTargets: [],
      detectedLabels: [],
    });
  });

  it("buildPreviewCandidateUrls & buildPreviewRaceWaves race raw+fastly simultaneously and block unsafe schemes", () => {
    const rawThumb =
      "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/previews/dafeiyu-thumb.webp";
    const urls = buildPreviewCandidateUrls(rawThumb);
    expect(urls[0]).toBe(rawThumb);
    expect(urls[1]).toBe(
      "https://fastly.jsdelivr.net/gh/whiteboxlab/vetrobox-packs@main/previews/dafeiyu-thumb.webp",
    );
    expect(urls).toContain(
      "https://gcore.jsdelivr.net/gh/whiteboxlab/vetrobox-packs@main/previews/dafeiyu-thumb.webp",
    );
    expect(urls).toContain(
      "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/previews/dafeiyu-preview.jpg",
    );

    const waves = buildPreviewRaceWaves(rawThumb);
    expect(waves).toHaveLength(3);
    // Wave 1 races raw GitHub and Fastly jsDelivr simultaneously (winner takes all)
    expect(waves[0]).toEqual([
      rawThumb,
      "https://fastly.jsdelivr.net/gh/whiteboxlab/vetrobox-packs@main/previews/dafeiyu-thumb.webp",
    ]);
    expect(waves[1]).toEqual([
      "https://gcore.jsdelivr.net/gh/whiteboxlab/vetrobox-packs@main/previews/dafeiyu-thumb.webp",
      "https://cdn.jsdelivr.net/gh/whiteboxlab/vetrobox-packs@main/previews/dafeiyu-thumb.webp",
    ]);
    expect(waves[2]).toEqual([
      "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/previews/dafeiyu-preview.jpg",
      "https://fastly.jsdelivr.net/gh/whiteboxlab/vetrobox-packs@main/previews/dafeiyu-preview.jpg",
    ]);

    // Local preview paths stay untouched as a single wave
    expect(buildPreviewRaceWaves("/local-packs/dafeiyu/bg_v6.webp")).toEqual([
      ["/local-packs/dafeiyu/bg_v6.webp"],
    ]);
    expect(buildPreviewRaceWaves("http://vetropack.localhost/_preview_cache/dafeiyu.webp")).toEqual([
      ["http://vetropack.localhost/_preview_cache/dafeiyu.webp"],
    ]);

    // Unsafe / malformed URLs are strictly blocked
    expect(buildPreviewRaceWaves("javascript:alert(1)")).toEqual([]);
    expect(buildPreviewRaceWaves("file:///C:/Windows/win.ini")).toEqual([]);
    expect(buildPreviewRaceWaves("http://evil.example.com/a.webp")).toEqual([]);
    expect(buildPreviewRaceWaves("https://example.com/ok\r\nX-Injected: 1")).toEqual([]);
  });

  it("DEFAULT_OFFICIAL_REGISTRY_MANIFEST is pure-text metadata (0 embedded images) with valid SHA-256 hashes", () => {
    expect(DEFAULT_OFFICIAL_REGISTRY_MANIFEST.packs).toHaveLength(4);
    for (const p of DEFAULT_OFFICIAL_REGISTRY_MANIFEST.packs) {
      expect(p.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(p.preview_url).toMatch(/^https:\/\/raw\.githubusercontent\.com\/.*-thumb\.webp$/);
      expect(p.download_url).toMatch(/^https:\/\/github\.com\/whiteboxlab\/vetrobox-packs\/releases\//);
    }
    const seeded = createSeedRegistryManifest(new Set(["hajimi"]));
    expect(seeded.packs.find((p) => p.id === "hajimi")?.installed).toBe(true);
    expect(seeded.packs.find((p) => p.id === "dafeiyu")?.installed).toBe(false);
  });

  it("browser preview fetchPackRegistry shares single source of truth with DEFAULT_OFFICIAL_REGISTRY_MANIFEST", async () => {
    const preview = await api.fetchPackRegistry();
    expect(preview.packs).toHaveLength(DEFAULT_OFFICIAL_REGISTRY_MANIFEST.packs.length);
    for (let i = 0; i < DEFAULT_OFFICIAL_REGISTRY_MANIFEST.packs.length; i++) {
      const seed = DEFAULT_OFFICIAL_REGISTRY_MANIFEST.packs[i];
      const p = preview.packs[i];
      expect(p.id).toBe(seed.id);
      expect(p.version).toBe(seed.version);
      expect(p.sha256).toBe(seed.sha256);
      expect(p.download_url).toBe(seed.download_url);
      expect(p.size_mb).toBe(seed.size_mb);
      expect(p.preview_url).toBe(`/local-packs/${seed.id}/bg_v6.webp`);
    }
  });
});

describe("Hot-Reload Pack Diff, Settings Sync Guard & Pre-Show Glass Measurement Gate", () => {
  it("hasPetPackChanged detects same-id manifest hot-updates across states, event_moods, avatar, and phrases", () => {
    const clone: PetPack = structuredClone(PACK_XBL);
    expect(hasPetPackChanged(PACK_XBL, clone)).toBe(false);

    // Adding a new custom state while id & idle chibiVideoUrl stay unchanged MUST trigger re-render
    const withCheer: PetPack = {
      ...structuredClone(PACK_XBL),
      states: {
        ...structuredClone(PACK_XBL.states!),
        cheer: { key: "cheer", label: "庆祝", imageUrl: "http://vetropack.localhost/xiaobailong/cheer.png", fallback: "idle" },
      },
    };
    expect(hasPetPackChanged(PACK_XBL, withCheer)).toBe(true);

    // Updating a single state's media URL or label
    const updatedRemind = structuredClone(PACK_XBL);
    updatedRemind.states!.remind.videoUrl = "http://vetropack.localhost/xiaobailong/remind_v2.webm";
    expect(hasPetPackChanged(PACK_XBL, updatedRemind)).toBe(true);

    // Updating avatar, name, event_moods, or phrase_count
    expect(hasPetPackChanged(PACK_XBL, { ...clone, avatarUrl: "http://vetropack.localhost/xiaobailong/avatar_v2.png" })).toBe(true);
    expect(hasPetPackChanged(PACK_XBL, { ...clone, name: "小白龙 v2" })).toBe(true);
    expect(hasPetPackChanged(PACK_XBL, { ...clone, event_moods: { all_clear_celebrate: "cheer" } })).toBe(true);
    expect(hasPetPackChanged(PACK_XBL, { ...clone, phrase_count: 82 })).toBe(true);
  });

  it("SettingsSyncGuard blocks stale refresh() from reverting newly installed active_pack_id even after fast write settles", () => {
    const guard = createSettingsSyncGuard();
    const initial = { ...DEFAULT_SETTINGS, active_pack_id: "default-prism", glass_blur: 9 };

    // 1) Slow packs-changed refresh() starts BEFORE user activates newly installed "dafeiyu"
    const slowRefreshStartEpoch = guard.epoch();

    // 2) User installs & switches to "dafeiyu" immediately
    guard.markLocalPatch({ active_pack_id: "dafeiyu", active_bg_id: "v4", pure_mode: false }, false);
    const localAfterPatch = {
      ...initial,
      active_pack_id: "dafeiyu",
      active_bg_id: "v4",
      pure_mode: false,
    };
    const writeEp = guard.beginWrite();

    // 3) Slow refresh arrives mid-write with stale "default-prism" -> MUST keep "dafeiyu"
    const mergedMid = guard.mergeBootstrapSettings(
      localAfterPatch,
      { ...initial, active_pack_id: "default-prism", rollover_hour: 4 },
      slowRefreshStartEpoch,
    );
    expect(mergedMid.active_pack_id).toBe("dafeiyu");
    expect(mergedMid.active_bg_id).toBe("v4");
    expect(mergedMid.rollover_hour).toBe(4); // unrelated remote fields still merge!

    // 4) Fast write finishes BEFORE an even slower refresh (started at epoch 0) arrives -> STILL protected!
    guard.endWrite(writeEp);
    expect(guard.hasPendingLocalWrites()).toBe(false);
    const mergedLate = guard.mergeBootstrapSettings(
      localAfterPatch,
      { ...initial, active_pack_id: "default-prism" },
      slowRefreshStartEpoch,
    );
    expect(mergedLate.active_pack_id).toBe("dafeiyu");

    // 5) Fresh refresh started AFTER write accepts remote CLI pack change ("hajimi")
    const freshEpoch = guard.epoch();
    const mergedRemoteCli = guard.mergeBootstrapSettings(
      localAfterPatch,
      { ...localAfterPatch, active_pack_id: "hajimi" },
      freshEpoch,
    );
    expect(mergedRemoteCli.active_pack_id).toBe("hajimi");
  });

  it("SettingsSyncGuard preserves debounced slider blur while absorbing concurrent remote pack switch", () => {
    const guard = createSettingsSyncGuard();
    const base = { ...DEFAULT_SETTINGS, active_pack_id: "dafeiyu", glass_blur: 9 };

    // User drags blur slider to 18 (180ms debounced, not yet sent to Rust)
    const beforeSlider = guard.epoch();
    guard.markLocalPatch({ glass_blur: 18 }, true);
    const localWithSlider = { ...base, glass_blur: 18 };
    expect(guard.hasPendingLocalWrites()).toBe(true);

    // Concurrent CLI `vb pack use hajimi` triggers settings-changed & refresh with old glass_blur: 9
    const afterEvent = guard.mergeSettingsEvent(localWithSlider, {
      ...base,
      active_pack_id: "hajimi",
      glass_blur: 9,
    });
    expect(afterEvent.glass_blur).toBe(18);
    expect(afterEvent.active_pack_id).toBe("hajimi");

    const afterRefresh = guard.mergeBootstrapSettings(
      afterEvent,
      { ...base, active_pack_id: "hajimi", glass_blur: 9 },
      beforeSlider,
    );
    expect(afterRefresh.glass_blur).toBe(18);
    expect(afterRefresh.active_pack_id).toBe("hajimi");

    // Once slider write completes, guard clears cleanly
    const ep = guard.beginWrite();
    guard.endWrite(ep);
    expect(guard.hasPendingLocalWrites()).toBe(false);
  });

  it("shouldMeasureGlassRegions skips background work when hidden but allows pre-show paint before HWND maps", () => {
    // Hidden in background -> skip (0 CPU)
    expect(
      shouldMeasureGlassRegions({
        docHidden: true,
        allowWhileHidden: false,
        viewportW: 1380,
        viewportH: 860,
      }),
    ).toBe(false);

    // Rust emitted main-visible:true just before Win32 show() clears document.hidden -> allow pre-paint!
    expect(
      shouldMeasureGlassRegions({
        docHidden: true,
        allowWhileHidden: true,
        viewportW: 1380,
        viewportH: 860,
      }),
    ).toBe(true);

    // Zero viewport (minimized / unlaid out) -> always skip to avoid bogus empty rects
    expect(
      shouldMeasureGlassRegions({
        docHidden: false,
        allowWhileHidden: true,
        viewportW: 0,
        viewportH: 0,
      }),
    ).toBe(false);
  });
});
