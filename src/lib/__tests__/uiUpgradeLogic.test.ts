import { beforeEach, describe, expect, it } from "vitest";
import {
  computeSessionElapsedSec,
  findFocusSessionForItem,
  formatElapsedHuman,
  formatStopwatch,
  isSessionPaused,
  normalizeActiveFocuses,
  pickPrimaryFocusSession,
} from "../timerLogic";
import { getAiClientTier, groupAiClients, hasConnectedAi, sortAiClients } from "../aiClientSort";
import { buildCopyPreviewSnippet } from "../../components/CopyPromptButton";
import { api } from "../api";
import type { AiClientStatus, FocusSession } from "../types";

function makeSession(overrides: Partial<FocusSession> = {}): FocusSession {
  return {
    id: overrides.id ?? "fs-1",
    item_id: overrides.item_id !== undefined ? overrides.item_id : "item-1",
    occurrence_id: overrides.occurrence_id ?? null,
    mode: overrides.mode ?? "stopwatch",
    target_min: overrides.target_min ?? null,
    started_at: overrides.started_at ?? 1_000_000,
    ended_at: overrides.ended_at !== undefined ? overrides.ended_at : null,
    paused_at: overrides.paused_at !== undefined ? overrides.paused_at : null,
    paused_total_ms: overrides.paused_total_ms ?? 0,
    elapsed_sec: overrides.elapsed_sec ?? 0,
    completed: overrides.completed ?? false,
    note: overrides.note ?? null,
  };
}

describe("timerLogic (parallel focus sessions adversarial)", () => {
  it("computes running, paused, and ended elapsed seconds accurately", () => {
    const running = makeSession({ started_at: 100_000, paused_total_ms: 15_000 });
    expect(isSessionPaused(running)).toBe(false);
    expect(computeSessionElapsedSec(running, 200_000)).toBe(85);

    const paused = makeSession({
      started_at: 100_000,
      paused_at: 160_000,
      paused_total_ms: 10_000,
    });
    expect(isSessionPaused(paused)).toBe(true);
    // Advancing wall clock while paused MUST NOT advance elapsed_sec
    expect(computeSessionElapsedSec(paused, 160_000)).toBe(50);
    expect(computeSessionElapsedSec(paused, 999_999)).toBe(50);

    const ended = makeSession({
      started_at: 100_000,
      ended_at: 200_000,
      elapsed_sec: 42,
    });
    expect(isSessionPaused(ended)).toBe(false);
    expect(computeSessionElapsedSec(ended, 999_999)).toBe(42);
  });

  it("clamps clock skew, future started_at, NaN and negative paused_total_ms safely to >= 0", () => {
    const future = makeSession({ started_at: 500_000 });
    expect(computeSessionElapsedSec(future, 100_000)).toBe(0);

    const overPaused = makeSession({ started_at: 100_000, paused_total_ms: 999_999 });
    expect(computeSessionElapsedSec(overPaused, 200_000)).toBe(0);

    const badNums = makeSession({
      started_at: Number.NaN,
      paused_total_ms: -5000,
      elapsed_sec: 12,
    });
    expect(computeSessionElapsedSec(badNums, 200_000)).toBe(12);
  });

  it("formats stopwatch and human durations across boundaries", () => {
    expect(formatStopwatch(0)).toBe("00:00");
    expect(formatStopwatch(59)).toBe("00:59");
    expect(formatStopwatch(60)).toBe("01:00");
    expect(formatStopwatch(3599)).toBe("59:59");
    expect(formatStopwatch(3600)).toBe("1:00:00");
    expect(formatStopwatch(-12)).toBe("00:00");
    expect(formatStopwatch(Number.NaN)).toBe("00:00");

    expect(formatElapsedHuman(0)).toBe("0 秒");
    expect(formatElapsedHuman(59)).toBe("59 秒");
    expect(formatElapsedHuman(60)).toBe("1 分钟");
    expect(formatElapsedHuman(3600)).toBe("1 小时");
    expect(formatElapsedHuman(3660)).toBe("1 小时 1 分钟");
  });

  it("normalizes, deduplicates, filters ended, and orders parallel focus sessions", () => {
    const s1 = makeSession({ id: "b", started_at: 2000, item_id: "i2" });
    const s2 = makeSession({ id: "a", started_at: 1000, item_id: "i1" });
    const dup = makeSession({ id: "a", started_at: 1000, item_id: "i1" });
    const ended = makeSession({ id: "c", started_at: 500, ended_at: 900, item_id: "i3" });

    const norm = normalizeActiveFocuses([s1, s2, dup, ended], s1);
    expect(norm.map((s) => s.id)).toEqual(["a", "b"]);

    // Legacy fallback when active_focus_sessions is absent
    expect(normalizeActiveFocuses(undefined, s1).map((s) => s.id)).toEqual(["b"]);
    expect(normalizeActiveFocuses([], s1)).toEqual([]);
  });

  it("picks primary focus session respecting preferred ID and running priority", () => {
    const pausedOld = makeSession({ id: "s1", started_at: 1000, paused_at: 1500 });
    const runningMid = makeSession({ id: "s2", started_at: 2000, paused_at: null });
    const pausedNew = makeSession({ id: "s3", started_at: 3000, paused_at: 3500 });
    const list = [pausedOld, runningMid, pausedNew];

    expect(pickPrimaryFocusSession(list, "s1")?.id).toBe("s1");
    // Missing preferred ID falls back to latest running session
    expect(pickPrimaryFocusSession(list, "gone")?.id).toBe("s2");
    // All paused falls back to latest started
    expect(pickPrimaryFocusSession([pausedOld, pausedNew], null)?.id).toBe("s3");
    expect(pickPrimaryFocusSession([], null)).toBeNull();
  });

  it("finds active focus session by item ID and ignores ended sessions", () => {
    const active = makeSession({ id: "s1", item_id: "item-a" });
    const ended = makeSession({ id: "s2", item_id: "item-b", ended_at: 9000 });
    expect(findFocusSessionForItem([active, ended], "item-a")?.id).toBe("s1");
    expect(findFocusSessionForItem([active, ended], "item-b")).toBeNull();
    expect(findFocusSessionForItem([active], null)).toBeNull();
  });
});

