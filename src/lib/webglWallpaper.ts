/**
 * Zero-dependency WebGL2 Optimal Mipmapped Separable-Gaussian Glass Engine.
 *
 * Designed for BOTH zero moiré across 0..24px (static & moving 2K/4K live wallpapers)
 * AND minimal GPU pass/VRAM cost (faster than legacy Dual Kawase in the daily 3..12px range):
 *   1. Lazy source upload + hardware `LINEAR_MIPMAP_LINEAR` mipmaps:
 *      - Static images upload & generate mipmaps ONCE (0 uploads on slider drag / tab switch).
 *      - Live video uploads in-place (`texSubImage2D`) only when a new video frame arrives.
 *      - Hardware trilinear filtering turns Pass A into a single 1-tap anti-aliased downsample!
 *   2. Exact analytical 9-tap separable Gaussian (5 hardware-bilinear fetches H + 5 V) with zero
 *      skipped texels and zero comb-filter sidelobes.
 *   3. Tiered execution that SKIPS redundant higher-res Gaussian passes and needs ZERO upsample FBOs:
 *      - 0.25..5.5px: 1/2-res Gaussian only (3 passes, 2 FBOs)
 *      - 5.5..8.5px:  C1 crossfade 1/2-res Gaussian -> 1/4-res Gaussian
 *      - 8.5..12.5px: 1/4-res Gaussian only (skips 1/2-res Gaussian!)
 *      - 12.5..16px:  C1 crossfade 1/4-res Gaussian -> 1/8-res Gaussian
 *      - 16..24px:    1/8-res Gaussian only (skips both 1/2 & 1/4 Gaussian — 1/64 screen pixels!)
 *   4. Single-pass exact SDF rounded-rectangle composite combining native sharp 2K/4K artwork
 *      outside panels with optical frosted glass inside every `[data-glass-region]` shell.
 */

