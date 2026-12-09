import { describe, expect, it } from "vitest";
import { getAgentStyle, isAiAgent } from "../agentMeta";
import {
  COLLAPSE_QUIET_GRACE_MS,
  DISMISS_BACKOFF_SCHEDULE_MS,
  PetNotificationArbiter,
} from "../petArbiter";

describe("Universal 2026+ AI Agent & Model Source Adapter (agentMeta)", () => {
  it("maps 2026 global & domestic agent tools including Grok Build (formerly Cursor)", () => {
    expect(getAgentStyle("grok-build").label).toBe("Grok Build");
    expect(getAgentStyle("cursor").label).toBe("Grok Build");
    expect(getAgentStyle("claude-code").label).toBe("Claude Code");
    expect(getAgentStyle("trae").label).toBe("Trae");
    expect(getAgentStyle("qoder").label).toBe("Qoder");
    expect(getAgentStyle("workbuddy").label).toBe("WorkBuddy");
    expect(getAgentStyle("codebuddy").label).toBe("CodeBuddy");
    expect(getAgentStyle("zcode").label).toBe("ZCode");
    expect(getAgentStyle("openclaw").label).toBe("OpenClaw");
    expect(getAgentStyle("kimi").label).toBe("Kimi");
    expect(getAgentStyle("qwen-code").label).toBe("Qwen Code");
    expect(getAgentStyle("windsurf").label).toBe("Windsurf");
    expect(getAgentStyle("kiro").label).toBe("Kiro");
  });

  it("handles versioned new model slugs while preserving family mineral color", () => {
    const grok4 = getAgentStyle("grok-4.2");
    expect(grok4.color).toBe(getAgentStyle("grok").color);
    expect(grok4.short).toContain("Grok");

    const kimi2 = getAgentStyle("kimi-k2.5");
    expect(kimi2.color).toBe(getAgentStyle("kimi").color);
    expect(kimi2.label).toContain("Kimi");
  });

  it("gracefully formats unknown future models, CJK names, long slugs, and strips control/XSS chars", () => {
    const future = getAgentStyle("future-model-2027");
    expect(future.label).toBe("Future Model 2027");
    expect(future.short.length).toBeLessThanOrEqual(14);
    expect(future.short.endsWith("…")).toBe(true);
    // Deterministic mineral color across calls
    expect(future.color).toBe(getAgentStyle("future-model-2027").color);
    expect(future.color.startsWith("#")).toBe(true);

    const cjk = getAgentStyle("本地自研助手");
    expect(cjk.label).toBe("本地自研助手");
    expect(cjk.short).toBe("本地自研助手");

    const hostile = getAgentStyle("<script>\u202Eevil-bot\n\r`alert`");
    expect(hostile.label).not.toContain("<");
    expect(hostile.label).not.toContain(">");
    expect(hostile.label).not.toContain("`");
    expect(hostile.label).not.toContain("\u202E");
  });

  it("treats empty, manual, human, unknown, null, and undefined as non-AI (hidden cleanly)", () => {
    for (const val of ["", "   ", "manual", "MANUAL", "human", "unknown", "none", null, undefined]) {
      expect(isAiAgent(val)).toBe(false);
      expect(getAgentStyle(val).label).toBe("手动");
    }
    expect(isAiAgent("grok-build")).toBe(true);
    expect(isAiAgent("future-model-2027")).toBe(true);
  });
});

