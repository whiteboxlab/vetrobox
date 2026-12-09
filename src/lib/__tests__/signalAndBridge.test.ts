import { describe, expect, it, vi } from "vitest";
import {
  buildEmbedUrl,
  buildRpcReply,
  computePanelAlpha,
  dispatchBridgeRpc,
  extractForwardedHotkey,
  isSafeExternalUrl,
  isSafeLoopbackUrl,
  normalizeRpcRequest,
  resolveOutboundTargetOrigin,
  resolveSurfaceKind,
  sanitizeBundleEntry,
  sanitizeCreateItemRpcInput,
  sanitizeSignalRpcInput,
  sanitizeWidgetRpcInput,
  updateLruPool,
  verifyInboundBridgeMessage,
} from "../bridgeProtocol";
import {
  canonicalSignalDedupKey,
  computeOffHomePending,
  CRITICAL_DEDUP_COOLDOWN_MS,
  isNightSleepHour,
  NON_CRITICAL_COOLDOWN_MS,
  PetSignalRouter,
  type SignalWithSnooze,
} from "../signalRouter";
import type { Item, ModuleRecord, PulseWidget, RolloverSummary } from "../types";

function makeModule(
  id: string,
  kind: "bundle" | "local_app" | "headless" = "local_app",
  overrides: Partial<ModuleRecord> = {},
): ModuleRecord {
  const port = 3800 + (id.charCodeAt(id.length - 1) % 50);
  return {
    id,
    source: "local_link",
    manifest_path: `./examples/${id}/module.json`,
    manifest: {
      schema_version: 1,
      id,
      name: `模块 ${id}`,
      version: "0.1.0",
      kind,
      surface:
        kind === "local_app"
          ? { type: "local_app", url: `http://127.0.0.1:${port}`, transparent: true }
          : kind === "bundle"
            ? { type: "bundle", entry: "index.html", transparent: true }
            : null,
      permissions: { signals: true, pulse: true, items_write: true, pet_bubble: true },
    },
    enabled: true,
    nav_order: 10,
    notify_level: "pet",
    granted_perms: { signals: true, pulse: true, items_write: true, pet_bubble: true },
    installed_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    ...overrides,
  };
}

function makeSignal(overrides: Partial<SignalWithSnooze> = {}): SignalWithSnooze {
  return {
    id: `sig-${Math.random().toString(36).slice(2, 8)}`,
    module_id: "service-monitor",
    module_label: "应用监控",
    dedup_key: "default-key",
    hit_count: 1,
    kind: "decision",
    severity: "warn",
    route_hint: "pet",
    title: "客户工单待回复",
    summary: "需要确认工单处理方案",
    metric: null,
    actions: [],
    linked_item_id: null,
    status: "unread",
    snoozed_until: null,
    expires_at: null,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    ...overrides,
  };
}

function makeItem(overrides: Partial<Item> = {}): Item {
  return {
    id: "item-1",
    title: "检查 TLS 证书",
    time_kind: "todo",
    effort: "short",
    status: "overdue",
    priority: "high",
    color_tag: "amber",
    tags: [],
    is_daily: false,
    reminder_tier: "bubble",
    remind_before_min: 15,
    source: { agent: "manual" },
    has_detail: false,
    version: 1,
    device_id: "test",
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    ...overrides,
  };
}