export interface GlassRect {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

export interface RenderParams {
  source: HTMLVideoElement | HTMLImageElement | null;
  srcW: number;
  srcH: number;
  cssW: number;
  cssH: number;
  posX: number;
  posY: number;
  pureMode: boolean;
  showcaseMode: boolean;
  theme: "obsidian" | "daylight";
  glassBlurPx: number;
  regions: GlassRect[];
}

export interface GaussianTap5 {
  /** Normalized weights [w0, w12, w34] satisfying w0 + 2*w12 + 2*w34 === 1 */
  weights: [number, number, number];
  /** Bilinear texel offsets [off12 ∈ [1,2], off34 ∈ [3,4]] covering all 9 contiguous texels [-4..+4] */
  offsets: [number, number];
}

export type BlurTierMode = "none" | "half" | "half_to_quarter" | "quarter" | "quarter_to_eighth" | "eighth";

export interface BlurStageParams {
  blurPx: number;
  mode: BlurTierMode;
  needBlur: boolean;
  /** Overall blend between sharp background and frosted glass inside panels (0..1) */
  blurMix: number;
  /** Blend between lower and higher tier inside COMPOSITE_FS (0..1) */
  highMix: number;
  /** Which tiers actually execute this frame (redundant higher-res tiers are skipped!) */
  runHalfGauss: boolean;
  runQuarterDown: boolean;
  runQuarterGauss: boolean;
  runEighthDown: boolean;
  runEighthGauss: boolean;
  /** Analytical Gaussian sigmas in each tier's own texel coordinates */
  halfSigma: number;
  quarterSigma: number;
  eighthSigma: number;
}

const MAX_RECTS = 32;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Compute exact bilinear-paired 9-tap (5-fetch) analytical Gaussian weights & offsets.
 * Every sample lies on a bilinear boundary covering all 9 contiguous texels [-4..+4] with zero gaps.
 */
export function computeGaussianTap5(sigma: number): GaussianTap5 {
  const s = Math.max(0.35, Math.min(3.5, Number.isFinite(sigma) ? sigma : 1.0));
  const inv2s2 = 1 / (2 * s * s);
  const g0 = 1;
  const g1 = Math.exp(-1 * inv2s2);
  const g2 = Math.exp(-4 * inv2s2);
  const g3 = Math.exp(-9 * inv2s2);
  const g4 = Math.exp(-16 * inv2s2);

  const w12 = g1 + g2;
  const w34 = g3 + g4;
  const total = g0 + 2 * (w12 + w34);

  const off12 = w12 > 1e-8 ? (1 * g1 + 2 * g2) / w12 : 1.0;
  const off34 = w34 > 1e-8 ? (3 * g3 + 4 * g4) / w34 : 3.0;

  return {
    weights: [g0 / total, w12 / total, w34 / total],
    offsets: [off12, off34],
  };
}

/**
 * Pure, testable continuous 0..24px blur schedule.
 * Guarantees exact C0/C1 continuity at tier handoffs (5.5 / 8.5 / 12.5 / 16.0px) while
 * skipping unused high-res Gaussian passes for minimal GPU work.
 */
export function computeBlurStageParams(rawBlurPx: number): BlurStageParams {
  const blurPx = Math.max(0, Math.min(24, Number.isFinite(rawBlurPx) ? rawBlurPx : 9));
  if (blurPx <= 0.25) {
    return {
      blurPx,
      mode: "none",
      needBlur: false,
      blurMix: 0,
      highMix: 0,
      runHalfGauss: false,
      runQuarterDown: false,
      runQuarterGauss: false,
      runEighthDown: false,
      runEighthGauss: false,
      halfSigma: 0.5,
      quarterSigma: 1.0,
      eighthSigma: 1.0,
    };
  }

  // Smooth CSS-matched Gaussian sigma curves (in each FBO's own texel units)
  // Half (1/2 res):    1 texel = 2 CSS px  -> sigma 0.45..2.20 = 0.9..4.4 CSS px
  // Quarter (1/4 res): 1 texel = 4 CSS px  -> sigma 1.15..2.35 = 4.6..9.4 CSS px
  // Eighth (1/8 res):  1 texel = 8 CSS px  -> sigma 1.20..2.45 = 9.6..19.6 CSS px
  const blurMix = smoothstep(0.0, 1.5, blurPx);
  const halfSigma = 0.45 + clamp01((blurPx - 0.25) / 6.75) * 1.75;
  const quarterSigma = 1.15 + clamp01((blurPx - 5.5) / 10.5) * 1.2;
  const eighthSigma = 1.2 + clamp01((blurPx - 12.5) / 11.5) * 1.25;

  if (blurPx <= 5.5) {
    return {
      blurPx,
      mode: "half",
      needBlur: true,
      blurMix,
      highMix: 0,
      runHalfGauss: true,
      runQuarterDown: false,
      runQuarterGauss: false,
      runEighthDown: false,
      runEighthGauss: false,
      halfSigma,
      quarterSigma,
      eighthSigma,
    };
  }

  if (blurPx <= 8.5) {
    return {
      blurPx,
      mode: "half_to_quarter",
      needBlur: true,
      blurMix: 1,
      highMix: smoothstep(5.5, 8.5, blurPx),
      runHalfGauss: true,
      runQuarterDown: true,
      runQuarterGauss: true,
      runEighthDown: false,
      runEighthGauss: false,
      halfSigma,
      quarterSigma,
      eighthSigma,
    };
  }

  if (blurPx <= 12.5) {
    return {
      blurPx,
      mode: "quarter",
      needBlur: true,
      blurMix: 1,
      highMix: 0,
      runHalfGauss: false,
      runQuarterDown: true,
      runQuarterGauss: true,
      runEighthDown: false,
      runEighthGauss: false,
      halfSigma,
      quarterSigma,
      eighthSigma,
    };
  }

  if (blurPx <= 16.0) {
    return {
      blurPx,
      mode: "quarter_to_eighth",
      needBlur: true,
      blurMix: 1,
      highMix: smoothstep(12.5, 16.0, blurPx),
      runHalfGauss: false,
      runQuarterDown: true,
      runQuarterGauss: true,
      runEighthDown: true,
      runEighthGauss: true,
      halfSigma,
      quarterSigma,
      eighthSigma,
    };
  }

  return {
    blurPx,
    mode: "eighth",
    needBlur: true,
    blurMix: 1,
    highMix: 0,
    runHalfGauss: false,
    runQuarterDown: true,
    runQuarterGauss: false,
    runEighthDown: true,
    runEighthGauss: true,
    halfSigma,
    quarterSigma,
    eighthSigma,
  };
}

const FULLSCREEN_VS = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 pos = vec2(
    gl_VertexID == 1 ? 3.0 : -1.0,
    gl_VertexID == 2 ? 3.0 : -1.0
  );
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

// Pass A: Single-tap hardware trilinear-mipmapped cover-crop + directional veil -> 1/2-res FBO.
// Because `u_source` carries a hardware mipmap chain, GPU screen-space derivatives automatically
// select the exact anti-aliased mip level with 1 texture fetch instead of 13!
const COVER_COPY_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_source;
uniform vec2 u_dstSize;
uniform vec2 u_srcSize;
uniform vec2 u_objPos;
uniform int u_veilMode; // 0=none, 1=obsidian, 2=daylight

vec2 coverUv(vec2 topDownUv) {
  float scale = max(u_dstSize.x / u_srcSize.x, u_dstSize.y / u_srcSize.y);
  vec2 drawSize = u_srcSize * scale;
  vec2 offsetPx = (u_dstSize - drawSize) * u_objPos;
  vec2 px = topDownUv * u_dstSize;
  return clamp((px - offsetPx) / drawSize, vec2(0.001), vec2(0.999));
}

vec3 applyVeil(vec3 col, vec2 topDownUv) {
  if (u_veilMode == 0) return col;
  vec2 dir = vec2(0.72 * u_dstSize.x, 0.10 * u_dstSize.y);
  float t = clamp(dot(topDownUv * u_dstSize, dir) / max(1.0, dot(dir, dir)), 0.0, 1.0);
  float alpha = t < 0.55
    ? mix(0.24, 0.08, t / 0.55)
    : mix(0.08, 0.0, (t - 0.55) / 0.45);
  vec3 veilCol = (u_veilMode == 2) ? vec3(0.965, 0.965, 0.976) : vec3(0.031, 0.035, 0.047);
  return mix(col, veilCol, alpha);
}

void main() {
  vec2 td = vec2(v_uv.x, 1.0 - v_uv.y);
  vec3 col = applyVeil(texture(u_source, coverUv(td)).rgb, td);
  outColor = vec4(col, 1.0);
}
`;

// Pass B: Exact 2x2 area-average box downsample (4 bilinear taps at ±0.5 src texels = 16 src texels covered)
const BOX_DOWN_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_tex;
uniform vec2 u_halfSrcTexel; // 0.5 / srcSize

void main() {
  vec2 h = u_halfSrcTexel;
  vec3 sum = texture(u_tex, v_uv + vec2(-h.x, -h.y)).rgb
           + texture(u_tex, v_uv + vec2( h.x, -h.y)).rgb
           + texture(u_tex, v_uv + vec2(-h.x,  h.y)).rgb
           + texture(u_tex, v_uv + vec2( h.x,  h.y)).rgb;
  outColor = vec4(sum * 0.25, 1.0);
}
`;

// Pass C: Analytical 9-tap separable Gaussian (5 hardware bilinear fetches per axis, zero skipped texels)
const GAUSS_SEP_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_tex;
uniform vec2 u_axisStep; // (1/w, 0) horizontal or (0, 1/h) vertical
uniform vec3 u_weights;  // (w0, w12, w34)
uniform vec2 u_offsets;  // (off12, off34)

void main() {
  vec2 d1 = u_axisStep * u_offsets.x;
  vec2 d2 = u_axisStep * u_offsets.y;
  vec3 sum = texture(u_tex, v_uv).rgb * u_weights.x;
  sum += (texture(u_tex, v_uv + d1).rgb + texture(u_tex, v_uv - d1).rgb) * u_weights.y;
  sum += (texture(u_tex, v_uv + d2).rgb + texture(u_tex, v_uv - d2).rgb) * u_weights.z;
  outColor = vec4(sum, 1.0);
}
`;

// Pass D: Final Single-Pass Native Sharp + Continuous SDF Frosted-Glass Composite
const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_source;
uniform sampler2D u_blurLow;
uniform sampler2D u_blurHigh;
uniform vec2 u_dstSize;
uniform vec2 u_srcSize;
uniform vec2 u_objPos;
uniform int u_pureMode;    // 1=pure architectural gradient
uniform int u_theme;       // 0=obsidian, 1=daylight
uniform int u_veilMode;    // 0=none(showcase), 1=obsidian, 2=daylight
uniform float u_blurMix;   // 0..1 overall blur presence inside panels
uniform float u_highMix;   // 0..1 crossfade between lower and higher blur tier
uniform int u_rectCount;
uniform vec4 u_rects[${MAX_RECTS}];
uniform float u_radii[${MAX_RECTS}];

vec3 pureBackdrop(vec2 td) {
  vec2 p = td * u_dstSize;
  vec2 gDir = vec2(u_dstSize.x * 0.65, u_dstSize.y);
  float t = clamp(dot(p, gDir) / max(1.0, dot(gDir, gDir)), 0.0, 1.0);
  vec3 c;
  if (u_theme == 1) {
    vec3 c0 = vec3(0.973, 0.973, 0.980);
    vec3 c1 = vec3(0.945, 0.949, 0.961);
    vec3 c2 = vec3(0.925, 0.933, 0.949);
    c = t < 0.52 ? mix(c0, c1, t / 0.52) : mix(c1, c2, (t - 0.52) / 0.48);
    float d = length(p - vec2(u_dstSize.x * 0.22, u_dstSize.y * 0.16)) / (max(u_dstSize.x, u_dstSize.y) * 0.5);
    c = mix(c, vec3(1.0), (1.0 - clamp(d, 0.0, 1.0)) * 0.88);
  } else {
    vec3 c0 = vec3(0.071, 0.078, 0.094);
    vec3 c1 = vec3(0.051, 0.055, 0.067);
    vec3 c2 = vec3(0.035, 0.039, 0.047);
    c = t < 0.52 ? mix(c0, c1, t / 0.52) : mix(c1, c2, (t - 0.52) / 0.48);
    float d = length(p - vec2(u_dstSize.x * 0.22, u_dstSize.y * 0.16)) / (max(u_dstSize.x, u_dstSize.y) * 0.5);
    c = mix(c, vec3(1.0), (1.0 - clamp(d, 0.0, 1.0)) * 0.045);
  }
  return c;
}

vec2 coverUv(vec2 topDownUv) {
  float scale = max(u_dstSize.x / u_srcSize.x, u_dstSize.y / u_srcSize.y);
  vec2 drawSize = u_srcSize * scale;
  vec2 offsetPx = (u_dstSize - drawSize) * u_objPos;
  vec2 px = topDownUv * u_dstSize;
  return clamp((px - offsetPx) / drawSize, vec2(0.0005), vec2(0.9995));
}

vec3 applyVeil(vec3 col, vec2 topDownUv) {
  if (u_veilMode == 0) return col;
  vec2 dir = vec2(0.72 * u_dstSize.x, 0.10 * u_dstSize.y);
  float t = clamp(dot(topDownUv * u_dstSize, dir) / max(1.0, dot(dir, dir)), 0.0, 1.0);
  float alpha = t < 0.55
    ? mix(0.24, 0.08, t / 0.55)
    : mix(0.08, 0.0, (t - 0.55) / 0.45);
  vec3 veilCol = (u_veilMode == 2) ? vec3(0.965, 0.965, 0.976) : vec3(0.031, 0.035, 0.047);
  return mix(col, veilCol, alpha);
}

vec3 boostSaturation(vec3 col, float sat) {
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  return clamp(mix(vec3(luma), col, sat), 0.0, 1.0);
}

void main() {
  vec2 td = vec2(v_uv.x, 1.0 - v_uv.y);
  if (u_pureMode == 1) {
    outColor = vec4(pureBackdrop(td), 1.0);
    return;
  }

  vec3 sharp = applyVeil(texture(u_source, coverUv(td)).rgb, td);
  if (u_rectCount <= 0 || u_blurMix <= 0.001) {
    outColor = vec4(sharp, 1.0);
    return;
  }

  vec2 px = td * u_dstSize;
  float minD = 1e6;
  for (int i = 0; i < ${MAX_RECTS}; i++) {
    if (i >= u_rectCount) break;
    vec4 r = u_rects[i];
    float rad = u_radii[i];
    vec2 halfSz = r.zw * 0.5;
    vec2 center = r.xy + halfSz;
    vec2 q = abs(px - center) - (halfSz - vec2(rad));
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
    minD = min(minD, d);
  }

  float inside = 1.0 - smoothstep(-0.75, 0.75, minD);
  if (inside <= 0.001) {
    outColor = vec4(sharp, 1.0);
    return;
  }

  vec3 blurCol = texture(u_blurLow, v_uv).rgb;
  if (u_highMix > 0.001) {
    vec3 highCol = texture(u_blurHigh, v_uv).rgb;
    blurCol = mix(blurCol, highCol, u_highMix);
  }
  blurCol = boostSaturation(blurCol, 1.08);
  outColor = vec4(mix(sharp, blurCol, inside * u_blurMix), 1.0);
}
`;

interface FboTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error("Failed to create WebGL2 shader");
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || "Unknown shader error";
    gl.deleteShader(sh);
    throw new Error(log);
  }
  return sh;
}

function createProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error("Failed to create WebGL2 program");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || "Unknown program link error";
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  return prog;
}

function createLinearTexture(gl: WebGL2RenderingContext, mipmapped = false): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error("Failed to create WebGL2 texture");
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MIN_FILTER,
    mipmapped ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function makeFbo(gl: WebGL2RenderingContext, w: number, h: number): FboTarget {
  const tex = createLinearTexture(gl, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const fbo = gl.createFramebuffer();
  if (!fbo) throw new Error("Failed to create WebGL2 framebuffer");
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, tex, w, h };
}

export class WebGLWallpaperRenderer {
  private gl: WebGL2RenderingContext;
  private vao: WebGLVertexArrayObject;
  private sourceTex: WebGLTexture;
  private coverCopyProg: WebGLProgram;
  private boxDownProg: WebGLProgram;
  private gaussSepProg: WebGLProgram;
  private compositeProg: WebGLProgram;

  // Minimal on-demand FBO pool (zero upsample FBOs, zero extra copy FBOs!):
  // Half (1/2):    fboHalfSrc <-> fboHalfTmp (2 FBOs, covers 0.25..5.5px alone!)
  // Quarter (1/4): fboQuarterSrc <-> fboQuarterTmp (allocated only when blur > 5.5)
  // Eighth (1/8):  fboEighthA <-> fboEighthB (allocated only when blur > 12.5; ~70KB each!)
  private fboHalfSrc: FboTarget | null = null;
  private fboHalfTmp: FboTarget | null = null;
  private fboQuarterSrc: FboTarget | null = null;
  private fboQuarterTmp: FboTarget | null = null;
  private fboEighthA: FboTarget | null = null;
  private fboEighthB: FboTarget | null = null;

