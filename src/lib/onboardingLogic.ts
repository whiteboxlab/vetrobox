import { DEFAULT_PRISM_PACK } from "./demoSeed";
import type { AiIntegrationStatus, AppSettings, PetPack } from "./types";

export interface OnboardingVisibilityInput {
  settings: Pick<AppSettings, "onboarding_completed" | "active_pack_id">;
  packs: readonly Pick<PetPack, "id">[];
  isTauriRuntime: boolean;
  search?: string;
}

/**
 * Pure gate deciding whether to present the 1-screen first-launch welcome modal.
 *
 * Guarantees:
 * - Explicit `?onboarding=1` always opens it (for browser preview & visual audits).
 * - Never interrupts deep links (`?tab=`, `?open=`, `?showcase=`, `?pack=`).
 * - Never re-appears once `settings.onboarding_completed` is true.
 * - Never nags upgrading existing users who already installed any non-prism pack.
 */
export function shouldShowWelcomeOnboarding(input: OnboardingVisibilityInput): boolean {
  const params = new URLSearchParams(input.search ?? "");
  if (params.get("onboarding") === "1") {
    return true;
  }
  if (!input.isTauriRuntime) {
    return false;
  }
  if (
    params.has("tab") ||
    params.has("open") ||
    params.has("showcase") ||
    params.has("pack")
  ) {
    return false;
  }
  if (input.settings.onboarding_completed) {
    return false;
  }
  const hasCustomPack = input.packs.some((p) => p.id !== DEFAULT_PRISM_PACK.id);
  if (hasCustomPack) {
    return false;
  }
  return true;
}

export interface OnboardingAiPreview {
  connectedCount: number;
  detectedPendingTargets: string[];
  detectedLabels: Array<{ key: string; name: string }>;
}

/**
 * Summarize local AI detection state for the onboarding AI quick-connect strip.
 */
export function summarizeOnboardingAi(status: AiIntegrationStatus | null): OnboardingAiPreview {
  if (!status) {
    return { connectedCount: 0, detectedPendingTargets: [], detectedLabels: [] };
  }
  const seen = new Set<string>();
  const detectedLabels: Array<{ key: string; name: string }> = [];
  const pushLabel = (key: string, name: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    detectedLabels.push({ key, name });
  };

  for (const m of status.shared_pool?.members ?? []) {
    if (m.detected) pushLabel(m.icon_key || m.slug, m.short_label || m.name);
  }
  for (const c of status.clients) {
    if (c.id === "agents") continue;
    if (c.detected) pushLabel(c.icon_key || c.id, c.short_label || c.name);
  }

  const connectedCount = status.clients.filter((c) => c.installed).length;
  const detectedPendingTargets = status.clients
    .filter((c) => c.detected && (!c.installed || !c.up_to_date))
    .map((c) => c.id);

  return {
    connectedCount,
    detectedPendingTargets,
    detectedLabels,
  };
}