// ============================================================================
// 1. Desktop Pet 4-Gate Signal Router & Night Sleep Boundaries
// ============================================================================
describe("PetSignalRouter 4-gate anti-noise guardrails", () => {
  it("enforces exact night sleep boundaries: 00:59 & 06:00 allowed, 01:00–05:59 blocked", () => {
    expect(isNightSleepHour(new Date(2026, 11, 9, 0, 59, 59))).toBe(false);
    expect(isNightSleepHour(new Date(2026, 11, 9, 1, 0, 0))).toBe(true);
    expect(isNightSleepHour(new Date(2026, 11, 9, 3, 30, 0))).toBe(true);
    expect(isNightSleepHour(new Date(2026, 11, 9, 5, 59, 59))).toBe(true);
    expect(isNightSleepHour(new Date(2026, 11, 9, 6, 0, 0))).toBe(false);
  });

  it("shields info & warn during Focus, Night, and Showcase, while letting critical break through", () => {
    const t0 = new Date(2026, 11, 9, 14, 0, 0).getTime();
    const tNight = new Date(2026, 11, 9, 2, 15, 0).getTime();

    const shields = [
      { label: "focus", now: t0, ctx: { petVisible: true, focusActive: true, showcaseActive: false } },
      { label: "night", now: tNight, ctx: { petVisible: true, focusActive: false, showcaseActive: false } },
      { label: "showcase", now: t0, ctx: { petVisible: true, focusActive: false, showcaseActive: true } },
    ];

    for (const s of shields) {
      const router = new PetSignalRouter();
      const infoSig = makeSignal({ severity: "info", kind: "milestone", dedup_key: `i-${s.label}` });
      const warnSig = makeSignal({ severity: "warn", kind: "decision", dedup_key: `w-${s.label}` });
      const critSig = makeSignal({ severity: "critical", kind: "incident", dedup_key: `c-${s.label}` });

      expect(router.evaluateIncoming(infoSig, s.ctx, s.now)).toEqual({
        action: "drop",
        reason: "shielded",
      });
      expect(router.evaluateIncoming(warnSig, s.ctx, s.now)).toEqual({
        action: "drop",
        reason: "shielded",
      });
      const critRes = router.evaluateIncoming(critSig, s.ctx, s.now);
      expect(critRes.action).toBe("show_alert");
    }
  });

  it("enforces 45s global cooldown between non-critical bubbles and releases cleanly after 45s", () => {
    const router = new PetSignalRouter();
    const base = new Date(2026, 11, 9, 15, 0, 0).getTime();
    const ctx = { petVisible: true, focusActive: false, showcaseActive: false, isNight: false };

    const s1 = makeSignal({ id: "s1", dedup_key: "k1", title: "第一条" });
    expect(router.evaluateIncoming(s1, ctx, base).action).toBe("enqueue_burst");
    expect(router.flushBurst(ctx, base + 1200)).toMatchObject({
      action: "show_single",
      signal: { id: "s1" },
    });

    const s2 = makeSignal({ id: "s2", dedup_key: "k2", title: "第二条" });
    const d2 = router.evaluateIncoming(s2, ctx, base + 21_200);
    expect(d2.action).toBe("enqueue_burst");
    if (d2.action === "enqueue_burst") {
      expect(d2.waitMs).toBeGreaterThanOrEqual(NON_CRITICAL_COOLDOWN_MS - 20_000);
    }
    expect(router.flushBurst(ctx, base + 25_000)).toEqual({ action: "none" });
    expect(router.getBurstQueueLength()).toBe(1);

    expect(router.flushBurst(ctx, base + 1200 + NON_CRITICAL_COOLDOWN_MS + 1)).toMatchObject({
      action: "show_single",
      signal: { id: "s2" },
    });
  });

  it("coalesces 3 non-critical signals arriving within 10s into a single digest with exact count", () => {
    const router = new PetSignalRouter();
    const t0 = new Date(2026, 11, 9, 16, 0, 0).getTime();
    const ctx = { petVisible: true, focusActive: false, showcaseActive: false, isNight: false };

    router.evaluateIncoming(makeSignal({ id: "b1", dedup_key: "d1", title: "草稿待审" }), ctx, t0);
    router.evaluateIncoming(
      makeSignal({ id: "b2", dedup_key: "d2", severity: "info", title: "构建发布完成" }),
      ctx,
      t0 + 2500,
    );
    router.evaluateIncoming(
      makeSignal({ id: "b1-dup", dedup_key: "d1", title: "草稿待审（更新）" }),
      ctx,
      t0 + 4000,
    );
    const d3 = router.evaluateIncoming(
      makeSignal({ id: "b3", dedup_key: "d3", title: "域名续费提醒" }),
      ctx,
      t0 + 6000,
    );

    expect(d3).toMatchObject({ action: "enqueue_burst", queueSize: 3 });
    const flushed = router.flushBurst(ctx, t0 + 7000);
    expect(flushed.action).toBe("show_digest");
    if (flushed.action === "show_digest") {
      expect(flushed.signals).toHaveLength(3);
      expect(flushed.signals.map((x) => x.dedup_key)).toEqual(["d1", "d2", "d3"]);
    }
  });

  it("enforces exact 30m per-dedupKey mute boundary (29m59s blocked, 30m01s allowed, other keys unaffected)", () => {
    const router = new PetSignalRouter();
    const t0 = new Date(2026, 11, 9, 10, 0, 0).getTime();
    const ctx = { petVisible: true, focusActive: false, showcaseActive: false, isNight: false };

    const sigA = makeSignal({
      id: "crit-a",
      module_id: "service-monitor",
      dedup_key: "webhook-502",
      severity: "critical",
      kind: "incident",
    });
    const sigOther = makeSignal({
      id: "crit-b",
      module_id: "service-monitor",
      dedup_key: "api-gateway",
      severity: "critical",
      kind: "incident",
    });
    const keyA = canonicalSignalDedupKey(sigA);
    router.muteKey(keyA, 30, t0);

    expect(router.evaluateIncoming(sigA, ctx, t0 + 29 * 60_000 + 59_000)).toEqual({
      action: "drop",
      reason: "muted",
    });
    expect(router.evaluateIncoming(sigOther, ctx, t0 + 5 * 60_000).action).toBe("show_alert");
    expect(router.evaluateIncoming(sigA, ctx, t0 + 30 * 60_000 + 1_000).action).toBe("show_alert");
  });

  it("respects module notify_level downgrade (bento / queue) and route_hint bento_only", () => {
    const router = new PetSignalRouter();
    const t0 = new Date(2026, 11, 9, 11, 0, 0).getTime();

    expect(
      router.evaluateIncoming(
        makeSignal({ severity: "warn", route_hint: "pet" }),
        { petVisible: true, focusActive: false, showcaseActive: false, isNight: false, moduleNotifyLevel: "bento" },
        t0,
      ),
    ).toEqual({ action: "drop", reason: "notify_level" });

    expect(
      router.evaluateIncoming(
        makeSignal({ severity: "critical", route_hint: "pet" }),
        { petVisible: true, focusActive: false, showcaseActive: false, isNight: false, moduleNotifyLevel: "queue" },
        t0,
      ),
    ).toEqual({ action: "drop", reason: "notify_level" });

    expect(
      router.evaluateIncoming(
        makeSignal({ severity: "warn", route_hint: "bento_only" }),
        { petVisible: true, focusActive: false, showcaseActive: false, isNight: false, moduleNotifyLevel: "pet" },
        t0,
      ),
    ).toEqual({ action: "drop", reason: "route_bento_only" });
  });

  it("updates active sticky alert in-place on duplicate critical signal and throttles repeats within 15m", () => {
    const router = new PetSignalRouter();
    const t0 = new Date(2026, 11, 9, 14, 0, 0).getTime();
    const baseCtx = { petVisible: true, focusActive: false, showcaseActive: false, isNight: false };
    const crit1 = makeSignal({
      id: "c-1",
      module_id: "service-monitor",
      dedup_key: "webhook-502",
      severity: "critical",
      hit_count: 1,
      title: "Webhook 回调异常",
    });

    expect(router.evaluateIncoming(crit1, baseCtx, t0).action).toBe("show_alert");

    const crit2 = { ...crit1, hit_count: 12 };
    expect(
      router.evaluateIncoming(
        crit2,
        {
          ...baseCtx,
          activeBubbleKind: "alert",
          activeAlertModuleId: "service-monitor",
          activeAlertSignalId: "c-1",
          activeAlertTitle: "Webhook 回调异常",
        },
        t0 + 10_000,
      ),
    ).toMatchObject({ action: "update_active_alert", signal: { hit_count: 12 } });

    expect(router.evaluateIncoming(crit2, baseCtx, t0 + 5 * 60_000)).toEqual({
      action: "drop",
      reason: "critical_throttled",
    });
    expect(
      router.evaluateIncoming(crit2, baseCtx, t0 + CRITICAL_DEDUP_COOLDOWN_MS + 1000).action,
    ).toBe("show_alert");
  });

  it("never lets non-critical burst flush override an active sticky critical alert", () => {
    const router = new PetSignalRouter();
    const t0 = new Date(2026, 11, 9, 14, 0, 0).getTime();
    const ctx = { petVisible: true, focusActive: false, showcaseActive: false, isNight: false };
    router.evaluateIncoming(makeSignal({ id: "w1", severity: "warn" }), ctx, t0);
    expect(router.flushBurst({ ...ctx, activeBubbleKind: "alert" }, t0 + 2000)).toEqual({
      action: "none",
    });
  });

  it("drops all signals immediately when pet window is hidden", () => {
    const router = new PetSignalRouter();
    const t0 = new Date(2026, 11, 9, 14, 0, 0).getTime();
    const hiddenCtx = { petVisible: false, focusActive: false, showcaseActive: false, isNight: false };
    expect(
      router.evaluateIncoming(makeSignal({ severity: "critical" }), hiddenCtx, t0),
    ).toEqual({ action: "drop", reason: "hidden" });
    expect(
      router.evaluateIncoming(makeSignal({ severity: "warn" }), hiddenCtx, t0),
    ).toEqual({ action: "drop", reason: "hidden" });
  });

  it("drops expired and currently snoozed signals before routing", () => {
    const router = new PetSignalRouter();
    const t0 = 1_700_000_000_000;
    const ctx = { petVisible: true, focusActive: false, showcaseActive: false, isNight: false };

    expect(
      router.evaluateIncoming(makeSignal({ expires_at: t0 - 1 }), ctx, t0),
    ).toEqual({ action: "drop", reason: "expired" });
    expect(
      router.evaluateIncoming(makeSignal({ snoozed_until: t0 + 60_000 }), ctx, t0),
    ).toEqual({ action: "drop", reason: "snoozed" });
  });
});