  private rectBuf = new Float32Array(MAX_RECTS * 4);
  private radBuf = new Float32Array(MAX_RECTS);
  private sourceTexW = 0;
  private sourceTexH = 0;
  private lastStaticSource: HTMLImageElement | null = null;
  private lastStaticSrcUrl = "";
  private lastVideoSource: HTMLVideoElement | null = null;
  private lastVideoTime = -1;

  private locCover: Record<string, WebGLUniformLocation | null>;
  private locDown: Record<string, WebGLUniformLocation | null>;
  private locGauss: Record<string, WebGLUniformLocation | null>;
  private locComp: Record<string, WebGLUniformLocation | null>;
  private disposed = false;

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error("Failed to create VAO");
    this.vao = vao;
    this.sourceTex = createLinearTexture(gl, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);

    this.coverCopyProg = createProgram(gl, FULLSCREEN_VS, COVER_COPY_FS);
    this.boxDownProg = createProgram(gl, FULLSCREEN_VS, BOX_DOWN_FS);
    this.gaussSepProg = createProgram(gl, FULLSCREEN_VS, GAUSS_SEP_FS);
    this.compositeProg = createProgram(gl, FULLSCREEN_VS, COMPOSITE_FS);

    const loc = (p: WebGLProgram, names: string[]) => {
      const m: Record<string, WebGLUniformLocation | null> = {};
      for (const n of names) m[n] = gl.getUniformLocation(p, n);
      return m;
    };

