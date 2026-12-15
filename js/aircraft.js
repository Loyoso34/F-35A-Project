// F-35A Lightning II — fully procedural, real-scale model (v6 rebuild).
// Axes: nose -Z, up +Y, right wing +X; 1 unit = 1 m. "Station" s = metres aft of the nose tip,
// z = s - CG_STATION. Overall length 15.67 m (nose tip to stabilator root trailing edge),
// span 10.67 m, height 4.38 m with the gear down.
//
// Construction overview (all geometry is generated here, no external assets):
//   - Fuselage: one lofted skin of 49 cross-sections with a fixed 34-point ring topology
//     (spine/deck, top shoulder curve, sharp chine, soffit, side wall, lower corner, flat belly).
//     The ring is defined by smooth (monotone cubic) parameter curves, so every station is exact
//     and other parts can be fitted to the skin analytically (no ray casting at load time).
//   - Inlets: the skin carries the inner inlet wall (with the DSI bump), a separate cowl shell
//     carries the raked lip and the outer cheek, and a dark duct closes the aperture: from the
//     lip it narrows and fades to black, ending in a black cap, so nothing is see-through.
//   - Wings (35 deg LE, forward-swept TE, clipped tips) with separate LEFs, flaperons and ailerons;
//     canted twin fins with rudders; all-moving stabilators on the tail booms; serrated nozzle.
//   - Paint: matte LO grey; panel lines come from a procedurally drawn normal + roughness atlas
//     projected in aircraft space (top / side / bottom views), darker soot near the exhaust.
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { CockpitDisplay } from './pcd.js';
import { makeMilInsigniaTexture, makeTextTexture, makeFlameNoiseTexture, makeGlowTexture, makeMacroNoiseTexture, makeGearBayTexture } from './textures.js';
import { getLivery } from './liveries.js';

// toNonIndexed() on an already non-indexed geometry logs a warning: only convert indexed ones
const nonIndexed = (g) => (g.index ? g.toNonIndexed() : g);
const DEG = Math.PI / 180;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

// Centre-of-gravity station (8.9 m aft of the nose) keeps the flight model's gear arms.
const CG_STATION = 8.9;
export const F35 = {
  length: 15.67, span: 10.67, height: 4.38,
  cgStation: CG_STATION,
  wheelBottomY: -2.25,
  noseGearZ: 3.68 - CG_STATION, mainGearZ: 0.8, mainGearX: 2.17,
  pilotEye: new THREE.Vector3(0, 1.26, 4.95 - CG_STATION),
};
function st(s) { return s - CG_STATION; }

// The real F-35A has ONE nose wheel; the twin-wheel nose leg was requested for this model.
// Set to 1 for the single-wheel (real) layout.
const NOSE_WHEELS = 2;

// Vertex-colour helper: single flat colour (lets many small parts share one draw call)
function paintVC(g, hex, f = 1) {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r * f; a[i * 3 + 1] = c.g * f; a[i * 3 + 2] = c.b * f; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

// ---------------------------------------------------------------------------
// Monotone cubic (Fritsch-Carlson) curve through [s, value] knots: smooth, never overshoots.
function mono(knots) {
  const n = knots.length, xs = knots.map((k) => k[0]), ys = knots.map((k) => k[1]);
  const d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}
const knotsOf = (fn, list) => list.map((s) => [s, fn(s)]);

// ---------------------------------------------------------------------------
// Fuselage definition
// Canopy: [station, half width of the base, top height, deck (sill) height]. The deck edge of
// the fuselage skin IS the canopy base, so the transparency sits on the skin without a gap.
const CANOPY = [
  [2.95, 0.10, 0.602, 0.587], [3.15, 0.29, 0.73, 0.605], [3.35, 0.40, 0.86, 0.62], [3.6, 0.48, 1.00, 0.635],
  [3.85, 0.535, 1.13, 0.65], [4.1, 0.565, 1.24, 0.66], [4.35, 0.585, 1.33, 0.67], [4.6, 0.598, 1.40, 0.68],
  [4.85, 0.605, 1.445, 0.69], [5.1, 0.605, 1.465, 0.70], [5.35, 0.60, 1.46, 0.715], [5.6, 0.585, 1.435, 0.745],
  [5.85, 0.56, 1.39, 0.78], [6.1, 0.52, 1.32, 0.82], [6.35, 0.46, 1.23, 0.87], [6.6, 0.37, 1.13, 0.92],
  [6.8, 0.27, 1.05, 0.96], [7.0, 0.16, 1.005, 0.995],
];
const CANOPY_S0 = 2.95, CANOPY_S1 = 7.0;
const CANOPY_N = 2.4;          // superellipse exponent of the canopy cross-section
const FRAME_S0 = 6.6;          // opaque faceted canopy frame from here to the canopy's aft end
const NOSE_S = [0, 0.1, 0.25, 0.45, 0.7, 1.0, 1.4, 1.9, 2.4];
const noseYT = (s) => -0.19 + 0.775 * Math.pow(s / 2.9, 0.75);          // radome top line
const noseXC = (s) => 0.012 + 1.188 * Math.pow(s / 4.55, 0.8);           // chine planform
const noseYB = (s) => -0.215 - 0.465 * Math.pow(s / 3.0, 0.85);          // radome bottom line
const P = {
  // spine / deck (top centre)
  yT: mono([...knotsOf(noseYT, NOSE_S), ...CANOPY.map((c) => [c[0], c[3]]), [7.6, 1.045], [8.6, 1.06], [9.6, 1.02], [10.6, 0.95],
    [11.6, 0.86], [12.6, 0.76], [13.6, 0.67], [14.4, 0.63], [15.05, 0.62]]),
  canW: mono(CANOPY.map((c) => [c[0], c[1]])),
  canTop: mono(CANOPY.map((c) => [c[0], c[2]])),
  dkAft: mono([[7.0, 0.16], [7.6, 0.17], [11.0, 0.14], [13.0, 0.10], [15.05, 0.05]]),
  // chine (sharp edge): planform half width and height
  xC: mono([...knotsOf(noseXC, [...NOSE_S, 2.9, 3.5, 4.0]), [4.55, 1.20], [5.0, 1.33], [5.5, 1.44], [6.0, 1.53], [6.5, 1.615], [7.0, 1.69],
    [7.5, 1.75], [8.0, 1.78], [11.4, 1.78], [12.2, 1.70], [13.0, 1.52], [13.8, 1.25], [14.4, 1.0], [15.05, 0.70]]),
  yC: mono([[0, -0.205], [2.9, -0.045], [4.55, 0.05], [5.5, 0.045], [6.5, 0.0], [7.3, -0.05], [11.4, -0.05], [13.0, -0.02], [14.4, 0.02], [15.05, 0.06]]),
  // bottom centre
  yB: mono([...knotsOf(noseYB, NOSE_S), [3.0, -0.68], [4.0, -0.765], [5.0, -0.83], [6.0, -0.93], [6.6, -1.0], [7.0, -1.035], [7.3, -1.04],
    [10.8, -1.04], [11.5, -0.985], [12.4, -0.87], [13.4, -0.72], [14.2, -0.60], [15.05, -0.54]]),
  // top shoulder curve: departure angle at the deck edge and arrival angle at the chine (deg)
  dep: mono([[0, 0], [2.6, 0], [3.1, 16], [6.4, 16], [7.4, 3], [11.5, 3], [13.5, 8], [15.05, 8]]),
  arr: mono([[0, 48], [2.6, 52], [3.3, 62], [6.0, 60], [7.6, 24], [11.5, 24], [13.5, 30], [15.05, 36]]),
  // inner (forebody / inlet wall) lower corner
  xKi: mono([...knotsOf((s) => 0.56 * noseXC(s), [...NOSE_S, 2.9, 3.5, 4.0, 4.4]), [4.8, 0.62], [6.2, 0.70], [7.0, 0.74]]),
  kKi: mono([[0, 0.22], [3.5, 0.20], [4.5, 0.12], [7.0, 0.12]]),
  xD: mono([[4.3, 0.78], [4.55, 0.80], [5.5, 0.84], [6.2, 0.90], [7.0, 0.95]]),   // soffit (inlet ceiling) inner edge
  // outer (cowl / cheek / mid body) lower corner
  dK: mono([[4.4, 0.16], [5.2, 0.20], [7.0, 0.24], [7.6, 0.305]]),
  xKo: mono([[7.6, 1.45], [10.8, 1.45], [11.4, 1.42], [12.4, 1.22], [13.4, 0.95], [14.4, 0.70], [15.05, 0.50]]),
  yKo: mono([[4.4, -0.66], [5.0, -0.68], [6.0, -0.80], [7.0, -0.94], [7.6, -0.95], [10.8, -0.95], [11.5, -0.90], [12.4, -0.79],
    [13.4, -0.62], [14.4, -0.45], [15.05, -0.42]]),
  nb: mono([[0, 2.0], [3, 2.2], [5, 2.6], [7, 3.2], [12, 3.2], [15.05, 2.4]]),
};
const INLET = { sA: 4.55, xA: 1.20, yA: 0.05, sMerge: 7.0, sBlend: 6.25, sDuctEnd: 6.15 };
// Inlet lip rake: lower points sit further aft, the lower lip is swept slightly forward inboard
const lipStation = (x, y) => INLET.sA + 0.62 * (INLET.yA - y) - 0.10 * (INLET.xA - x);
// DSI bump on the inner inlet wall (bell shaped, metres)
// (peak just ahead of the lip, so it reads as a hump on the forebody in front of each intake)
function bumpAt(s, y) { const u = (s - 4.42) / 0.58, v = (y + 0.30) / 0.33, r = 1 - u * u - v * v; return r > 0 ? 0.125 * r * r : 0; }
const NOZ = { y0: 0.06, r: 0.60, sEnd: 15.05 };
// Bottom columns at x = 1.30 / 1.10 / 0.60 / 0.10 when the lower corner is at 1.45 (weapon bay edges)
const BOT_F = [1.30, 1.10, 0.60, 0.10].map((x) => x / 1.45);
// Ring columns (right half, top centre -> bottom centre)
const C = { TC: 0, DK: 1, CH: 7, SD: 8, W1: 9, W2: 10, W3: 11, K: 12, B1: 13, B2: 14, B3: 15, B4: 16, BC: 17, N: 18 };
const RING_N = 2 * C.N - 2;            // 34 points around
const leftIdx = (k) => RING_N - k;      // full-ring index of the mirrored right column k (1..16)

function bez(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]];
}
const lerp2 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
function deckHalf(s) {
  if (s < CANOPY_S0) return 0.10 * ss(2.2, CANOPY_S0, s);
  if (s <= CANOPY_S1) return P.canW(s);
  return P.dkAft(s);
}
// Side wall between soffit edge D and lower corner K, slightly convex
function wallPts(D, K, bulge) {
  const dx = K[0] - D[0], dy = K[1] - D[1], L = Math.hypot(dx, dy) || 1;
  const nx = -dy / L, ny = dx / L;
  return [0.25, 0.5, 0.75].map((t) => { const b = bulge * L * 4 * t * (1 - t); return [D[0] + dx * t + nx * b, D[1] + dy * t + ny * b]; });
}
function bottomPts(K, yB, nb) { return BOT_F.map((f) => [K[0] * f, yB + (K[1] - yB) * Math.pow(f, nb)]); }
function innerK(s) { const yC = P.yC(s), yB = P.yB(s); return [P.xKi(s), yB + P.kKi(s) * (yC - yB)]; }
// Lower ring part [SD, W1, W2, W3, K, B1, B2, B3, B4] of the forebody / inner inlet wall
function lowerInner(s) {
  const CH = [P.xC(s), P.yC(s)], K = innerK(s);
  const pD = lerp2(CH, K, 0.035), fS = ss(4.32, 4.52, s);
  const D = lerp2(pD, [P.xD(s), CH[1] - 0.02], fS);
  const W = wallPts(D, K, 0.02);
  for (const w of W) w[0] += bumpAt(s, w[1]);
  return [D, ...W, K, ...bottomPts(K, P.yB(s), P.nb(s))];
}
// Lower ring part of the outer shape: cowl + cheek in the inlet zone, plain body aft of it
function lowerOuter(s) {
  const CH = [P.xC(s), P.yC(s)];
  const K = [s <= 7.6 ? CH[0] - P.dK(s) : P.xKo(s), P.yKo(s)];
  const D = lerp2(CH, K, 0.035), W = wallPts(D, K, 0.02);
  const mid = bottomPts(K, P.yB(s), P.nb(s));
  if (s < INLET.sMerge) {
    // cowl bottom runs from the outer corner in to the attach point on the inner wall's corner
    const t = ss(INLET.sBlend, INLET.sMerge, s);
    const Cp = lerp2(innerK(s), mid[1], t);
    const B1c = lerp2(K, Cp, 0.45); B1c[1] -= 0.012;
    return [D, ...W, K, lerp2(B1c, mid[0], t), Cp, mid[2], mid[3]];
  }
  return [D, ...W, K, ...mid];
}
/** Analytic right-half cross-section at station s: 18 [x, y] points, top centre -> bottom centre. */
function ringR(s) {
  const yT = P.yT(s), dk = deckHalf(s), xC = P.xC(s), yC = P.yC(s);
  const d = P.dep(s) * DEG, a = P.arr(s) * DEG, L = Math.hypot(xC - dk, yC - yT);
  const p0 = [dk, yT], p3 = [xC, yC];
  const p1 = [dk + 0.42 * L * Math.cos(d), yT - 0.42 * L * Math.sin(d)];
  const p2 = [xC - 0.38 * L * Math.cos(a), yC + 0.38 * L * Math.sin(a)];
  const top = [[0, yT], [dk, yT], ...[0.16, 0.33, 0.5, 0.67, 0.84].map((t) => bez(p0, p1, p2, p3, t)), [xC, yC]];
  let low;
  if (s < INLET.sBlend) low = lowerInner(s);
  else if (s >= INLET.sMerge) low = lowerOuter(s);
  else { const t = ss(INLET.sBlend, INLET.sMerge, s), A = lowerInner(s), B = lowerOuter(s); low = A.map((p, i) => lerp2(p, B[i], t)); }
  const ring = [...top, ...low, [0, P.yB(s)]];
  // Aft body morphs into the round nozzle shroud
  if (s > 12.8) {
    const mt = Math.pow(ss(12.8, NOZ.sEnd, s), 1.15);
    for (const p of ring) {
      const th = Math.atan2(p[1] - NOZ.y0, p[0]);
      p[0] = lerp(p[0], NOZ.r * Math.cos(th), mt); p[1] = lerp(p[1], NOZ.y0 + NOZ.r * Math.sin(th), mt);
    }
  }
  return ring;
}
// Outer (cowl) columns [CH, SD, W1, W2, W3, K, B1, B2(attach)] at station s
function cowlCols(s) { const lo = lowerOuter(s); return [[P.xC(s), P.yC(s)], ...lo.slice(0, 7)]; }

// Loft stations (canopy stations are shared with the canopy so its base matches the deck edge)
const BODY_S = [0, 0.08, 0.2, 0.38, 0.6, 0.9, 1.25, 1.65, 2.05, 2.5, 2.95, 3.15, 3.35, 3.6, 3.85, 4.1, 4.35, 4.5, 4.6, 4.85,
  5.1, 5.35, 5.6, 5.85, 6.1, 6.35, 6.6, 6.8, 7.0, 7.3, 7.65, 8.1, 8.6, 9.1, 9.6, 10.1, 10.5, 10.8, 11.2, 11.6, 12.0, 12.4,
  12.8, 13.2, 13.6, 14.0, 14.4, 14.75, 15.05];

// Lower / upper skin height at |x| on an analytic section (exported helpers, kept for API compatibility)
function sectionY(ring, x, lower) {
  const ax = Math.abs(x);
  let best = lower ? Infinity : -Infinity;
  const k0 = lower ? C.CH : 0, k1 = lower ? C.BC : C.CH;
  for (let k = k0; k < k1; k++) {
    const a = ring[k], b = ring[k + 1], lo = Math.min(a[0], b[0]), hi = Math.max(a[0], b[0]);
    if (ax < lo - 1e-6 || ax > hi + 1e-6) continue;
    const t = hi - lo < 1e-6 ? 0 : clamp((ax - a[0]) / (b[0] - a[0]), 0, 1);
    const y = a[1] + (b[1] - a[1]) * t;
    if (lower ? y < best : y > best) best = y;
  }
  if (best === Infinity || best === -Infinity) return lower ? ring[C.BC][1] : ring[C.CH][1];
  return best;
}
export function lerpProfile(table, s) {
  if (s <= table[0][0]) return table[0][1];
  if (s >= table[table.length - 1][0]) return table[table.length - 1][1];
  for (let i = 0; i < table.length - 1; i++) {
    const [s0, a] = table[i], [s1, b] = table[i + 1];
    if (s >= s0 && s <= s1) {
      const t = (s - s0) / (s1 - s0), k = t * t * (3 - 2 * t), out = {};
      for (const key of Object.keys(a)) out[key] = a[key] + (b[key] - a[key]) * k;
      return out;
    }
  }
  return table[0][1];
}
export function bodyTop(s) { return P.yT(s); }
export function bodyBottom(s) { return P.yB(s); }
export function bodyHalfWidth(s) { return Math.max(...ringR(s).map((p) => p[0])); }
export function bottomSurfaceY(s, x) { return sectionY(ringR(s), x, true); }
export function hullBottomY(s, x) { return sectionY(ringR(s), x, true); }
export function topSurfaceY(s, x) { return sectionY(ringR(s), x, false); }
export function sideSurfaceX(s, y) {
  const r = ringR(s); let best = 0;
  for (let k = 0; k < C.BC; k++) {
    const a = r[k], b = r[k + 1], lo = Math.min(a[1], b[1]), hi = Math.max(a[1], b[1]);
    if (y < lo - 1e-6 || y > hi + 1e-6) continue;
    const t = hi - lo < 1e-6 ? 0 : clamp((y - a[1]) / (b[1] - a[1]), 0, 1);
    best = Math.max(best, a[0] + (b[0] - a[0]) * t);
  }
  return best;
}

