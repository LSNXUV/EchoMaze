import * as THREE from 'three';

export type SurfaceRole = 'wall' | 'floor' | 'ceiling' | 'steel';
export const SURFACE_ROLES: SurfaceRole[] = ['wall', 'floor', 'ceiling', 'steel'];
export const TILE_SIZE = 1024;
export const ATLAS_SIZE = TILE_SIZE * 2;
export interface SurfaceTile { color: Uint8Array; normal: Uint8Array; roughness: Uint8Array }
export interface IndustrialTextures {
  color: THREE.DataTexture;
  normal: THREE.DataTexture;
  roughness: THREE.DataTexture;
  dispose(): void;
}

const clamp = (value: number, min = 0, max = 1): number => (value < min ? min : value > max ? max : value);
const smooth = (value: number): number => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};
const fract = (value: number): number => value - Math.floor(value);

// Fast deterministic integer hash returning [0, 1]
function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix + seed, 374761393) ^ Math.imul(iy + Math.imul(seed, 13), 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * (1 / 4294967295);
}

// Fast tileable periodic value noise (power-of-two frequency uses bitmasking)
function pnoise(u: number, v: number, freq: number, seed: number): number {
  const mask = freq - 1;
  const x = u * freq;
  const y = v * freq;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const x0 = ix & mask;
  const x1 = (x0 + 1) & mask;
  const y0 = iy & mask;
  const y1 = (y0 + 1) & mask;
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

function fbm3(u: number, v: number, seed: number): number {
  return (
    pnoise(u, v, 8, seed) * 0.44 +
    pnoise(u, v, 32, seed + 17) * 0.34 +
    pnoise(u, v, 128, seed + 41) * 0.22
  );
}

// Allocation-free crisp V-groove joint depth & sharp chamfer highlight
function jointDepth(dist: number, halfWidth: number): number {
  return dist < halfWidth ? 1 - smooth(dist / halfWidth) : 0;
}

function jointBevel(dist: number, halfWidth: number, bevelWidth: number): number {
  const b = dist - halfWidth;
  if (b <= 0 || b >= bevelWidth) return 0;
  return Math.sin((b / bevelWidth) * Math.PI) * 0.58;
}

// Crisp recessed architectural tie-rod cone pocket with sharp chamfer rim
function tieCone(u: number, v: number, cx: number, cy: number, radius: number): number {
  const dx = u - cx;
  const dy = v - cy;
  const limit = radius * 1.24;
  if (dx > limit || dx < -limit || dy > limit || dy < -limit) return 0;
  const d = Math.hypot(dx, dy) / radius;
  if (d >= 1.24) return 0;
  if (d < 0.52) return 1.0;
  if (d < 1.0) return 1 - smooth((d - 0.52) / 0.48);
  return -0.32 * (1 - smooth((d - 1.0) / 0.24));
}

export function createSurfaceTile(role: SurfaceRole, size = TILE_SIZE): SurfaceTile {
  if (size < 16 || !Number.isInteger(size)) throw new Error('Invalid surface tile size');
  const count = size * size;
  const color = new Uint8Array(count * 4);
  const normal = new Uint8Array(count * 4);
  const roughness = new Uint8Array(count * 4);
  const height = new Float32Array(count);

  const seed = 7331 + SURFACE_ROLES.indexOf(role) * 211;
  const invSize = 1 / size;

  if (role === 'wall') {
    const tiePoints: ReadonlyArray<[number, number]> = [
      [0.14, 0.47], [0.36, 0.47], [0.64, 0.47], [0.86, 0.47],
      [0.14, 0.78], [0.36, 0.78], [0.64, 0.78], [0.86, 0.78],
    ];
    for (let y = 0; y < size; y += 1) {
      const v = y * invSize;
      // Crisp architectural horizontal board-formed shuttering planks (24 planks per panel)
      const plankIdx = Math.floor(v * 24);
      const plankLocal = fract(v * 24);
      const plankTone = (hash2(plankIdx, 3, seed + 9) - 0.5) * 0.062;
      const plankEdge = Math.min(plankLocal, 1 - plankLocal);
      const plankSeam = 1 - smooth(plankEdge / 0.026);
      const plankHighlight = plankLocal > 0.026 && plankLocal < 0.07 ? 0.032 : 0;

      // Laser-crisp architectural expansion reveals at dado & top frieze
      const hDistDado = Math.abs(v - 0.34);
      const hDistFrieze = Math.abs(v - 0.88);
      const hJoint = Math.max(jointDepth(hDistDado, 0.0028), jointDepth(hDistFrieze, 0.0028));
      const hBevel = Math.max(jointBevel(hDistDado, 0.0028, 0.0052), jointBevel(hDistFrieze, 0.0028, 0.0052));

      // Razor-sharp painted industrial charcoal dado band + amber safety pinstripe
      const dadoMask = v > 0.235 && v < 0.335 ? smooth((v - 0.235) / 0.0022) * smooth((0.335 - v) / 0.0022) : 0;
      const amberPin = v > 0.314 && v < 0.328 ? smooth((v - 0.314) / 0.0016) * smooth((0.328 - v) / 0.0016) : 0;
      const whiteHairline = v > 0.242 && v < 0.247 ? smooth((v - 0.242) / 0.0012) * smooth((0.247 - v) / 0.0012) : 0;
      const inKickBase = v < 0.068 ? 1 - smooth((v - 0.058) / 0.010) : 0;

      for (let x = 0; x < size; x += 1) {
        const u = x * invSize;
        const i = y * size + x;
        const o = i * 4;

        // Sharp vertical panel reveal joint every 1.5m
        const uHalf = fract(u * 2);
        const vDist = Math.min(uHalf, 1 - uHalf) * 0.5;
        const joint = Math.max(jointDepth(vDist, 0.0028), hJoint);
        const bevel = Math.max(jointBevel(vDist, 0.0028, 0.0052), hBevel);

        const slabId = (u >= 0.5 ? 1 : 0) + (v >= 0.34 ? 2 : 0) + (v >= 0.88 ? 4 : 0);
        const slabShade = (hash2(slabId, 11, seed) - 0.5) * 0.075;

        // Multi-scale crisp concrete aggregate (includes 256 & 512 high-frequency grain!)
        const macro = fbm3(u, v, seed);
        const crisp = pnoise(u, v, 256, seed + 53);
        const micro = pnoise(u, v, 512, seed + 67);
        const woodGrain = (pnoise(u, v * 16, 32, seed + 71) - 0.5) * 0.06 + (pnoise(u, v * 32, 64, seed + 79) - 0.5) * 0.04;
        const microSpeck = hash2(x, y, seed + 89);
        const pinhole = microSpeck < 0.007 ? 0.42 : 0;
        const mineralGlint = microSpeck > 0.986 ? 0.11 : 0;

        // Subtle vertical weathering wash & crisp low moisture line
        const streakNoise = pnoise(u, 0.25, 64, seed + 101);
        const topWash = smooth((streakNoise - 0.56) * 3.8) * smooth((v - 0.62) / 0.38) * 0.09;
        const baseDamp = smooth((pnoise(u, 0.7, 32, seed + 109) - 0.46) * 3.2) * (1 - smooth(v / 0.19)) * 0.12;

        let coneVal = 0;
        let rustDrip = 0;
        for (let t = 0; t < tiePoints.length; t += 1) {
          const cx = tiePoints[t][0];
          const cy = tiePoints[t][1];
          const cv = tieCone(u, v, cx, cy, 0.0112);
          if (Math.abs(cv) > Math.abs(coneVal)) coneVal = cv;
          if (v < cy && v > cy - 0.11 && Math.abs(u - cx) < 0.011) {
            const dy = (cy - v) / 0.11;
            const dx = Math.abs(u - cx) / (0.0032 + dy * 0.0045);
            const drip = (1 - smooth(dx)) * (1 - dy) * (0.45 + 0.55 * crisp);
            if (drip > rustDrip) rustDrip = drip;
          }
        }

        // High-frequency crisp chipped paint wear (no blurry low-freq masks!)
        const chipNoise = crisp * 0.6 + micro * 0.4;
        const wearChip = chipNoise < 0.22 && macro > 0.52 ? (0.22 - chipNoise) * 3.4 : 0;
        const dadoVis = dadoMask * clamp(1 - wearChip * 0.65);
        const amberVis = amberPin * clamp(1 - wearChip * 0.72);
        const whiteVis = whiteHairline * clamp(1 - wearChip * 0.8);

        const tone =
          0.91 +
          slabShade +
          plankTone +
          plankHighlight +
          (macro - 0.5) * 0.13 +
          (crisp - 0.5) * 0.11 +
          (micro - 0.5) * 0.08 +
          woodGrain +
          (microSpeck - 0.5) * 0.05 +
          bevel * 0.18 +
          mineralGlint -
          joint * 0.64 -
          plankSeam * 0.13 -
          Math.max(0, coneVal) * 0.58 -
          pinhole -
          topWash -
          baseDamp -
          inKickBase * 0.22;

        let r = 168 * tone;
        let g = 166 * tone;
        let b = 160 * tone;

        if (dadoVis > 0.001) {
          const dt = dadoVis * 0.82;
          r = r * (1 - dt) + 46 * tone * dt;
          g = g * (1 - dt) + 50 * tone * dt;
          b = b * (1 - dt) + 55 * tone * dt;
        }
        if (whiteVis > 0.001) {
          const wt = whiteVis * 0.70;
          r = r * (1 - wt) + 216 * tone * wt;
          g = g * (1 - wt) + 214 * tone * wt;
          b = b * (1 - wt) + 208 * tone * wt;
        }
        if (amberVis > 0.001) {
          const at = amberVis * 0.92;
          const ambTone = 0.88 + (crisp - 0.5) * 0.18;
          r = r * (1 - at) + 226 * ambTone * at;
          g = g * (1 - at) + 150 * ambTone * at;
          b = b * (1 - at) + 42 * ambTone * at;
        }
        if (rustDrip > 0.01) {
          const rd = rustDrip * 0.30;
          r = r * (1 - rd) + 124 * rd;
          g = g * (1 - rd) + 74 * rd;
          b = b * (1 - rd) + 40 * rd;
        }

        color[o] = Math.round(clamp(r, 12, 234));
        color[o + 1] = Math.round(clamp(g, 12, 232));
        color[o + 2] = Math.round(clamp(b, 12, 226));
        color[o + 3] = 255;

        height[i] =
          macro * 0.055 +
          crisp * 0.042 +
          micro * 0.026 +
          woodGrain * 0.24 +
          (microSpeck - 0.5) * 0.022 +
          bevel * 0.055 -
          joint * 0.28 -
          plankSeam * 0.062 -
          coneVal * 0.26 -
          pinhole * 0.18;

        const rough = clamp(
          0.84 +
            (crisp - 0.5) * 0.11 +
            (micro - 0.5) * 0.06 -
            dadoVis * 0.22 -
            amberVis * 0.26 -
            baseDamp * 0.52 -
            inKickBase * 0.18 +
            joint * 0.16 +
            rustDrip * 0.08,
          0.28,
          0.98,
        );
        roughness[o] = 255;
        roughness[o + 1] = Math.round(rough * 255);
        roughness[o + 2] = 0;
        roughness[o + 3] = 255;
      }
    }
  } else if (role === 'floor') {
    for (let y = 0; y < size; y += 1) {
      const v = y * invSize;
      const vHalf = fract(v * 2);
      const distV = Math.min(vHalf, 1 - vHalf) * 0.5;
      const jV = jointDepth(distV, 0.0026);
      const bV = jointBevel(distV, 0.0026, 0.0052);
      const crackWave =
        0.24 +
        (pnoise(0.3, v, 32, seed + 61) - 0.5) * 0.048 +
        (pnoise(0.7, v, 128, seed + 79) - 0.5) * 0.014;
      const crackEnv = smooth((v - 0.08) / 0.05) * (1 - smooth((v - 0.44) / 0.05));

      for (let x = 0; x < size; x += 1) {
        const u = x * invSize;
        const i = y * size + x;
        const o = i * 4;

        const uHalf = fract(u * 2);
        const distU = Math.min(uHalf, 1 - uHalf) * 0.5;
        const joint = Math.max(jointDepth(distU, 0.0026), jV);
        const bevel = Math.max(jointBevel(distU, 0.0026, 0.0052), bV);

        const tileId = (u >= 0.5 ? 1 : 0) + (v >= 0.5 ? 2 : 0);
        const tileShift = (hash2(tileId, 29, seed) - 0.5) * 0.065;

        const macro = fbm3(u, v, seed);
        const crisp = pnoise(u, v, 256, seed + 23);
        const micro = pnoise(u, v, 512, seed + 31);
        const speck = hash2(x, y, seed + 37);
        const trowel = Math.sin((u * 16 + v * 9 + macro * 2.2) * Math.PI) * 0.016;

        const crackMask = crackEnv > 0 ? (1 - smooth(Math.abs(u - crackWave) / 0.0012)) * crackEnv : 0;

        // Crisp bolted steel corner gusset plate with sharp chamfer & 4 precision bolt heads
        const cornerDist = Math.max(distU, distV);
        const plateMask = cornerDist < 0.034 ? 1 - smooth((cornerDist - 0.031) / 0.003) : 0;
        const plateBevel = cornerDist > 0.028 && cornerDist < 0.032 ? 1 : 0;
        const boltD = Math.hypot(distU - 0.021, distV - 0.021);
        const plateBolt = boltD < 0.0052 ? 1 - smooth((boltD - 0.0032) / 0.002) : 0;

        const dampField = smooth((pnoise(u, v, 16, seed + 83) - 0.50) * 3.4);

        const tone =
          0.86 +
          tileShift +
          (macro - 0.5) * 0.12 +
          (crisp - 0.5) * 0.11 +
          (micro - 0.5) * 0.08 +
          (speck - 0.5) * 0.055 +
          trowel +
          bevel * 0.16 -
          joint * 0.62 -
          crackMask * 0.42 -
          dampField * 0.11;

        let r = 132 * tone;
        let g = 130 * tone;
        let b = 126 * tone;

        if (plateMask > 0.01) {
          const pm = plateMask * 0.90;
          const pt = 0.80 + (crisp - 0.5) * 0.16 + plateBevel * 0.16 + plateBolt * 0.24;
          r = r * (1 - pm) + 94 * pt * pm;
          g = g * (1 - pm) + 98 * pt * pm;
          b = b * (1 - pm) + 104 * pt * pm;
        }

        color[o] = Math.round(clamp(r, 12, 218));
        color[o + 1] = Math.round(clamp(g, 12, 216));
        color[o + 2] = Math.round(clamp(b, 12, 212));
        color[o + 3] = 255;

        height[i] =
          macro * 0.048 +
          crisp * 0.042 +
          micro * 0.025 +
          (speck - 0.5) * 0.024 +
          bevel * 0.055 +
          plateMask * 0.032 +
          plateBolt * 0.058 -
          joint * 0.29 -
          crackMask * 0.16;

        const rough = clamp(
          0.80 + (crisp - 0.5) * 0.10 + (micro - 0.5) * 0.06 - dampField * 0.40 - plateMask * 0.34 + joint * 0.18,
          0.26,
          0.96,
        );
        roughness[o] = 255;
        roughness[o + 1] = Math.round(rough * 255);
        roughness[o + 2] = 0;
        roughness[o + 3] = 255;
      }
    }
  } else if (role === 'ceiling') {
    for (let y = 0; y < size; y += 1) {
      const v = y * invSize;
      const vHalf = fract(v * 2);
      const distV = Math.min(vHalf, 1 - vHalf);

      for (let x = 0; x < size; x += 1) {
        const u = x * invSize;
        const i = y * size + x;
        const o = i * 4;

        const uHalf = fract(u * 2);
        const distU = Math.min(uHalf, 1 - uHalf);

        const edgeDist = Math.min(distU, distV);
        const beamFace = 1 - smooth((edgeDist - 0.095) / 0.014);
        const cornerCove = smooth((edgeDist - 0.095) / 0.065);
        const seamLine = 1 - smooth(edgeDist / 0.0042);

        const corrPhase = Math.sin(uHalf * Math.PI * 20);
        const corrugation = (1 - beamFace) * corrPhase * 0.5;

        const macro = fbm3(u, v, seed);
        const crisp = pnoise(u, v, 256, seed + 19);
        const micro = pnoise(u, v, 512, seed + 29);
        const speck = hash2(x, y, seed + 47);

        const cofferAO = (1 - beamFace) * (1 - cornerCove) * 0.28;

        const tone =
          0.87 +
          beamFace * 0.14 +
          corrugation * 0.08 +
          (macro - 0.5) * 0.11 +
          (crisp - 0.5) * 0.10 +
          (micro - 0.5) * 0.06 +
          (speck - 0.5) * 0.045 -
          cofferAO -
          seamLine * 0.42;

        color[o] = Math.round(clamp(146 * tone, 14, 218));
        color[o + 1] = Math.round(clamp(144 * tone, 14, 216));
        color[o + 2] = Math.round(clamp(140 * tone, 14, 212));
        color[o + 3] = 255;

        height[i] =
          beamFace * 0.26 +
          corrugation * 0.09 +
          macro * 0.04 +
          crisp * 0.035 +
          micro * 0.018 -
          seamLine * 0.18;

        const rough = clamp(0.84 + (crisp - 0.5) * 0.09 - (1 - beamFace) * 0.12 + cofferAO * 0.2, 0.46, 0.96);
        roughness[o] = 255;
        roughness[o + 1] = Math.round(rough * 255);
        roughness[o + 2] = 0;
        roughness[o + 3] = 255;
      }
    }
  } else {
    for (let y = 0; y < size; y += 1) {
      const v = y * invSize;
      const vBand = fract(v * 4);
      const flangeDist = Math.min(vBand, 1 - vBand);
      const flangeRim = 1 - smooth((flangeDist - 0.042) / 0.010);
      const flangeSeam = 1 - smooth(flangeDist / 0.0045);

      for (let x = 0; x < size; x += 1) {
        const u = x * invSize;
        const i = y * size + x;
        const o = i * 4;

        // Crisp brushed gunmetal anisotropy streaks
        const brush =
          pnoise(u, v * 16, 64, seed + 13) * 0.55 +
          pnoise(u, v * 32, 128, seed + 29) * 0.45;
        const macro = fbm3(u, v, seed);
        const crisp = pnoise(u, v, 256, seed + 59);

        const uRivet = fract(u * 8) - 0.5;
        const vRivet = Math.abs(flangeDist - 0.024);
        const rivetDist = Math.hypot(uRivet * 0.125, vRivet);
        const rivet = rivetDist < 0.0095 ? 1 - smooth((rivetDist - 0.0048) / 0.0047) : 0;

        const rust = clamp(smooth((macro - 0.56) * 4.5) * (0.24 + flangeRim * 0.62), 0, 1);
        const edgeWear = clamp(flangeRim * 0.25 + rivet * 0.34, 0, 0.52);

        const tone =
          0.80 +
          (brush - 0.5) * 0.18 +
          (crisp - 0.5) * 0.10 +
          edgeWear -
          flangeSeam * 0.54 -
          rust * 0.16;

        const r = 108 * tone + rust * 54;
        const g = 112 * tone + rust * 18;
        const b = 118 * tone - rust * 24;

        color[o] = Math.round(clamp(r, 18, 222));
        color[o + 1] = Math.round(clamp(g, 18, 222));
        color[o + 2] = Math.round(clamp(b, 18, 228));
        color[o + 3] = 255;

        height[i] =
          flangeRim * 0.16 +
          rivet * 0.22 +
          (brush - 0.5) * 0.045 +
          (crisp - 0.5) * 0.025 -
          flangeSeam * 0.26;

        const rough = clamp(0.36 + (crisp - 0.5) * 0.10 + rust * 0.40 - edgeWear * 0.24, 0.18, 0.90);
        roughness[o] = 255;
        roughness[o + 1] = Math.round(rough * 255);
        roughness[o + 2] = 0;
        roughness[o + 3] = 255;
      }
    }
  }

  // Razor-crisp 3x3 Sobel normal map with periodic wrap across tile edges
  const strength = role === 'steel' ? 8.2 : role === 'ceiling' ? 9.2 : role === 'floor' ? 10.5 : 10.2;
  for (let y = 0; y < size; y += 1) {
    const ym = ((y + size - 1) % size) * size;
    const y0 = y * size;
    const yp = ((y + 1) % size) * size;
    for (let x = 0; x < size; x += 1) {
      const xm = (x + size - 1) % size;
      const xp = (x + 1) % size;
      const tl = height[ym + xm];
      const t = height[ym + x];
      const tr = height[ym + xp];
      const l = height[y0 + xm];
      const r = height[y0 + xp];
      const bl = height[yp + xm];
      const b = height[yp + x];
      const br = height[yp + xp];

      const dx = ((tr + 2 * r + br) - (tl + 2 * l + bl)) * 0.25 * strength;
      const dy = ((bl + 2 * b + br) - (tl + 2 * t + tr)) * 0.25 * strength;
      const invLen = 1 / Math.hypot(dx, dy, 1);
      const o = (y0 + x) * 4;
      normal[o] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      normal[o + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      normal[o + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      normal[o + 3] = 255;
    }
  }

  return { color, normal, roughness };
}

let shared: IndustrialTextures | null = null;
let users = 0;
// Keep one bounded CPU atlas across retries. GPU textures still have an explicit
// reference-counted lifetime, but rebuilding a maze never redoes the noise bake.
let atlasData: { color: Uint8Array; normal: Uint8Array; roughness: Uint8Array } | null = null;

function getAtlasData() {
  if (atlasData) return atlasData;
  const color = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4);
  const normal = new Uint8Array(color.length);
  const roughness = new Uint8Array(color.length);
  for (let index = 0; index < SURFACE_ROLES.length; index += 1) {
    const tile = createSurfaceTile(SURFACE_ROLES[index]);
    const ox = (index % 2) * TILE_SIZE;
    const oy = Math.floor(index / 2) * TILE_SIZE;
    for (let y = 0; y < TILE_SIZE; y += 1) {
      const target = ((oy + y) * ATLAS_SIZE + ox) * 4;
      const start = y * TILE_SIZE * 4;
      color.set(tile.color.subarray(start, start + TILE_SIZE * 4), target);
      normal.set(tile.normal.subarray(start, start + TILE_SIZE * 4), target);
      roughness.set(tile.roughness.subarray(start, start + TILE_SIZE * 4), target);
    }
  }
  atlasData = { color, normal, roughness };
  return atlasData;
}

export function acquireIndustrialTextures(maxAnisotropy = 16): IndustrialTextures {
  const anisotropy = Math.max(1, Math.min(16, Math.floor(maxAnisotropy)));
  if (shared) {
    users += 1;
    shared.color.anisotropy = anisotropy;
    shared.normal.anisotropy = anisotropy;
    shared.roughness.anisotropy = anisotropy;
    return shared;
  }
  const { color, normal, roughness } = getAtlasData();
  const texture = (data: Uint8Array, srgb: boolean, name: string) => {
    const result = new THREE.DataTexture(data, ATLAS_SIZE, ATLAS_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
    result.name = name;
    result.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    result.wrapS = result.wrapT = THREE.ClampToEdgeWrapping;
    result.minFilter = THREE.LinearMipmapLinearFilter;
    result.magFilter = THREE.LinearFilter;
    result.generateMipmaps = true;
    result.anisotropy = anisotropy;
    result.needsUpdate = true;
    return result;
  };
  shared = {
    color: texture(color, true, 'industrial-albedo-atlas'),
    normal: texture(normal, false, 'industrial-normal-atlas'),
    roughness: texture(roughness, false, 'industrial-roughness-atlas'),
    dispose: releaseIndustrialTextures,
  };
  users = 1;
  return shared;
}

function releaseIndustrialTextures(): void {
  users = Math.max(0, users - 1);
  if (!users && shared) {
    shared.color.dispose();
    shared.normal.dispose();
    shared.roughness.dispose();
    shared = null;
  }
}