    this.locCover = loc(this.coverCopyProg, [
      "u_source",
      "u_dstSize",
      "u_srcSize",
      "u_objPos",
      "u_veilMode",
    ]);
    this.locDown = loc(this.boxDownProg, ["u_tex", "u_halfSrcTexel"]);
    this.locGauss = loc(this.gaussSepProg, ["u_tex", "u_axisStep", "u_weights", "u_offsets"]);
    this.locComp = loc(this.compositeProg, [
      "u_source",
      "u_blurLow",
      "u_blurHigh",
      "u_dstSize",
      "u_srcSize",
      "u_objPos",
      "u_pureMode",
      "u_theme",
      "u_veilMode",
      "u_blurMix",
      "u_highMix",
      "u_rectCount",
      "u_rects",
      "u_radii",
    ]);
  }

  static tryCreate(canvas: HTMLCanvasElement): WebGLWallpaperRenderer | null {
    try {
      const gl = canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        desynchronized: false,
        // Preserve drawn framebuffer across intermediate 60/144Hz compositor frames between 24fps video updates!
        preserveDrawingBuffer: true,
        powerPreference: "default",
      });
      if (!gl) return null;
      return new WebGLWallpaperRenderer(gl);
    } catch {
      return null;
    }
  }

  private ensureFbo(cur: FboTarget | null, w: number, h: number): FboTarget {
    if (cur && cur.w === w && cur.h === h) return cur;
    if (cur) {
      this.gl.deleteFramebuffer(cur.fbo);
      this.gl.deleteTexture(cur.tex);
    }
    return makeFbo(this.gl, w, h);
  }

  private ensureTargets(cssW: number, cssH: number, stage: BlurStageParams): void {
    const hw = Math.max(240, Math.round(cssW / 2));
    const hh = Math.max(135, Math.round(cssH / 2));
    this.fboHalfSrc = this.ensureFbo(this.fboHalfSrc, hw, hh);
    if (stage.runHalfGauss) {
      this.fboHalfTmp = this.ensureFbo(this.fboHalfTmp, hw, hh);
    }
    if (stage.runQuarterDown) {
      const qw = Math.max(120, Math.round(hw / 2));
      const qh = Math.max(68, Math.round(hh / 2));
      this.fboQuarterSrc = this.ensureFbo(this.fboQuarterSrc, qw, qh);
      if (stage.runQuarterGauss) {
        this.fboQuarterTmp = this.ensureFbo(this.fboQuarterTmp, qw, qh);
      }
      if (stage.runEighthDown) {
        const ew = Math.max(64, Math.round(qw / 2));
        const eh = Math.max(36, Math.round(qh / 2));
        this.fboEighthA = this.ensureFbo(this.fboEighthA, ew, eh);
        this.fboEighthB = this.ensureFbo(this.fboEighthB, ew, eh);
      }
    }
  }

  private runBoxDown(src: FboTarget, dst: FboTarget): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.useProgram(this.boxDownProg);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1i(this.locDown.u_tex, 1);
    gl.uniform2f(this.locDown.u_halfSrcTexel, 0.5 / src.w, 0.5 / src.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private runSeparableGaussian(
    src: FboTarget,
    tmp: FboTarget,
    dst: FboTarget,
    sigma: number,
  ): void {
    const gl = this.gl;
    const tap = computeGaussianTap5(sigma);
    gl.useProgram(this.gaussSepProg);
    gl.uniform3f(this.locGauss.u_weights, tap.weights[0], tap.weights[1], tap.weights[2]);
    gl.uniform2f(this.locGauss.u_offsets, tap.offsets[0], tap.offsets[1]);
    gl.activeTexture(gl.TEXTURE1);
    gl.uniform1i(this.locGauss.u_tex, 1);

    // Horizontal pass: src -> tmp
    gl.bindFramebuffer(gl.FRAMEBUFFER, tmp.fbo);
    gl.viewport(0, 0, tmp.w, tmp.h);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform2f(this.locGauss.u_axisStep, 1 / src.w, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Vertical pass: tmp -> dst
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.bindTexture(gl.TEXTURE_2D, tmp.tex);
    gl.uniform2f(this.locGauss.u_axisStep, 0, 1 / tmp.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  render(p: RenderParams): boolean {
    const gl = this.gl;
    if (this.disposed || gl.isContextLost()) return false;

    const canvas = gl.canvas as HTMLCanvasElement;
    // Lock backing resolution strictly to viewport DPR (never resize swapchain on image<->video or pack switches!)
    const targetScale = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(p.cssW * targetScale);
    const targetH = Math.round(p.cssH * targetScale);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const hasSrc = !p.pureMode && Boolean(p.source) && p.srcW > 0 && p.srcH > 0;

    gl.bindVertexArray(this.vao);

    if (!hasSrc) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, targetW, targetH);
      gl.useProgram(this.compositeProg);
      gl.uniform2f(this.locComp.u_dstSize, p.cssW, p.cssH);
      gl.uniform1i(this.locComp.u_pureMode, 1);
      gl.uniform1i(this.locComp.u_theme, p.theme === "daylight" ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    }

    // Step 1: Lazy GPU texture upload + hardware mipmap chain (0 uploads on static slider drag / tab switch!)
    const src = p.source!;
    let needUpload = this.sourceTexW !== p.srcW || this.sourceTexH !== p.srcH;
    if (src instanceof HTMLImageElement) {
      if (this.lastStaticSource !== src || this.lastStaticSrcUrl !== src.currentSrc) {
        needUpload = true;
      }
    } else {
      const ct = src.currentTime;
      if (this.lastVideoSource !== src || ct !== this.lastVideoTime) needUpload = true;
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
    if (needUpload) {
      if (this.sourceTexW !== p.srcW || this.sourceTexH !== p.srcH) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
        this.sourceTexW = p.srcW;
        this.sourceTexH = p.srcH;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
      }
      gl.generateMipmap(gl.TEXTURE_2D);
      if (src instanceof HTMLImageElement) {
        this.lastStaticSource = src;
        this.lastStaticSrcUrl = src.currentSrc;
        this.lastVideoSource = null;
        this.lastVideoTime = -1;
      } else {
        this.lastStaticSource = null;
        this.lastStaticSrcUrl = "";
        this.lastVideoSource = src;
        this.lastVideoTime = src.currentTime;
      }
    }

    const veilMode = p.showcaseMode ? 0 : p.theme === "daylight" ? 2 : 1;
    const stage = computeBlurStageParams(p.glassBlurPx);
    const needBlur = !p.showcaseMode && p.regions.length > 0 && stage.needBlur;

    let lowTex: WebGLTexture | null = null;
    let highTex: WebGLTexture | null = null;

    if (needBlur) {
      this.ensureTargets(p.cssW, p.cssH, stage);
      const halfSrc = this.fboHalfSrc!;

      // Pass A: Single-tap hardware-mipmapped cover+veil copy -> 1/2-res `halfSrc`
      gl.bindFramebuffer(gl.FRAMEBUFFER, halfSrc.fbo);
      gl.viewport(0, 0, halfSrc.w, halfSrc.h);
      gl.useProgram(this.coverCopyProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
      gl.uniform1i(this.locCover.u_source, 0);
      gl.uniform2f(this.locCover.u_dstSize, p.cssW, p.cssH);
      gl.uniform2f(this.locCover.u_srcSize, p.srcW, p.srcH);
      gl.uniform2f(this.locCover.u_objPos, p.posX, p.posY);
      gl.uniform1i(this.locCover.u_veilMode, veilMode);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Build lower-resolution box pyramid BEFORE any in-place Gaussian overwrites `halfSrc` / `quarterSrc`
      if (stage.runQuarterDown) {
        this.runBoxDown(halfSrc, this.fboQuarterSrc!);
      }
      if (stage.runEighthDown) {
        this.runBoxDown(this.fboQuarterSrc!, this.fboEighthA!);
      }

      // Run ONLY the Gaussian tier(s) active for the current blur radius!
      let halfResultTex: WebGLTexture | null = null;
      let quarterResultTex: WebGLTexture | null = null;
      let eighthResultTex: WebGLTexture | null = null;

      if (stage.runHalfGauss) {
        this.runSeparableGaussian(halfSrc, this.fboHalfTmp!, halfSrc, stage.halfSigma);
        halfResultTex = halfSrc.tex;
      }
      if (stage.runQuarterGauss) {
        this.runSeparableGaussian(
          this.fboQuarterSrc!,
          this.fboQuarterTmp!,
          this.fboQuarterSrc!,
          stage.quarterSigma,
        );
        quarterResultTex = this.fboQuarterSrc!.tex;
      }
      if (stage.runEighthGauss) {
        this.runSeparableGaussian(
          this.fboEighthA!,
          this.fboEighthB!,
          this.fboEighthA!,
          stage.eighthSigma,
        );
        eighthResultTex = this.fboEighthA!.tex;
      }

      if (stage.mode === "half") {
        lowTex = halfResultTex;
        highTex = halfResultTex;
      } else if (stage.mode === "half_to_quarter") {
        lowTex = halfResultTex;
        highTex = quarterResultTex;
      } else if (stage.mode === "quarter") {
        lowTex = quarterResultTex;
        highTex = quarterResultTex;
      } else if (stage.mode === "quarter_to_eighth") {
        lowTex = quarterResultTex;
        highTex = eighthResultTex;
      } else {
        lowTex = eighthResultTex;
        highTex = eighthResultTex;
      }
    }

    // Pass D: Single-pass final SDF rounded-rectangle composite straight to screen!
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, targetW, targetH);
    gl.useProgram(this.compositeProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
    gl.uniform1i(this.locComp.u_source, 0);

    if (needBlur && lowTex && highTex) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, lowTex);
      gl.uniform1i(this.locComp.u_blurLow, 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, highTex);
      gl.uniform1i(this.locComp.u_blurHigh, 2);
    }

    gl.uniform2f(this.locComp.u_dstSize, p.cssW, p.cssH);
    gl.uniform2f(this.locComp.u_srcSize, p.srcW, p.srcH);
    gl.uniform2f(this.locComp.u_objPos, p.posX, p.posY);
    gl.uniform1i(this.locComp.u_pureMode, 0);
    gl.uniform1i(this.locComp.u_theme, p.theme === "daylight" ? 1 : 0);
    gl.uniform1i(this.locComp.u_veilMode, veilMode);
    gl.uniform1f(this.locComp.u_blurMix, needBlur ? stage.blurMix : 0);
    gl.uniform1f(this.locComp.u_highMix, needBlur ? stage.highMix : 0);

    const count = needBlur ? Math.min(MAX_RECTS, p.regions.length) : 0;
    gl.uniform1i(this.locComp.u_rectCount, count);
    if (count > 0) {
      for (let i = 0; i < count; i++) {
        const reg = p.regions[i];
        this.rectBuf[i * 4 + 0] = reg.x;
        this.rectBuf[i * 4 + 1] = reg.y;
        this.rectBuf[i * 4 + 2] = reg.w;
        this.rectBuf[i * 4 + 3] = reg.h;
        this.radBuf[i] = reg.r;
      }
      gl.uniform4fv(this.locComp.u_rects, this.rectBuf);
      gl.uniform1fv(this.locComp.u_radii, this.radBuf);
    }

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    const delFbo = (t: FboTarget | null) => {
      if (!t) return;
      gl.deleteFramebuffer(t.fbo);
      gl.deleteTexture(t.tex);
    };
    delFbo(this.fboHalfSrc);
    delFbo(this.fboHalfTmp);
    delFbo(this.fboQuarterSrc);
    delFbo(this.fboQuarterTmp);
    delFbo(this.fboEighthA);
    delFbo(this.fboEighthB);
    gl.deleteTexture(this.sourceTex);
    gl.deleteProgram(this.coverCopyProg);
    gl.deleteProgram(this.boxDownProg);
    gl.deleteProgram(this.gaussSepProg);
    gl.deleteProgram(this.compositeProg);
    gl.deleteVertexArray(this.vao);
  }
}