// ---------------------------------------------------------------------------
// Internal weapon bays (one per side). Opening in the belly skin at |x| = x0..x1, s = s0..s1;
// two doors (inner hinged at x0, outer hinged at x1) meet at xs. AIM-120C carry position:
// axis (mx, my), mid-station ms; the ejector pushes the missile down by `stroke`.
export const BAY = {
  x0: 0.10, x1: 1.10, xs: 0.60, gap: 0.0012, s0: 7.0, s1: 10.8, ceil: -0.40,
  mx: 0.60, my: -0.624, ms: 8.905, railY: -0.4875, stroke: 0.22, tilt: 6 * DEG,
};
export const MISSILE = { len: 3.65, r: 0.089, span: 0.447 };

// Effect light: missile launches and nearby explosions light the aircraft. No real scene light is
// added (that would recompile every material); a shared uniform is injected into the paint, bay,
// missile and gear shaders instead. Position is in VIEW space (weapons.js updates it every frame).
export const FX_LIGHT = { uFxPos: { value: new THREE.Vector3() }, uFxCol: { value: new THREE.Color(0, 0, 0) }, uFxFall: { value: 0.08 } };
function addFxLight(sh) {
  Object.assign(sh.uniforms, FX_LIGHT);
  sh.fragmentShader = 'uniform vec3 uFxPos;\nuniform vec3 uFxCol;\nuniform float uFxFall;\n' + sh.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
  {
    vec3 fxL = uFxPos + vViewPosition;
    float fxD2 = dot(fxL, fxL);
    float fxN = max(dot(normal, fxL * inversesqrt(max(fxD2, 1e-4))), 0.0) * 0.85 + 0.15;
    reflectedLight.directDiffuse += BRDF_Lambert(diffuseColor.rgb) * uFxCol * (fxN / (1.0 + fxD2 * uFxFall));
  }`);
}
export function withFxLight(mat, key) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => { if (prev && prev !== withFxLight._noop) prev(sh, r); addFxLight(sh); };
  mat.customProgramCacheKey = () => key;
  return mat;
}
withFxLight._noop = THREE.Material.prototype.onBeforeCompile;

// ---------------------------------------------------------------------------
// AIM-120C AMRAAM (clipped-fin internal-carriage version): 3.65 m, 178 mm diameter, fin span
// ~447 mm in X layout. Axis along -z (nose forward), suspension lugs on +y. Body of revolution
// with hard colour bands as vertex colours; one mesh, shared by bay, rail and flying missiles.
const _tmpScale = new THREE.Vector3();
let MISSILE_GEO = null, MISSILE_MAT = null;
export function getMissileGeometry() {
  if (MISSILE_GEO) return MISSILE_GEO;
  const L = MISSILE.len, R = MISSILE.r, half = L / 2;
  const RADOME = 0xe2e4e6, BODY = 0xcdd1d5, YEL = 0xc8a22c, BRN = 0x75583a, AFT = 0x8d9297, NOZC = 0x2b2d30, FIN = 0xc3c7cb;
  const PR = [
    [0.0005, 0, 0xb9bdc2], [0.018, 0.025, RADOME], [0.04, 0.09, RADOME], [0.06, 0.18, RADOME], [0.075, 0.28, RADOME], [0.085, 0.38, RADOME], [R, 0.47, RADOME],
    [R, 0.47, BODY], [R, 0.62, BODY], [R, 0.62, YEL], [R, 0.675, YEL], [R, 0.675, BODY], [R, 2.0, BODY], [R, 2.0, BRN], [R, 2.055, BRN], [R, 2.055, BODY],
    [R, 3.48, BODY], [R, 3.48, AFT], [0.084, 3.58, AFT], [0.078, 3.63, AFT], [0.078, 3.63, NOZC], [0.066, 3.65, NOZC], [0.045, 3.6, NOZC], [0.0005, 3.6, NOZC],
  ];
  const lathe = new THREE.LatheGeometry(PR.map(([r, d]) => new THREE.Vector2(r, half - d)), 10);
  {
    const n = lathe.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color();
    for (let i = 0; i < n; i++) { c.setHex(PR[i % PR.length][2]); a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    lathe.setAttribute('color', new THREE.BufferAttribute(a, 3));
  }
  lathe.rotateX(-Math.PI / 2);
  const parts = [nonIndexed(lathe)];
  const fin = (phi, dLE0, dTE0, dLE1, dTE1, rOut, t, hex) => {
    const u = V3(Math.sin(phi), Math.cos(phi), 0), w = V3(Math.cos(phi), -Math.sin(phi), 0);
    const P2 = (d, r) => V3(0, 0, d - half).addScaledVector(u, r);
    const q = [P2(dLE0, R * 0.95), P2(dLE1, rOut), P2(dTE1, rOut), P2(dTE0, R * 0.95)];
    const top = q.map((p) => p.clone().addScaledVector(w, t / 2)), bot = q.map((p) => p.clone().addScaledVector(w, -t / 2));
    const tri = [], quad = (a, b, c, d) => tri.push(a, b, c, a, c, d);
    quad(top[0], top[1], top[2], top[3]); quad(bot[3], bot[2], bot[1], bot[0]);
    for (let k = 0; k < 4; k++) { const k1 = (k + 1) % 4; quad(top[k], bot[k], bot[k1], top[k1]); }
    const g = new THREE.BufferGeometry().setFromPoints(tri);
    g.computeVertexNormals();
    return paintVC(g, hex);
  };
  const span = MISSILE.span / 2;
  for (let k = 0; k < 4; k++) {
    const phi = Math.PI / 4 + k * Math.PI / 2;
    parts.push(fin(phi, 1.36, 1.86, 1.72, 1.84, span, 0.008, FIN));
    parts.push(fin(phi, 3.14, 3.6, 3.36, 3.58, span, 0.009, FIN));
  }
  for (const d of [half - 0.45, half + 0.45]) { const g = new THREE.BoxGeometry(0.03, 0.025, 0.07); g.translate(0, R + 0.01, d - half); parts.push(paintVC(nonIndexed(g), 0x6d7277)); }
  { const g = new THREE.BoxGeometry(0.035, 0.02, 1.1); g.translate(0, R + 0.005, 1.25 - half + 0.55); parts.push(paintVC(nonIndexed(g), 0xb6babe)); }
  MISSILE_GEO = mergeGeometries(parts.map((g) => {
    const o = nonIndexed(g);
    for (const a of Object.keys(o.attributes)) if (!['position', 'normal', 'color'].includes(a)) o.deleteAttribute(a);
    o.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(o.attributes.position.count * 2), 2));
    return o;
  }), false);
  MISSILE_GEO.computeBoundingSphere();
  return MISSILE_GEO;
}
export function getMissileMaterial() {
  if (MISSILE_MAT) return MISSILE_MAT;
  MISSILE_MAT = withFxLight(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.18, envMapIntensity: 0.8, vertexColors: true }), 'f35missile');
  return MISSILE_MAT;
}

// ---------------------------------------------------------------------------
// Generic loft helpers (exported; also used by other tools)
export function loft(sections, { uScale = 1, vScale = 1, closeRing = false, flip = false, skipQuad = null, uvAt = null } = {}) {
  const n = sections.length, m = sections[0].length;
  const pos = [], uv = [], idx = [];
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < m; k++) {
      const p = sections[i][k];
      pos.push(p.x, p.y, p.z);
      if (uvAt) { const t = uvAt(i, k); uv.push(t[0], t[1]); } else uv.push((i / (n - 1)) * uScale, (k / (m - 1)) * vScale);
    }
  }
  const kMax = closeRing ? m : m - 1;
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < kMax; k++) {
      if (skipQuad && skipQuad(i, k)) continue;
      const k1 = (k + 1) % m;
      const a = i * m + k, b = i * m + k1, c = (i + 1) * m + k, d = (i + 1) * m + k1;
      if (flip) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
// Make sure normals face away from refFn(v) (default: bounding-box centre)
export function ensureOutward(g, refFn = null) {
  g.computeBoundingBox();
  const c = new THREE.Vector3();
  g.boundingBox.getCenter(c);
  const p = g.attributes.position, nrm = g.attributes.normal;
  let score = 0;
  const v = new THREE.Vector3(), nn = new THREE.Vector3(), ref = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    if (refFn) refFn(v, ref); else ref.copy(c);
    v.sub(ref);
    nn.fromBufferAttribute(nrm, i);
    score += v.dot(nn);
  }
  if (score < 0) {
    if (g.index) {
      const index = g.index.array;
      for (let i = 0; i < index.length; i += 3) { const t = index[i + 1]; index[i + 1] = index[i + 2]; index[i + 2] = t; }
      g.index.needsUpdate = true;
    } else flipWinding(g);
    g.computeVertexNormals();
  }
  return g;
}
function flipWinding(g) {
  for (const name of Object.keys(g.attributes)) {
    const a = g.attributes[name], s = a.itemSize, arr = a.array;
    for (let i = 0; i < a.count; i += 3) for (let j = 0; j < s; j++) { const t = arr[(i + 1) * s + j]; arr[(i + 1) * s + j] = arr[(i + 2) * s + j]; arr[(i + 2) * s + j] = t; }
    a.needsUpdate = true;
  }
}
/** CLOSED panel: closed rings lofted, both ends capped with fans (outward facing). */
export function closedLoft(rows, opts = {}) {
  const body = ensureOutward(loft(rows, Object.assign({}, opts, { closeRing: true })));
  const cen = (row) => { const c = new THREE.Vector3(); for (const p of row) c.add(V3(p.x, p.y, p.z)); return c.multiplyScalar(1 / row.length); };
  const caps = [nonIndexed(body)];
  const ends = [[rows[0], cen(rows[rows.length - 1])], [rows[rows.length - 1], cen(rows[0])]];
  for (const [row, other] of ends) {
    const c = cen(row), out = c.clone().sub(other), pos = [];
    for (let k = 0; k < row.length; k++) { const a = row[k], b = row[(k + 1) % row.length]; pos.push(c.x, c.y, c.z, a.x, a.y, a.z, b.x, b.y, b.z); }
    const sum = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
    for (let i = 0; i < pos.length; i += 9) {
      e1.set(pos[i + 3] - pos[i], pos[i + 4] - pos[i + 1], pos[i + 5] - pos[i + 2]);
      e2.set(pos[i + 6] - pos[i], pos[i + 7] - pos[i + 1], pos[i + 8] - pos[i + 2]);
      sum.add(e1.cross(e2));
    }
    if (sum.dot(out) < 0) for (let i = 0; i < pos.length; i += 9) for (let j = 0; j < 3; j++) { const t = pos[i + 3 + j]; pos[i + 3 + j] = pos[i + 6 + j]; pos[i + 6 + j] = t; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2));
    g.computeVertexNormals();
    caps.push(g);
  }
  return mergeGeometries(caps, false);
}
function naca(t, thick) {
  const x = clamp(t, 0, 1);
  return Math.max(0, 5 * thick * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4));
}
export function airfoilPoints(K, chord, thickFrac, tStart = 0, tEnd = 1, cutStart = false) {
  const pts = [];
  for (let i = 0; i <= K; i++) { const t = tEnd - (tEnd - tStart) * (i / K); pts.push({ c: t, y: naca(t, thickFrac) * chord }); }
  for (let i = (cutStart && tStart > 0) ? 0 : 1; i <= K; i++) { const t = tStart + (tEnd - tStart) * (i / K); pts.push({ c: t, y: -naca(t, thickFrac) * chord }); }
  return pts;
}
// Thin, fairly sharp-nosed fighter section: half thickness / (thickness * chord), peak 0.5 at ~32 % chord
function foil(t) { return t <= 0 || t >= 1 ? 0 : 0.5 * Math.pow(t, 0.45) * Math.pow(1 - t, 0.95) / 0.4148; }
// Chord stations t0..t1 as a closed ring (upper t1->t0, lower t0->t1); zero-thickness ends not doubled
function foilRing(t0, t1, K) {
  const up = [], lo = [];
  for (let i = 0; i <= K; i++) up.push({ t: t1 - (t1 - t0) * i / K, sgn: 1 });
  for (let i = 0; i <= K; i++) lo.push({ t: t0 + (t1 - t0) * i / K, sgn: -1 });
  if (foil(t0) < 1e-6) lo.shift();
  if (foil(t1) < 1e-6) lo.pop();
  return [...up, ...lo];
}

// ---------------------------------------------------------------------------
// Panel-line atlas: one normal map + one roughness map drawn procedurally in aircraft space.
// Faces are projected by their dominant normal axis: top view (|x|, s), side view (y, s) and
// bottom view (|x|, s), each in its own strip of the texture. Lines are 2-2.5 cm grooves.
const ATL = { top0: 0.02, topW: 0.32, side0: 0.36, sideW: 0.22, bot0: 0.60, botW: 0.32, xMax: 5.6, yMin: -1.3, yMax: 2.3, sMax: 16 };
function atlasUV(g) {
  const p = g.attributes.position, n = p.count, uv = new Float32Array(n * 2);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  for (let i = 0; i + 2 < n; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
    e1.subVectors(b, a); e2.subVectors(c, a); e1.cross(e2);
    const ax = Math.abs(e1.x), ay = Math.abs(e1.y), az = Math.abs(e1.z);
    const mode = ax > ay && ax > az * 0.7 ? 1 : (e1.y >= 0 ? 0 : 2);
    for (let j = 0; j < 3; j++) {
      const k = i + j, x = Math.abs(p.getX(k)), y = p.getY(k), s = p.getZ(k) + CG_STATION;
      let u;
      if (mode === 1) u = ATL.side0 + clamp((y - ATL.yMin) / (ATL.yMax - ATL.yMin), 0, 1) * ATL.sideW;
      else u = (mode === 0 ? ATL.top0 : ATL.bot0) + clamp(x / ATL.xMax, 0, 1) * ATL.topW;
      uv[k * 2] = u; uv[k * 2 + 1] = clamp(s / ATL.sMax, 0, 1);
    }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}
function drawPanelLines(ctx, N) {
  const T = (x, s) => [(ATL.top0 + x / ATL.xMax * ATL.topW) * N, s / ATL.sMax * N];
  const Bm = (x, s) => [(ATL.bot0 + x / ATL.xMax * ATL.botW) * N, s / ATL.sMax * N];
  const S = (y, s) => [(ATL.side0 + (y - ATL.yMin) / (ATL.yMax - ATL.yMin) * ATL.sideW) * N, s / ATL.sMax * N];
  const k = N / 1024;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const poly = (map, pts, w = 1.1, col = '#7a7a7a') => {
    ctx.strokeStyle = col; ctx.lineWidth = w * k; ctx.beginPath();
    pts.forEach(([a, b], i) => { const [px, py] = map(a, b); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
    ctx.stroke();
  };
  // Straight edge from p to q; saw > 0 gives the F-35's serrated (sawtooth) panel edge
  const edge = (p, q, saw) => {
    if (!saw) return [p, q];
    const tooth = saw * 1.8;   // tooth pitch (m): a few large teeth per edge, like the real doors
    const dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy), n = Math.max(1, Math.round(L / tooth));
    const nx = -dy / L, ny = dx / L, out = [p];
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n, amp = tooth * 0.28;
      out.push([p[0] + dx * t + nx * amp, p[1] + dy * t + ny * amp], [p[0] + dx * (i + 1) / n, p[1] + dy * (i + 1) / n]);
    }
    return out;
  };
  const box = (map, a0, s0, a1, s1, saw = 0, w = 1.1) => {
    const c = [[a0, s0], [a1, s0], [a1, s1], [a0, s1], [a0, s0]];
    const pts = [];
    for (let i = 0; i < 4; i++) pts.push(...edge(c[i], c[i + 1], saw && (i % 2 === 0) ? saw : 0));
    poly(map, pts, w);
  };
  const dots = (map, a0, s0, a1, s1, step) => {
    const L = Math.hypot(a1 - a0, s1 - s0), n = Math.floor(L / step);
    ctx.fillStyle = '#c4c4c4';
    for (let i = 0; i <= n; i++) { const [px, py] = map(lerp(a0, a1, i / n), lerp(s0, s1, i / n)); ctx.beginPath(); ctx.arc(px, py, 0.9 * k, 0, Math.PI * 2); ctx.fill(); }
  };
  // ---- top view ----
  poly(T, edge([0, 2.92], [P.xC(2.92) - 0.02, 2.92], 0.12));               // radome joint (serrated)
  box(T, 0.28, 1.95, 0.70, 2.78, 0.14); box(T, 0.04, 1.2, 0.22, 2.6);     // forebody avionics doors
  box(T, 0.0, 7.22, 0.24, 7.88, 0.12); dots(T, 0.27, 7.22, 0.27, 7.88, 0.07);   // refuel receptacle door
  poly(T, [[0, 7.95], [0, 12.4]], 1.2);
  box(T, 0.34, 7.05, 1.05, 8.25, 0.16); box(T, 0.34, 8.45, 1.28, 10.05, 0.18); box(T, 0.24, 10.25, 1.02, 12.25, 0.18);
  for (const s of [10.75, 11.25, 11.75]) poly(T, [[0.24, s], [1.02, s]], 1.2);
  box(T, 0.98, 5.55, 1.48, 6.85, 0.14); box(T, 0.62, 12.45, 1.02, 13.9, 0.14);
  dots(T, 0.38, 8.5, 0.38, 10.0, 0.08); dots(T, 1.24, 8.5, 1.24, 10.0, 0.08);
  // wing: root fillet, 30 % chord line, mid-span joint, tip band, access panels
  const wLE = (x) => 5.485 + 0.7002 * x, wTE = (x) => 11.97 - 0.2309 * x, wS = (x, t) => lerp(wLE(x), wTE(x), t);
  poly(T, [[1.86, wS(1.86, 0.17)], [1.86, wS(1.86, 0.72)]]);
  poly(T, [[1.9, wS(1.9, 0.33)], [5.15, wS(5.15, 0.33)]]);
  poly(T, [[2.45, wS(2.45, 0.17)], [2.45, wS(2.45, 0.72)]], 1.3); poly(T, [[3.76, wS(3.76, 0.17)], [3.76, wS(3.76, 0.72)]]);
  poly(T, [[5.12, wS(5.12, 0.02)], [5.12, wS(5.12, 0.98)]]);
  box(T, 2.0, wS(2.0, 0.42), 2.35, wS(2.0, 0.60), 0.1); box(T, 2.9, wS(2.9, 0.45), 3.5, wS(2.9, 0.62), 0.1);
  dots(T, 1.95, wS(1.95, 0.36), 5.05, wS(5.05, 0.36), 0.09);
  // stabilator: 22 % chord line and tip band
  poly(T, [[1.72, 13.2], [3.3, 14.42]], 1.3); poly(T, [[3.25, 14.35], [3.25, 15.2]], 1.3);
  // ---- bottom view ----
  poly(Bm, [[0, 0.9], [0, 2.4]], 1.2); box(Bm, 0.12, 1.0, 0.36, 1.9, 0.12);
  box(Bm, 0.10, 11.05, 0.88, 12.6, 0.16); box(Bm, 0.0, 12.9, 0.24, 14.3, 0.12);
  box(Bm, 1.2, 10.3, 1.6, 11.5, 0.14); box(Bm, 0.36, 4.55, 0.62, 6.6, 0.14);
  poly(Bm, [[1.9, wS(1.9, 0.30)], [5.1, wS(5.1, 0.30)]]); poly(Bm, [[5.12, wS(5.12, 0.02)], [5.12, wS(5.12, 0.98)]]);
  box(Bm, 2.2, wS(2.2, 0.40), 2.7, wS(2.2, 0.62), 0.1); box(Bm, 3.6, wS(3.6, 0.40), 4.3, wS(3.6, 0.6), 0.1);
  // ---- side view ----
  box(S, 0.12, 3.05, 0.52, 4.35, 0.14); box(S, -0.28, 1.0, 0.18, 2.6, 0.14);
  box(S, -0.78, 5.45, -0.08, 6.85, 0.16); box(S, -0.58, 10.6, 0.22, 12.8, 0.18);
  for (const s of [7.5, 9.0, 10.4]) poly(S, [[-0.9, s], [0.25, s]], 1.3);
  dots(S, 0.47, 3.1, 0.47, 4.3, 0.07);
  // fins (projected on the side view): line parallel to the LE and an inner serrated panel
  const fLE = (y) => 11.35 + 1.70 * ((y - 0.40) / Math.cos(20 * DEG)) / 1.84;
  poly(S, [[0.55, fLE(0.55) + 0.32], [2.0, fLE(2.0) + 0.22]]);
  box(S, 0.85, fLE(0.85) + 0.55, 1.6, 14.05, 0.14);
}
let PANEL_MAPS = null;
function getPanelMaps() {
  if (PANEL_MAPS) return PANEL_MAPS;
  const build = (N) => {
    const c = document.createElement('canvas'); c.width = c.height = N;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, N, N);
    drawPanelLines(ctx, N);
    const src = ctx.getImageData(0, 0, N, N).data, h = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) h[i] = src[i * 4] / 255;
    return { c, ctx, h };
  };
  // Normal map (1024²): grooves from the height field (central differences)
  const A = build(1024), N = 1024, out = A.ctx.createImageData(N, N), H = A.h, kN = 1.5;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const xl = x > 0 ? x - 1 : x, xr = x < N - 1 ? x + 1 : x, yu = y > 0 ? y - 1 : y, yd = y < N - 1 ? y + 1 : y;
    const dx = (H[y * N + xr] - H[y * N + xl]) * kN, dy = (H[yd * N + x] - H[yu * N + x]) * kN;
    const il = 1 / Math.hypot(dx, dy, 1), o = (y * N + x) * 4;
    out.data[o] = (-dx * il * 0.5 + 0.5) * 255; out.data[o + 1] = (-dy * il * 0.5 + 0.5) * 255; out.data[o + 2] = (il * 0.5 + 0.5) * 255; out.data[o + 3] = 255;
  }
  A.ctx.putImageData(out, 0, 0);
  const normal = new THREE.CanvasTexture(A.c);
  // Roughness map (512²): seams slightly rougher, faint large-scale variation (G channel)
  const R = build(512), M = 512, ro = R.ctx.createImageData(M, M);
  for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
    const i = y * M + x, n = 0.5 + 0.5 * Math.sin(x * 0.045 + Math.sin(y * 0.031) * 2.0) * Math.sin(y * 0.052 + x * 0.013);
    const v = clamp(0.9 + 0.08 * (1 - R.h[i]) + 0.06 * (n - 0.5), 0, 1) * 255, o = i * 4;
    ro.data[o] = v; ro.data[o + 1] = v; ro.data[o + 2] = v; ro.data[o + 3] = 255;
  }
  R.ctx.putImageData(ro, 0, 0);
  const rough = new THREE.CanvasTexture(R.c);
  for (const t of [normal, rough]) { t.flipY = false; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.anisotropy = 4; t.needsUpdate = true; }
  PANEL_MAPS = { normal, rough };
  return PANEL_MAPS;
}

// Paint shader additions (object space via the rest-pose attribute `acp`): large-scale tone
// variation, slight underside grime and exhaust soot on the aft body, plus the effect light.
function applyPaintDetail(mat, macro, decal = false) {
  if (!mat || !macro) return mat;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uMacro = { value: macro };
    sh.vertexShader = 'attribute vec3 acp;\nvarying vec3 vObjPos;\nvarying vec3 vObjN;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vObjPos = dot(acp, acp) > 1e-8 ? acp : position; vObjN = normal;');
    sh.fragmentShader = 'uniform sampler2D uMacro;\nvarying vec3 vObjPos;\nvarying vec3 vObjN;\n' + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
  {
    float mA = texture2D(uMacro, vObjPos.xz * 0.045 + vec2(vObjPos.y * 0.03)).r;
    float mB = texture2D(uMacro, vObjPos.zy * 0.13 + vec2(0.37, vObjPos.x * 0.05)).g;
    float streak = texture2D(uMacro, vec2(vObjPos.x * 0.42 + vObjPos.y * 0.3, vObjPos.z * 0.016)).b;
    float tone = 0.97 + 0.05 * mA + 0.03 * (mB - 0.5) - 0.025 * smoothstep(0.55, 0.85, streak);
    float under = smoothstep(0.15, -0.7, normalize(vObjN).y);
    float soot = smoothstep(3.6, 6.4, vObjPos.z) * smoothstep(1.9, 0.4, abs(vObjPos.x)) * smoothstep(1.2, 0.0, vObjPos.y);
    tone *= 1.0 - 0.05 * under * (0.6 + 0.8 * mB) - 0.30 * soot * (0.6 + 0.4 * mB);
    diffuseColor.rgb *= tone;
  }`);
    addFxLight(sh);
  };
  mat.customProgramCacheKey = () => (decal ? 'f35decal6' : 'f35paint6');
  return mat;
}

