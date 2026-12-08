/**
 * Original VetroBox geometric faceted crystal prism logo & default open-source companion orb.
 * Pure monochrome crystal glass aesthetic — zero electric/neon colors, MIT licensed.
 */
export function PrismMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <defs>
        <linearGradient id="vbTop" x1="4" y1="3" x2="32" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.92" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.46" />
        </linearGradient>
        <linearGradient id="vbLeft" x1="4" y1="12" x2="18" y2="33" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.56" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.22" />
        </linearGradient>
        <linearGradient id="vbRight" x1="32" y1="12" x2="18" y2="33" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.34" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.12" />
        </linearGradient>
      </defs>
      <polygon points="18,3 32,12 18,21 4,12" fill="url(#vbTop)" />
      <polygon points="4,12 18,21 18,33 6,24" fill="url(#vbLeft)" />
      <polygon points="32,12 30,24 18,33 18,21" fill="url(#vbRight)" />
      <polyline
        points="4,12 18,33 32,12"
        stroke="currentColor"
        strokeOpacity="0.52"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <polygon
        points="18,3 32,12 30,24 18,33 6,24 4,12"
        stroke="currentColor"
        strokeOpacity="0.45"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PrismCompanionOrb({ size = 128 }: { size?: number }) {
  return (
    <div
      className="relative flex items-center justify-center rounded-full text-[var(--text-primary)]"
      style={{
        width: size,
        height: size,
        background:
          "radial-gradient(circle at 30% 26%, rgba(255,255,255,0.42), rgba(180,188,200,0.22) 48%, rgba(24,26,32,0.58) 100%)",
        boxShadow:
          "0 20px 40px -16px rgba(0,0,0,0.46), inset 0 1.5px 2px rgba(255,255,255,0.58), inset 0 -8px 20px rgba(0,0,0,0.34)",
        border: "1px solid rgba(255,255,255,0.36)",
      }}
    >
      <div
        className="absolute rounded-full pointer-events-none"
        style={{
          width: size * 0.4,
          height: size * 0.2,
          top: size * 0.14,
          left: size * 0.2,
          transform: "rotate(-26deg)",
          background: "linear-gradient(180deg, rgba(255,255,255,0.72), rgba(255,255,255,0))",
          filter: "blur(2px)",
        }}
      />
      <PrismMark size={Math.round(size * 0.46)} />
    </div>
  );
}