describe("aiClientSort (3-tier ordering adversarial)", () => {
  const mk = (
    id: string,
    name: string,
    opts: Partial<AiClientStatus> = {},
  ): AiClientStatus => ({
    id,
    name,
    category: opts.category ?? "global",
    detected: opts.detected ?? false,
    installed: opts.installed ?? false,
    up_to_date: opts.up_to_date ?? false,
    skill_path: `~/.${id}/skills/vetrobox/SKILL.md`,
  });

  it("sorts strictly Connected -> Detected -> Undetected regardless of input order", () => {
    const input = [
      mk("undet-a", "Zed", { detected: false, installed: false }),
      mk("det-b", "Codex", { detected: true, installed: false }),
      mk("conn-ok", "Claude Code", { detected: true, installed: true, up_to_date: true }),
      mk("conn-stale", "Antigravity", {
        category: "universal",
        detected: true,
        installed: true,
        up_to_date: false,
      }),
      mk("det-dom", "WorkBuddy", {
        category: "domestic",
        detected: true,
        installed: false,
      }),
      mk("conn-only", "Custom Tool", {
        category: "custom",
        detected: false,
        installed: true,
        up_to_date: true,
      }),
    ];

    const grouped = groupAiClients(input);
    expect(grouped.connected.map((c) => c.id)).toEqual([
      "conn-stale",
      "conn-ok",
      "conn-only",
    ]);
    expect(grouped.detected.map((c) => c.id)).toEqual(["det-b", "det-dom"]);
    expect(grouped.undetected.map((c) => c.id)).toEqual(["undet-a"]);

    const sorted = sortAiClients(input);
    expect(sorted.map((c) => getAiClientTier(c))).toEqual([
      "connected",
      "connected",
      "connected",
      "detected",
      "detected",
      "undetected",
    ]);
  });

  it("treats any single installed client or shared pool as connected", () => {
    const mkPool = (installed: boolean) => ({
      id: "agents",
      skill_path: "~/.agents/skills/vetrobox/SKILL.md",
      installed,
      up_to_date: installed,
      detected_count: 1,
      total_count: 28,
      members: [],
      legacy_duplicates: [],
    });

    expect(hasConnectedAi(null)).toBe(false);
    expect(hasConnectedAi(undefined)).toBe(false);
    expect(hasConnectedAi({ clients: [], shared_pool: undefined })).toBe(false);
    expect(
      hasConnectedAi({
        clients: [mk("codex", "Codex", { detected: true, installed: false })],
        shared_pool: mkPool(false),
      }),
    ).toBe(false);
    // Shared pool installed alone counts as connected
    expect(
      hasConnectedAi({
        clients: [],
        shared_pool: mkPool(true),
      }),
    ).toBe(true);
    // A single dedicated-directory client installed counts as connected
    expect(
      hasConnectedAi({
        clients: [
          mk("cursor", "Cursor", { detected: true, installed: false }),
          mk("claude", "Claude Code", { detected: true, installed: true }),
        ],
        shared_pool: mkPool(false),
      }),
    ).toBe(true);
  });
});

