import type {
  CreateItemInput,
  Item,
  ModuleRecord,
  PulseWidget,
  PushSignalInput,
  SignalAction,
  SignalActionType,
  SignalRecord,
  UpsertPulseWidgetInput,
} from "./types";

export const MAX_KEEP_ALIVE = 3;

export type SurfaceKind = "bundle" | "local_app" | "headless";

const ALLOWED_ACTION_TYPES = new Set<SignalActionType>([
  "open_url",
  "promote_to_item",
  "snooze",
  "dismiss",
  "enqueue",
  "navigate_module",
  "webhook",
]);

export function isSafeLoopbackUrl(raw?: string | null): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:") return false;
    if (u.username || u.password) return false;
    return u.hostname === "127.0.0.1" || u.hostname === "localhost";
  } catch {
    return false;
  }
}

export function isSafeExternalUrl(raw?: string | null): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function resolveSurfaceKind(mod: ModuleRecord): SurfaceKind {
  const s = mod.manifest.surface;
  if (s?.type === "bundle" || (mod.manifest.kind === "bundle" && Boolean(s?.entry))) {
    return "bundle";
  }
  if (s?.type === "local_app" || (s?.url && isSafeLoopbackUrl(s.url))) {
    return "local_app";
  }
  return "headless";
}

export function getExpectedOrigin(mod: ModuleRecord): string | null {
  if (resolveSurfaceKind(mod) !== "local_app") return null;
  const raw = mod.manifest.surface?.url;
  if (!isSafeLoopbackUrl(raw)) return null;
  try {
    return new URL(raw!).origin;
  } catch {
    return null;
  }
}

/**
 * Outbound postMessage targetOrigin rule:
 * - `bundle` runs in opaque `null` origin (sandbox omits allow-same-origin), so MUST use "*".
 * - `local_app` strictly locks to `http://127.0.0.1:<port>` or `http://localhost:<port>`.
 */
export function resolveOutboundTargetOrigin(mod: ModuleRecord): string | null {
  const kind = resolveSurfaceKind(mod);
  if (kind === "bundle") return "*";
  if (kind === "local_app") return getExpectedOrigin(mod);
  return null;
}