// Shared materials (player aircraft + parked aircraft)
let SHARED = null;
export function getSharedMaterials() {
  if (SHARED) return SHARED;
  const maps = getPanelMaps();
  const macro = makeMacroNoiseTexture(256);
  const BASE = 0x6b7076;
  SHARED = {
    disposables: [maps.normal, maps.rough, macro],
    macro,
    // Matte low-observable coating: low metalness, broad dull reflection, panel seams in the normal map
    paint: new THREE.MeshStandardMaterial({ color: BASE, roughness: 0.72, metalness: 0.12, envMapIntensity: 0.6,
      normalMap: maps.normal, normalScale: new THREE.Vector2(0.4, 0.4), roughnessMap: maps.rough }),
    paintDark: new THREE.MeshStandardMaterial({ color: 0x555a60, roughness: 0.78, metalness: 0.15, normalMap: maps.normal, normalScale: new THREE.Vector2(0.3, 0.3) }),
    dark: new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.9, metalness: 0.1 }),
    // Inlet duct: vertex colours fade from the lip colour to black; Lambert (no environment
    // reflection) so the deep duct really goes black instead of reflecting the sky.
    duct: new THREE.MeshLambertMaterial({ color: BASE, vertexColors: true, side: THREE.DoubleSide }),
    metal: new THREE.MeshStandardMaterial({ color: 0x6f7378, roughness: 0.5, metalness: 0.85, envMapIntensity: 0.8 }),
    metalSmooth: new THREE.MeshStandardMaterial({ color: 0xa4a7ab, roughness: 0.4, metalness: 0.85 }),
    // Canopy: gold-tinted ITO coating — dark from outside with a gold/grey sheen
    canopy: new THREE.MeshPhysicalMaterial({
      color: 0x3b3426, metalness: 0.62, roughness: 0.05, transparent: true, opacity: 0.82,
      clearcoat: 0.5, clearcoatRoughness: 0.03, envMapIntensity: 1.45, side: THREE.DoubleSide, depthWrite: false,
    }),
    canopyInside: new THREE.MeshPhysicalMaterial({ color: 0xb08a3a, metalness: 0.3, roughness: 0.1, transparent: true, opacity: 0.12, side: THREE.FrontSide, depthWrite: false }),
    tire: new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.95 }),
    cockpit: new THREE.MeshStandardMaterial({ color: 0x24272b, roughness: 0.9 }),
    pilot: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, vertexColors: true }),
    helmet: new THREE.MeshStandardMaterial({ color: 0x60666d, roughness: 0.32, metalness: 0.25 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x0a0c10, roughness: 0.05, metalness: 0.6, clearcoat: 1, envMapIntensity: 1.2 }),
  };
  applyPaintDetail(SHARED.paint, macro);
  applyPaintDetail(SHARED.paintDark, macro);
  SHARED.disposables.push(...Object.values(SHARED).filter((m) => m && m.isMaterial));
  return SHARED;
}

// Aircraft position / anti-collision lights: ONE Points draw call. Each light is a crisp core
// plus a faint additive halo; on-screen size follows distance but is clamped in pixels.
const NAV_VS = `
  attribute vec3 aCol; attribute vec2 aLight;   // x: core diameter (m), y: mode 0 steady, 1 strobe, 2 beacon
  uniform float uTime; uniform float uScale; uniform float uMinPx; uniform float uMaxPx;
  varying vec3 vCol; varying float vCore;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float dist = max(-mv.z, 0.05);
    float on = 1.0;
    if (aLight.y > 1.5) on = step(fract(uTime), 0.12);                                          // beacon 1 Hz
    else if (aLight.y > 0.5) { float t = mod(uTime, 1.7); on = step(t, 0.06) + step(0.16, t) * step(t, 0.22); } // double strobe
    float core = clamp(aLight.x * uScale / dist, uMinPx, uMaxPx);
    vCore = 0.42;                                // core radius as a fraction of the sprite
    vCol = aCol * on * (0.55 + 0.45 * clamp(core / (uMinPx * 3.0), 0.0, 1.0));
    gl_Position = projectionMatrix * mv;
    gl_PointSize = on > 0.5 ? core / vCore : 0.0;
  }`;
const NAV_FS = `
  varying vec3 vCol; varying float vCore;
  void main() {
    float r = length(gl_PointCoord * 2.0 - 1.0);
    float core = 1.0 - smoothstep(vCore * 0.6, vCore, r);
    float halo = exp(-r * r * 7.0) * 0.30 * (1.0 - smoothstep(0.7, 1.0, r));
    float a = core * 1.4 + halo;
    if (a < 0.004) discard;
    gl_FragColor = vec4(vCol * a, 1.0);
  }`;

export class F35A {
  constructor({ quality = 'medium', forStatic = false, livery = null } = {}) {
    this.group = new THREE.Group();
    this.group.name = 'F-35A';
    this.parts = {};
    this.disposables = [];
    this.forStatic = forStatic;
    this.quality = quality;
    // Livery is purely visual: colours and markings only.
    this.livery = getLivery('f35a', livery);
    this.m = forStatic ? getSharedMaterials() : this.liveryMaterials(getSharedMaterials(), this.livery);
    this.paintGeos = [];
    this.buildFuselage();
    this.buildInlets();
    this.buildCanopyAndCockpit();
    this.buildWings();
    this.buildTails();
    this.buildNozzle();
    this.buildGear();
    this.buildDetails();
    this.buildWeaponBays();
    this.buildStores();
    this.buildLights();
    this.buildMarkings();
    this.finalize();
    this.bakeRestPositions();
  }

  track(o) { this.disposables.push(o); return o; }

  /** Rest-pose coordinate (acp) on every painted mesh: shader detail moves with hinged parts. */
  bakeRestPositions() {
    const mats = new Set([this.m.paint, this.m.paintDark]);
    this.group.updateMatrixWorld(true);
    const inv = this.group.matrixWorld.clone().invert(), M = new THREE.Matrix4(), v = new THREE.Vector3();
    const seen = new Set();
    this.group.traverse((o) => {
      if (!o.isMesh || !mats.has(o.material)) return;
      if (seen.has(o.geometry)) o.geometry = this.track(o.geometry.clone());
      seen.add(o.geometry);
      M.multiplyMatrices(inv, o.matrixWorld);
      const pa = o.geometry.attributes.position, a = new Float32Array(pa.count * 3);
      for (let i = 0; i < pa.count; i++) { v.fromBufferAttribute(pa, i).applyMatrix4(M); a[i * 3] = v.x; a[i * 3 + 1] = v.y; a[i * 3 + 2] = v.z; }
      o.geometry.setAttribute('acp', new THREE.BufferAttribute(a, 3));
    });
  }

  /** Livery colours on per-instance copies; shared textures stay shared (no extra memory). */
  liveryMaterials(shared, liv) {
    if (!liv) return shared;
    const m = Object.assign({}, shared);
    const paint = this.track(shared.paint.clone());
    paint.color.setHex(liv.paint);
    if (liv.roughness !== undefined) paint.roughness = liv.roughness;
    if (liv.metalness !== undefined) paint.metalness = liv.metalness;
    m.paint = applyPaintDetail(paint, shared.macro);   // clone() does not carry the shader hook
    const dark = this.track(shared.paintDark.clone());
    dark.color.setHex(liv.paintDark);
    m.paintDark = applyPaintDetail(dark, shared.macro);
    const duct = this.track(shared.duct.clone());
    duct.color.setHex(liv.paint);
    m.duct = duct;
    if (liv.metalTint !== undefined) { const mt = this.track(shared.metal.clone()); mt.color.setHex(liv.metalTint); m.metal = mt; }
    return m;
  }