describe("CopyPromptButton preview snippet", () => {
  it("normalizes CRLF and truncates by lines and chars cleanly", () => {
    expect(buildCopyPreviewSnippet("   \r\n  ")).toBe("");
    const multi = "line1\r\nline2\r\nline3\r\nline4\r\nline5\r\nline6";
    expect(buildCopyPreviewSnippet(multi, 3, 200)).toBe("line1\nline2\nline3\n…");
    const longSingle = "a".repeat(300);
    const out = buildCopyPreviewSnippet(longSingle, 5, 40);
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(41);
  });
});

describe("Preview API: Task E Demo Isolation & Parallel Focus Settlement", () => {
  beforeEach(() => {
    // Ensure fresh preview store state between tests
    if (typeof globalThis.localStorage !== "undefined") {
      globalThis.localStorage.clear();
    }
  });

  it("strictly isolates demo data by internal is_demo flag, never deleting real #demo-tagged items", async () => {
    await api.seedDemoData();
    // Create a REAL task explicitly tagged with "demo"
    const realWithDemoTag = await api.createItem({
      title: "真实任务：排查 demo 环境证书",
      time_kind: "todo",
      tags: ["demo", "ops"],
      source: { agent: "manual" },
    });
    const realIdea = await api.createIdea({
      content: "真实灵感：不要被清掉",
      tags: ["demo"],
    });

    // Mutate one demo item to REMOVE its #demo tag (adversarial: user edited tags on a demo item)
    const beforeBoot = await api.getBootstrap();
    const aDemoItem = beforeBoot.items.find((i) => i.is_demo && !i.is_daily);
    expect(aDemoItem).toBeTruthy();
    await api.updateItem(aDemoItem!.id, { tags: ["personal"] });

    const preview = await api.previewDemoData();
    expect(preview.real_items).toBeGreaterThanOrEqual(1);
    expect(preview.real_ideas).toBeGreaterThanOrEqual(1);
    expect(preview.demo_items).toBeGreaterThan(0);

    const cleared = await api.clearDemoDataDetailed();
    expect(cleared.removed_items).toBe(preview.demo_items);
    expect(cleared.preserved_real_items).toBe(preview.real_items);
    expect(cleared.preserved_real_ideas).toBe(preview.real_ideas);

    const afterBoot = await api.getBootstrap();
    // All demo items (including the one whose #demo tag was removed!) must be GONE
    expect(afterBoot.items.some((i) => i.is_demo)).toBe(false);
    expect(afterBoot.items.some((i) => i.id === aDemoItem!.id)).toBe(false);
    // The real item carrying #demo tag & real idea MUST remain intact
    expect(afterBoot.items.some((i) => i.id === realWithDemoTag.id)).toBe(true);
    expect((afterBoot.ideas ?? []).some((i) => i.id === realIdea.id)).toBe(true);
  });

  it("supports parallel focus sessions, independent pause/resume, and auto-settles only completed task", async () => {
    const a = await api.createItem({ title: "并行任务 A", time_kind: "todo" });
    const b = await api.createItem({ title: "并行任务 B", time_kind: "todo" });

    const sA = await api.startFocus(a.id, "stopwatch", null);
    const sA2 = await api.startFocus(a.id, "stopwatch", null);
    expect(sA2.id).toBe(sA.id); // idempotent on same item

    const sB = await api.startFocus(b.id, "stopwatch", null);
    expect(sB.id).not.toBe(sA.id);

    const active2 = await api.listActiveFocus();
    expect(active2.map((s) => s.item_id)).toEqual(expect.arrayContaining([a.id, b.id]));

    // Pause A; B remains running
    const pausedA = await api.pauseFocus(sA.id);
    expect(pausedA.paused_at).not.toBeNull();
    const afterPause = await api.listActiveFocus();
    const bState = afterPause.find((s) => s.id === sB.id);
    expect(bState?.paused_at).toBeNull();

    // Resume A
    const resumedA = await api.resumeFocus(sA.id);
    expect(resumedA.paused_at).toBeNull();

    // Completing task A auto-ends ONLY A's focus session, leaving B running
    await api.completeItem(a.id);
    const afterCompleteA = await api.listActiveFocus();
    expect(afterCompleteA.some((s) => s.item_id === a.id)).toBe(false);
    expect(afterCompleteA.some((s) => s.item_id === b.id)).toBe(true);

    // Stop B cleanly
    await api.stopFocus(true, undefined, 120, sB.id);
    const afterStopB = await api.listActiveFocus();
    expect(afterStopB.some((s) => s.id === sB.id)).toBe(false);
  });
});
