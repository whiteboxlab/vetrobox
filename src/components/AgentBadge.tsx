import { useSyncExternalStore } from "react";
import { User } from "lucide-react";
import {
  getAgentRegistryVersion,
  resolveAgent,
  subscribeAgentRegistry,
} from "../lib/agentRegistry";
import { AgentIcon } from "./AgentIcon";
import { Tooltip } from "./Tooltip";

export type AgentBadgeSize = "xs" | "sm" | "md";

export interface AgentBadgeProps {
  /** Raw agent source identifier (e.g. `item.source.agent`, `idea.source_agent`, `audit.actor`) */
  agent?: string | null;
  /** Whether to render a neutral "手动" badge for empty/manual sources (default: false -> returns null) */
  showManual?: boolean;
  /** Compactness preset (default: "sm") */
  size?: AgentBadgeSize;
  /** Render icon-only pill (full name still appears on hover Tooltip) */
  iconOnly?: boolean;
  /** Hover Tooltip placement (default: "top") */
  tooltipSide?: "top" | "bottom" | "left" | "right";
  /** Disable hover Tooltip */
  disableTooltip?: boolean;
  /** Optional trailing detail shown in Tooltip (e.g. project or workspace name) */
  tooltipDetail?: string | null;
  /** Optional extra classes on the capsule element */
  className?: string;
}

const SIZE_PRESETS: Record<
  AgentBadgeSize,
  { pill: string; iconOnlyPill: string; iconSize: number; text: string }
> = {
  xs: {
    pill: "h-[20px] px-1.5 gap-1",
    iconOnlyPill: "h-[20px] w-[20px] justify-center",
    iconSize: 12,
    text: "text-[11px]",
  },
  sm: {
    pill: "h-[22px] px-2 gap-1.5",
    iconOnlyPill: "h-[22px] w-[22px] justify-center",
    iconSize: 13,
    text: "text-[11.5px]",
  },
  md: {
    pill: "h-[26px] px-2.5 gap-1.5",
    iconOnlyPill: "h-[26px] w-[26px] justify-center",
    iconSize: 15,
    text: "text-[12px]",
  },
};

/**
 * Frosted micro-capsule displaying the AI agent's official logo + short label (<= 8 chars),
 * with a portal Tooltip showing the full official name (or sanitized unknown source name).
 * Zero native `title`, zero left colored vertical rails, strictly sans-serif.
 */
export function AgentBadge({
  agent,
  showManual = false,
  size = "sm",
  iconOnly = false,
  tooltipSide = "top",
  disableTooltip = false,
  tooltipDetail,
  className = "",
}: AgentBadgeProps) {
  useSyncExternalStore(subscribeAgentRegistry, getAgentRegistryVersion, getAgentRegistryVersion);

  const info = resolveAgent(agent);
  const preset = SIZE_PRESETS[size];
  const detail = tooltipDetail?.trim();

  if (info.isManual) {
    if (!showManual) return null;
    const manualTip = detail ? `手动创建 · ${detail}` : "手动创建";
    const manualPill = (
      <span
        data-agent-slug="manual"
        className={`inline-flex items-center shrink-0 max-w-full rounded-full border border-[var(--hairline)] bg-[var(--glass-surface-soft)] text-[var(--text-muted)] font-sans font-medium leading-none select-none ${iconOnly ? preset.iconOnlyPill : preset.pill} ${preset.text} ${className}`.trim()}
      >
        <User
          size={preset.iconSize}
          strokeWidth={1.85}
          aria-hidden="true"
          className="shrink-0 opacity-80"
        />
        {!iconOnly && <span className="truncate whitespace-nowrap">手动</span>}
      </span>
    );
    if (disableTooltip) return manualPill;
    return (
      <Tooltip label={manualTip} side={tooltipSide}>
        {manualPill}
      </Tooltip>
    );
  }

  const baseTip = info.known ? info.label : `${info.label}（未收录来源）`;
  const tooltipLabel = detail ? `${baseTip} · ${detail}` : baseTip;

  const capsule = (
    <span
      data-agent-slug={info.slug}
      data-agent-known={info.known ? "true" : "false"}
      className={`inline-flex items-center shrink-0 max-w-full rounded-full border border-[var(--hairline-strong)] bg-[var(--glass-surface-soft)] text-[var(--text-secondary)] font-sans font-medium leading-none select-none transition-colors ${iconOnly ? preset.iconOnlyPill : preset.pill} ${preset.text} ${className}`.trim()}
    >
      <AgentIcon slug={info.iconKey} size={preset.iconSize} decorative />
      {!iconOnly && <span className="truncate whitespace-nowrap">{info.short}</span>}
    </span>
  );

  if (disableTooltip) return capsule;

  return (
    <Tooltip label={tooltipLabel} side={tooltipSide}>
      {capsule}
    </Tooltip>
  );
}