  // ---- skin queries on the BUILT loft (linear between stations, exactly like the mesh) ----
  ringAt(s) {
    const R = this._rings;
    let j = 0; while (j < R.length - 2 && R[j + 1].s < s) j++;
    const a = R[j], b = R[j + 1], t = clamp((s - a.s) / (b.s - a.s), 0, 1);
    return a.p.map((q, k) => [lerp(q[0], b.p[k][0], t), lerp(q[1], b.p[k][1], t)]);
  }
  skinBottomY(s, x) { return sectionY(this.ringAt(s), x, true); }
  skinTopY(s, x) { return sectionY(this.ringAt(s), x, false); }
  /** Point on the lower skin polyline (chine..belly centre) by arc length, with outward 2D normal. */
  lowerArc(s) {
    const r = this.ringAt(s).slice(C.CH, C.BC + 1), cum = [0];
    for (let i = 1; i < r.length; i++) cum.push(cum[i - 1] + Math.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]));
    const at = (d) => {
      let i = 0; while (i < r.length - 2 && cum[i + 1] < d) i++;
      const t = clamp((d - cum[i]) / Math.max(1e-6, cum[i + 1] - cum[i]), 0, 1), a = r[i], b = r[i + 1];
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
      return { x: lerp(a[0], b[0], t), y: lerp(a[1], b[1], t), nx: dy / L, ny: -dx / L };
    };
    const find = (pred) => { // arc length where pred(point) crosses zero (first segment)
      for (let i = 0; i < r.length - 1; i++) {
        const fa = pred(r[i]), fb = pred(r[i + 1]);
        if (fa === 0) return cum[i];
        if (fa * fb < 0) return cum[i] + (cum[i + 1] - cum[i]) * fa / (fa - fb);
      }
      return cum[cum.length - 1];
    };
    return { at, find, len: cum[cum.length - 1] };
  }

  // ===========================================================================
  // Fuselage skin
  buildFuselage() {
    const rings = BODY_S.map((s) => ({ s, p: ringR(s) }));
    this._rings = rings;
    const iBay0 = BODY_S.indexOf(BAY.s0), iBay1 = BODY_S.indexOf(BAY.s1);
    this._bayRows = [iBay0, iBay1];
    const full = rings.map(({ s, p }) => {
      const z = st(s), row = p.map(([x, y]) => ({ x, y, z }));
      for (let k = C.BC - 1; k >= 1; k--) row.push({ x: -p[k][0], y: p[k][1], z });
      return row;
    });
    const sOf = (i) => BODY_S[i];
    const skip = (i, k) => {
      const s0 = sOf(i), s1 = sOf(i + 1);
      // cockpit opening (covered by the canopy, whose base is the deck edge)
      if (s0 >= CANOPY_S0 - 1e-6 && s1 <= CANOPY_S1 + 1e-6 && (k === 0 || k === RING_N - 1)) return true;
      // weapon bay openings (filled by the door patch / doors)
      if (i >= iBay0 && i < iBay1 && (k === C.B2 || k === C.B3 || k === leftIdx(C.B4) || k === leftIdx(C.B3))) return true;
      return false;
    };
    const body = ensureOutward(loft(full, { closeRing: true, skipQuad: skip }), (v, o) => o.set(0, -0.08, v.z));
    const geos = [nonIndexed(body)];
    // nose cap (tiny ring at the tip)
    {
      const r0 = full[0], c = r0.reduce((a, p) => a.add(V3(p.x, p.y, p.z)), V3(0, 0, 0)).multiplyScalar(1 / r0.length);
      c.z -= 0.004;
      const pos = [];
      for (let k = 0; k < r0.length; k++) { const a = r0[k], b = r0[(k + 1) % r0.length]; pos.push(c.x, c.y, c.z, b.x, b.y, b.z, a.x, a.y, a.z); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.computeVertexNormals();
      geos.push(ensureOutward(g, (v, o) => o.set(0, v.y, v.z + 1)));
    }
    for (const g of geos) this.paintGeos.push(atlasUV(g));
    this._fullRings = full;
  }

  // ===========================================================================
  // Inlets: raked cowl lip + cheek shell, DSI bump (in the skin), dark duct with end cap
  buildInlets() {
    const J = 7, NC = 8, ductGeos = [];
    const colStation = (k) => { let s = INLET.sA; for (let it = 0; it < 5; it++) { const p = cowlCols(s)[k]; s = Math.max(INLET.sA, lipStation(p[0], p[1])); } return s; };
    const s0k = []; for (let k = 0; k < NC; k++) s0k.push(colStation(k));
    // inner path of the lip loop (on the skin: W3, W2, W1, soffit edge), raked like the lip
    const innerCols = [C.W3, C.W2, C.W1, C.SD].map((col) => {
      let s = INLET.sA; for (let it = 0; it < 5; it++) { const p = ringR(s)[col]; s = lipStation(p[0], p[1]); }
      const p = ringR(s)[col];
      return col === C.SD ? { s, x: p[0], y: p[1] - 0.015 } : { s, x: p[0] + 0.015, y: p[1] };
    });
    for (const side of [-1, 1]) {
      // ---- cowl shell ----
      const rows = [];
      for (let j = 0; j <= J; j++) {
        const row = [];
        for (let k = 0; k < NC; k++) {
          const s = s0k[k] + (INLET.sMerge - s0k[k]) * Math.pow(j / J, 1.4);
          const p = cowlCols(s)[k];
          row.push({ x: side * p[0], y: p[1], z: st(s) });
        }
        rows.push(row);
      }
      const cowl = ensureOutward(loft(rows), (v, o) => o.set(0, -0.3, v.z));
      this.paintGeos.push(atlasUV(nonIndexed(cowl)));
      // ---- duct: lip loop -> narrowing rings -> black cap ----
      const loop = [...rows[0].map((q) => ({ x: q.x, y: q.y, s: q.z + CG_STATION })), ...innerCols.map((q) => ({ x: side * q.x, y: q.y, s: q.s }))];
      const cx = loop.reduce((a, q) => a + q.x, 0) / loop.length, cy = loop.reduce((a, q) => a + q.y, 0) / loop.length;
      const U = [0, 0.03, 0.2, 0.45, 0.72, 1.0];
      const scale = (u) => (u <= 0 ? 1 : u < 0.05 ? 0.93 : 1 - 0.5 * Math.pow(u, 0.9));
      const ductRows = U.map((u) => {
        const sc = scale(u), ex = cx - side * 0.08 * u, ey = cy + 0.06 * u;
        return loop.map((q) => ({ x: ex + (q.x - cx) * sc, y: ey + (q.y - cy) * sc, z: st(u < 0.05 ? q.s + 0.05 * (u > 0) : lerp(q.s, INLET.sDuctEnd, Math.pow(u, 1.1))) }));
      });
      const shade = [0.62, 0.36, 0.12, 0.04, 0.01, 0.0];
      const dg = nonIndexed(loft(ductRows, { closeRing: true }));
      // vertex colour by ring (row) index: recover it from the station of each vertex
      {
        const pa = dg.attributes.position, col = new Float32Array(pa.count * 3);
        for (let i = 0; i < pa.count; i++) {
          // nearest ring by position
          const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i);
          let best = 0, bd = Infinity;
          for (let r = 0; r < ductRows.length; r++) for (const q of ductRows[r]) { const d = (q.x - x) ** 2 + (q.y - y) ** 2 + (q.z - z) ** 2; if (d < bd) { bd = d; best = r; } }
          col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = shade[best];
        }
        dg.setAttribute('color', new THREE.BufferAttribute(col, 3));
      }
      ductGeos.push(dg);
      // end cap
      const last = ductRows[ductRows.length - 1], c = last.reduce((a, q) => a.add(V3(q.x, q.y, q.z)), V3(0, 0, 0)).multiplyScalar(1 / last.length);
      const pos = [];
      for (let k = 0; k < last.length; k++) { const a = last[k], b = last[(k + 1) % last.length]; pos.push(c.x, c.y, c.z + 0.01, a.x, a.y, a.z, b.x, b.y, b.z); }
      const cap = new THREE.BufferGeometry(); cap.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      cap.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2));
      cap.computeVertexNormals();
      ductGeos.push(paintVC(cap, 0x000000));
    }
    const merged = mergeGeometries(ductGeos.map((g) => { for (const a of Object.keys(g.attributes)) if (!['position', 'normal', 'color'].includes(a)) g.deleteAttribute(a); return g; }), false);
    merged.computeVertexNormals();
    const duct = new THREE.Mesh(this.track(merged), this.m.duct);
    this.group.add(duct);
    this.parts.ducts = duct;
  }

  // ===========================================================================
  // Canopy (frameless bubble, faceted frame only at the rear) and cockpit
  canopyRow(s, M, grow = 0) {
    const w = deckHalf(s) + grow, base = P.yT(s), h = Math.max(0.004, P.canTop(s) - base) + grow, row = [];
    for (let k = 0; k <= M; k++) {
      const th = (k / M) * Math.PI, c = Math.cos(th), sn = Math.sin(th);
      row.push({ x: Math.sign(c) * Math.pow(Math.abs(c), 2 / CANOPY_N) * w, y: base - 0.003 + Math.pow(Math.abs(sn), 2 / CANOPY_N) * h, z: st(s) });
    }
    return row;
  }
  canopyCeil(s, x) {   // inner surface height of the canopy at (s, x)
    const w = deckHalf(s), h = P.canTop(s) - P.yT(s), u = Math.min(0.999, Math.abs(x) / Math.max(w, 1e-3));
    return P.yT(s) + h * Math.pow(1 - Math.pow(u, CANOPY_N), 1 / CANOPY_N);
  }
  buildCanopyAndCockpit() {
    const m = this.m;
    const SV = BODY_S.filter((s) => s >= CANOPY_S0 - 1e-6 && s <= CANOPY_S1 + 1e-6);
    const SG = SV.filter((s) => s <= FRAME_S0 + 1e-6);   // transparency ends where the opaque frame starts
    const g = this.track(ensureOutward(loft(SG.map((s) => this.canopyRow(s, 12))), (v, o) => o.set(0, P.yT(v.z + CG_STATION) - 0.2, v.z)));
    const canopy = new THREE.Mesh(g, m.canopy);
    canopy.renderOrder = 5;
    this.group.add(canopy);
    this.parts.canopy = canopy;
    // Proxy so the cockpit-view canopy material is compiled during preloading
    const proxy = new THREE.Mesh(canopy.geometry, m.canopyInside);
    proxy.visible = false; proxy.renderOrder = 5;
    this.group.add(proxy);
    // Faceted rear frame: opaque, painted, 6 flat facets, 7 mm proud of the transparency
    {
      const FS = SV.filter((s) => s >= FRAME_S0 - 1e-6);
      const outer = FS.map((s) => this.canopyRow(s, 6, 0.007));
      const fg = nonIndexed(ensureOutward(loft(outer), (v, o) => o.set(0, P.yT(v.z + CG_STATION) - 0.2, v.z)));
      // front lip of the frame (closes the 7 mm step to the glass)
      const lip = nonIndexed(loft([this.canopyRow(FS[0], 12, 0.0).filter((q, k) => k % 2 === 0), outer[0]]));
      lip.computeVertexNormals();
      this.paintGeos.push(atlasUV(fg), atlasUV(ensureOutward(lip, (v, o) => o.set(v.x, v.y, v.z + 1))));
    }
    if (!this.forStatic) this.buildCockpit();
    else this.parts.pilotParts = [];
  }
  buildCockpit() {
    const m = this.m;
    const cockpitMat = this.track(new THREE.MeshStandardMaterial({ color: 0x24272b, roughness: 0.9, side: THREE.DoubleSide }));
    cockpitMat.userData.cockpit = true;
    const ckMat = this.track(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.12, vertexColors: true }));
    ckMat.userData.cockpit = true;
    const ckList = [];
    const ck = (g, hex) => { ckList.push(paintVC(nonIndexed(g), hex)); return g; };
    const deck = (s) => P.yT(s);
    // Tub under the opening (its rim is the deck edge)
    const tubS = BODY_S.filter((s) => s >= 3.15 && s <= 6.8);
    const tubRows = tubS.map((s) => { const yt = deck(s), w = deckHalf(s), z = st(s); return [
      { x: -w, y: yt - 0.002, z }, { x: -w * 0.92, y: yt - 0.32, z }, { x: -0.24, y: yt - 0.44, z },
      { x: 0.24, y: yt - 0.44, z }, { x: w * 0.92, y: yt - 0.32, z }, { x: w, y: yt - 0.002, z }]; });
    const tub = [nonIndexed(loft(tubRows))];
    for (const row of [tubRows[0], tubRows[tubRows.length - 1]]) tub.push(nonIndexed(loft([row, row.map((q) => ({ x: 0, y: q.y, z: q.z }))])));
    const tubGeo = mergeGeometries(tub, false); tubGeo.computeVertexNormals();
    this.group.add(new THREE.Mesh(this.track(tubGeo), cockpitMat));
    // Panoramic cockpit display (live, see pcd.js)
    this.pcd = new CockpitDisplay(1024, 384);
    const pcdTex = this.track(this.pcd.texture);
    const pcdMat = this.track(new THREE.MeshStandardMaterial({ map: pcdTex, emissive: 0xffffff, emissiveMap: pcdTex, emissiveIntensity: 0.9, roughness: 0.4 }));
    pcdMat.userData.cockpit = true;
    const PS = 3.97, tilt = 26 * DEG, panelY = deck(PS) + 0.115;
    { const h = new THREE.BoxGeometry(0.86, 0.31, 0.05); h.translate(0, 0, -0.03); h.rotateX(-tilt); h.translate(0, panelY, st(PS)); ck(h, 0x1d2024); }
    const panel = new THREE.Mesh(this.track(new THREE.PlaneGeometry(0.80, 0.27)), pcdMat);
    panel.rotation.x = -tilt; panel.position.set(0, panelY, st(PS) + 0.001);
    this.group.add(panel);
    { const k = new THREE.BoxGeometry(0.34, 0.30, 0.10); k.translate(0, deck(4.05) - 0.17, st(4.05)); ck(k, 0x202327); }
    // Glareshield (coaming) above the display, clipped under the canopy
    {
      const rowsS = [3.60, 3.72, 3.84, 3.95], rise = [0.06, 0.17, 0.25, 0.27], NX = 8, XW = 0.46;
      ck(loft(rowsS.map((s, i) => { const row = []; for (let k = 0; k <= NX; k++) { const x = -XW + 2 * XW * k / NX; row.push({ x, y: Math.min(deck(s) + rise[i] - 0.18 * x * x, this.canopyCeil(s, x) - 0.03), z: st(s) }); } return row; })), 0x202327);
    }
    for (const side of [-1, 1]) {   // side consoles
      const con = new THREE.BoxGeometry(0.18, 0.12, 1.15); con.translate(side * 0.42, deck(4.95) - 0.09, st(4.95)); ck(con, 0x26292d);
      for (let i = 0; i < 3; i++) { const sw = new THREE.BoxGeometry(0.14, 0.012, 0.18); sw.translate(side * 0.42, deck(4.95) - 0.024, st(4.55 + i * 0.3)); ck(sw, i % 2 ? 0x3a3f45 : 0x31353a); }
    }
    { const b = new THREE.BoxGeometry(0.07, 0.10, 0.12); b.rotateX(0.25); b.translate(-0.40, deck(4.8) + 0.02, st(4.8)); ck(b, 0x111315); }    // throttle
    { const g = new THREE.CylinderGeometry(0.02, 0.026, 0.13, 6); g.rotateX(-0.2); g.translate(0.40, deck(4.95) + 0.05, st(4.94)); ck(g, 0x111315); }   // side stick
    // Ejection seat
    const SEAT = this.seatFrame();
    const sb = (w, h, d, off, along, hex) => { const g = new THREE.BoxGeometry(w, h, d); g.rotateX(SEAT.recline); const c = SEAT.at(along, off); g.translate(0, c.y, c.z); return ck(g, hex); };
    { const g = new THREE.BoxGeometry(0.46, 0.08, 0.46); g.translate(0, SEAT.hip.y - 0.08, SEAT.hip.z - 0.06); ck(g, 0x3b3f36); }
    { const g = new THREE.BoxGeometry(0.50, 0.14, 0.48); g.translate(0, SEAT.hip.y - 0.17, SEAT.hip.z - 0.05); ck(g, 0x2a2d31); }
    sb(0.42, 0.62, 0.06, 0.155, 0.30, 0x3b3f36);
    sb(0.50, 0.90, 0.09, 0.225, 0.38, 0x2b2e33);
    sb(0.36, 0.30, 0.16, 0.22, 0.84, 0x2b2e33);   // head box
    { const g = new THREE.TorusGeometry(0.05, 0.01, 4, 8, Math.PI); g.translate(0, SEAT.hip.y - 0.06, SEAT.hip.z - 0.30); ck(g, 0xe0b020); }
    // Avionics deck behind the seat, under the rear canopy
    {
      const rowsS = [5.62, 5.62, 5.9, 6.2, 6.5, 6.72], rise = [-0.30, 0.16, 0.13, 0.09, 0.05, 0.02], NX = 6;
      ck(loft(rowsS.map((s, i) => { const wi = deckHalf(s) - 0.02, row = []; for (let k = 0; k <= NX; k++) { const x = -wi + 2 * wi * k / NX; row.push({ x, y: i === 0 ? deck(s) + rise[0] : Math.min(deck(s) + rise[i], this.canopyCeil(s, x) - 0.03), z: st(s) }); } return row; })), 0x25282c);
    }
    const ckGeo = mergeGeometries(ckList, false); ckGeo.computeVertexNormals();
    this.group.add(new THREE.Mesh(this.track(ckGeo), ckMat));
    this.buildPilot(SEAT);
  }
  seatFrame() {
    const recline = 14 * DEG, hip = { y: 0.50, z: st(4.88) };
    const dir = { y: Math.cos(recline), z: Math.sin(recline) }, back = { y: -Math.sin(recline), z: Math.cos(recline) };
    return { recline, hip, dir, back, at: (along, off = 0) => ({ y: hip.y + dir.y * along + back.y * off, z: hip.z + dir.z * along + back.z * off }) };
  }
  /** Pilot: HMDS helmet with dark visor, sage flight suit, harness; right hand on the stick, left on the throttle. */
  buildPilot(SEAT) {
    const m = this.m, V = V3;
    const Pt = (along, off, x = 0) => { const c = SEAT.at(along, off); return V(x, c.y, c.z); };
    const body = [], add = (g, hex) => { body.push(paintVC(nonIndexed(g), hex)); return g; };
    const up = V(0, 1, 0), q = new THREE.Quaternion();
    const limb = (a, b, r, hex) => {
      const d = b.clone().sub(a), len = d.length(), g = new THREE.CapsuleGeometry(r, Math.max(0.001, len), 1, 6);
      g.applyQuaternion(q.setFromUnitVectors(up, d.normalize()));
      const mid = a.clone().add(b).multiplyScalar(0.5); g.translate(mid.x, mid.y, mid.z);
      return add(g, hex);
    };
    const SUIT = 0x5b6650, HARNESS = 0x262826, GLOVE = 0x2b2826, BOOT = 0x17181a, MASK = 0x24272a;
    const fwd = V(0, Math.sin(SEAT.recline), -Math.cos(SEAT.recline));
    const RING = [[-0.085, 0.02, 0.02], [-0.06, 0.12, 0.09], [0.0, 0.163, 0.118], [0.15, 0.16, 0.12], [0.32, 0.178, 0.128], [0.45, 0.205, 0.13], [0.53, 0.18, 0.10], [0.575, 0.075, 0.06], [0.585, 0.02, 0.02]];
    const NR = 10, EXP = 2.6;
    const rows = RING.map(([al, a, b]) => {
      const c = SEAT.at(al, 0), row = [];
      for (let k = 0; k < NR; k++) {
        const th = (k / NR) * Math.PI * 2, cs = Math.cos(th), sn = Math.sin(th);
        const x = Math.sign(cs) * Math.pow(Math.abs(cs), 2 / EXP) * a, dd = Math.sign(sn) * Math.pow(Math.abs(sn), 2 / EXP) * b;
        row.push({ x, y: c.y + fwd.y * dd, z: c.z + fwd.z * dd });
      }
      return row;
    });
    add(ensureOutward(loft(rows, { closeRing: true }), (v, o) => { const al = (v.y - SEAT.hip.y) * SEAT.dir.y + (v.z - SEAT.hip.z) * SEAT.dir.z; const c = SEAT.at(al, 0); o.set(0, c.y, c.z); }), SUIT);
    for (const sx of [-1, 1]) { const a = Pt(0.53, -0.13, sx * 0.085), b = Pt(0.05, -0.135, sx * 0.085); limb(a, b, 0.022, HARNESS); }
    limb(Pt(0.56, -0.005), Pt(0.66, -0.02), 0.05, SUIT);   // neck
    const dk = (s) => P.yT(s);
    const arms = [
      { s: V(0.20, SEAT.at(0.49, 0.01).y, SEAT.at(0.49, 0.01).z), e: V(0.29, 0.735, st(5.13)), h: V(0.40, dk(4.95) + 0.125, st(4.93)) },
      { s: V(-0.20, SEAT.at(0.49, 0.01).y, SEAT.at(0.49, 0.01).z), e: V(-0.30, 0.745, st(5.04)), h: V(-0.40, dk(4.80) + 0.09, st(4.80)) },
    ];
    for (const a of arms) {
      limb(a.s, a.e, 0.054, SUIT);
      limb(a.e, a.h.clone().add(a.e.clone().sub(a.h).normalize().multiplyScalar(0.05)), 0.044, SUIT);
      const hand = new THREE.SphereGeometry(1, 6, 4); hand.scale(0.04, 0.035, 0.058); hand.translate(a.h.x, a.h.y, a.h.z); add(hand, GLOVE);
    }
    for (const sx of [-1, 1]) {
      const hp = V(sx * 0.095, SEAT.hip.y + 0.005, SEAT.hip.z - 0.02), kn = V(sx * 0.125, 0.645, st(4.44)), an = V(sx * 0.145, 0.345, st(4.21));
      limb(hp, kn, 0.074, SUIT); limb(kn, an, 0.056, SUIT);
      const boot = new THREE.BoxGeometry(0.085, 0.085, 0.24); boot.translate(an.x, an.y - 0.035, an.z - 0.07); add(boot, BOOT);
    }
    const H = Pt(0.735, -0.03);
    const shell = new THREE.SphereGeometry(1, 12, 8); shell.scale(0.13, 0.142, 0.157); shell.translate(H.x, H.y, H.z);
    const helmetMesh = new THREE.Mesh(this.track(shell), m.helmet);
    const visor = new THREE.SphereGeometry(1, 9, 5, -Math.PI / 2 - 1.08, 2.16, 0.82, 1.22);
    visor.scale(0.136, 0.148, 0.163); visor.translate(H.x, H.y, H.z);
    const visorMesh = new THREE.Mesh(this.track(visor), m.glass);
    const mask = new THREE.SphereGeometry(1, 8, 6); mask.scale(0.052, 0.046, 0.05); mask.translate(H.x, H.y - 0.098, H.z - 0.125); add(mask, MASK);
    const bodyMesh = new THREE.Mesh(this.track(mergeGeometries(body, false)), m.pilot);
    this.group.add(bodyMesh, helmetMesh, visorMesh);
    this.parts.pilotParts = [bodyMesh, helmetMesh, visorMesh];
  }

  // ===========================================================================
  // Wings: 35 deg leading edge, forward-swept trailing edge, clipped tips.
  // Separate leading-edge flaps (full span), inboard flaperons and outboard ailerons.
  wingPlanform() {
    return { rootX: 1.40, sideX: 1.78, tipX: 5.335, y: -0.085,
      le: (x) => 5.485 + 0.7002 * x, te: (x) => 11.97 - 0.2309 * x,
      th: (x) => lerp(0.056, 0.040, clamp((x - 1.78) / (5.335 - 1.78), 0, 1)),
      lefHinge: 0.15, teHinge: 0.74 };
  }
  wingPoint(side, x, t, sgn, W = this.wingPlanform()) {
    const le = W.le(x), c = W.te(x) - le;
    return { x: side * x, y: W.y + sgn * W.th(x) * c * foil(t), z: st(le + t * c) };
  }
  wingPanel(side, x0, x1, t0, t1, nSpan, K) {
    const ring = foilRing(t0, t1, K), rows = [];
    for (let i = 0; i <= nSpan; i++) { const x = lerp(x0, x1, i / nSpan); rows.push(ring.map((r) => this.wingPoint(side, x, r.t, r.sgn))); }
    return atlasUV(closedLoft(rows));
  }
  /** Hinged surface: geometry re-centred on the hinge; returns the pivot group (userData.axis). */
  hinged(geo, h0, h1, side, mirrorAxis, mat = this.m.paint) {
    const axisR = h1.clone().sub(h0).normalize();               // right-side axis (built per side, so h0/h1 are real points)
    let axis = axisR;
    if (side < 0) axis = mirrorAxis === 'negate' ? axisR.clone().negate() : axisR.clone();
    const pivot = new THREE.Group(); pivot.position.copy(h0);
    geo.translate(-h0.x, -h0.y, -h0.z);
    const mesh = new THREE.Mesh(this.track(toCreasedNormals(geo, 30 * DEG)), mat);
    mesh.castShadow = true;
    pivot.add(mesh);
    pivot.userData.axis = axis;
    this.group.add(pivot);
    return pivot;
  }
  buildWings() {
    const W = this.wingPlanform();
    this.parts.lefs = {}; this.parts.flaperons = {}; this.parts.ailerons = {};
    for (const side of [-1, 1]) {
      const key = side < 0 ? 'left' : 'right';
      // fixed structure: root box (inside the body), main box between the hinge lines, tip trailing edge
      this.paintGeos.push(this.wingPanel(side, W.rootX, W.sideX + 0.02, 0, 1, 1, 8));
      this.paintGeos.push(this.wingPanel(side, W.sideX, W.tipX, W.lefHinge, W.teHinge, 5, 6));
      this.paintGeos.push(this.wingPanel(side, 5.10, W.tipX, W.teHinge, 1, 1, 4));
      // hinge points on the mean plane. For the left side the axis vectors are built from mirrored
      // points (x0 -> x1 runs outboard), so a positive angle is "trailing edge down" on BOTH wings.
      const hp = (x, t) => { const p = this.wingPoint(side, x, t, 0); return V3(p.x, p.y, p.z); };
      const mk = (x0, x1, t0, t1, nS, K, ht) => {
        const g = this.wingPanel(side, x0, x1, t0, t1, nS, K);
        const a = hp(x0, ht), b = hp(x1, ht);
        // right: a->b points outboard (+x). Left: a->b points outboard (-x); flip so it matches -(M a_R)
        return this.hinged(g, a, side > 0 ? b : a.clone().multiplyScalar(2).sub(b), side, 'same');
      };
      this.parts.lefs[key] = mk(W.sideX, W.tipX, 0, W.lefHinge, 5, 5, W.lefHinge);
      this.parts.flaperons[key] = mk(1.82, 3.74, W.teHinge, 1, 3, 4, W.teHinge);
      this.parts.ailerons[key] = mk(3.78, 5.08, W.teHinge, 1, 2, 4, W.teHinge);
    }
  }

  // ===========================================================================
  // Twin canted fins with rudders, tail booms, all-moving stabilators
  finFrame(side) {
    const cant = 20 * DEG;
    return { xr: 1.00, yRef: 0.40, hTip: 1.84, cant,
      u: V3(side * Math.sin(cant), Math.cos(cant), 0), n: V3(side * Math.cos(cant), -Math.sin(cant), 0),
      le: (h) => 11.35 + 1.70 * h / 1.84, te: (h) => 14.55 - 0.30 * h / 1.84, th: (h) => lerp(0.05, 0.035, clamp(h / 1.84, 0, 1)) };
  }
  finPoint(side, h, t, sgn, F = this.finFrame(side)) {
    const le = F.le(h), c = F.te(h) - le, off = sgn * F.th(h) * c * foil(t);
    return { x: side * F.xr + F.u.x * h + F.n.x * off, y: F.yRef + F.u.y * h + F.n.y * off, z: st(le + t * c) };
  }
  boomTopY(s) { return s < 12.6 || s > 15.4 ? -Infinity : -0.05 + this.boomHalf(s)[1]; }
  boomHalf(s) {
    const S = [12.6, 13.3, 14.0, 14.6, 15.05, 15.3, 15.45], HW = [0.16, 0.19, 0.20, 0.20, 0.19, 0.14, 0.05], HH = [0.18, 0.21, 0.22, 0.22, 0.20, 0.15, 0.05];
    let i = 0; while (i < S.length - 2 && S[i + 1] < s) i++;
    const t = clamp((s - S[i]) / (S[i + 1] - S[i]), 0, 1);
    return [lerp(HW[i], HW[i + 1], t), lerp(HH[i], HH[i + 1], t)];
  }
  buildTails() {
    // ---- tail booms (carry the stabilator spindles; fins sit on their aft part) ----
    const BS = [12.6, 13.3, 14.0, 14.6, 15.05, 15.3, 15.45];
    for (const side of [-1, 1]) {
      const rows = BS.map((s) => { const [hw, hh] = this.boomHalf(s), row = []; for (let k = 0; k < 12; k++) { const a = k / 12 * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a); row.push({ x: side * 1.03 + Math.sign(c) * Math.pow(Math.abs(c), 2 / 2.6) * hw, y: -0.05 + Math.sign(sn) * Math.pow(Math.abs(sn), 2 / 2.6) * hh, z: st(s) }); } return row; });
      this.paintGeos.push(atlasUV(closedLoft(rows)));
    }
    // ---- fins ----
    this.parts.rudders = {};
    this._fins = [];
    const NR = 5, K = 6;
    for (const side of [-1, 1]) {
      const F = this.finFrame(side);
      // root height (along the fin) at chord fraction t: just inside the body / boom top
      const hRootAt = (t) => {
        let h = 0;
        for (let it = 0; it < 4; it++) {
          const s = F.le(h) + t * (F.te(h) - F.le(h));
          const y = Math.max(this.skinTopY(s, F.xr), this.boomTopY(s)) - 0.05;
          h = (y - F.yRef) / Math.cos(F.cant);
        }
        return h;
      };
      const H0 = 0.20, H1 = 1.55, TR = 0.70;
      const panel = (t0, t1, hA, hB, nR, k) => {
        const ring = foilRing(t0, t1, k), rows = [];
        for (let r = 0; r <= nR; r++) rows.push(ring.map((q) => { const hb = typeof hA === 'function' ? hA(q.t) : hA; return this.finPoint(side, lerp(hb, hB, r / nR), q.t, q.sgn, F); }));
        return atlasUV(closedLoft(rows));
      };
      const fixed = panel(0, TR, hRootAt, F.hTip, NR, K);
      this.paintGeos.push(fixed);
      this.paintGeos.push(panel(TR, 1, hRootAt, H0, 1, 3));      // trailing edge below the rudder
      this.paintGeos.push(panel(TR, 1, H1, F.hTip, 1, 3));        // trailing edge above the rudder
      const rg = panel(TR, 1, H0, H1, 3, 3);
      const a = this.finPoint(side, H0, TR, 0, F), b = this.finPoint(side, H1, TR, 0, F);
      this.parts.rudders[side < 0 ? 'left' : 'right'] = this.hinged(rg, V3(a.x, a.y, a.z), V3(b.x, b.y, b.z), side, 'same');
      this._fins.push({ side, F, mesh: null });
    }
    // ---- stabilators: swept LE (~42 deg), root edge follows the boom, forward-swept TE ----
    this.parts.stabs = {};
    const SY = -0.12;
    for (const side of [-1, 1]) {
      const rootLE = [1.66, 12.55], rootTE = [1.27, 15.67], tipLE = [3.40, 14.15], tipTE = [3.40, 15.20];
      const ring = foilRing(0, 1, 6), rows = [];
      for (let r = 0; r <= 3; r++) {
        const f = r / 3, LE = lerp2(rootLE, tipLE, f), TE = lerp2(rootTE, tipTE, f), c = TE[1] - LE[1], th = lerp(0.042, 0.030, f);
        rows.push(ring.map((q) => ({ x: side * lerp(LE[0], TE[0], q.t), y: SY + q.sgn * th * c * foil(q.t), z: st(lerp(LE[1], TE[1], q.t)) })));
      }
      const g = atlasUV(closedLoft(rows));
      const pivot = new THREE.Group();
      pivot.position.set(side * 1.45, SY, st(14.35));
      g.translate(-side * 1.45, -SY, -st(14.35));
      const mesh = new THREE.Mesh(this.track(toCreasedNormals(g, 30 * DEG)), this.m.paint);
      mesh.castShadow = true;
      pivot.add(mesh);
      this.group.add(pivot);
      this.parts.stabs[side < 0 ? 'left' : 'right'] = pivot;
      // spindle from the boom into the stabilator root
      const sp = new THREE.CylinderGeometry(0.035, 0.035, 0.36, 8); sp.rotateZ(Math.PI / 2); sp.translate(side * 1.36, SY, st(14.35));
      this.paintGeos.push(atlasUV(nonIndexed(sp)));
    }
  }

  // ===========================================================================
  // Engine nozzle: shroud, 15 serrated petals, dark liner, turbine face, glow and afterburner flame
  buildNozzle() {
    const y0 = NOZ.y0, R0 = NOZ.r;
    const metal = this.track(this.m.metal.clone()); metal.side = THREE.DoubleSide;
    metal.color.multiplyScalar(0.8);
    this.nozzleMat = metal;
    // shroud from the body end to the petal base
    const prof = [[R0, NOZ.sEnd], [0.592, 15.18], [0.575, 15.32], [0.565, 15.38]];
    const shroud = new THREE.LatheGeometry(prof.map(([r, s]) => new THREE.Vector2(r, s)), 30);
    shroud.rotateX(Math.PI / 2);   // lathe y (s) -> +z
    shroud.translate(0, y0, -CG_STATION);
    const nozzle = new THREE.Mesh(this.track(shroud), metal);
    nozzle.castShadow = true;
    this.group.add(nozzle);
    this.parts.nozzle = nozzle;
    // petals: serrated (sawtooth) trailing edge, alternate petals 6 mm proud (segmented look)
    const n = 15, pos = [];
    const P3 = (a, r, s) => [Math.cos(a) * r, y0 + Math.sin(a) * r, st(s)];
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2, am = (a0 + a1) / 2, dr = i % 2 ? 0.006 : 0;
      const b0 = P3(a0, 0.565 + dr, 15.37), b1 = P3(a1, 0.565 + dr, 15.37), bm = P3(am, 0.567 + dr, 15.37);
      const v0 = P3(a0 + 0.01, 0.535 + dr, 15.50), v1 = P3(a1 - 0.01, 0.535 + dr, 15.50), tp = P3(am, 0.505 + dr, 15.62);
      const tri = (a, b, c) => pos.push(...a, ...b, ...c);
      tri(b0, bm, v0); tri(bm, tp, v0); tri(bm, b1, v1); tri(bm, v1, tp);
    }
    const petalGeo = new THREE.BufferGeometry(); petalGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    petalGeo.computeVertexNormals();
    const petalMesh = new THREE.Mesh(this.track(petalGeo), metal);
    this.group.add(petalMesh);
    // dark liner, closing annulus at the body end, turbine cone and face
    const innerMat = this.track(new THREE.MeshStandardMaterial({ color: 0x1c1e22, roughness: 0.8, metalness: 0.5, side: THREE.BackSide }));
    innerMat.emissive = new THREE.Color(0xff4a10); innerMat.emissiveIntensity = 0;
    this.matNozzleInner = innerMat;
    const liner = new THREE.CylinderGeometry(0.50, 0.53, 0.52, 24, 1, true); liner.rotateX(Math.PI / 2); liner.translate(0, y0, st(15.33));
    this.group.add(new THREE.Mesh(this.track(liner), innerMat));
    const ann = new THREE.RingGeometry(0.49, R0 + 0.002, 30, 1); ann.translate(0, y0, st(NOZ.sEnd + 0.03));
    this.group.add(new THREE.Mesh(this.track(ann), this.m.dark));
    const cone = new THREE.ConeGeometry(0.17, 0.40, 14, 1, true); cone.rotateX(Math.PI / 2); cone.translate(0, y0, st(15.30));
    this.group.add(new THREE.Mesh(this.track(cone), this.track(new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.6, metalness: 0.7, side: THREE.DoubleSide }))));
    const face = new THREE.CircleGeometry(0.5, 20); face.translate(0, y0, st(15.10));
    this.group.add(new THREE.Mesh(this.track(face), this.m.dark));
    const glow = new THREE.CircleGeometry(0.47, 20); glow.translate(0, y0, st(15.16));
    this.matGlow = this.track(new THREE.MeshBasicMaterial({ color: 0xff6a20, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.group.add(new THREE.Mesh(this.track(glow), this.matGlow));
    this.parts.nozzleExit = [petalMesh];
    this.nozzleY0 = y0;
    // Afterburner: ONE ray-marched volume inside a bounding cylinder (outer flame envelope, hot
    // core, shock diamonds, faint heat haze). Premultiplied output, one draw call.
    const noiseTex = this.track(makeFlameNoiseTexture(128));
    const flameMat = this.track(new THREE.ShaderMaterial({
      defines: { STEPS: this.quality === 'low' ? 9 : 14 },
      uniforms: {
        time: { value: 0 }, ab: { value: 0 }, mil: { value: 0 }, flash: { value: 0 },
        flameFrac: { value: 0.6 }, rExit: { value: 0.74 }, haze: { value: 0 },
        scaleW: { value: new THREE.Vector3(1, 1, 1) }, camLocal: { value: new THREE.Vector3() },
        noiseTex: { value: noiseTex },
      },
      vertexShader: `
        varying vec3 vLocal;
        void main() { vLocal = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform float time; uniform float ab; uniform float mil; uniform float flash;
        uniform float flameFrac; uniform float rExit; uniform float haze;
        uniform vec3 scaleW; uniform vec3 camLocal; uniform sampler2D noiseTex;
        varying vec3 vLocal;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          vec3 ro = camLocal, rd = normalize(vLocal - camLocal);
          float a = dot(rd.xy, rd.xy), b = 2.0 * dot(ro.xy, rd.xy), c = dot(ro.xy, ro.xy) - 1.0;
          float disc = b * b - 4.0 * a * c;
          if (disc <= 0.0 || a < 1e-6) discard;
          float sq = sqrt(disc);
          float t0 = (-b - sq) / (2.0 * a), t1 = (-b + sq) / (2.0 * a);
          float tz0 = (0.0 - ro.z) / rd.z, tz1 = (1.0 - ro.z) / rd.z;
          float tn = max(max(t0, min(tz0, tz1)), 0.0), tf = min(t1, max(tz0, tz1));
          if (tf <= tn) discard;
          const int N = STEPS;
          float dt = (tf - tn) / float(N);
          float dsW = length(rd * scaleW) * dt;
          float t = tn + dt * (0.25 + 0.5 * hash(gl_FragCoord.xy + fract(time)));
          vec3 em = vec3(0.0); float tau = 0.0;
          for (int i = 0; i < N; i++) {
            vec3 p = ro + rd * t; t += dt;
            float z = p.z, r = length(p.xy);
            float n = texture2D(noiseTex, vec2(p.x * 0.31 + z * 1.7 - time * 0.9, p.y * 0.31 + z * 3.3 - time * 3.1)).r;
            float n2 = texture2D(noiseTex, vec2(p.y * 0.6 - time * 0.5, z * 7.0 - time * 6.0)).r;
            float u = z / flameFrac;
            float re = rExit * (1.0 + 0.22 * u) * pow(max(0.0, 1.0 - u), 0.75) * (0.86 + 0.3 * n);
            float dOut = (1.0 - smoothstep(re * 0.45, re, r)) * pow(max(0.0, 1.0 - u), 0.4) * (0.55 + 0.9 * n2);
            float rc = rExit * 0.62 * max(0.22, 1.0 - u / 0.55);
            float dCore = (1.0 - smoothstep(rc * 0.25, rc, r)) * (1.0 - smoothstep(0.42, 0.62, u));
            float ph = fract(u / 0.085 - 0.15);
            float dDia = dCore * exp(-pow((ph - 0.5) * 2.0, 2.0) * 10.0) * (1.0 - u / 0.6);
            float rh = rExit * (0.9 + 0.9 * z);
            float dHaze = (1.0 - smoothstep(rh * 0.15, rh, r)) * (1.0 - z) * (0.6 + 0.8 * n2);
            vec3 outC = mix(vec3(1.0, 0.60, 0.20), vec3(0.95, 0.26, 0.08), clamp(u * 1.1 + (n - 0.5) * 0.3, 0.0, 1.0));
            em += (outC * dOut * 0.85 * (ab + flash * 0.5)
                 + vec3(1.0, 0.84, 0.62) * dCore * 1.5 * (ab * 0.85 + mil * 0.05)
                 + vec3(1.0, 0.80, 0.95) * dDia * 4.5 * ab
                 + vec3(0.9, 0.93, 1.0) * dHaze * haze * 0.05 * n) * dsW;
            tau += (dOut * 0.9 * ab + dCore * 0.8 * ab + dHaze * haze * (0.02 + 0.05 * n2)) * dsW;
          }
          float alpha = 1.0 - exp(-tau * 1.6);
          gl_FragColor = vec4(em, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, side: THREE.BackSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    }));
    const flameGroup = new THREE.Group();
    flameGroup.position.set(0, y0, st(15.56));
    const vol = new THREE.CylinderGeometry(1, 1, 1, 18, 1, false); vol.rotateX(Math.PI / 2); vol.translate(0, 0, 0.5);
    this.flameVol = new THREE.Mesh(this.track(vol), flameMat);
    this.flameVol.renderOrder = 7;
    this.flameVol.frustumCulled = false;
    const invM = new THREE.Matrix4();
    this.flameVol.onBeforeRender = (renderer, scene, camera) => {
      invM.copy(this.flameVol.matrixWorld).invert();
      flameMat.uniforms.camLocal.value.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(invM);
    };
    flameGroup.add(this.flameVol);
    this.abGlowMat = this.track(new THREE.SpriteMaterial({ map: this.track(makeGlowTexture(64)), color: 0xffa860, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.abGlow = new THREE.Sprite(this.abGlowMat);
    this.abGlow.position.set(0, y0, st(15.85));
    this.abGlow.renderOrder = 8;
    this.abGlow.visible = false;
    this.group.add(this.abGlow);
    flameGroup.visible = false;
    this.group.add(flameGroup);
    this.parts.flame = flameGroup;
    this.flameMats = [flameMat];
    this.abFlash = 0;
  }

  // ===========================================================================
  // Landing gear. Each leg: pivot on the airframe (retraction) -> leg frame (fixed rake) ->
  // fixed parts + oleo slide -> wheel(s). Leg geometry is derived from pivot and wheel centre, so
  // the tyre contact stays exactly at the flight model's gear points. Nose: twin wheels, folds
  // forward; mains: single wheels, fold forward into wells outboard of the weapon bays.
  buildGear() {
    const m = this.m;
    this.parts.gear = {};
    const gearMat = this.track(withFxLight(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.36, metalness: 0.45, vertexColors: true }), 'f35gear'));
    const WHITE = 0xdfe2e5, CHROME = 0xf0f3f6, GREY = 0x9aa0a6, DARK = 0x3a3e43, HUB = 0xc2c6ca, LENS = 0xfff4dc;
    const yAxis = V3(0, 1, 0), qq = new THREE.Quaternion();
    const add = (list, g, hex) => { list.push(paintVC(nonIndexed(g), hex)); return g; };
    const rod = (list, a, b, r, hex, seg = 8) => {
      const d = b.clone().sub(a), len = d.length(), g = new THREE.CylinderGeometry(r, r, len, seg, 1);
      g.applyQuaternion(qq.setFromUnitVectors(yAxis, d.normalize()));
      const c = a.clone().add(b).multiplyScalar(0.5); g.translate(c.x, c.y, c.z);
      return add(list, g, hex);
    };
    const taper = (list, y0, y1, r0, r1, hex, seg = 10) => { const g = new THREE.CylinderGeometry(r0, r1, Math.abs(y1 - y0), seg, 1); g.translate(0, (y0 + y1) / 2, 0); return add(list, g, hex); };
    const box = (list, w, h, d, x, y, z, hex) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return add(list, g, hex); };
    const ball = (list, r, p, hex) => { const g = new THREE.SphereGeometry(r, 6, 4); g.translate(p.x, p.y, p.z); return add(list, g, hex); };
    const merged = (list, mat) => { const mesh = new THREE.Mesh(this.track(mergeGeometries(list, false)), mat); mesh.castShadow = true; return mesh; };
    const mkWheel = (r, w) => {
      const hw = w / 2, rr = r * 0.62;
      const prof = [[rr, -hw * 0.92], [r * 0.86, -hw], [r * 0.97, -hw * 0.82], [r, -hw * 0.45], [r, hw * 0.45], [r * 0.97, hw * 0.82], [r * 0.86, hw], [rr, hw * 0.92]];
      const tire = new THREE.LatheGeometry(prof.map(([a, b]) => new THREE.Vector2(a, b)), 16);
      tire.rotateZ(-Math.PI / 2);
      const hub = [];
      add(hub, new THREE.CylinderGeometry(rr, rr, w * 0.86, 14, 1, false), HUB);
      const cap = new THREE.CylinderGeometry(r * 0.2, r * 0.26, 0.04, 8); cap.translate(0, hw * 0.45, 0); add(hub, cap, GREY);
      const hubG = mergeGeometries(hub, false); hubG.rotateZ(-Math.PI / 2);
      const grp = new THREE.Group();
      const tm = new THREE.Mesh(this.track(tire), m.tire); tm.castShadow = true;
      const hm = new THREE.Mesh(this.track(hubG), gearMat); hm.castShadow = true;
      grp.add(tm, hm);
      return grp;
    };
    const mkLeg = (Pv, Wc, r, w, wheelX, build, stub = null) => {
      const pivot = new THREE.Group(); pivot.position.copy(Pv);
      const sx = Math.sign(Wc.x - Pv.x) || 1;
      const A = stub === null ? V3(Pv.x, Wc.y, Wc.z) : V3(Wc.x - sx * stub, Wc.y, Wc.z);
      const d = A.clone().sub(Pv), L = d.length(), dir = d.clone().normalize();
      const rake = Math.atan2(-d.z, -d.y);
      const leg = new THREE.Group(); pivot.add(leg);
      leg.quaternion.setFromUnitVectors(V3(0, -1, 0), dir);
      const inv = leg.quaternion.clone().invert();
      const axle = V3(Wc.x - A.x, 0, 0).applyQuaternion(inv);
      const slide = new THREE.Group(); leg.add(slide);
      const fixedG = [], slideG = [];
      const extra = build({ L, rake, fixedG, slideG, axle });
      leg.add(merged(fixedG, gearMat));
      slide.add(merged(slideG, gearMat));
      const hub = new THREE.Group();
      hub.position.set(0, -L, 0).add(axle);
      hub.quaternion.copy(inv);
      const wheels = [];
      for (const wx of wheelX) { const wh = mkWheel(r, w); wh.position.x = wx; if (wx < 0 || (wx === 0 && Wc.x - Pv.x < 0)) wh.rotation.y = Math.PI; hub.add(wh); wheels.push(wh); }
      slide.add(hub);
      this.group.add(pivot);
      return { pivot, leg, slide, wheels, wheel: wheels[0], L, rake, baseY: Pv.y, cosRake: -dir.y, radius: r, extra, rest: dir };
    };
    const stowTo = (g, target) => {
      const t = target.clone().normalize();
      g.retAxis = g.rest.clone().cross(t).normalize();
      g.stow = Math.acos(clamp(g.rest.dot(t), -1, 1));
      return g;
    };
    // ---- doors and wells. surf(s, f): point on the skin, f = 0 at the hinge, 1 at the free edge ----
    const bayMat = this.track(new THREE.MeshStandardMaterial({ map: this.track(makeGearBayTexture()), roughness: 0.75, metalness: 0.15, side: THREE.DoubleSide }));
    const sheet = (surf, s0, s1, off, NX = 5, NS = 8) => {
      const rows = [];
      for (let j = 0; j <= NS; j++) {
        const s = lerp(s0, s1, j / NS), row = [];
        for (let i = 0; i <= NX; i++) { const p = surf(s, i / NX); row.push({ x: p.x + p.nx * off, y: p.y + p.ny * off, z: st(s) }); }
        rows.push(row);
      }
      return rows;
    };
    const mkDoor = (surf, s0, s1, side) => {
      const out = sheet(surf, s0, s1, 0.006), inn = sheet(surf, s0, s1, 0.026);
      const panel = closedLoft(out.map((row, j) => [...row, ...inn[j].slice().reverse()]));
      atlasUV(panel);
      const h0 = surf(s0, 0), h1 = surf(s1, 0);
      const H0 = V3(h0.x + h0.nx * 0.016, h0.y + h0.ny * 0.016, st(s0)), H1 = V3(h1.x + h1.nx * 0.016, h1.y + h1.ny * 0.016, st(s1));
      const mid = H0.clone().lerp(H1, 0.5);
      panel.translate(-mid.x, -mid.y, -mid.z);
      const grp = new THREE.Group(); grp.position.copy(mid);
      const pm = new THREE.Mesh(this.track(toCreasedNormals(panel, 30 * DEG)), m.paint); pm.castShadow = true;
      grp.add(pm);
      this.group.add(grp);
      // open: hang straight down, tilted 6 deg away from the hinge side
      const axis = H1.clone().sub(H0).normalize();
      const fm = surf((s0 + s1) / 2, 1), r0 = V3(fm.x, fm.y, st((s0 + s1) / 2)).sub(mid); r0.addScaledVector(axis, -r0.dot(axis)).normalize();
      const tgt = V3(Math.sign(fm.x - h0.x) * Math.sin(6 * DEG) * side * Math.sign(fm.x - h0.x || 1) * side, -Math.cos(6 * DEG), 0); tgt.addScaledVector(axis, -tgt.dot(axis)).normalize();
      const ang = Math.atan2(axis.dot(r0.clone().cross(tgt)), r0.dot(tgt));
      return { grp, axis, ang };
    };
    const mkWell = (surf, s0, s1) => {
      const rows = sheet(surf, s0, s1, 0.0025, 6, 8);
      const g = ensureOutward(loft(rows, { uvAt: (i, k) => [k / 6, i / 8] }), (v, o) => o.set(v.x * 0.5, v.y + 1, v.z));
      const mesh = new THREE.Mesh(this.track(g), bayMat);
      mesh.visible = false;
      this.group.add(mesh);
      return mesh;
    };
    const wb = F35.wheelBottomY;

    // ---------------- nose gear ----------------
    {
      const r = 0.235, w = 0.14, wx = NOSE_WHEELS === 2 ? [-0.115, 0.115] : [0];
      const Pv = V3(0, this.skinBottomY(3.98, 0) + 0.24, st(3.98));
      const Wc = V3(0, wb + r, F35.noseGearZ);
      const g = mkLeg(Pv, Wc, r, NOSE_WHEELS === 2 ? w : 0.17, wx, ({ L, rake, fixedG, slideG }) => {
        rod(fixedG, V3(-0.14, 0, 0), V3(0.14, 0, 0), 0.055, WHITE);
        taper(fixedG, 0, -0.50 * L, 0.08, 0.072, WHITE);
        taper(fixedG, -0.47 * L, -0.53 * L, 0.098, 0.098, GREY);
        box(fixedG, 0.06, 0.08, 0.10, 0.085, -0.50 * L, 0.04, DARK);
        const toLeg = (y, z) => V3(0, y * Math.cos(rake) + z * Math.sin(rake), -y * Math.sin(rake) + z * Math.cos(rake));
        const a = V3(0, -0.40 * L, -0.07), b = toLeg(0.06, -0.34), k = a.clone().lerp(b, 0.5).add(V3(0, -0.02, -0.09));
        rod(fixedG, a, k, 0.03, WHITE); rod(fixedG, k, b, 0.03, WHITE); ball(fixedG, 0.042, k, DARK);
        const lp = V3(0, -0.60 * L, -0.11);
        box(fixedG, 0.15, 0.09, 0.06, 0, lp.y, lp.z + 0.03, GREY);
        for (const x of [-0.042, 0.042]) { const lens = new THREE.CylinderGeometry(0.033, 0.033, 0.03, 10); lens.rotateX(Math.PI / 2 - rake); lens.translate(x, lp.y, lp.z - 0.01); add(fixedG, lens, LENS); }
        const yc = -L + r + 0.06;
        taper(slideG, -0.48 * L, yc, 0.052, 0.052, CHROME);
        box(slideG, 0.12, 0.07, 0.13, 0, yc - 0.01, 0, WHITE);
        // twin-wheel axle (or fork for a single wheel)
        if (NOSE_WHEELS === 2) { box(slideG, 0.08, r + 0.06, 0.09, 0, -L + (r + 0.06) / 2 - 0.02, 0, WHITE); rod(slideG, V3(-0.20, -L, 0), V3(0.20, -L, 0), 0.026, GREY); }
        else for (const x of [-0.12, 0.12]) box(slideG, 0.03, r + 0.08, 0.10, x, -L + (r + 0.07) / 2 - 0.01, 0, WHITE);
        rod(fixedG, V3(0, -0.53 * L, -0.07), V3(0, -0.62 * L, -0.15), 0.015, GREY, 6);
        rod(slideG, V3(0, -0.62 * L, -0.15), V3(0, yc + 0.02, -0.07), 0.015, GREY, 6);
        return { lamp: V3(0, lp.y, lp.z - 0.03) };
      });
      const lampP = g.extra.lamp.clone().applyAxisAngle(V3(1, 0, 0), g.rake);
      stowTo(g, V3(0, 0.12, -1));
      const S0 = 2.62, S1 = 4.30, XH = 0.30;
      const nSurf = (sideX) => (s, f) => { const x = sideX * lerp(XH, 0.006, f); return { x, y: this.skinBottomY(s, x), nx: 0, ny: -1 }; };
      const wellSurf = (s, f) => { const x = lerp(-XH, XH, f); return { x, y: this.skinBottomY(s, x), nx: 0, ny: -1 }; };
      this.parts.gear.nose = Object.assign(g, {
        lift: 0.20, flat: 0, lampLocal: lampP, shrink: 0.30,
        doors: [mkDoor(nSurf(-1), S0, S1, -1), mkDoor(nSurf(1), S0, S1, 1)],
        wells: [mkWell(wellSurf, S0, S1)],
      });
    }
    // ---------------- main gear ----------------
    for (const side of [-1, 1]) {
      const r = 0.37, w = 0.29, GS = 9.75;
      const Pv = V3(side * 1.55, -0.40, st(GS));
      const Wc = V3(side * F35.mainGearX, wb + r, F35.mainGearZ);
      const g = mkLeg(Pv, Wc, r, w, [0], ({ L, fixedG, slideG, axle }) => {
        rod(fixedG, V3(0, 0, -0.18), V3(0, 0, 0.18), 0.07, WHITE);
        taper(fixedG, 0, -0.58 * L, 0.10, 0.09, WHITE);
        taper(fixedG, -0.555 * L, -0.605 * L, 0.112, 0.112, GREY);
        rod(fixedG, V3(side * 0.07, -0.04, 0.08), V3(side * 0.07, -0.56 * L, 0.08), 0.011, DARK, 5);
        const a = V3(0, -0.44 * L, 0.04), b = V3(-side * 0.32, 0.12, 0.10), k = a.clone().lerp(b, 0.48).add(V3(0, -0.08, 0.02));
        rod(fixedG, a, k, 0.034, WHITE); rod(fixedG, k, b, 0.034, WHITE); ball(fixedG, 0.048, k, DARK);
        rod(fixedG, V3(0, -0.60 * L, -0.10), V3(0, -0.72 * L, -0.20), 0.019, GREY, 6);
        rod(slideG, V3(0, -0.72 * L, -0.20), V3(0, -L + 0.13, -0.10), 0.019, GREY, 6);
        taper(slideG, -0.56 * L, -L + 0.08, 0.068, 0.068, CHROME);
        box(slideG, 0.16, 0.18, 0.19, 0, -L, 0, WHITE);
        const end = V3(0, -L, 0);
        rod(slideG, end, end.clone().addScaledVector(axle, 1.02 + 0.5 * w / axle.length()), 0.048, GREY);
        return null;
      }, 0.18);
      stowTo(g, V3(-side * Math.sin(2 * DEG), 0.08, -Math.cos(2 * DEG)));
      // door: from the belly (hinge, x = 1.12) round the lower corner up to y = -0.42 on the side
      const mSurf = (s, f) => {
        const A = this.lowerArc(s), d0 = A.find((p) => p[0] - 1.12), d1 = A.find((p) => -0.42 - p[1]);
        const p = A.at(lerp(d0, d1, f));
        return { x: side * p.x, y: p.y, nx: side * p.nx, ny: p.ny };
      };
      this.parts.gear[side < 0 ? 'left' : 'right'] = Object.assign(g, {
        lift: 0.22, flat: side * 15 * DEG, yaw: side * 9.75 * DEG, yawFrom: 0.6,
        doors: [mkDoor(mSurf, 7.90, 10.0, side)],
        wells: [mkWell(mSurf, 7.90, 10.0)],
      });
    }
  }

  // ===========================================================================
  buildDetails() {
    const m = this.m;
    // EOTS: faceted sapphire window in a low chin fairing under the nose
    {
      const s0 = 2.02, s1 = 2.62, yb = (s) => this.skinBottomY(s, 0);
      const fair = new THREE.SphereGeometry(1, 8, 4, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
      fair.scale(0.20, 0.075, (s1 - s0) / 2); fair.translate(0, yb((s0 + s1) / 2) + 0.03, st((s0 + s1) / 2));
      this.paintGeos.push(atlasUV(nonIndexed(fair)));
      const win = new THREE.SphereGeometry(1, 6, 3, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2).toNonIndexed();
      win.scale(0.13, 0.095, 0.17); win.translate(0, yb(2.2) + 0.012, st(2.2));
      win.computeVertexNormals();   // non-indexed: flat facets
      this.group.add(new THREE.Mesh(this.track(win), m.glass));
    }
    // Pitot boom on the nose tip (short, thin)
    {
      const tip = this._rings[0].p, y = (tip[C.CH][1] + tip[C.TC][1]) / 2;
      const g = new THREE.CylinderGeometry(0.005, 0.013, 0.30, 8); g.rotateX(-Math.PI / 2); g.translate(0, y, st(-0.15));
      this.group.add(new THREE.Mesh(this.track(g), m.metal));
      this.pitotLength = 0.30;
    }
    // GAU-22/A gun fairing on the left shoulder
    {
      const y = this.skinTopY(8.7, 1.2) - 0.04;
      const gun = new THREE.CapsuleGeometry(0.14, 1.5, 3, 8); gun.scale(1, 0.42, 1); gun.rotateX(Math.PI / 2); gun.translate(-1.2, y, st(8.7));
      this.paintGeos.push(atlasUV(nonIndexed(gun)));
      const port = new THREE.CircleGeometry(0.055, 8); port.translate(-1.2, y + 0.01, st(7.93));
      this.group.add(new THREE.Mesh(this.track(port), m.dark));
    }
    // Arrester hook: fairing on the belly centreline and the hook bar
    {
      const s0 = 13.0, s1 = 14.5;
      const fair = new THREE.BoxGeometry(0.22, 0.08, s1 - s0, 1, 1, 4);
      const pa = fair.attributes.position;
      for (let i = 0; i < pa.count; i++) { const s = (s0 + s1) / 2 + pa.getZ(i), top = pa.getY(i) > 0; pa.setY(i, this.skinBottomY(s, 0) + (top ? 0.03 : -0.06)); pa.setZ(i, st(s)); }
      fair.computeVertexNormals();
      this.paintGeos.push(atlasUV(nonIndexed(fair)));
      const hook = new THREE.BoxGeometry(0.05, 0.05, 1.05); hook.translate(0, this.skinBottomY(14.0, 0) - 0.085, st(14.0));
      const tipG = new THREE.BoxGeometry(0.09, 0.07, 0.10); tipG.translate(0, this.skinBottomY(14.5, 0) - 0.09, st(14.52));
      this.group.add(new THREE.Mesh(this.track(mergeGeometries([nonIndexed(hook), nonIndexed(tipG)], false)), m.dark));
    }
    // Antennas (small blades)
    for (const [x, s, up, h, l] of [[0, 10.2, 1, 0.12, 0.28], [0.28, 6.4, -1, 0.14, 0.32], [0, 12.4, -1, 0.10, 0.24]]) {
      const g = new THREE.BoxGeometry(0.02, h, l); g.translate(0, up * h / 2, 0); g.translate(x, up > 0 ? this.skinTopY(s, x) - 0.01 : this.skinBottomY(s, x) + 0.01, st(s));
      this.paintGeos.push(atlasUV(nonIndexed(g)));
    }
  }

  // ===========================================================================
  // Position and anti-collision lights (one Points draw call) + landing light
  buildLights() {
    const W = this.wingPlanform();
    const L = [
      // [x, y, z, colour, core size (m), mode]  mode 0 steady, 1 double strobe, 2 beacon
      [-(W.tipX + 0.015), W.y, st(W.le(W.tipX) + 0.25), [1.0, 0.12, 0.08], 0.10, 0],    // left nav red
      [W.tipX + 0.015, W.y, st(W.le(W.tipX) + 0.25), [0.15, 1.0, 0.35], 0.10, 0],       // right nav green
      [0, P.yT(14.9) + 0.03, st(14.9), [1.0, 0.97, 0.9], 0.09, 0],                     // tail white
      [-(W.tipX + 0.015), W.y, st(W.te(W.tipX) - 0.25), [1.0, 1.0, 1.0], 0.15, 1],      // strobes
      [W.tipX + 0.015, W.y, st(W.te(W.tipX) - 0.25), [1.0, 1.0, 1.0], 0.15, 1],
      [0, P.yT(9.6) + 0.04, st(9.6), [1.0, 0.18, 0.1], 0.10, 2],                       // beacons
      [0, P.yB(9.6) - 0.03, st(9.6), [1.0, 0.18, 0.1], 0.10, 2],
    ];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(L.flatMap((l) => [l[0], l[1], l[2]]), 3));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(L.flatMap((l) => l[3]), 3));
    g.setAttribute('aLight', new THREE.Float32BufferAttribute(L.flatMap((l) => [l[4], l[5]]), 2));
    g.computeBoundingSphere();
    const mat = this.track(new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uScale: { value: 500 }, uMinPx: { value: 1.6 }, uMaxPx: { value: 9 } },
      vertexShader: NAV_VS, fragmentShader: NAV_FS,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const pts = new THREE.Points(this.track(g), mat);
    pts.frustumCulled = false; pts.renderOrder = 6;
    const size = new THREE.Vector2();
    pts.onBeforeRender = (renderer, scene, camera) => {
      renderer.getDrawingBufferSize(size);
      const pr = renderer.getPixelRatio();
      mat.uniforms.uScale.value = size.y * camera.projectionMatrix.elements[5] * 0.5;
      mat.uniforms.uMinPx.value = 1.6 * pr; mat.uniforms.uMaxPx.value = 9 * pr;
    };
    this.group.add(pts);
    this.navLights = pts;
    this.lights = { points: pts };
    this.parts.strobe = pts;   // backwards compatibility
    // Landing / taxi light on the nose gear. The SpotLight is ALWAYS in the scene (intensity 0
    // when off): toggling its visibility would change the light count and recompile shaders.
    const spot = new THREE.SpotLight(0xfff2dc, 0, 420, 24 * DEG, 0.45, 0.6);
    spot.castShadow = false;
    const noseGear = this.parts.gear.nose.pivot;
    noseGear.updateMatrix();
    const lampL = this.parts.gear.nose.lampLocal;
    spot.position.copy(lampL).applyMatrix4(noseGear.matrix);
    const target = new THREE.Object3D();
    target.position.copy(lampL).add(V3(0, -6.0, -40)).applyMatrix4(noseGear.matrix);
    this.group.add(spot, target);
    spot.target = target;
    this.landingSpot = spot;
    const glowTex = this.track(makeGlowTexture(64));
    this.landingLens = new THREE.Sprite(this.track(new THREE.SpriteMaterial({ map: glowTex, color: 0xfff4e0, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })));
    this.landingLens.scale.set(0.45, 0.45, 1);
    this.landingLens.position.copy(lampL).add(V3(0, 0, -0.03));
    this.landingLens.visible = false;
    noseGear.add(this.landingLens);
    this.landingLightsOn = false;
  }
  setLandingLights(on) { this.landingLightsOn = !!on; }

  // ===========================================================================
  // National insignia, tail code and serial: decals conformed analytically to the skin
  buildMarkings() {
    const L = this.livery || {};
    const macro = this.m.macro || getSharedMaterials().macro;
    const decalMat = (map) => applyPaintDetail(this.track(new THREE.MeshStandardMaterial({ map, transparent: true, roughness: 0.7, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })), macro, true);
    const grid = (mat, nu, nv, fn) => {
      const pos = [], uv = [], idx = [];
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) { const p = fn(i / nu, j / nv); pos.push(p.x, p.y, p.z); uv.push(i / nu, j / nv); }
      for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1; idx.push(a, b, d, a, d, c); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(this.track(g), mat); mesh.userData.decal = true;
      this.group.add(mesh);
      return mesh;
    };
    const insig = decalMat(this.track(makeMilInsigniaTexture(L.insignia || 'starbar', 512)));
    const sq = !!L.insigniaSquare, ih = sq ? 0.95 : 0.80, iw = sq ? ih : ih * 2;
    const W = this.wingPlanform();
    // wings: left upper and right lower surface, outboard, conformed to the airfoil (+6 mm)
    for (const [side, sgn] of [[-1, 1], [1, -1]]) {
      const xc = 3.95, sc = lerp(W.le(xc), W.te(xc), 0.45);
      grid(insig, 10, 5, (u, v) => {
        const x = xc + (u - 0.5) * iw * (sgn > 0 ? 1 : -1) * -side, s = sc - (v - 0.5) * ih;
        const le = W.le(x), c = W.te(x) - le, t = clamp((s - le) / c, 0, 1);
        return { x: side * x, y: W.y + sgn * (W.th(x) * c * foil(t) + 0.006), z: st(s) };
      });
    }
    // fuselage sides: on the aft shoulder (USAF / Luftwaffe) or the inlet cheek (Navy)
    const navy = L.insignia === 'navy';
    for (const side of [-1, 1]) {
      const dir = side > 0 ? -1 : 1;    // texture u runs toward the nose on the right side
      if (navy) {
        const sc = 6.2, hw = iw * 0.55, hh = ih * 0.55;
        grid(insig, 8, 4, (u, v) => { const s = sc + dir * (u - 0.5) * hw * 2; const r = this.ringAt(s); const a = r[C.W1], b = r[C.K]; const t = clamp(0.5 - (v - 0.5) * hh * 2 / Math.hypot(a[0] - b[0], a[1] - b[1]), 0, 1); const p = lerp2(a, b, t); return { x: side * (p[0] + 0.006), y: p[1], z: st(s) }; });
      } else {
        const sc = 11.9, hw = (sq ? 0.42 : 0.80) / 2, hh = 0.21;
        grid(insig, 8, 4, (u, v) => {
          const s = sc + dir * (u - 0.5) * hw * 2, x = 1.42 - (v - 0.5) * hh * 2 * 0.9;
          const y = this.skinTopY(s, x);
          return { x: side * x, y: y + 0.007, z: st(s) };
        });
      }
    }
    // tail code + serial on the outer faces of the fins
    const markColor = L.markColor || '#9aa0a8';
    const code = decalMat(this.track(makeTextTexture(L.tailCode || 'LF', { w: 256, h: 128, font: 'bold 96px Arial', color: markColor })));
    const serial = decalMat(this.track(makeTextTexture(L.serial || 'AF 15-5108', { w: 512, h: 128, font: 'bold 70px Arial', color: markColor })));
    for (const fin of this._fins) {
      const { side, F } = fin, dir = side > 0 ? -1 : 1;
      const onFin = (h, s) => { const le = F.le(h), c = F.te(h) - le, t = clamp((s - le) / c, 0, 1), p = this.finPoint(side, h, t, 1, F); return { x: p.x + F.n.x * 0.005, y: p.y + F.n.y * 0.005, z: p.z }; };
      grid(code, 8, 4, (u, v) => onFin(1.30 + (v - 0.5) * 0.34, 13.55 + dir * (u - 0.5) * 0.68));
      grid(serial, 10, 3, (u, v) => onFin(0.55 + (v - 0.5) * 0.22, 13.05 + dir * (u - 0.5) * 1.0));
    }
  }

  // ===========================================================================
  finalize() {
    const geos = this.paintGeos.map((g) => {
      const o = nonIndexed(g);
      for (const a of Object.keys(o.attributes)) if (a !== 'position' && a !== 'uv') o.deleteAttribute(a);
      if (!o.attributes.uv) atlasUV(o);
      return o;
    });
    const flat = mergeGeometries(geos, false);
    const merged = this.track(toCreasedNormals(flat, 28 * DEG));
    flat.dispose();
    const body = new THREE.Mesh(merged, this.m.paint);
    body.castShadow = true; body.receiveShadow = true;
    this.group.add(body);
    this.parts.body = body;
    this.paintGeos = [];
    this.mergeStatic();
    this.wheelSpin = 0;
  }

  /** Draw-call reduction: static direct children sharing a material are merged into one mesh. */
  mergeStatic() {
    const keep = new Set();
    const mark = (v, depth = 0) => {
      if (!v || depth > 3) return;
      if (v.isObject3D) { v.traverse((o) => keep.add(o)); return; }
      if (Array.isArray(v)) { for (const x of v) mark(x, depth + 1); return; }
      if (typeof v === 'object' && !v.isVector3) for (const k of Object.keys(v)) mark(v[k], depth + 1);
    };
    mark(this.parts);
    if (this.lights) mark(this.lights);
    if (this.landingSpot) keep.add(this.landingSpot);
    const groups = new Map();
    for (const o of this.group.children) {
      if (!o.isMesh || keep.has(o) || !o.visible || o.renderOrder !== 0 || o.children.length) continue;
      const g = o.geometry;
      if (!g.attributes.position || g.morphAttributes.position) continue;
      const key = o.material.uuid + '|' + (o.castShadow ? 1 : 0) + (o.receiveShadow ? 1 : 0) + (o.userData.decal ? 'd' : '');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const keepColor = list.every((o) => o.geometry.attributes.color);
      const geos = list.map((o) => {
        o.updateMatrix();
        const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
        g.applyMatrix4(o.matrix);
        if (!g.attributes.normal) g.computeVertexNormals();
        if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
        for (const n of Object.keys(g.attributes)) if (n !== 'position' && n !== 'normal' && n !== 'uv' && !(n === 'color' && keepColor)) g.deleteAttribute(n);
        return g;
      });
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (!merged) continue;
      const mm = new THREE.Mesh(this.track(merged), list[0].material);
      mm.castShadow = list[0].castShadow; mm.receiveShadow = list[0].receiveShadow;
      mm.userData.decal = !!list[0].userData.decal;
      for (const o of list) this.group.remove(o);
      this.group.add(mm);
    }
  }

  // ===========================================================================
  // Internal weapon bays. The belly skin is open over each bay; when closed a patch built from
  // the SAME skin vertices fills it (one draw call). When a bay is used the patch hides and the
  // hinged doors (also built from those vertices) and the interior appear.
  buildWeaponBays() {
    const B = BAY, m = this.m, rows = this._fullRings, [iS0, iS1] = this._bayRows;
    const wb = this.parts.weaponBays = { bays: [], interior: null, patch: null, active: false };
    const sub = (kA, kB, mutate = null) => {
      const sec = [];
      for (let i = iS0; i <= iS1; i++) sec.push(rows[i].slice(kA, kB + 1).map((q, k) => (mutate ? mutate(q, i, kA + k) : q)));
      return atlasUV(nonIndexed(ensureOutward(loft(sec), (v, o) => o.set(v.x * 0.3, v.y + 1, v.z))));
    };
    const R = (k) => k, Lf = (k) => leftIdx(k);
    // right: columns B2(1.10) .. B4(0.10); left: mirrored columns (ascending index B4..B2)
    const patchGeo = toCreasedNormals(mergeGeometries([sub(R(C.B2), R(C.B4)), sub(Lf(C.B4), Lf(C.B2))], false), 30 * DEG);
    const patch = new THREE.Mesh(this.track(patchGeo), m.paint);
    patch.castShadow = true; patch.receiveShadow = true;
    this.group.add(patch);
    wb.patch = patch;
    if (this.forStatic) return;
    const bayMat = this.track(withFxLight(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.3, envMapIntensity: 0.75, vertexColors: true }), 'f35bay'));
    this.bayMat = bayMat;
    const BASE = 0x737a82, FRAME = 0x8a9199, DEEP = 0x3e4349, LINE = 0x2c2f33, HOUSING = 0x60666e;
    const col = (g, hex, ao = null) => {
      const c = new THREE.Color(hex), p = g.attributes.position, a = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) { const f = ao ? ao(p.getX(i), p.getY(i), p.getZ(i)) : 1; a[i * 3] = c.r * f; a[i * 3 + 1] = c.g * f; a[i * 3 + 2] = c.b * f; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return g;
    };
    const box = (list, w, h, d, x, y, z, hex) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); list.push(col(nonIndexed(g), hex)); };
    const yRef = -0.98, ao = (y) => 0.62 + 0.38 * clamp((B.ceil - y) / (B.ceil - yRef), 0, 1);
    const interior = [];
    for (const side of [-1, 1]) {
      const k0 = side > 0 ? C.B4 : Lf(C.B4), k1 = side > 0 ? C.B2 : Lf(C.B2), kSpan = side > 0 ? [C.B4, C.B3, C.B2] : [Lf(C.B4), Lf(C.B3), Lf(C.B2)];
      const stS = []; for (let i = iS0; i <= iS1; i++) stS.push(i);
      const wall = (k, refX) => col(nonIndexed(ensureOutward(loft(stS.map((i) => { const q = rows[i][k]; return [q, { x: q.x, y: B.ceil, z: q.z }]; })), (v, o) => o.set(refX, v.y, v.z))), BASE, (x, y) => ao(y));
      interior.push(wall(k0, side * (B.x0 - 1)), wall(k1, side * (B.x1 + 1)));
      const endWall = (i, dz) => col(nonIndexed(ensureOutward(loft(kSpan.map((k) => { const q = rows[i][k]; return [q, { x: q.x, y: B.ceil, z: q.z }]; })), (v, o) => o.set(v.x, v.y, v.z + dz))), BASE, (x, y) => ao(y));
      interior.push(endWall(iS0, -1), endWall(iS1, 1));
      interior.push(col(nonIndexed(ensureOutward(loft(stS.map((i) => kSpan.map((k) => ({ x: rows[i][k].x, y: B.ceil, z: rows[i][k].z })))), (v, o) => o.set(v.x, v.y + 1, v.z))), BASE, () => 0.66));
      for (let s = B.s0 + 0.45; s < B.s1 - 0.2; s += 0.62) box(interior, B.x1 - B.x0 - 0.02, 0.045, 0.035, side * (B.x0 + B.x1) / 2, B.ceil - 0.0225, st(s), FRAME);
      box(interior, 0.26, 0.07, 2.3, side * B.mx, B.ceil - 0.035, st(B.ms), HOUSING);
      box(interior, 0.02, 0.02, B.s1 - B.s0 - 0.1, side * (B.x0 + 0.05), B.ceil - 0.08, st((B.s0 + B.s1) / 2), LINE);
      box(interior, 0.34, 0.14, 0.07, side * B.mx, B.ceil - 0.14, st(B.s0) + 0.035, DEEP);
    }
    const inner = new THREE.Mesh(this.track(mergeGeometries(interior, false)), bayMat);
    inner.castShadow = true; inner.receiveShadow = true; inner.visible = false;
    this.group.add(inner);
    wb.interior = inner;
    const missileGeo = getMissileGeometry(), missileMat = getMissileMaterial();
    for (const side of [-1, 1]) {
      const bay = { side, doors: [], rail: null, missile: null };
      // door from skin columns kA..kB (ascending), hinge at column hingeK, free edge toward freeX
      const mkDoor = (kA, kB, hingeK, freeX) => {
        const hx = rows[iS0][hingeK].x;
        const h0 = V3(hx, rows[iS0][hingeK].y + 0.012, rows[iS0][hingeK].z), h1 = V3(hx, rows[iS1][hingeK].y + 0.012, rows[iS1][hingeK].z);
        const axis = h1.clone().sub(h0).normalize();
        const skin = sub(kA, kB);
        const sec = []; for (let i = iS0; i <= iS1; i++) { const r = rows[i].slice(kA, kB + 1); sec.push([...r.map((q) => ({ x: q.x, y: q.y + 0.004, z: q.z })), ...r.slice().reverse().map((q) => ({ x: q.x, y: q.y + 0.03, z: q.z }))]); }
        const plate = col(nonIndexed(closedLoft(sec)), 0x6a7178);
        skin.translate(-h0.x, -h0.y, -h0.z); plate.translate(-h0.x, -h0.y, -h0.z);
        const grp = new THREE.Group(); grp.position.copy(h0);
        const sm = new THREE.Mesh(this.track(toCreasedNormals(skin, 30 * DEG)), m.paint); sm.castShadow = true;
        const fm = new THREE.Mesh(this.track(plate), bayMat); fm.castShadow = true;
        grp.add(sm, fm);
        grp.visible = false;
        this.group.add(grp);
        const sm2 = (B.s0 + B.s1) / 2, hm = h0.clone().lerp(h1, 0.5);
        const r0 = V3(freeX, this.skinBottomY(sm2, Math.abs(freeX)), st(sm2)).sub(hm); r0.addScaledVector(axis, -r0.dot(axis)).normalize();
        const tgt = V3(Math.sign(freeX - hx) * Math.sin(B.tilt), -Math.cos(B.tilt), 0); tgt.addScaledVector(axis, -tgt.dot(axis)).normalize();
        const ang = Math.atan2(axis.dot(r0.clone().cross(tgt)), r0.dot(tgt));
        return { grp, axis, ang };
      };
      if (side > 0) bay.doors.push(mkDoor(C.B3, C.B4, C.B4, B.xs), mkDoor(C.B2, C.B3, C.B2, B.xs));
      else bay.doors.push(mkDoor(Lf(C.B4), Lf(C.B3), Lf(C.B4), -B.xs), mkDoor(Lf(C.B3), Lf(C.B2), Lf(C.B2), -B.xs));
      const rail = new THREE.Group();
      rail.position.set(side * B.mx, B.railY, st(B.ms));
      const rp = [];
      box(rp, 0.11, 0.035, 2.1, 0, 0, 0, FRAME);
      for (const ds of [-0.62, 0.62]) { const g = new THREE.CylinderGeometry(0.024, 0.024, 0.32, 8); g.translate(0, 0.17, ds); rp.push(col(nonIndexed(g), 0xb9bec4)); }
      for (const ds of [-0.45, 0.45]) box(rp, 0.05, 0.03, 0.09, 0, -0.035, ds, DEEP);
      const railMesh = new THREE.Mesh(this.track(mergeGeometries(rp, false)), bayMat); railMesh.castShadow = true;
      rail.add(railMesh);
      const missile = new THREE.Mesh(missileGeo, missileMat);
      missile.position.set(0, B.my - B.railY, 0);
      missile.castShadow = true;
      rail.add(missile);
      rail.visible = false;
      this.group.add(rail);
      bay.rail = rail; bay.missile = missile;
      wb.bays.push(bay);
    }
  }

  /**
   * Weapon bay state (weapons.js, every frame). i: 0 left, 1 right. inner/outer: door opening
   * fraction (0 closed, 1 open; may overshoot slightly), rail: ejector stroke 0..1, armed: missile on the rail.
   */
  setWeaponBay(i, inner, outer, rail, armed) {
    const wb = this.parts.weaponBays;
    if (!wb || !wb.bays.length) return;
    const bay = wb.bays[i];
    bay.state = { inner, outer, rail, armed };
    const d0 = bay.doors[0], d1 = bay.doors[1];
    d0.grp.quaternion.setFromAxisAngle(d0.axis, d0.ang * inner);
    d1.grp.quaternion.setFromAxisAngle(d1.axis, d1.ang * outer);
    bay.rail.position.y = BAY.railY - BAY.stroke * rail;
    bay.missile.visible = !!armed;
    const busy = (b) => b.state && (b.state.inner > 0 || b.state.outer > 0 || b.state.rail > 0);
    const active = wb.bays.some(busy);
    if (active !== wb.active) {
      wb.active = active;
      wb.patch.visible = !active;
      wb.interior.visible = active;
      for (const b of wb.bays) { for (const d of b.doors) d.grp.visible = active; b.rail.visible = active; }
    }
  }

  /**
   * External wing stations 2 and 10: pylon, launch rail and AIM-120C. Missiles share the
   * geometry/material with the bay missiles; purely visual (no effect on the flight model).
   */
  buildStores() {
    this.parts.stores = [];
    const W = this.wingPlanform();
    const X = 2.9, SM = 9.2, R = MISSILE.r;
    const lowerY = (s) => { const le = W.le(X), c = W.te(X) - le; return W.y - W.th(X) * c * foil(clamp((s - le) / c, 0, 1)); };
    const s0 = SM - 0.9, s1 = SM + 0.8;
    const yb = Math.min(lowerY(s0), lowerY(s1)) - 0.26;
    const axisY = yb - 0.035 - R;
    for (const side of [-1, 1]) {
      const x = side * X;
      const g = new THREE.BoxGeometry(0.1, 1, s1 - s0, 1, 1, 6);
      const pa = g.attributes.position;
      for (let i = 0; i < pa.count; i++) {
        const s = (s1 + s0) / 2 + pa.getZ(i), top = pa.getY(i) > 0;
        const sNew = top ? s : (s0 + 0.35) + (s - s0) / (s1 - s0) * ((s1 - 0.12) - (s0 + 0.35));
        pa.setXYZ(i, x + pa.getX(i) * (top ? 1 : 0.8), top ? lowerY(s) + 0.03 : yb, st(sNew));
      }
      this.paintGeos.push(atlasUV(nonIndexed(g)));
      const rail = new THREE.BoxGeometry(0.075, 0.035, 1.5); rail.translate(x, yb - 0.0175, st(SM + 0.05));
      this.group.add(new THREE.Mesh(this.track(rail), this.m.metal));
      if (this.forStatic) continue;
      const mesh = new THREE.Mesh(getMissileGeometry(), getMissileMaterial());
      mesh.position.set(x, axisY, st(SM));
      mesh.castShadow = true;
      mesh.name = 'AIM-120C STA' + (side < 0 ? '2' : '10');
      this.group.add(mesh);
      this.parts.stores.push({ side, station: side < 0 ? 2 : 10, mesh, armed: true });
    }
  }

  storeWorld(i, outPos, outQuat) {
    const s = this.parts.stores[i];
    s.mesh.updateWorldMatrix(true, false);
    s.mesh.matrixWorld.decompose(outPos, outQuat, _tmpScale);
  }
  storedMissileWorld(i, outPos, outQuat) {
    const bay = this.parts.weaponBays.bays[i];
    bay.missile.updateWorldMatrix(true, false);
    bay.missile.matrixWorld.decompose(outPos, outQuat, _tmpScale);
  }
  /** Live cockpit display refresh (only called in the cockpit view, 6 Hz). */
  updateDisplay(dt, T, info) { if (this.pcd) this.pcd.update(dt, T, info); }
  setCockpitView(on) {
    for (const p of this.parts.pilotParts) p.visible = !on;
    this.parts.canopy.material = on ? this.m.canopyInside : this.m.canopy;
  }
  setEnvironment(envMap) {
    this.group.traverse((o) => {
      if (o.isMesh && o.material && o.material.isMeshStandardMaterial) { o.material.envMap = envMap; o.material.needsUpdate = true; }
    });
  }

  // Control surfaces and effects. elevator/aileron/rudder -1..1 (elevator +: nose up)
  update({ elevator = 0, aileron = 0, rudder = 0, flaps = 0, lef = 0, toeIn = 0, nozzle = null, gearComp = 0, gear = 1, throttle = 0, afterburner = 0, time = 0, groundSpeed = 0, dt = 0, camDist = 25, steer = 0 }) {
    const p = this.parts;
    // All-moving stabilators: symmetric pitch + differential roll (roll right: right TE up)
    const stab = -elevator * 20 * DEG;
    p.stabs.left.rotation.x = stab + aileron * 8 * DEG;
    p.stabs.right.rotation.x = stab - aileron * 8 * DEG;
    const setHinge = (g, angle) => g.quaternion.setFromAxisAngle(g.userData.axis, angle);
    // Flaperons: flap lever (0 / LAND 30 deg) + differential roll; positive = trailing edge down
    const sym = flaps * 30 * DEG, diff = aileron * 20 * DEG;
    setHinge(p.flaperons.right, clamp(sym - diff, -30 * DEG, 35 * DEG));
    setHinge(p.flaperons.left, clamp(sym + diff, -30 * DEG, 35 * DEG));
    // Ailerons: roll only, slight droop with flaps
    const ad = aileron * 22 * DEG, adr = flaps * 8 * DEG;
    setHinge(p.ailerons.right, clamp(adr - ad, -25 * DEG, 25 * DEG));
    setHinge(p.ailerons.left, clamp(adr + ad, -25 * DEG, 25 * DEG));
    // Leading-edge flaps: droop with AoA (negative angle = leading edge down)
    const lefA = -lef * 30 * DEG;
    setHinge(p.lefs.right, lefA); setHinge(p.lefs.left, lefA);
    // Twin rudders: same direction for yaw (positive = TE right), toe-in on rotation / high AoA
    const rud = rudder * 25 * DEG, toe = toeIn * 14 * DEG;
    setHinge(p.rudders.right, rud - toe);
    setHinge(p.rudders.left, rud + toe);
    // Landing gear: doors open first (0..0.22), legs swing (0.26..0.97); reverse on retraction
    this.wheelSpin += (groundSpeed / 0.35) * dt;
    const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    const doorT = sstep(0.0, 0.22, gear), swing = sstep(0.26, 0.97, gear), lift = 1 - sstep(0.22, 0.42, gear);
    for (const key of ['nose', 'left', 'right']) {
      const g = p.gear[key];
      g.pivot.visible = gear > 0.235;
      g.pivot.quaternion.setFromAxisAngle(g.retAxis, (1 - swing) * g.stow);
      if (g.yaw) g.pivot.quaternion.premultiply(_gearYawQ.setFromAxisAngle(_Y_AXIS, g.yaw * sstep(g.yawFrom, 1, 1 - swing)));
      g.slide.rotation.y = (1 - swing) * g.flat + (key === 'nose' ? -steer * swing : 0);
      g.pivot.position.y = g.baseY + lift * g.lift;
      for (const w of g.wheels) w.rotation.x = this.wheelSpin * 0.35 / g.radius;
      g.slide.position.y = gearComp / g.cosRake + (g.shrink ? g.shrink * (1 - sstep(0.55, 0.95, gear)) : 0);
      for (const d of g.doors) d.grp.quaternion.setFromAxisAngle(d.axis, d.ang * doorT);
      for (const w of g.wells) w.visible = doorT > 0.002;
    }
    // Variable-area nozzle: open at idle, closed at military power, fully open in afterburner
    const noz = nozzle !== null ? nozzle : Math.max(0, 0.55 * (1 - throttle / 0.6)) + afterburner;
    const kn = 0.95 + 0.11 * Math.min(1, noz);
    for (const mm of p.nozzleExit) { mm.scale.set(kn, kn, 1); mm.position.y = this.nozzleY0 * (1 - kn); }
    const mil = Math.max(0, (throttle - 0.55) / 0.45);
    const abRise = afterburner - (this._lastAb || 0); this._lastAb = afterburner;
    this.abFlash = Math.max(0, this.abFlash * (1 - 6 * Math.max(dt, 0.001)) + Math.max(0, abRise) * 40);
    const flash = Math.min(1, this.abFlash);
    this.matGlow.opacity = mil * 0.035 + afterburner * 0.75 + flash * 0.4;
    this.matGlow.color.setRGB(1.0, 0.45 + 0.45 * afterburner, 0.15 + 0.7 * afterburner);
    this.matNozzleInner.emissiveIntensity = mil * 0.06 + afterburner * 1.6 + flash;
    this.nozzleMat.emissive.setRGB(1.0, 0.38, 0.12);
    this.nozzleMat.emissiveIntensity = afterburner * 0.012 + flash * 0.03;
    const heat = mil * 0.6 + afterburner;
    if (heat > 0.02 || flash > 0.02) {
      p.flame.visible = true;
      const flick = 1 + 0.05 * Math.sin(time * 71) * Math.sin(time * 29) + 0.03 * Math.sin(time * 113);
      const flameLen = (0.8 + 5.2 * afterburner + 0.6 * flash) * flick;
      const volLen = flameLen + 2.2 + 1.8 * mil;
      const rOut = 0.505 * kn, R = rOut * 1.35 * (1 + 0.12 * afterburner);
      this.flameVol.scale.set(R, R, volLen);
      const U = this.flameMats[0].uniforms;
      U.time.value = time; U.ab.value = afterburner; U.mil.value = mil; U.flash.value = flash;
      U.flameFrac.value = Math.min(0.92, flameLen / volLen);
      U.rExit.value = rOut / R;
      U.haze.value = Math.min(1, mil * 0.8 + afterburner);
      U.scaleW.value.set(R, R, volLen);
      const gI = afterburner * 0.32 + flash * 0.4;
      this.abGlow.visible = gI > 0.02;
      this.abGlowMat.opacity = Math.min(1, gI);
      const gs = (1.6 + 0.8 * afterburner) * Math.min(3, Math.max(1, camDist / 45));
      this.abGlow.scale.set(gs, gs, 1);
    } else {
      p.flame.visible = false;
      this.abGlow.visible = false;
    }
    // Lights: nav steady, wingtip strobes double flash (1.7 s), red beacons 1 Hz (in the shader)
    this.navLights.material.uniforms.uTime.value = time;
    // Landing light: the spot stays in the scene; only its intensity changes (no recompiles)
    const ll = this.landingLightsOn && gear > 0.9;
    this.landingSpot.intensity = ll ? 40 : 0;
    this.landingLens.visible = ll;
  }

  dispose() {
    for (const d of this.disposables) if (d && d.dispose) d.dispose();
  }
}
const _gearYawQ = new THREE.Quaternion(), _Y_AXIS = new THREE.Vector3(0, 1, 0);

// Parked aircraft on the apron: static geometry merged per material (instanced by world.js)
export function buildStaticAircraftGeometries() {
  const ac = new F35A({ forStatic: true });
  ac.update({ gear: 1, time: 0 });
  ac.group.updateMatrixWorld(true);
  const byMat = new Map();
  ac.group.traverse((o) => {
    if (!o.isMesh || !o.visible) return;
    if (ac.parts.pilotParts.includes(o)) return;
    if (ac.flameMats.includes(o.material) || o.material === ac.matGlow) return;
    for (let q = o.parent; q; q = q.parent) if (!q.visible) return;
    let mat = o.material;
    if (Array.isArray(mat)) mat = mat[0];
    if (mat.transparent && mat !== ac.m.canopy) return;
    const g = o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    const key = mat === ac.m.canopy ? 'canopy' : mat === ac.m.duct ? 'duct' : (mat.isMeshBasicMaterial ? 'basic' : mat === ac.m.tire ? 'tire' : (mat === ac.m.paint ? 'paint' : 'other'));
    if (!byMat.has(key)) byMat.set(key, { mat: key === 'other' ? ac.m.metal : key === 'duct' ? ac.m.dark : mat, geos: [] });
    const ng = nonIndexed(g);
    for (const a of Object.keys(ng.attributes)) if (!['position', 'normal', 'uv'].includes(a)) ng.deleteAttribute(a);
    if (key === 'paint') ng.setAttribute('acp', ng.attributes.position.clone());
    if (!ng.attributes.uv) ng.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(ng.attributes.position.count * 2), 2));
    if (!ng.attributes.normal) ng.computeVertexNormals();
    byMat.get(key).geos.push(ng);
  });
  const out = [];
  for (const [key, v] of byMat) {
    if (key === 'basic') continue;
    const merged = mergeGeometries(v.geos, false);
    if (merged) out.push({ key, geometry: merged, material: v.mat });
  }
  for (const d of ac.disposables) if (d && d.isBufferGeometry) d.dispose();
  return out;
}
