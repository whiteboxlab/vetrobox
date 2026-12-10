/**
 * Lightweight pure-CSS optical glass attribute marker.
 *
 * Continuous blur radius is rendered directly inside `WallpaperStage.tsx` (WebGL2 Dual Kawase),
 * so no SVG displacement filters are mounted or queried at runtime.
 */

export type LiquidGlassIntensity = "matte" | "subtle" | "liquid";

export function syncLiquidGlassFilters(_intensity?: LiquidGlassIntensity): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if ("glass" in root.dataset) {
    delete root.dataset.glass;
  }
  if (root.dataset.svgLens !== "off") {
    root.dataset.svgLens = "off";
  }
}
