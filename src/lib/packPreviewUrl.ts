import type { RegistryManifest } from "./types";

const CDN_HOSTS = [
  "fastly.jsdelivr.net",
  "gcore.jsdelivr.net",
  "cdn.jsdelivr.net",
] as const;

const RAW_GH_RE =
  /^https:\/\/raw\.githubusercontent\.com\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/(.+)$/i;

const JSDELIVR_GH_RE =
  /^https:\/\/(?:fastly|gcore|cdn|testingcf)\.jsdelivr\.net\/gh\/([^/\s]+)\/([^/@\s]+)@([^/\s]+)\/(.+)$/i;

/**
 * Pure-text metadata seed for the official community pack catalog (0 bytes of image assets).
 * Lets the first-launch onboarding modal render all 4 pack cards at 0ms and start fetching
 * lightweight WebP thumbnails immediately in parallel with the live `registry.json` refresh.
 */
export const DEFAULT_OFFICIAL_REGISTRY_MANIFEST: RegistryManifest = {
  schema_version: 2,
  registry_name: "VetroBox Community Packs v2 (CC BY-NC-SA 4.0)",
  license_notice:
    "所有角色扩展形象包均遵循 CC BY-NC-SA 4.0 协议（原设 ZipZipPipe / 胖次狐），仅限个人非商用自用与署名共享。",
  packs: [
    {
      id: "dafeiyu",
      name: "大肥鱼",
      subtitle: "DeepSeek · 深海鲸鱼娘",
      version: "2.0.0",
      license: "CC BY-NC-SA 4.0",
      credit:
        "原设 ZipZipPipe（胖次狐 / 上善无形）· Q版参考 pa-cafe · VetroBox 2K 动态壁纸、5 态透明桌宠与全套台词衍生",
      source_url: "https://github.com/whiteboxlab/vetrobox-packs",
      size_mb: 29.81,
      sha256: "f403d23a91d0becdd84dbf3e0286e716cd752e2470236d11b0db62e32afedb95",
      download_url:
        "https://github.com/whiteboxlab/vetrobox-packs/releases/download/v2.0.0/dafeiyu-v2.0.0.zip",
      preview_url:
        "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/previews/dafeiyu-thumb.webp",
      tags: ["vetropack-v2", "bundled-phrases", "2k-wallpaper", "vp9-live-pet", "5-states", "deepseek"],
      installed: false,
    },
    {
      id: "hajimi",
      name: "哈基米",
      subtitle: "Gemini · 四角星猫耳",
      version: "2.0.0",
      license: "CC BY-NC-SA 4.0",
      credit:
        "原设 ZipZipPipe（胖次狐 / 上善无形）· 立绘/Q版参考 DesktopGeminiGirl & pa-cafe · VetroBox 2K 动态壁纸、5 态透明桌宠与全套台词衍生",
      source_url: "https://github.com/whiteboxlab/vetrobox-packs",
      size_mb: 33.17,
      sha256: "9e546d4a70a793edb83b25990c86d623c14e0ebee585451c308ae7cb684ed21b",
      download_url:
        "https://github.com/whiteboxlab/vetrobox-packs/releases/download/v2.0.0/hajimi-v2.0.0.zip",
      preview_url:
        "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/previews/hajimi-thumb.webp",
      tags: ["vetropack-v2", "bundled-phrases", "2k-wallpaper", "vp9-live-pet", "5-states", "gemini"],
      installed: false,
    },
    {
      id: "daxiaojie",
      name: "大小姐",
      subtitle: "Claude · 橘发星芒学者",
      version: "2.0.0",
      license: "CC BY-NC-SA 4.0",
      credit:
        "原设 ZipZipPipe（胖次狐 / 上善无形）· Q版参考 pa-cafe / aklnaaw · VetroBox 2K 动态壁纸、5 态透明桌宠与全套台词衍生",
      source_url: "https://github.com/whiteboxlab/vetrobox-packs",
      size_mb: 29.82,
      sha256: "ff85870ef9a04c8b8c6eeb982f6d4c753ad272ac4a0f3048027ff19abe53f1fb",
      download_url:
        "https://github.com/whiteboxlab/vetrobox-packs/releases/download/v2.0.0/daxiaojie-v2.0.0.zip",
      preview_url:
        "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/previews/daxiaojie-thumb.webp",
      tags: ["vetropack-v2", "bundled-phrases", "2k-wallpaper", "vp9-live-pet", "5-states", "claude"],
      installed: false,
    },
    {
      id: "xiaobailong",
      name: "小白龙",
      subtitle: "GPT · 银发紫晶白龙娘",
      version: "2.0.0",
      license: "CC BY-NC-SA 4.0",
      credit:
        "原设 ZipZipPipe（胖次狐 / 上善无形）· Q版参考 pa-cafe / gpt-niang · VetroBox 2K 动态壁纸、5 态透明桌宠与全套台词衍生",
      source_url: "https://github.com/whiteboxlab/vetrobox-packs",
      size_mb: 29.64,
      sha256: "2f6bdbc0c067d9794ea7412a2f189e6db2d5dfc2a42a88dfd96db026c13bbff3",
      download_url:
        "https://github.com/whiteboxlab/vetrobox-packs/releases/download/v2.0.0/xiaobailong-v2.0.0.zip",
      preview_url:
        "https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/previews/xiaobailong-thumb.webp",
      tags: ["vetropack-v2", "bundled-phrases", "2k-wallpaper", "vp9-live-pet", "5-states", "gpt"],
      installed: false,
    },
  ],
};

