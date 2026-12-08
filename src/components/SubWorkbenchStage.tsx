import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Layers,
  Loader2,
  RefreshCw,
  Terminal,
  WifiOff,
} from "lucide-react";
import { api } from "../lib/api";
import {
  buildEmbedUrl,
  computePanelAlpha,
  dispatchBridgeRpc,
  MAX_KEEP_ALIVE,
  resolveOutboundTargetOrigin,
  resolveSurfaceKind,
  updateLruPool,
  verifyInboundBridgeMessage,
} from "../lib/bridgeProtocol";
import { isSignalVisibleInQueue } from "../lib/signalRouter";
import type {
  ModuleHealthProbe,
  ModuleRecord,
  PulseWidget,
  SignalActionType,
  SignalRecord,
} from "../lib/types";
import { Tooltip } from "./Tooltip";

const BRIDGE_HANDSHAKE_TIMEOUT_MS = 800;

/** Exact CSS variable names from src/index.css forwarded verbatim to bridged sub-workbenches */
const FORWARDED_CSS_TOKENS = [
  "--glass-card-bg",
  "--glass-sub-bg",
  "--glass-surface-soft",
  "--glass-surface-hover",
  "--glass-active-pill",
  "--glass-popover",
  "--hairline",
  "--hairline-strong",
  "--rim-mid",
  "--text-primary",
  "--text-secondary",
  "--text-muted",
  "--accent",
  "--text-on-accent",
  "--ok",
  "--ok-soft",
  "--warn",
  "--warn-soft",
  "--danger",
  "--danger-soft",
  "--ev-0-bg",
  "--ev-0-hover",
  "--ev-0-bdr",
  "--ev-0-fg",
  "--ev-0-sub",
  "--ev-1-bg",
  "--ev-1-hover",
  "--ev-1-bdr",
  "--ev-1-fg",
  "--ev-1-sub",
  "--ev-2-bg",
  "--ev-2-hover",
  "--ev-2-bdr",
  "--ev-2-fg",
  "--ev-2-sub",
  "--ev-3-bg",
  "--ev-3-hover",
  "--ev-3-bdr",
  "--ev-3-fg",
  "--ev-3-sub",
  "--ev-4-bg",
  "--ev-4-hover",
  "--ev-4-bdr",
  "--ev-4-fg",
  "--ev-4-sub",
  "--font-sans",
  "--font-mono",
] as const;

export interface SubWorkbenchStageProps {
  /** Currently selected sub-workbench module id (null when on a built-in Host tab) */
  activeModuleId: string | null;
  /** Optional target route inside the active sub-workbench (e.g. "/drafts", "/incidents/webhook-502") */
  targetRoute?: string | null;
  /** Optional signal id that initiated deep navigation */
  activeSignalId?: string | null;
  /** All registered modules from bootstrap */
  modules: ModuleRecord[];
  /** Latest pulse widgets for native summary view (headless / offline fallback) */
  pulseWidgets: PulseWidget[];
  /** Latest signals for native summary view */
  signals: SignalRecord[];
  /** Live Host theme & optical glass parameters */
  theme: "obsidian" | "daylight";
  glassBlurPx: number;
  bgOpacity: number;
  pureMode: boolean;
  /** Act on a signal directly from the native fallback view */
  onActSignal?: (
    signalId: string,
    actionType: SignalActionType,
    actionId?: string | null,
    payload?: Record<string, unknown> | null,
  ) => void;
  /** Trigger bootstrap refresh after a sub-workbench pushes signal/widget/item via vb:rpc */
  onDataChanged?: () => void;
  /** Forward safe shortcuts (Esc / Ctrl+K / Alt+Home) from cross-origin iframe */
  onForwardHotkey?: (shortcut: string) => void;
  onNotify: (message: string) => void;
  onError: (message: string) => void;
}

type BridgeMode = "pending" | "bridged" | "framed";

function collectHostCssTokens(): Record<string, string> {
  const tokens: Record<string, string> = {
    "--bg-base": "transparent",
  };
  if (typeof window === "undefined") return tokens;
  const computed = window.getComputedStyle(document.documentElement);
  for (const name of FORWARDED_CSS_TOKENS) {
    const val = computed.getPropertyValue(name).trim();
    if (val) tokens[name] = val;
  }
  return tokens;
}

