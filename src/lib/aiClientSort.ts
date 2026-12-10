import type { AiClientStatus, AiIntegrationStatus } from "./types";

/**
 * True when at least one AI assistant is connected — either via the shared
 * `~/.agents/skills` pool or any individual dedicated-directory client.
 */
export function hasConnectedAi(
  status: Pick<AiIntegrationStatus, "clients" | "shared_pool"> | null | undefined,
): boolean {
  if (!status) return false;
  if (status.shared_pool?.installed) return true;
  return (status.clients ?? []).some((c) => Boolean(c.installed));
}

export type AiClientTier = "connected" | "detected" | "undetected";

/**
 * Classify an AI client strictly into three distinct visual tiers:
 * - connected: skill already installed
 * - detected: tool found on machine, ready to connect
 * - undetected: not found locally, available for pre-install
 */
export function getAiClientTier(client: Pick<AiClientStatus, "installed" | "detected">): AiClientTier {
  if (client.installed) return "connected";
  if (client.detected) return "detected";
  return "undetected";
}

function tierRank(tier: AiClientTier): number {
  if (tier === "connected") return 0;
  if (tier === "detected") return 1;
  return 2;
}

function categoryRank(cat?: string): number {
  if (cat === "universal") return 0;
  if (cat === "global") return 1;
  if (cat === "domestic") return 2;
  if (cat === "custom") return 3;
  return 4;
}

/**
 * Sort AI assistants strictly: 已接入 → 已检测到 → 未检测到.
 * Within each tier:
 * - connected: out-of-date items first (so user sees "待更新"), then category & name
 * - detected / undetected: universal → global → domestic → custom, then name
 */
export function sortAiClients(clients: AiClientStatus[]): AiClientStatus[] {
  return [...clients].sort((a, b) => {
    const ta = tierRank(getAiClientTier(a));
    const tb = tierRank(getAiClientTier(b));
    if (ta !== tb) return ta - tb;

    if (ta === 0 && a.up_to_date !== b.up_to_date) {
      return a.up_to_date ? 1 : -1;
    }

    const ca = categoryRank(a.category);
    const cb = categoryRank(b.category);
    if (ca !== cb) return ca - cb;

    return a.name.localeCompare(b.name, "zh-Hans-CN", { sensitivity: "base" });
  });
}

export function groupAiClients(clients: AiClientStatus[]): {
  sorted: AiClientStatus[];
  connected: AiClientStatus[];
  detected: AiClientStatus[];
  undetected: AiClientStatus[];
} {
  const sorted = sortAiClients(clients);
  return {
    sorted,
    connected: sorted.filter((c) => getAiClientTier(c) === "connected"),
    detected: sorted.filter((c) => getAiClientTier(c) === "detected"),
    undetected: sorted.filter((c) => getAiClientTier(c) === "undetected"),
  };
}