export function createSeedRegistryManifest(installedIds: ReadonlySet<string>): RegistryManifest {
  return {
    ...DEFAULT_OFFICIAL_REGISTRY_MANIFEST,
    packs: DEFAULT_OFFICIAL_REGISTRY_MANIFEST.packs.map((p) => ({
      ...p,
      installed: installedIds.has(p.id),
    })),
  };
}

function pushUnique(list: string[], url: string) {
  if (!list.includes(url)) {
    list.push(url);
  }
}

/**
 * Expands a pack preview URL into an ordered list of fast CDN candidates with graceful fallbacks.
 *
 * - GitHub raw / jsDelivr URLs prefer Fastly -> Gcore -> main jsDelivr -> raw.githubusercontent.com
 *   (HTTP/2 multiplexing + domestic/global reachability + browser cache).
 * - If the target path is a `-thumb.webp`, appends legacy `-preview.jpg` fallbacks at the tail so
 *   pre-push or stale mirror states still render cleanly instead of showing a broken image.
 * - Local / protocol URLs (`/local-packs/...`, `vetropack://`, `data:image/`, `blob:`, localhost)
 *   are kept verbatim. Unsafe schemes (`javascript:`, `file:`, control chars) return `[]`.
 */
export function buildPreviewCandidateUrls(rawUrl?: string | null): string[] {
  const url = (rawUrl ?? "").trim();
  if (!url || /[\u0000-\u001f\u007f]/.test(url)) {
    return [];
  }

  // Safe local / embedded / custom-protocol preview URLs pass through untouched
  if (
    url.startsWith("/") ||
    url.startsWith("vetropack://") ||
    url.startsWith("http://vetropack.localhost/") ||
    url.startsWith("https://vetropack.localhost/") ||
    url.startsWith("data:image/") ||
    url.startsWith("blob:") ||
    url.startsWith("http://127.0.0.1") ||
    url.startsWith("http://localhost")
  ) {
    return [url];
  }

  // Only allow HTTPS for remote previews
  if (!url.startsWith("https://")) {
    return [];
  }

  const ghMatch = RAW_GH_RE.exec(url) ?? JSDELIVR_GH_RE.exec(url);
  if (!ghMatch) {
    return [url];
  }

  const [, owner, repo, gitRef, filePath] = ghMatch;
  const out: string[] = [];

  pushUnique(out, `https://raw.githubusercontent.com/${owner}/${repo}/${gitRef}/${filePath}`);
  for (const host of CDN_HOSTS) {
    pushUnique(out, `https://${host}/gh/${owner}/${repo}@${gitRef}/${filePath}`);
  }

  // If a lightweight `-thumb.webp` is not yet live on remote/mirror, fall back to legacy `-preview.jpg`
  if (filePath.endsWith("-thumb.webp")) {
    const legacyPath = filePath.replace(/-thumb\.webp$/, "-preview.jpg");
    pushUnique(out, `https://raw.githubusercontent.com/${owner}/${repo}/${gitRef}/${legacyPath}`);
    pushUnique(out, `https://fastly.jsdelivr.net/gh/${owner}/${repo}@${gitRef}/${legacyPath}`);
  }

  return out;
}

/**
 * Groups candidate URLs into parallel race waves so neither proxied users (where raw GitHub
 * is fastest) nor direct mainland users (where jsDelivr Fastly/Gcore is reachable) pay
 * serial fallback latency.
 *
 * - Wave 1 (simultaneous race): `[raw.githubusercontent.com, fastly.jsdelivr.net]`
 * - Wave 2 (simultaneous race): `[gcore.jsdelivr.net, cdn.jsdelivr.net]`
 * - Wave 3 (optional legacy jpg fallback): `[raw legacy jpg, fastly legacy jpg]`
 * - Local/custom URLs: single wave `[[url]]`.
 */
export function buildPreviewRaceWaves(rawUrl?: string | null): string[][] {
  const url = (rawUrl ?? "").trim();
  if (!url || /[\u0000-\u001f\u007f]/.test(url)) {
    return [];
  }
  if (
    url.startsWith("/") ||
    url.startsWith("vetropack://") ||
    url.startsWith("http://vetropack.localhost/") ||
    url.startsWith("https://vetropack.localhost/") ||
    url.startsWith("data:image/") ||
    url.startsWith("blob:") ||
    url.startsWith("http://127.0.0.1") ||
    url.startsWith("http://localhost")
  ) {
    return [[url]];
  }
  if (!url.startsWith("https://")) {
    return [];
  }
  const ghMatch = RAW_GH_RE.exec(url) ?? JSDELIVR_GH_RE.exec(url);
  if (!ghMatch) {
    return [[url]];
  }
  const [, owner, repo, gitRef, filePath] = ghMatch;
  const waves: string[][] = [
    [
      `https://raw.githubusercontent.com/${owner}/${repo}/${gitRef}/${filePath}`,
      `https://fastly.jsdelivr.net/gh/${owner}/${repo}@${gitRef}/${filePath}`,
    ],
    [
      `https://gcore.jsdelivr.net/gh/${owner}/${repo}@${gitRef}/${filePath}`,
      `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${gitRef}/${filePath}`,
    ],
  ];
  if (filePath.endsWith("-thumb.webp")) {
    const legacyPath = filePath.replace(/-thumb\.webp$/, "-preview.jpg");
    waves.push([
      `https://raw.githubusercontent.com/${owner}/${repo}/${gitRef}/${legacyPath}`,
      `https://fastly.jsdelivr.net/gh/${owner}/${repo}@${gitRef}/${legacyPath}`,
    ]);
  }
  return waves;
}