// ============================================================================
// 2. TopBar Off-Home Pending Consistency
// ============================================================================
describe("computeOffHomePending TopBar consistency", () => {
  it("excludes expired, resolved, snoozed, bento_only signals and completed/deleted overdue items", () => {
    const now = 1_700_000_100_000;
    const signals: SignalWithSnooze[] = [
      makeSignal({ id: "ok-warn", severity: "warn", status: "unread" }),
      makeSignal({ id: "ok-crit", severity: "critical", status: "unread" }),
      makeSignal({ id: "expired", severity: "critical", expires_at: now - 1 }),
      makeSignal({ id: "snoozed", severity: "warn", status: "acked", snoozed_until: now + 30_000 }),
      makeSignal({ id: "snooze-done", severity: "warn", status: "acked", snoozed_until: now - 1000 }),
      makeSignal({ id: "resolved", severity: "critical", status: "resolved" }),
      makeSignal({ id: "bento-only", severity: "warn", route_hint: "bento_only" }),
    ];

    const rollover: RolloverSummary = {
      logical_today: "2026-12-09",
      spawned_count: 0,
      newly_unsettled_count: 1,
      newly_overdue_count: 1,
      overdue_items: [
        makeItem({ id: "ov-real", status: "overdue" }),
        makeItem({ id: "ov-completed", status: "completed" }),
        makeItem({ id: "ov-deleted", status: "overdue", deleted_at: now - 5000 }),
      ],
      unsettled_occurrences: [
        {
          occurrence: {
            id: "occ-1",
            item_id: "h-1",
            logical_date: "2026-12-08",
            status: "unsettled",
            version: 1,
            updated_at: now,
          },
          item_title: "喝水 2L",
          color_tag: "glacier",
          source_agent: "manual",
        },
        {
          occurrence: {
            id: "occ-2",
            item_id: "h-2",
            logical_date: "2026-12-08",
            status: "completed",
            version: 2,
            updated_at: now,
          },
          item_title: "已补卡习惯",
          color_tag: "glacier",
          source_agent: "manual",
        },
      ],
    };

    const res = computeOffHomePending(signals, rollover, now);
    expect(res.activeSignals.map((s) => s.id)).toEqual(["ok-warn", "ok-crit", "snooze-done"]);
    expect(res.overdueItems.map((i) => i.id)).toEqual(["ov-real"]);
    expect(res.unsettledDailies.map((u) => u.occurrence.id)).toEqual(["occ-1"]);
    expect(res.pendingTotal).toBe(5);
    expect(res.hasCritical).toBe(true);

    const noCrit = computeOffHomePending(
      signals.filter((s) => s.id !== "ok-crit"),
      rollover,
      now,
    );
    expect(noCrit.hasCritical).toBe(false);
    expect(noCrit.pendingTotal).toBe(4);
  });
});