export function sanitizeBundleEntry(entry?: string | null): string {
  const cleaned = (entry || "index.html")
    .replace(/\0/g, "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== ".." && !seg.includes(".."))
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return cleaned || "index.html";
}

export function computePanelAlpha(theme: "obsidian" | "daylight", bgOpacity: number): number {
  const t = Math.max(0.18, Math.min(0.96, bgOpacity));
  const base = theme === "daylight" ? 0.94 - t * 0.3 : 0.91 - t * 0.41;
  return Math.max(0.42, Math.min(0.9, base));
}

export function buildEmbedUrl(
  mod: ModuleRecord,
  theme: "obsidian" | "daylight",
  panelAlpha: number,
  blurPx: number,
  route?: string | null,
  isWindows: boolean = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent),
): string | null {
  const kind = resolveSurfaceKind(mod);
  const query = new URLSearchParams({
    vb_embed: "1",
    vb_theme: theme,
    vb_alpha: panelAlpha.toFixed(2),
    vb_blur: String(Math.round(blurPx)),
  });

  if (kind === "bundle") {
    const encId = encodeURIComponent(mod.id);
    const entry = sanitizeBundleEntry(mod.manifest.surface?.entry);
    const base = isWindows
      ? `http://vetromod.localhost/${encId}/${entry}`
      : `vetromod://localhost/${encId}/${entry}`;
    const hash = route && route.startsWith("/") ? `#${route}` : "";
    return `${base}?${query.toString()}${hash}`;
  }

  if (kind === "local_app") {
    const raw = mod.manifest.surface?.url;
    if (!isSafeLoopbackUrl(raw)) return null;
    try {
      const u = new URL(raw!);
      if (route && route.startsWith("/") && route !== "/") {
        u.pathname = route;
      }
      query.forEach((v, k) => u.searchParams.set(k, v));
      return u.toString();
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Pure LRU Keep-Alive pool updater:
 * - Retains at most `maxKeepAlive` (3) mounted non-headless enabled module ids.
 * - Switching back to Home (`activeModuleId === null`) preserves all currently mounted modules.
 * - Mounting a 4th module evicts the least-recently-used oldest entry.
 */
export function updateLruPool(
  prev: string[],
  activeModuleId: string | null,
  modules: ModuleRecord[],
  maxKeepAlive: number = MAX_KEEP_ALIVE,
): string[] {
  const enabledMap = new Map<string, ModuleRecord>();
  for (const m of modules) {
    if (m.enabled) enabledMap.set(m.id, m);
  }
  const pruned = prev.filter((id) => {
    const mod = enabledMap.get(id);
    return Boolean(mod && resolveSurfaceKind(mod) !== "headless");
  });
  if (!activeModuleId) return pruned;
  const activeMod = enabledMap.get(activeModuleId);
  if (!activeMod || resolveSurfaceKind(activeMod) === "headless") {
    return pruned;
  }
  return [activeModuleId, ...pruned.filter((id) => id !== activeModuleId)].slice(
    0,
    Math.max(1, maxKeepAlive),
  );
}

export interface InboundBridgeMatch {
  boundModuleId: string;
  mod: ModuleRecord;
  surfaceKind: SurfaceKind;
}

/**
 * Authenticates an inbound postMessage strictly by `event.source === iframe.contentWindow`
 * and (for local_app) exact origin equality. Never trusts any `module_id` in message payload.
 */
export function verifyInboundBridgeMessage(
  ev: { source: unknown; origin: string },
  iframeWindows: Iterable<[string, unknown]>,
  modules: ModuleRecord[],
): InboundBridgeMatch | null {
  if (!ev.source) return null;
  let boundModuleId: string | null = null;
  for (const [id, win] of iframeWindows) {
    if (win && win === ev.source) {
      boundModuleId = id;
      break;
    }
  }
  if (!boundModuleId) return null;

  const mod = modules.find((m) => m.id === boundModuleId);
  if (!mod || !mod.enabled) return null;

  const surfaceKind = resolveSurfaceKind(mod);
  if (surfaceKind === "local_app") {
    const expected = getExpectedOrigin(mod);
    if (!expected || ev.origin !== expected) return null;
  }

  return { boundModuleId, mod, surfaceKind };
}

export interface NormalizedRpcRequest {
  reqId: string | number | undefined;
  method: string;
  params: Record<string, unknown>;
}

/**
 * Normalizes inbound `vb:rpc` payloads from both `VETROMOD_BRIDGE_JS` (`reqId`, `params.key`)
 * and external SDKs (`id`, `params.shortcut`, `toast.show`, `openExternal`).
 */
export function normalizeRpcRequest(data: Record<string, unknown>): NormalizedRpcRequest {
  const rawMethod = typeof data.method === "string" ? data.method.trim() : "";
  const method =
    rawMethod === "toast.show"
      ? "toast"
      : rawMethod === "openExternal"
        ? "open_external"
        : rawMethod;
  const params =
    data.params && typeof data.params === "object" && !Array.isArray(data.params)
      ? (data.params as Record<string, unknown>)
      : {};
  const rawReqId = data.reqId ?? data.id;
  const reqId =
    typeof rawReqId === "string" || typeof rawReqId === "number" ? rawReqId : undefined;
  return { reqId, method, params };
}

export function extractForwardedHotkey(params: Record<string, unknown>): string {
  return String(params.key ?? params.shortcut ?? "").trim();
}

export function buildRpcReply(
  reqId: string | number,
  ok: boolean,
  result?: unknown,
  error?: string,
): Record<string, unknown> {
  return {
    type: "vb:rpc:res",
    reqId,
    id: reqId,
    ok,
    ...(ok ? { data: result, result } : { error: error || "rpc error" }),
  };
}

export function sanitizeWidgetRpcInput(
  boundModuleId: string,
  mod: ModuleRecord,
  params: Record<string, unknown>,
): UpsertPulseWidgetInput {
  return {
    module_id: boundModuleId, // Host-enforced; ignores spoofed params.module_id
    label: String(params.label || mod.manifest.pulse?.label || mod.manifest.name).slice(0, 20),
    value: String(params.value ?? "--").slice(0, 24),
    delta: params.delta != null ? String(params.delta).slice(0, 16) : null,
    delta_tone:
      params.delta_tone === "ok" ||
      params.delta_tone === "warn" ||
      params.delta_tone === "critical" ||
      params.delta_tone === "neutral"
        ? params.delta_tone
        : "neutral",
    status:
      params.status === "ok" ||
      params.status === "warn" ||
      params.status === "critical" ||
      params.status === "idle"
        ? params.status
        : "ok",
    footer_text: params.footer_text != null ? String(params.footer_text).slice(0, 60) : null,
    pending_count:
      typeof params.pending_count === "number" && Number.isFinite(params.pending_count)
        ? Math.max(0, Math.floor(params.pending_count))
        : 0,
    target_route:
      typeof params.target_route === "string" ? params.target_route.slice(0, 120) : null,
  };
}

function sanitizeActions(raw: unknown): SignalAction[] {
  if (!Array.isArray(raw)) return [];
  const out: SignalAction[] = [];
  for (const item of raw.slice(0, 3)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const type = rec.type as SignalActionType;
    if (!ALLOWED_ACTION_TYPES.has(type)) continue;
    const label = String(rec.label || "").trim().slice(0, 24);
    if (!label) continue;
    const target = typeof rec.target === "string" ? rec.target.trim().slice(0, 240) : null;
    if (type === "open_url" && !isSafeExternalUrl(target)) continue;
    out.push({
      id: String(rec.id || `act-${out.length + 1}`).slice(0, 32),
      label,
      style:
        rec.style === "primary" ||
        rec.style === "subtle" ||
        rec.style === "ghost" ||
        rec.style === "danger"
          ? rec.style
          : out.length === 0
            ? "primary"
            : "subtle",
      type,
      target,
      minutes:
        typeof rec.minutes === "number" && Number.isFinite(rec.minutes)
          ? Math.max(1, Math.min(1440, Math.round(rec.minutes)))
          : null,
      payload:
        rec.payload && typeof rec.payload === "object" && !Array.isArray(rec.payload)
          ? (rec.payload as Record<string, unknown>)
          : null,
    });
  }
  return out;
}

export function sanitizeSignalRpcInput(
  boundModuleId: string,
  mod: ModuleRecord,
  params: Record<string, unknown>,
): PushSignalInput {
  const rawMetric =
    params.metric && typeof params.metric === "object" && !Array.isArray(params.metric)
      ? (params.metric as Record<string, unknown>)
      : null;
  const metric =
    rawMetric && rawMetric.value != null
      ? {
          value: String(rawMetric.value).slice(0, 24),
          delta: rawMetric.delta != null ? String(rawMetric.delta).slice(0, 16) : null,
          tone:
            rawMetric.tone === "ok" ||
            rawMetric.tone === "warn" ||
            rawMetric.tone === "critical" ||
            rawMetric.tone === "neutral"
              ? (rawMetric.tone as "ok" | "warn" | "critical" | "neutral")
              : "neutral",
        }
      : null;

  return {
    module_id: boundModuleId, // Host-enforced; ignores spoofed params.module_id
    module_label: mod.manifest.name.slice(0, 20),
    dedup_key: params.dedup_key ? String(params.dedup_key).slice(0, 80) : null,
    kind:
      params.kind === "milestone" ||
      params.kind === "window" ||
      params.kind === "decision" ||
      params.kind === "incident"
        ? params.kind
        : "decision",
    severity:
      params.severity === "info" ||
      params.severity === "warn" ||
      params.severity === "critical"
        ? params.severity
        : "info",
    route_hint:
      params.route_hint === "bento_only" ||
      params.route_hint === "queue" ||
      params.route_hint === "pet"
        ? params.route_hint
        : "queue",
    title: String(params.title || "新消息").trim().slice(0, 80) || "新消息",
    summary: params.summary ? String(params.summary).slice(0, 180) : null,
    metric,
    actions: sanitizeActions(params.actions),
    expires_at:
      typeof params.expires_at === "number" && Number.isFinite(params.expires_at)
        ? params.expires_at
        : null,
  };
}

export function sanitizeCreateItemRpcInput(
  boundModuleId: string,
  mod: ModuleRecord,
  params: Record<string, unknown>,
): CreateItemInput | { error: string } {
  const title = String(params.title ?? "").trim().slice(0, 160);
  if (!title) {
    return { error: "任务标题不能为空" };
  }
  const rawKind = String(params.time_kind ?? "").toLowerCase();
  const timeKind: "todo" | "untimed" | undefined =
    rawKind === "todo" || rawKind === "fixed" || rawKind === "open_day"
      ? "todo"
      : rawKind === "untimed" || rawKind === "ongoing" || rawKind === "inbox"
        ? "untimed"
        : undefined;
  const effort: "short" | "long" | undefined =
    params.effort === "long" || rawKind === "ongoing"
      ? "long"
      : params.effort === "short"
        ? "short"
        : undefined;
  const priority =
    params.priority === "low" ||
    params.priority === "normal" ||
    params.priority === "high" ||
    params.priority === "critical"
      ? params.priority
      : "normal";
  const rawTags = Array.isArray(params.tags)
    ? params.tags
        .map((t) => String(t).trim().slice(0, 24))
        .filter(Boolean)
        .slice(0, 6)
    : [];
  const tags = rawTags.includes(boundModuleId) ? rawTags : [boundModuleId, ...rawTags].slice(0, 6);

  return {
    title,
    time_kind: timeKind,
    effort,
    priority,
    tags,
    start_at: typeof params.start_at === "number" ? params.start_at : null,
    end_at: typeof params.end_at === "number" ? params.end_at : null,
    due_at: typeof params.due_at === "number" ? params.due_at : null,
    planned_min:
      typeof params.planned_min === "number" && params.planned_min > 0
        ? Math.min(1440, Math.round(params.planned_min))
        : null,
    is_daily: false,
    reminder_tier: "bubble", // External modules NEVER create portrait_card full-screen reminders
    source: {
      agent: `mod:${boundModuleId}`, // Host-enforced; ignores spoofed params.source
      project: mod.manifest.name.slice(0, 24),
    },
  };
}

export interface BridgeRpcHandlers {
  openExternal: (url: string) => Promise<void>;
  upsertPulseWidget: (input: UpsertPulseWidgetInput) => Promise<PulseWidget>;
  pushSignal: (input: PushSignalInput) => Promise<SignalRecord>;
  createItem: (input: CreateItemInput) => Promise<Item>;
  onNotify: (message: string) => void;
  onError: (message: string) => void;
  onForwardHotkey?: (shortcut: string) => void;
  onDataChanged?: () => void;
  postReply: (moduleId: string, payload: Record<string, unknown>) => void;
}

/**
 * Full round-trip `vb:rpc` dispatcher shared by SubWorkbenchStage and automated integration tests.
 * Verifies permissions, forces host-bound `module_id` & `source.agent`, invokes real backend APIs,
 * and posts back dual-compatible `{ type: "vb:rpc:res", reqId, id, ok, data, result }`.
 */
export async function dispatchBridgeRpc(
  boundModuleId: string,
  mod: ModuleRecord,
  rawData: Record<string, unknown>,
  handlers: BridgeRpcHandlers,
): Promise<void> {
  const { reqId, method, params } = normalizeRpcRequest(rawData);
  const reply = (ok: boolean, result?: unknown, error?: string) => {
    if (reqId === undefined) return;
    handlers.postReply(boundModuleId, buildRpcReply(reqId, ok, result, error));
  };

  if (method === "toast") {
    const msg = String(params.message ?? "").trim().slice(0, 140);
    if (msg) {
      if (params.kind === "error") handlers.onError(msg);
      else handlers.onNotify(msg);
    }
    reply(true, { shown: Boolean(msg) });
    return;
  }

  if (method === "hotkey.forward") {
    const shortcut = extractForwardedHotkey(params);
    if (shortcut) handlers.onForwardHotkey?.(shortcut);
    reply(true, { forwarded: shortcut });
    return;
  }

  if (method === "open_external") {
    const url = String(params.url ?? "").trim();
    if (!isSafeExternalUrl(url)) {
      reply(false, undefined, "仅支持打开 http/https 链接");
      return;
    }
    try {
      await handlers.openExternal(url);
      reply(true, { opened: url });
    } catch (e) {
      reply(false, undefined, String(e));
    }
    return;
  }

  if (method === "widget.update") {
    if (mod.granted_perms?.pulse === false || mod.manifest.permissions?.pulse === false) {
      reply(false, undefined, "该模块未获状态卡写入权限");
      return;
    }
    try {
      const input = sanitizeWidgetRpcInput(boundModuleId, mod, params);
      const res = await handlers.upsertPulseWidget(input);
      handlers.onDataChanged?.();
      reply(true, res);
    } catch (e) {
      reply(false, undefined, String(e));
    }
    return;
  }

  if (method === "signal.push") {
    if (mod.granted_perms?.signals === false || mod.manifest.permissions?.signals === false) {
      reply(false, undefined, "该模块未获消息推送权限");
      return;
    }
    try {
      const input = sanitizeSignalRpcInput(boundModuleId, mod, params);
      const res = await handlers.pushSignal(input);
      handlers.onDataChanged?.();
      reply(true, res);
    } catch (e) {
      reply(false, undefined, String(e));
    }
    return;
  }

  if (method === "item.create") {
    if (
      mod.granted_perms?.items_write === false ||
      mod.manifest.permissions?.items_write === false
    ) {
      reply(false, undefined, "该模块未获任务写入权限");
      return;
    }
    const sanitized = sanitizeCreateItemRpcInput(boundModuleId, mod, params);
    if ("error" in sanitized) {
      reply(false, undefined, sanitized.error);
      return;
    }
    try {
      const created = await handlers.createItem(sanitized);
      handlers.onDataChanged?.();
      reply(true, created);
    } catch (e) {
      reply(false, undefined, String(e));
    }
    return;
  }

  reply(false, undefined, `不支持的方法：${method}`);
}
