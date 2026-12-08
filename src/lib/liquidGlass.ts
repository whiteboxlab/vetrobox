/**
 * Lightweight pure-CSS optical glass cleanup helper.
 *
 * Ensures no legacy SVG displacement `<filter>` nodes remain mounted over live
 * canvas wallpapers (continuous blur radius is rendered directly inside WallpaperStage.tsx).
 */

export type LiquidGlassIntensity = "matte" | "subtle" | "liquid";

export function syncLiquidGlassFilters(_intensity?: LiquidGlassIntensity): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  delete root.dataset.glass;
  root.dataset.svgLens = "off";

  const legacyFilters = document.querySelectorAll<SVGFilterElement>(
    'svg filter[id^="vetro-lens-"]',
  );
  legacyFilters.forEach((flt) => {
    const svg = flt.closest("svg");
    if (svg) svg.remove();
  });
}