// ============================================================================
// 3. Iframe Bridge Security, Protocol Compatibility, Round-Trip RPC & LRU
// ============================================================================
describe("Iframe bridge security & RPC compatibility", () => {
  it("rejects forged event.source and wrong local_app origin, while allowing valid bundle & local_app", () => {
    const localMod = makeModule("content-ops", "local_app");
    const bundleMod = makeModule("notes-ui", "bundle");
    const disabledMod = makeModule("off-mod", "local_app", { enabled: false });
    const modules = [localMod, bundleMod, disabledMod];

    const winLocal = { tag: "win-local" };
    const winBundle = { tag: "win-bundle" };
    const winDisabled = { tag: "win-disabled" };
    const winAttacker = { tag: "win-attacker" };
    const map: Array<[string, unknown]> = [
      ["content-ops", winLocal],
      ["notes-ui", winBundle],
      ["off-mod", winDisabled],
    ];
    const localOrigin = new URL(localMod.manifest.surface!.url!).origin;

    expect(verifyInboundBridgeMessage({ source: winAttacker, origin: localOrigin }, map, modules)).toBeNull();
    expect(verifyInboundBridgeMessage({ source: winLocal, origin: "http://127.0.0.1:9999" }, map, modules)).toBeNull();
    expect(verifyInboundBridgeMessage({ source: winLocal, origin: "https://evil.com" }, map, modules)).toBeNull();
    expect(
      verifyInboundBridgeMessage(
        { source: winDisabled, origin: new URL(disabledMod.manifest.surface!.url!).origin },
        map,
        modules,
      ),
    ).toBeNull();
    expect(verifyInboundBridgeMessage({ source: winLocal, origin: localOrigin }, map, modules)).toMatchObject({
      boundModuleId: "content-ops",
      surfaceKind: "local_app",
    });
    expect(verifyInboundBridgeMessage({ source: winBundle, origin: "null" }, map, modules)).toMatchObject({
      boundModuleId: "notes-ui",
      surfaceKind: "bundle",
    });
  });

  it("forcibly overrides spoofed module_id and source.agent in widget.update, signal.push, and item.create", () => {
    const mod = makeModule("content-ops", "local_app");

    const widgetIn = sanitizeWidgetRpcInput("content-ops", mod, {
      module_id: "other-victim-module",
      value: "504",
      delta: "+28",
      status: "ok",
    });
    expect(widgetIn.module_id).toBe("content-ops");

    const sigIn = sanitizeSignalRpcInput("content-ops", mod, {
      module_id: "other-victim-module",
      title: "新草稿",
      actions: [
        { id: "evil", label: "XSS", type: "open_url", target: "javascript:alert(1)" },
        { id: "file", label: "File", type: "open_url", target: "file:///C:/Windows/win.ini" },
        { id: "ok", label: "打开", type: "open_url", target: "https://example.com/draft" },
      ],
    });
    expect(sigIn.module_id).toBe("content-ops");
    expect(sigIn.actions).toHaveLength(1);
    expect(sigIn.actions?.[0].id).toBe("ok");

    const itemIn = sanitizeCreateItemRpcInput("content-ops", mod, {
      title: "发晚间长文",
      reminder_tier: "portrait_card",
      source: { agent: "claude", project: "spoofed" },
    });
    expect("error" in itemIn).toBe(false);
    if (!("error" in itemIn)) {
      expect(itemIn.source?.agent).toBe("mod:content-ops");
      expect(itemIn.reminder_tier).toBe("bubble");
    }

    expect(sanitizeCreateItemRpcInput("content-ops", mod, { title: "   " })).toEqual({
      error: "任务标题不能为空",
    });
  });

  it("executes full vb:rpc round-trip across item.create, signal.push, widget.update, toast.show, hotkey.forward, and openExternal", async () => {
    const mod = makeModule("content-ops", "bundle");
    const replies: Array<{ moduleId: string; payload: Record<string, unknown> }> = [];

    const openExternal = vi.fn(async () => {});
    const upsertPulseWidget = vi.fn(async (input) => ({ ...input, updated_at: 123 } as PulseWidget));
    const pushSignal = vi.fn(async (input) => makeSignal({ ...input, id: "sig-rt-1" }));
    const createItem = vi.fn(async (input) => makeItem({ id: "it-rt-1", title: input.title, source: input.source! }));
    const onNotify = vi.fn();
    const onError = vi.fn();
    const onForwardHotkey = vi.fn();
    const onDataChanged = vi.fn();

    const handlers = {
      openExternal,
      upsertPulseWidget,
      pushSignal,
      createItem,
      onNotify,
      onError,
      onForwardHotkey,
      onDataChanged,
      postReply: (moduleId: string, payload: Record<string, unknown>) =>
        replies.push({ moduleId, payload }),
    };

    // 1) item.create (spoofed source & portrait_card stripped, host-bound agent enforced)
    await dispatchBridgeRpc(
      "content-ops",
      mod,
      {
        type: "vb:rpc",
        reqId: "r-item",
        method: "item.create",
        params: { title: "核对周报截图", reminder_tier: "portrait_card", source: { agent: "spoof" } },
      },
      handlers,
    );
    expect(createItem).toHaveBeenCalledTimes(1);
    expect(createItem.mock.calls[0][0].source?.agent).toBe("mod:content-ops");
    expect(createItem.mock.calls[0][0].reminder_tier).toBe("bubble");
    expect(replies[0].payload).toMatchObject({
      type: "vb:rpc:res",
      reqId: "r-item",
      id: "r-item",
      ok: true,
      data: { id: "it-rt-1", title: "核对周报截图" },
    });

    // 2) signal.push (spoofed module_id overridden)
    await dispatchBridgeRpc(
      "content-ops",
      mod,
      {
        type: "vb:rpc",
        reqId: "r-sig",
        method: "signal.push",
        params: { module_id: "victim", kind: "decision", severity: "warn", title: "草稿待确认" },
      },
      handlers,
    );
    expect(pushSignal).toHaveBeenCalledTimes(1);
    expect(pushSignal.mock.calls[0][0].module_id).toBe("content-ops");
    expect(replies[1].payload).toMatchObject({ reqId: "r-sig", ok: true, data: { id: "sig-rt-1" } });

    // 3) widget.update (spoofed module_id overridden)
    await dispatchBridgeRpc(
      "content-ops",
      mod,
      {
        type: "vb:rpc",
        id: "r-wid",
        method: "widget.update",
        params: { module_id: "victim", value: "504", delta: "+28", status: "ok" },
      },
      handlers,
    );
    expect(upsertPulseWidget).toHaveBeenCalledTimes(1);
    expect(upsertPulseWidget.mock.calls[0][0].module_id).toBe("content-ops");
    expect(replies[2].payload).toMatchObject({ reqId: "r-wid", id: "r-wid", ok: true });

    // 4) toast.show alias (info & error)
    await dispatchBridgeRpc(
      "content-ops",
      mod,
      { type: "vb:rpc", reqId: "r-toast", method: "toast.show", params: { message: "同步成功" } },
      handlers,
    );
    expect(onNotify).toHaveBeenCalledWith("同步成功");
    expect(replies[3].payload).toMatchObject({ reqId: "r-toast", ok: true, data: { shown: true } });

    // 5) hotkey.forward (both `key` and `shortcut`)
    await dispatchBridgeRpc(
      "content-ops",
      mod,
      { type: "vb:rpc", reqId: "r-hk", method: "hotkey.forward", params: { key: "Ctrl+K" } },
      handlers,
    );
    expect(onForwardHotkey).toHaveBeenCalledWith("Ctrl+K");
    expect(replies[4].payload).toMatchObject({ reqId: "r-hk", ok: true, data: { forwarded: "Ctrl+K" } });

    // 6) openExternal (allows https, blocks javascript:)
    await dispatchBridgeRpc(
      "content-ops",
      mod,
      { type: "vb:rpc", reqId: "r-ext-ok", method: "openExternal", params: { url: "https://example.com" } },
      handlers,
    );
    expect(openExternal).toHaveBeenCalledWith("https://example.com");
    await dispatchBridgeRpc(
      "content-ops",
      mod,
      { type: "vb:rpc", reqId: "r-ext-bad", method: "openExternal", params: { url: "javascript:alert(1)" } },
      handlers,
    );
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(replies[6].payload).toMatchObject({ reqId: "r-ext-bad", ok: false });

    // 7) onDataChanged fired for item.create + signal.push + widget.update = 3 times
    expect(onDataChanged).toHaveBeenCalledTimes(3);

    // 8) Permission denial when module lacks items_write / signals / pulse
    const restricted = makeModule("readonly-mod", "bundle", {
      granted_perms: { signals: false, pulse: false, items_write: false, pet_bubble: false },
    });
    await dispatchBridgeRpc(
      "readonly-mod",
      restricted,
      { type: "vb:rpc", reqId: "r-deny-item", method: "item.create", params: { title: "越权任务" } },
      handlers,
    );
    await dispatchBridgeRpc(
      "readonly-mod",
      restricted,
      { type: "vb:rpc", reqId: "r-deny-sig", method: "signal.push", params: { title: "越权信号" } },
      handlers,
    );
    await dispatchBridgeRpc(
      "readonly-mod",
      restricted,
      { type: "vb:rpc", reqId: "r-deny-wid", method: "widget.update", params: { value: "999" } },
      handlers,
    );
    expect(replies[7].payload).toMatchObject({ reqId: "r-deny-item", ok: false });
    expect(replies[8].payload).toMatchObject({ reqId: "r-deny-sig", ok: false });
    expect(replies[9].payload).toMatchObject({ reqId: "r-deny-wid", ok: false });
    expect(createItem).toHaveBeenCalledTimes(1);
    expect(pushSignal).toHaveBeenCalledTimes(1);
    expect(upsertPulseWidget).toHaveBeenCalledTimes(1);
  });

  it("supports bidirectional reqId/id, key/shortcut, and toast.show/openExternal aliases", () => {
    const r1 = normalizeRpcRequest({
      type: "vb:rpc",
      reqId: "vb-7",
      method: "hotkey.forward",
      params: { key: "Ctrl+K" },
    });
    expect(r1.reqId).toBe("vb-7");
    expect(extractForwardedHotkey(r1.params)).toBe("Ctrl+K");

    const r2 = normalizeRpcRequest({
      type: "vb:rpc",
      id: 42,
      method: "toast.show",
      params: { message: "已保存" },
    });
    expect(r2.reqId).toBe(42);
    expect(r2.method).toBe("toast");

    const r3 = normalizeRpcRequest({
      type: "vb:rpc",
      id: "ext-1",
      method: "openExternal",
      params: { url: "https://example.com" },
    });
    expect(r3.method).toBe("open_external");

    const reply = buildRpcReply("vb-7", true, { ok: 1 });
    expect(reply).toEqual({
      type: "vb:rpc:res",
      reqId: "vb-7",
      id: "vb-7",
      ok: true,
      data: { ok: 1 },
      result: { ok: 1 },
    });
  });

  it("evicts least-recently-used 1st module on 4th mount and preserves LRU pool when returning Home", () => {
    const m1 = makeModule("m1", "local_app");
    const m2 = makeModule("m2", "bundle");
    const m3 = makeModule("m3", "local_app");
    const m4 = makeModule("m4", "bundle");
    const mHeadless = makeModule("m5", "headless");
    const all = [m1, m2, m3, m4, mHeadless];

    let lru: string[] = [];
    lru = updateLruPool(lru, "m1", all, 3);
    lru = updateLruPool(lru, "m2", all, 3);
    lru = updateLruPool(lru, "m3", all, 3);
    expect(lru).toEqual(["m3", "m2", "m1"]);

    lru = updateLruPool(lru, null, all, 3);
    expect(lru).toEqual(["m3", "m2", "m1"]);

    lru = updateLruPool(lru, "m4", all, 3);
    expect(lru).toEqual(["m4", "m3", "m2"]);

    lru = updateLruPool(lru, "m5", all, 3);
    expect(lru).toEqual(["m4", "m3", "m2"]);

    const withDisabled = all.map((m) => (m.id === "m3" ? { ...m, enabled: false } : m));
    lru = updateLruPool(lru, null, withDisabled, 3);
    expect(lru).toEqual(["m4", "m2"]);
  });

  it("enforces exact outbound targetOrigin, safe loopback URLs, and cross-OS vetromod URLs", () => {
    const bundleMod = makeModule("ui-pack", "bundle");
    const localMod = makeModule("content-ops", "local_app");

    expect(resolveOutboundTargetOrigin(bundleMod)).toBe("*");
    expect(resolveOutboundTargetOrigin(localMod)).toBe(new URL(localMod.manifest.surface!.url!).origin);
    expect(resolveOutboundTargetOrigin(localMod)).not.toBe("*");

    const winUrl = buildEmbedUrl(bundleMod, "obsidian", 0.52, 9, "/drafts", true);
    const macUrl = buildEmbedUrl(bundleMod, "daylight", 0.65, 12, "/drafts", false);
    expect(winUrl).toBe(
      "http://vetromod.localhost/ui-pack/index.html?vb_embed=1&vb_theme=obsidian&vb_alpha=0.52&vb_blur=9#/drafts",
    );
    expect(macUrl).toBe(
      "vetromod://localhost/ui-pack/index.html?vb_embed=1&vb_theme=daylight&vb_alpha=0.65&vb_blur=12#/drafts",
    );

    expect(sanitizeBundleEntry("../../etc/passwd")).toBe("etc/passwd");
    expect(sanitizeBundleEntry("..\\..\\secret\\app.html")).toBe("secret/app.html");
    expect(sanitizeBundleEntry("/../../")).toBe("index.html");

    expect(isSafeLoopbackUrl("http://127.0.0.1:3080")).toBe(true);
    expect(isSafeLoopbackUrl("http://localhost:5173/app")).toBe(true);
    expect(isSafeLoopbackUrl("https://evil.com")).toBe(false);
    expect(isSafeLoopbackUrl("http://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isSafeLoopbackUrl("http://127.0.0.1@evil.com")).toBe(false);
    expect(isSafeLoopbackUrl("http://127.0.0.1.evil.com")).toBe(false);
    expect(isSafeLoopbackUrl("javascript:alert(1)")).toBe(false);

    expect(isSafeExternalUrl("https://github.com/whiteboxlab/vetrobox")).toBe(true);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("file:///C:/Windows/System32/cmd.exe")).toBe(false);
  });

  it("builds safe local_app embed URL with target route and rejects unsafe non-loopback surface URLs", () => {
    const localMod = makeModule("content-ops", "local_app");
    const port = new URL(localMod.manifest.surface!.url!).port;
    const url = buildEmbedUrl(localMod, "obsidian", 0.52, 9, "/incidents/webhook-502", true);
    expect(url).toBe(
      `http://127.0.0.1:${port}/incidents/webhook-502?vb_embed=1&vb_theme=obsidian&vb_alpha=0.52&vb_blur=9`,
    );

    const evilMod = makeModule("evil", "local_app");
    evilMod.manifest.surface = { type: "local_app", url: "https://evil.example.com" };
    expect(buildEmbedUrl(evilMod, "obsidian", 0.52, 9, "/")).toBeNull();
    expect(resolveOutboundTargetOrigin(evilMod)).toBeNull();
  });

  it("resolves surface kinds accurately across bundle, local_app, and headless modules", () => {
    expect(resolveSurfaceKind(makeModule("a", "bundle"))).toBe("bundle");
    expect(resolveSurfaceKind(makeModule("b", "local_app"))).toBe("local_app");
    expect(resolveSurfaceKind(makeModule("c", "headless"))).toBe("headless");
  });

  it("clamps panel alpha strictly within [0.42, 0.90] for both obsidian and daylight", () => {
    expect(computePanelAlpha("obsidian", 0.0)).toBeLessThanOrEqual(0.9);
    expect(computePanelAlpha("obsidian", 1.5)).toBeGreaterThanOrEqual(0.42);
    expect(computePanelAlpha("daylight", 0.0)).toBeLessThanOrEqual(0.9);
    expect(computePanelAlpha("daylight", 1.5)).toBeGreaterThanOrEqual(0.42);
  });

  it("deduplicates module tag and clamps extreme planned_min in item.create RPC", () => {
    const mod = makeModule("content-ops", "local_app");
    const res = sanitizeCreateItemRpcInput("content-ops", mod, {
      title: "整理发布清单",
      tags: ["content-ops", "ops", "release"],
      planned_min: 999_999,
    });
    expect("error" in res).toBe(false);
    if (!("error" in res)) {
      expect(res.tags).toEqual(["content-ops", "ops", "release"]);
      expect(res.planned_min).toBe(1440);
      expect(res.is_daily).toBe(false);
    }
  });

  it("handles malformed RPC payloads gracefully without throwing", () => {
    const norm = normalizeRpcRequest({ type: "vb:rpc", method: "  ", params: "not-an-object" });
    expect(norm.method).toBe("");
    expect(norm.params).toEqual({});
    expect(norm.reqId).toBeUndefined();

    const errReply = buildRpcReply("r-9", false, undefined, "权限不足");
    expect(errReply).toEqual({
      type: "vb:rpc:res",
      reqId: "r-9",
      id: "r-9",
      ok: false,
      error: "权限不足",
    });
  });
});