describe("Unified 5-Tier Desktop Pet Notification Arbiter & Backoff (petArbiter)", () => {
  it("prevents lower-tier P4 ambient chatter from preempting P2 scheduled reminders or P1 critical alerts", () => {
    const arb = new PetNotificationArbiter<string>();
    const t0 = 1_700_000_000_000;

    const r1 = arb.submit(
      { id: "rem-1", dedupKey: "item:1", priority: 2, payload: "14:00 评审" },
      { shielded: false },
      t0,
    );
    expect(r1.action).toBe("show");

    const chatter = arb.submit(
      { id: "chat-1", priority: 4, payload: "AI 刚写了一条任务" },
      { shielded: false },
      t0 + 1000,
    );
    expect(chatter).toEqual({ action: "drop", reason: "lower_priority" });
    expect(arb.getActive()?.id).toBe("rem-1");
  });

  it("preempts P2 reminder when P1 critical alert arrives AND preserves P2 in FIFO queue", () => {
    const arb = new PetNotificationArbiter<string>();
    const t0 = 1_700_000_000_000;

    arb.submit(
      { id: "rem-1", dedupKey: "item:1", priority: 2, payload: "14:00 评审" },
      { shielded: false },
      t0,
    );

    const crit = arb.submit(
      { id: "crit-1", dedupKey: "sig:502", priority: 1, payload: "Webhook 502" },
      { shielded: false },
      t0 + 2000,
    );
    expect(crit.action).toBe("show");
    expect(arb.getActive()?.id).toBe("crit-1");
    expect(arb.getQueueLength()).toBe(1);

    // Once user resolves critical alert, the preempted P2 reminder returns cleanly!
    const next = arb.completeActive({ shielded: false }, t0 + 5000);
    expect(next?.id).toBe("rem-1");
  });

  it("queues concurrent P2 scheduled reminders in FIFO order without dropping any", () => {
    const arb = new PetNotificationArbiter<string>();
    const t0 = 1_700_000_000_000;

    expect(
      arb.submit(
        { id: "r1", dedupKey: "item:a", priority: 2, payload: "Meeting A" },
        { shielded: false },
        t0,
      ).action,
    ).toBe("show");
    expect(
      arb.submit(
        { id: "r2", dedupKey: "item:b", priority: 2, payload: "Meeting B" },
        { shielded: false },
        t0 + 100,
      ),
    ).toEqual({ action: "queue", queueSize: 1 });
    expect(
      arb.submit(
        { id: "r3", dedupKey: "item:c", priority: 2, payload: "Meeting C" },
        { shielded: false },
        t0 + 200,
      ),
    ).toEqual({ action: "queue", queueSize: 2 });

    expect(arb.completeActive({ shielded: false }, t0 + 5000)?.id).toBe("r2");
    expect(arb.completeActive({ shielded: false }, t0 + 9000)?.id).toBe("r3");
    expect(arb.completeActive({ shielded: false }, t0 + 12000)).toBeNull();
  });

  it("enforces Hover Interaction Lock so incoming P1/P2 never swap content under user cursor", () => {
    const arb = new PetNotificationArbiter<string>();
    const t0 = 1_700_000_000_000;

    arb.submit(
      { id: "rem-1", dedupKey: "item:1", priority: 2, payload: "正在准备点顺延" },
      { shielded: false },
      t0,
    );
    arb.setHovered(true);

    // Incoming P1 critical alert MUST queue instead of hijacking the hovered button
    const crit = arb.submit(
      { id: "crit-1", dedupKey: "sig:down", priority: 1, payload: "服务宕机" },
      { shielded: false },
      t0 + 500,
    );
    expect(crit).toEqual({ action: "queue", queueSize: 1 });
    expect(arb.getActive()?.id).toBe("rem-1");

    // Once user moves mouse off bubble, queued P1 promotes cleanly
    const promoted = arb.flushHigherAfterUnhover({ shielded: false }, t0 + 1000);
    expect(promoted?.id).toBe("crit-1");
  });

  it("suppresses passive collapse-to-pet overdue nags during the 30s quiet grace window", () => {
    const arb = new PetNotificationArbiter<string>();
    const t0 = 1_700_000_000_000;

    arb.markCollapsedToPet(t0);
    expect(
      arb.submit(
        {
          id: "ov-1",
          dedupKey: "item:ov",
          priority: 4,
          passiveCollapse: true,
          payload: "逾期提醒",
        },
        { shielded: false },
        t0 + 5000,
      ),
    ).toEqual({ action: "drop", reason: "collapse_grace" });

    expect(
      arb.submit(
        {
          id: "ov-2",
          dedupKey: "item:ov",
          priority: 4,
          passiveCollapse: true,
          payload: "逾期提醒",
        },
        { shielded: false },
        t0 + COLLAPSE_QUIET_GRACE_MS,
      ).action,
    ).toBe("show");
  });

  it("applies exponential manual-dismiss backoff (15m -> 45m -> 12h) per item key", () => {
    const arb = new PetNotificationArbiter<string>();
    let t = 1_700_000_000_000;

    // 1st dismiss -> 15 min
    expect(arb.recordManualDismiss("item:ov1", t)).toBe(DISMISS_BACKOFF_SCHEDULE_MS[0]);
    expect(
      arb.submit(
        { id: "a", dedupKey: "item:ov1", priority: 2, payload: "x" },
        { shielded: false },
        t + 14 * 60_000,
      ),
    ).toEqual({ action: "drop", reason: "backed_off" });

    // Eligible at +15m
    t += 15 * 60_000;
    expect(
      arb.submit(
        { id: "b", dedupKey: "item:ov1", priority: 2, payload: "x" },
        { shielded: false },
        t,
      ).action,
    ).toBe("show");
    arb.completeActive({ shielded: false }, t);

    // 2nd dismiss -> 45 min
    expect(arb.recordManualDismiss("item:ov1", t)).toBe(DISMISS_BACKOFF_SCHEDULE_MS[1]);
    expect(arb.isBackedOff("item:ov1", t + 44 * 60_000)).toBe(true);
    expect(arb.isBackedOff("item:ov1", t + 45 * 60_000)).toBe(false);

    // 3rd dismiss -> 12 hours
    t += 45 * 60_000;
    expect(arb.recordManualDismiss("item:ov1", t)).toBe(DISMISS_BACKOFF_SCHEDULE_MS[2]);
    expect(arb.isBackedOff("item:ov1", t + 11 * 60 * 60_000)).toBe(true);
    expect(arb.isBackedOff("item:ov1", t + 12 * 60 * 60_000)).toBe(false);
  });

  it("always delivers P0 user poke immediately even under shield or active P1 alert", () => {
    const arb = new PetNotificationArbiter<string>();
    const t0 = 1_700_000_000_000;

    // Under shield: P3/P4 drop, P2 queues, P1 shows, P0 always shows
    expect(
      arb.submit({ id: "c1", priority: 4, payload: "chatter" }, { shielded: true }, t0),
    ).toEqual({ action: "drop", reason: "shielded" });
    expect(
      arb.submit(
        { id: "r1", dedupKey: "item:r1", priority: 2, payload: "sched" },
        { shielded: true },
        t0,
      ),
    ).toEqual({ action: "queue", queueSize: 1 });
    expect(
      arb.submit(
        { id: "p0", priority: 0, payload: "用户戳了一下" },
        { shielded: true },
        t0 + 100,
      ).action,
    ).toBe("show");
  });
});
