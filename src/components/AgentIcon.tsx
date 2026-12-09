import { useEffect, useState, useSyncExternalStore } from "react";
import { Bot } from "lucide-react";
import {
  getAgentIconAppearance,
  getAgentIconUrl,
  getAgentRegistryVersion,
  hasAgentIcon,
  resolveAgent,
  subscribeAgentRegistry,
} from "../lib/agentRegistry";

export interface AgentIconProps {
  /** Canonical slug or icon key (e.g. "claude-code", "codex", or output of aiClientIconKey) */
  slug?: string | null;
  /** Raw agent/model string resolved automatically when `slug` is omitted */
  raw?: string | null;
  /** Square icon box dimension in pixels (default: 14) */
  size?: number;
  /** Optional extra classes on the outer wrapper / icon element */
  className?: string;
  /** Decorative by default since parent badge or tooltip carries the label */
  decorative?: boolean;
}

/**
 * Renders the offline-bundled official logo for a known AI agent/harness,
 * adapting contrast cleanly across both Smoked Obsidian (dark) and Porcelain Daylight (light) themes.
 * Falls back gracefully to Lucide `Bot` when unknown or missing an asset.
 */
export function AgentIcon({
  slug,
  raw,
  size = 14,
  className = "",
  decorative = true,
}: AgentIconProps) {
  useSyncExternalStore(subscribeAgentRegistry, getAgentRegistryVersion, getAgentRegistryVersion);

  let iconKey: string | null = null;
  let altLabel = "AI";

  if (slug && slug.trim()) {
    const cleanSlug = slug.trim().toLowerCase();
    if (hasAgentIcon(cleanSlug)) {
      iconKey = cleanSlug;
      const resolved = resolveAgent(cleanSlug);
      altLabel = resolved.known ? resolved.label : cleanSlug;
    } else {
      const resolved = resolveAgent(slug);
      iconKey = resolved.iconKey;
      altLabel = resolved.label;
    }
  } else if (raw && raw.trim()) {
    const resolved = resolveAgent(raw);
    iconKey = resolved.iconKey;
    altLabel = resolved.label;
  }

  const url = getAgentIconUrl(iconKey);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  useEffect(() => {
    if (failedUrl && failedUrl !== url) {
      setFailedUrl(null);
    }
  }, [url, failedUrl]);

  if (!url || failedUrl === url) {
    return (
      <Bot
        size={size}
        strokeWidth={1.9}
        aria-hidden={decorative || undefined}
        className={`shrink-0 text-[var(--text-secondary)] ${className}`.trim()}
      />
    );
  }

  const appearance = getAgentIconAppearance(iconKey);
  const boxStyle = { width: size, height: size };

  if (appearance === "light-plate") {
    const pad = size >= 18 ? 2 : 1.5;
    const radius = size >= 20 ? 5 : 4;
    return (
      <span
        className={`inline-flex items-center justify-center shrink-0 bg-white/92 ring-1 ring-white/25 [[data-theme=daylight]_&]:bg-transparent [[data-theme=daylight]_&]:ring-0 ${className}`.trim()}
        style={{ ...boxStyle, padding: pad, borderRadius: radius }}
      >
        <img
          src={url}
          alt={decorative ? "" : altLabel}
          aria-hidden={decorative || undefined}
          draggable={false}
          decoding="async"
          onError={() => setFailedUrl(url)}
          className="w-full h-full object-contain select-none pointer-events-none"
        />
      </span>
    );
  }

  let imgToneClass = "shrink-0 object-contain select-none pointer-events-none";
  if (appearance === "monochrome") {
    // Pure black SVGs/PNGs invert to crisp white on Obsidian dark glass, and remain native black on Daylight.
    imgToneClass +=
      " brightness-0 invert opacity-90 [[data-theme=daylight]_&]:[filter:none] [[data-theme=daylight]_&]:opacity-90";
  } else if (appearance === "dark-tile") {
    imgToneClass +=
      " rounded-[3.5px] ring-1 ring-white/18 [[data-theme=daylight]_&]:ring-black/10";
  } else if (appearance === "rounded-tile") {
    imgToneClass += " rounded-[3.5px]";
  }

  return (
    <img
      src={url}
      width={size}
      height={size}
      alt={decorative ? "" : altLabel}
      aria-hidden={decorative || undefined}
      draggable={false}
      decoding="async"
      onError={() => setFailedUrl(url)}
      style={boxStyle}
      className={`${imgToneClass} ${className}`.trim()}
    />
  );
}