/**
 * Layer 3 Sandboxed Sub-Workbench Liquid-Glass Stage.
 *
 * - Owns a single `[data-glass-region="sub-workbench"]` `.lg-panel` outer shell (only 1 WebGL2 SDF slot,
 *   zero iframe scroll-lag tearing, zero WebView2 CSS `backdrop-filter` tile flicker).
 * - Keeps up to 3 visited sub-workbenches mounted in an LRU pool even when returning to Home (`hidden`
 *   on the exact same `<section>` root so React never unmounts kept-alive iframes).
 * - Bridges 5 standardized `vb:*` messages (`vb:ready`, `vb:theme`, `vb:context`, `vb:visibility`, `vb:rpc`)
 *   with strict `event.source === iframe.contentWindow` validation, host-enforced `module_id` binding,
 *   and real backend persistence (`signal.push`, `widget.update`, `item.create`, `open_external`, `toast`, `hotkey.forward`).
 */
export function SubWorkbenchStage({
  activeModuleId,
  targetRoute = null,
  activeSignalId = null,
  modules,
  pulseWidgets,
  signals,
  theme,
  glassBlurPx,
  bgOpacity,
  pureMode,
  onActSignal,
  onDataChanged,
  onForwardHotkey,
  onNotify,
  onError,
}: SubWorkbenchStageProps) {
  const [lruIds, setLruIds] = useState<string[]>([]);
  const [bridgeModes, setBridgeModes] = useState<Record<string, BridgeMode>>({});
  const [probes, setProbes] = useState<Record<string, ModuleHealthProbe>>({});
  const [probingId, setProbingId] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<Record<string, number>>({});
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const iframeMapRef = useRef<Map<string, HTMLIFrameElement>>(new Map());
  const lockedSrcRef = useRef<Map<string, string>>(new Map());
  const handshakeTimersRef = useRef<Map<string, number>>(new Map());
  const modulesRef = useRef(modules);
  modulesRef.current = modules;

  const panelAlpha = computePanelAlpha(theme, bgOpacity);

  const activeModule = useMemo(
    () => (activeModuleId ? modules.find((m) => m.id === activeModuleId) ?? null : null),
    [modules, activeModuleId],
  );

  // Maintain LRU Keep-Alive pool (max 3 mounted iframe surfaces) and preserve pool when returning to Home
  useEffect(() => {
    setLruIds((prev) => updateLruPool(prev, activeModuleId, modules, MAX_KEEP_ALIVE));
  }, [activeModuleId, modules]);

  // Run Rust-side loopback health probe whenever a local_app module becomes active
  const runHealthProbe = useCallback(async (mod: ModuleRecord) => {
    if (resolveSurfaceKind(mod) !== "local_app") return;
    setProbingId(mod.id);
    try {
      const res = await api.probeModuleHealth(mod.id);
      setProbes((prev) => ({ ...prev, [mod.id]: res }));
    } catch (err) {
      setProbes((prev) => ({
        ...prev,
        [mod.id]: {
          module_id: mod.id,
          reachable: false,
          error: String(err),
          checked_at: Date.now(),
        },
      }));
    } finally {
      setProbingId((cur) => (cur === mod.id ? null : cur));
    }
  }, []);

  useEffect(() => {
    if (!activeModule) return;
    if (resolveSurfaceKind(activeModule) === "local_app") {
      void runHealthProbe(activeModule);
    }
  }, [activeModule, runHealthProbe]);

  const postToIframe = useCallback(
    (moduleId: string, payload: Record<string, unknown>) => {
      const frame = iframeMapRef.current.get(moduleId);
      const win = frame?.contentWindow;
      if (!win) return;
      const mod = modulesRef.current.find((m) => m.id === moduleId);
      if (!mod) return;
      const targetOrigin = resolveOutboundTargetOrigin(mod);
      if (!targetOrigin) return;
      try {
        win.postMessage(payload, targetOrigin);
      } catch {
        // ignore transient cross-origin post errors while frame reloads
      }
    },
    [],
  );

  const buildThemePayload = useCallback(
    (transparent = true) => ({
      type: "vb:theme",
      version: 1,
      theme,
      transparent,
      metrics: {
        panelAlpha: Number(panelAlpha.toFixed(3)),
        blurPx: Math.round(glassBlurPx),
        pureMode,
      },
      tokens: collectHostCssTokens(),
    }),
    [theme, panelAlpha, glassBlurPx, pureMode],
  );

  // Sync live theme/slider tokens to every mounted iframe immediately
  useEffect(() => {
    for (const id of lruIds) {
      const mod = modulesRef.current.find((m) => m.id === id);
      const transparent = mod?.manifest.surface?.transparent !== false;
      postToIframe(id, buildThemePayload(transparent));
    }
  }, [lruIds, buildThemePayload, postToIframe]);

  // Notify mounted iframes of visibility transitions (LRU background tabs pause timers/animations)
  useEffect(() => {
    for (const id of lruIds) {
      postToIframe(id, {
        type: "vb:visibility",
        version: 1,
        visible: id === activeModuleId,
      });
    }
  }, [lruIds, activeModuleId, postToIframe]);

  // Push deep-link context route when active module or targetRoute updates
  useEffect(() => {
    if (!activeModuleId || !lruIds.includes(activeModuleId)) return;
    postToIframe(activeModuleId, {
      type: "vb:context",
      version: 1,
      module_id: activeModuleId,
      route: targetRoute || "/",
      signal_id: activeSignalId ?? null,
    });
  }, [activeModuleId, targetRoute, activeSignalId, lruIds, postToIframe]);

  // Listen to inbound `vb:ready` and `vb:rpc` with strict event.source + host-side module_id binding
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const data = ev.data;
      if (!data || typeof data !== "object" || typeof data.type !== "string") return;
      if (!data.type.startsWith("vb:")) return;

      const windows: Array<[string, Window | null]> = [];
      for (const [id, el] of iframeMapRef.current.entries()) {
        windows.push([id, el.contentWindow]);
      }

      const verified = verifyInboundBridgeMessage(
        { source: ev.source, origin: ev.origin },
        windows,
        modulesRef.current,
      );
      if (!verified) return;
      const { boundModuleId, mod } = verified;

      if (data.type === "vb:ready") {
        const timer = handshakeTimersRef.current.get(boundModuleId);
        if (timer !== undefined) {
          window.clearTimeout(timer);
          handshakeTimersRef.current.delete(boundModuleId);
        }
        const preferred = mod.manifest.surface?.mode;
        setBridgeModes((prev) => ({
          ...prev,
          [boundModuleId]: preferred === "framed" ? "framed" : "bridged",
        }));
        postToIframe(boundModuleId, buildThemePayload(mod.manifest.surface?.transparent !== false));
        postToIframe(boundModuleId, {
          type: "vb:visibility",
          version: 1,
          visible: boundModuleId === activeModuleId,
        });
        postToIframe(boundModuleId, {
          type: "vb:context",
          version: 1,
          module_id: boundModuleId,
          route: targetRoute || "/",
          signal_id: activeSignalId ?? null,
        });
        return;
      }

      if (data.type === "vb:rpc") {
        void dispatchBridgeRpc(boundModuleId, mod, data as Record<string, unknown>, {
          openExternal: (url) => api.openExternal(url),
          upsertPulseWidget: (input) => api.upsertPulseWidget(input),
          pushSignal: (input) => api.pushSignal(input),
          createItem: (input) => api.createItem(input),
          onNotify,
          onError,
          onForwardHotkey,
          onDataChanged,
          postReply: postToIframe,
        });
      }
    };

    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, [
    activeModuleId,
    targetRoute,
    activeSignalId,
    buildThemePayload,
    postToIframe,
    onDataChanged,
    onForwardHotkey,
    onNotify,
    onError,
  ]);

  // Clear pending handshake timers on unmount
  useEffect(() => {
    return () => {
      handshakeTimersRef.current.forEach((t) => window.clearTimeout(t));
      handshakeTimersRef.current.clear();
    };
  }, []);

  const handleIframeLoad = useCallback((mod: ModuleRecord) => {
    const modePref = mod.manifest.surface?.mode;
    if (modePref === "framed") {
      setBridgeModes((prev) => ({ ...prev, [mod.id]: "framed" }));
      return;
    }
    if (modePref === "bridged") {
      setBridgeModes((prev) => ({ ...prev, [mod.id]: "bridged" }));
      return;
    }
    const existing = handshakeTimersRef.current.get(mod.id);
    if (existing !== undefined) window.clearTimeout(existing);
    const tid = window.setTimeout(() => {
      handshakeTimersRef.current.delete(mod.id);
      setBridgeModes((prev) =>
        prev[mod.id] === "bridged" ? prev : { ...prev, [mod.id]: "framed" },
      );
    }, BRIDGE_HANDSHAKE_TIMEOUT_MS);
    handshakeTimersRef.current.set(mod.id, tid);
  }, []);

  const copyCommand = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCmd(key);
      onNotify("已复制到剪贴板");
      window.setTimeout(() => setCopiedCmd((cur) => (cur === key ? null : cur)), 1600);
    } catch {
      onError("复制失败，请手动选中复制");
    }
  };

  const isShowingStage = Boolean(activeModuleId && activeModule);
  if (!isShowingStage && lruIds.length === 0) return null;

  const activeSurfaceKind = activeModule ? resolveSurfaceKind(activeModule) : "headless";
  const activeProbe = activeModule ? probes[activeModule.id] : undefined;
  const activeWidget = activeModule
    ? pulseWidgets.find((w) => w.module_id === activeModule.id) ?? null
    : null;
  const activeSignals = activeModule
    ? signals.filter((s) => s.module_id === activeModule.id && isSignalVisibleInQueue(s))
    : [];
  const isLocalOffline =
    isShowingStage &&
    activeSurfaceKind === "local_app" &&
    activeProbe !== undefined &&
    !activeProbe.reachable;
  const isLocalProbing =
    isShowingStage && activeSurfaceKind === "local_app" && activeProbe === undefined;

  const startHint = activeModule
    ? activeModule.manifest.surface?.start_hint || `vb mod ${activeModule.id} help --json`
    : "";
  const cliExample = activeModule
    ? `vb signal push --module ${activeModule.id} --kind decision --severity warn --title "新事项待确认"`
    : "";

  // Always keep the same `<section>` root element while lruIds > 0 so React never unmounts kept-alive iframes
  return (
    <section
      data-glass-region={isShowingStage ? "sub-workbench" : undefined}
      aria-label={isShowingStage && activeModule ? activeModule.manifest.name : undefined}
      aria-hidden={!isShowingStage || undefined}
      className={
        isShowingStage
          ? "lg-panel lg-sheen anim-tab flex-1 min-w-0 min-h-0 rounded-[22px] flex flex-col overflow-hidden z-10"
          : "hidden"
      }
    >
      {/* Keep-Alive Mounted Iframe Surfaces (LRU max 3) */}
      {lruIds.map((id) => {
        const mod = modules.find((m) => m.id === id);
        if (!mod) return null;
        const kind = resolveSurfaceKind(mod);
        if (kind === "headless") return null;
        const probe = probes[id];
        if (kind === "local_app" && (!probe || !probe.reachable)) return null;

        const nonce = reloadNonce[id] ?? 0;
        const cacheKey = `${id}:${nonce}`;
        let src = lockedSrcRef.current.get(cacheKey) ?? null;
        if (!src) {
          src = buildEmbedUrl(
            mod,
            theme,
            panelAlpha,
            glassBlurPx,
            id === activeModuleId ? targetRoute : null,
          );
          if (src) {
            for (const k of lockedSrcRef.current.keys()) {
              if (k.startsWith(`${id}:`) && k !== cacheKey) lockedSrcRef.current.delete(k);
            }
            lockedSrcRef.current.set(cacheKey, src);
          }
        }
        if (!src) return null;

        const isVisible = id === activeModuleId;
        const mode: BridgeMode =
          bridgeModes[id] ?? (mod.manifest.surface?.mode === "framed" ? "framed" : "pending");
        const isFramed = mode === "framed";
        const sandboxAttr =
          kind === "bundle"
            ? "allow-scripts allow-forms allow-downloads"
            : "allow-scripts allow-same-origin allow-forms allow-popups allow-downloads";

        return (
          <div
            key={`${id}-${nonce}`}
            className={
              isVisible
                ? "relative z-10 flex-1 min-w-0 min-h-0 flex flex-col"
                : "hidden"
            }
          >
            {isFramed && (
              <div className="h-9 shrink-0 px-4 border-b border-[var(--hairline)] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)] shrink-0" />
                  <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                    {mod.manifest.name}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                    独立外观
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Tooltip label="重新加载" side="bottom">
                    <button
                      type="button"
                      aria-label="重新加载子工作台"
                      onClick={() =>
                        setReloadNonce((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
                      }
                      className="h-6.5 w-6.5 rounded-lg inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </Tooltip>
                  {kind === "local_app" && mod.manifest.surface?.url && (
                    <Tooltip label="在外部浏览器打开" side="bottom">
                      <button
                        type="button"
                        aria-label="在外部浏览器打开"
                        onClick={() => void api.openExternal(mod.manifest.surface!.url!)}
                        className="h-6.5 px-2 rounded-lg inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-surface-hover)] cursor-pointer whitespace-nowrap"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>外部打开</span>
                      </button>
                    </Tooltip>
                  )}
                </div>
              </div>
            )}

            <div
              className={
                isFramed
                  ? "flex-1 min-h-0 p-2 flex flex-col"
                  : "flex-1 min-h-0 flex flex-col"
              }
            >
              <iframe
                ref={(el) => {
                  if (el) iframeMapRef.current.set(id, el);
                  else iframeMapRef.current.delete(id);
                }}
                title={mod.manifest.name}
                src={src}
                sandbox={sandboxAttr}
                onLoad={() => handleIframeLoad(mod)}
                className={
                  isFramed
                    ? "w-full flex-1 border border-[var(--hairline-strong)] rounded-[14px] bg-[var(--glass-drawer-surface)]"
                    : "w-full flex-1 border-0 bg-transparent"
                }
              />
            </div>
          </div>
        );
      })}

      {/* Probing Spinner for local_app */}
      {isLocalProbing && activeModule && (
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-2.5 text-[13px] text-[var(--text-muted)]">
          <Loader2 className="w-5 h-5 animate-spin text-[var(--text-secondary)]" />
          <span>正在检查「{activeModule.manifest.name}」本地服务状态…</span>
        </div>
      )}

      {/* Friendly Offline Launch Hint Card (local_app unreachable) OR Native Headless Overview */}
      {isShowingStage && activeModule && (isLocalOffline || activeSurfaceKind === "headless") && (
        <div className="relative z-10 flex-1 min-h-0 overflow-y-auto glass-scroll p-6 flex flex-col gap-5">
          {/* Header */}
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-[var(--hairline)] flex-wrap">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="w-7 h-7 rounded-xl bg-[var(--glass-card-bg)] border border-[var(--hairline-strong)] inline-flex items-center justify-center text-[var(--text-primary)] shrink-0">
                  {isLocalOffline ? (
                    <WifiOff className="w-4 h-4 text-[var(--warn)]" />
                  ) : (
                    <Layers className="w-4 h-4 text-[var(--ok)]" />
                  )}
                </span>
                <h2 className="m-0 text-[18px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                  {activeModule.manifest.name}
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-[var(--glass-sub-bg)] border border-[var(--hairline)] text-[var(--text-muted)]">
                  v{activeModule.manifest.version}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium ${
                    isLocalOffline
                      ? "bg-[var(--warn-soft)] text-[var(--warn)]"
                      : "bg-[var(--ok-soft)] text-[var(--ok)]"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      isLocalOffline ? "bg-[var(--warn)]" : "bg-[var(--ok)]"
                    }`}
                  />
                  {isLocalOffline ? "本地界面未启动" : "后台信号模式"}
                </span>
              </div>
              {activeModule.manifest.description && (
                <p className="m-0 mt-2 text-[13px] text-[var(--text-muted)] leading-relaxed">
                  {activeModule.manifest.description}
                </p>
              )}
            </div>

            {isLocalOffline && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={probingId === activeModule.id}
                  onClick={() => void runHealthProbe(activeModule)}
                  className="h-8.5 px-3.5 rounded-xl text-[12px] font-semibold inline-flex items-center gap-1.5 bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      probingId === activeModule.id ? "animate-spin" : ""
                    }`}
                  />
                  重试连接
                </button>
                {activeModule.manifest.surface?.url && (
                  <button
                    type="button"
                    onClick={() => void api.openExternal(activeModule.manifest.surface!.url!)}
                    className="h-8.5 px-3 rounded-xl text-[12px] font-medium inline-flex items-center gap-1.5 bg-[var(--glass-surface-soft)] border border-[var(--hairline-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    外部打开
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Local Offline Launch Hint Card — strictly manual copy, NEVER silently executes external commands */}
          {isLocalOffline && (
            <div className="lg-card rounded-2xl p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                  <Terminal className="w-4 h-4 text-[var(--warn)]" />
                  <span>启动本地服务后，界面会自动嵌入这里</span>
                </div>
                {activeModule.manifest.surface?.url && (
                  <span className="text-[11.5px] font-mono text-[var(--text-muted)]">
                    {activeModule.manifest.surface.url}
                  </span>
                )}
              </div>
              <p className="m-0 text-[12px] text-[var(--text-muted)] leading-relaxed">
                出于安全隔离，VetroBox 不会在后台替你静默执行外部脚本。复制下方命令到你的终端启动后，点右上角「重试连接」即可嵌入完整界面。
              </p>
              <div className="lg-sub rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3">
                <code className="text-[12px] font-mono text-[var(--text-primary)] truncate select-text">
                  {startHint}
                </code>
                <button
                  type="button"
                  onClick={() => void copyCommand("start-hint", startHint)}
                  className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-hover)] text-[var(--text-primary)] hover:brightness-110 cursor-pointer shrink-0 whitespace-nowrap"
                >
                  {copiedCmd === "start-hint" ? (
                    <>
                      <Check className="w-3 h-3 text-[var(--ok)]" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      复制启动命令
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Live Status Summary + Pending Signals for this Module */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Current Status Card */}
            <div className="lg:col-span-5 lg-card rounded-2xl p-4 flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between text-[12px] text-[var(--text-muted)]">
                <span>当前汇总状态</span>
                <span className="tabular font-mono">{activeModule.id}</span>
              </div>
              {activeWidget ? (
                <>
                  <div className="flex items-baseline gap-2.5">
                    <span className="text-[30px] font-semibold tracking-[-0.03em] tabular text-[var(--text-primary)]">
                      {activeWidget.value}
                    </span>
                    {activeWidget.delta && (
                      <span
                        className={`text-[13px] font-semibold tabular ${
                          activeWidget.delta_tone === "critical"
                            ? "text-[var(--danger)]"
                            : activeWidget.delta_tone === "warn"
                              ? "text-[var(--warn)]"
                              : activeWidget.delta_tone === "ok"
                                ? "text-[var(--ok)]"
                                : "text-[var(--text-muted)]"
                        }`}
                      >
                        {activeWidget.delta}
                      </span>
                    )}
                  </div>
                  <div className="text-[12.5px] text-[var(--text-secondary)]">
                    {activeWidget.footer_text || "运行正常，暂无待确认事项"}
                  </div>
                </>
              ) : (
                <div className="text-[13px] text-[var(--text-muted)] py-3">
                  暂未收到状态更新，随时可通过本地接口或 CLI 推送。
                </div>
              )}
            </div>

            {/* Active Signals belonging to this Module */}
            <div className="lg:col-span-7 lg-card rounded-2xl p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                  最近待确认消息
                </span>
                <span className="text-[11.5px] text-[var(--text-muted)] tabular">
                  {activeSignals.length} 条
                </span>
              </div>

              {activeSignals.length === 0 ? (
                <div className="text-[12.5px] text-[var(--text-muted)] py-4">
                  当前没有待确认消息，一切正常。
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {activeSignals.map((sig) => (
                    <div
                      key={sig.id}
                      className="lg-sub rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              sig.severity === "critical"
                                ? "bg-[var(--danger)]"
                                : sig.severity === "warn"
                                  ? "bg-[var(--warn)]"
                                  : "bg-[var(--ok)]"
                            }`}
                          />
                          <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                            {sig.title}
                          </span>
                          {sig.hit_count > 1 && (
                            <span className="text-[11px] font-mono tabular text-[var(--text-muted)]">
                              ×{sig.hit_count}
                            </span>
                          )}
                        </div>
                        {sig.summary && (
                          <p className="m-0 mt-1 text-[11.5px] text-[var(--text-muted)]">
                            {sig.summary}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {sig.actions.slice(0, 2).map((act, idx) => (
                          <button
                            key={act.id}
                            type="button"
                            onClick={() =>
                              onActSignal?.(sig.id, act.type, act.id, act.payload ?? null)
                            }
                            className={
                              idx === 0
                                ? "h-7 px-2.5 rounded-lg text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--text-on-accent)] hover:opacity-90 cursor-pointer whitespace-nowrap"
                                : "h-7 px-2.5 rounded-lg text-[11.5px] font-medium bg-[var(--glass-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
                            }
                          >
                            {act.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Quick CLI Push Example for Headless Modules */}
          {activeSurfaceKind === "headless" && (
            <div className="lg-sub rounded-2xl p-4 flex flex-col gap-2">
              <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                命令行推送示例
              </div>
              <div className="flex items-center justify-between gap-3">
                <code className="text-[11.5px] font-mono text-[var(--text-muted)] truncate select-text">
                  {cliExample}
                </code>
                <button
                  type="button"
                  onClick={() => void copyCommand("cli-push", cliExample)}
                  className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1 bg-[var(--glass-surface-hover)] text-[var(--text-primary)] cursor-pointer shrink-0 whitespace-nowrap"
                >
                  {copiedCmd === "cli-push" ? (
                    <>
                      <Check className="w-3 h-3 text-[var(--ok)]" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      复制
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
