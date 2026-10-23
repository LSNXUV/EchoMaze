import * as THREE from 'three';

export type SurfaceRole = 'wall' | 'floor' | 'ceiling' | 'steel';
export const SURFACE_ROLES: SurfaceRole[] = ['wall', 'floor', 'ceiling', 'steel'];
export const TILE_SIZE = 512;
export const ATLAS_SIZE = TILE_SIZE * 2;
export interface SurfaceTile { color: Uint8Array; normal: Uint8Array; roughness: Uint8Array }
export interface IndustrialTextures { color: THREE.DataTexture; normal: THREE.DataTexture; roughness: THREE.DataTexture; dispose(): void }

const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const smooth = (value: number) => { const t = clamp(value); return t * t * (3 - 2 * t); };
const fract = (value: number) => value - Math.floor(value);
const hash = (x: number, y: number, seed: number) => {
  let h = Math.imul(x + seed, 374761393) ^ Math.imul(y + seed * 13, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};
function noise(u: number, v: number, frequency: number, seed: number): number {
  const x = u * frequency, y = v * frequency, ix = Math.floor(x), iy = Math.floor(y);
  const sx = smooth(fract(x)), sy = smooth(fract(y));
  const a = hash(ix % frequency, iy % frequency, seed), b = hash((ix + 1) % frequency, iy % frequency, seed);
  const c = hash(ix % frequency, (iy + 1) % frequency, seed), d = hash((ix + 1) % frequency, (iy + 1) % frequency, seed);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}
function fbm(u: number, v: number, seed: number): number {
  return noise(u, v, 4, seed) * 0.46 + noise(u, v, 16, seed + 1) * 0.32 + noise(u, v, 64, seed + 2) * 0.22;
}
function pit(u: number, v: number, cx: number, cy: number, radius: number): number {
  const d = Math.hypot(u - cx, v - cy) / radius;
  return 1 - smooth((d - 0.58) / 0.42);
}

export function createSurfaceTile(role: SurfaceRole, size = TILE_SIZE): SurfaceTile {
  if (size < 16 || !Number.isInteger(size)) throw new Error('Invalid surface tile size');
  const color = new Uint8Array(size * size * 4), normal = new Uint8Array(size * size * 4);
  const roughness = new Uint8Array(size * size * 4), height = new Float32Array(size * size);
  const palette = { wall: [155, 150, 138], floor: [113, 109, 99], ceiling: [139, 137, 128], steel: [83, 78, 69] }[role];
  const seed = 4207 + SURFACE_ROLES.indexOf(role) * 103;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, o = i * 4, u = x / size, v = y / size;
    const cloud = fbm(u, v, seed), fine = noise(u, v, 128, seed + 5);
    const grain = hash(x, y, seed + 6), dry = noise(u, v, 8, seed + 7);
    let stain = smooth((dry - 0.53) * 5) * 0.28;
    let seam = 0, holes = 0, crack = 0, wear = 0;
    if (role === 'wall') {
      // A 3m cast panel: narrow formwork seams and recessed tie-rod holes.
      const joint = Math.min(u, 1 - u);
      seam = 1 - smooth((joint - 0.0018) / 0.0035);
      holes = pit(u, v, 0.20, 0.27, 0.011) + pit(u, v, 0.80, 0.27, 0.011) +
        pit(u, v, 0.20, 0.76, 0.011) + pit(u, v, 0.80, 0.76, 0.011);
      const run = noise(u, 0.3, 32, seed + 11);
      stain += smooth((run - 0.54) * 4) * smooth((v - 0.44) * 3) * 0.16;
      const hair = Math.abs(u - (0.43 + 0.13 * noise(0.17, v, 16, seed + 10)));
      crack = (1 - smooth(hair / 0.0018)) * smooth((v - 0.18) * 8) * (1 - smooth((v - 0.84) * 8));
    } else if (role === 'floor') {
      // Aggregate, hairline fractures and patchy foot wear, no luminous grid.
      const fracture = Math.abs(u - (0.47 + 0.19 * noise(0.2, v, 16, seed + 12)));
      crack = (1 - smooth(fracture / 0.002)) * (0.4 + cloud * 0.6);
      wear = smooth((cloud - 0.52) * 6) * 0.19;
      const boundary = Math.min(u, 1 - u, v, 1 - v);
      seam = (1 - smooth(boundary / 0.0025)) * 0.46;
      stain *= 1.4;
    } else if (role === 'ceiling') {
      const board = Math.min(fract(v * 6), 1 - fract(v * 6));
      seam = (1 - smooth(board / 0.017)) * 0.34;
      stain += smooth((cloud - 0.55) * 5) * 0.24;
    } else {
      const oxidation = smooth((cloud - 0.46) * 6);
      stain = oxidation * 0.29;
      wear = (1 - smooth(Math.min(u, 1 - u) / 0.045)) * 0.2;
      seam = (1 - smooth(Math.min(v, 1 - v) / 0.004)) * 0.26;
    }
    const chips = grain < 0.025 ? 0.26 : grain > 0.973 ? -0.13 : 0;
    const value = 0.78 + (cloud - 0.5) * 0.49 + (fine - 0.5) * 0.24 +
      (grain - 0.5) * 0.12 - stain - holes * 0.45 - seam * 0.32 - crack * 0.38 - chips + wear;
    for (let c = 0; c < 3; c++) color[o + c] = Math.round(clamp(palette[c] * value, 12, 205));
    if (role === 'steel') { color[o] += Math.round(stain * 42); color[o + 2] -= Math.round(stain * 20); }
    color[o + 3] = 255;
    height[i] = cloud * 0.14 + fine * 0.032 + grain * 0.011 - holes * 0.09 - seam * 0.045 - crack * 0.034;
    const r = Math.round(clamp((role === 'steel' ? 0.64 : 0.88) + (fine - 0.5) * 0.1 + stain * 0.16 - wear * 0.5) * 255);
    roughness[o] = 255; roughness[o + 1] = r; roughness[o + 2] = 0; roughness[o + 3] = 255;
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, o = i * 4;
    const dx = (height[y * size + (x + 1) % size] - height[y * size + (x + size - 1) % size]) * 11;
    const dy = (height[((y + 1) % size) * size + x] - height[((y + size - 1) % size) * size + x]) * 11;
    const length = Math.hypot(dx, dy, 1);
    normal[o] = Math.round((-dx / length * 0.5 + 0.5) * 255);
    normal[o + 1] = Math.round((-dy / length * 0.5 + 0.5) * 255);
    normal[o + 2] = Math.round((1 / length * 0.5 + 0.5) * 255); normal[o + 3] = 255;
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
  const normal = new Uint8Array(color.length), roughness = new Uint8Array(color.length);
  for (let index = 0; index < SURFACE_ROLES.length; index++) {
    const tile = createSurfaceTile(SURFACE_ROLES[index]);
    const ox = (index % 2) * TILE_SIZE, oy = Math.floor(index / 2) * TILE_SIZE;
    for (let y = 0; y < TILE_SIZE; y++) {
      const target = ((oy + y) * ATLAS_SIZE + ox) * 4, start = y * TILE_SIZE * 4;
      color.set(tile.color.subarray(start, start + TILE_SIZE * 4), target);
      normal.set(tile.normal.subarray(start, start + TILE_SIZE * 4), target);
      roughness.set(tile.roughness.subarray(start, start + TILE_SIZE * 4), target);
    }
  }
  atlasData = { color, normal, roughness };
  return atlasData;
}
export function acquireIndustrialTextures(): IndustrialTextures {
  if (shared) { users++; return shared; }
  const { color, normal, roughness } = getAtlasData();
  const texture = (data: Uint8Array, srgb: boolean, name: string) => {
    const result = new THREE.DataTexture(data, ATLAS_SIZE, ATLAS_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
    result.name = name; result.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    result.wrapS = result.wrapT = THREE.ClampToEdgeWrapping;
    result.minFilter = THREE.LinearMipmapLinearFilter; result.magFilter = THREE.LinearFilter;
    result.generateMipmaps = true; result.anisotropy = 4; result.needsUpdate = true;
    return result;
  };
  shared = { color: texture(color, true, 'industrial-albedo-atlas'), normal: texture(normal, false, 'industrial-normal-atlas'),
    roughness: texture(roughness, false, 'industrial-roughness-atlas'), dispose: releaseIndustrialTextures };
  users = 1;
  return shared;
}
function releaseIndustrialTextures(): void {
  users = Math.max(0, users - 1);
  if (!users && shared) { shared.color.dispose(); shared.normal.dispose(); shared.roughness.dispose(); shared = null; }
}
