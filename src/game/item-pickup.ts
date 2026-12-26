import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ITEMS, type ItemKind } from './config';

const ITEM_MODEL_PATHS: Record<ItemKind, string> = {
  freeze: 'models/item-freeze.glb',
  speed: 'models/item-speed.glb',
  phase: 'models/item-phase.glb',
};

const templateCache = new Map<ItemKind, Promise<THREE.Object3D>>();
const resolvedTemplateCache = new Map<ItemKind, THREE.Object3D>();

interface SharedItemPrimitives {
  fbGeo: THREE.BufferGeometry;
  padGeo: THREE.BufferGeometry;
  collarGeo: THREE.BufferGeometry;
  ringGeo: THREE.BufferGeometry;
  glowGeo: THREE.BufferGeometry;
  padMat: THREE.MeshStandardMaterial;
  collarMat: THREE.MeshStandardMaterial;
}

let sharedPrimitives: SharedItemPrimitives | null = null;

function getSharedPrimitives(): SharedItemPrimitives {
  if (!sharedPrimitives) {
    sharedPrimitives = {
      fbGeo: new THREE.OctahedronGeometry(0.30, 0),
      padGeo: new THREE.CylinderGeometry(0.39, 0.46, 0.055, 8),
      collarGeo: new THREE.CylinderGeometry(0.28, 0.34, 0.032, 8),
      ringGeo: new THREE.TorusGeometry(0.355, 0.011, 10, 36),
      glowGeo: new THREE.CircleGeometry(0.52, 24),
      padMat: new THREE.MeshStandardMaterial({
        color: '#20242c',
        metalness: 0.90,
        roughness: 0.24,
        envMapIntensity: 1.5,
        flatShading: true,
      }),
      collarMat: new THREE.MeshStandardMaterial({
        color: '#343b47',
        metalness: 0.92,
        roughness: 0.20,
        envMapIntensity: 1.6,
        flatShading: true,
      }),
    };
  }
  return sharedPrimitives;
}

function loadItemTemplate(kind: ItemKind): Promise<THREE.Object3D> {
  let cached = templateCache.get(kind);
  if (!cached) {
    const url = new URL(ITEM_MODEL_PATHS[kind], document.baseURI).href;
    cached = new GLTFLoader().loadAsync(url).then(({ scene }) => {
      scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(scene);
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(0.01, size.x, size.y, size.z);
      const scale = 0.90 / maxDim;
      const center = box.getCenter(new THREE.Vector3());

      const normalized = new THREE.Group();
      normalized.name = `item-template-${kind}`;
      scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const geo = obj.geometry.clone();
        geo.applyMatrix4(obj.matrixWorld);
        geo.translate(-center.x, -center.y, -center.z);
        geo.scale(scale, scale, scale);
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, obj.material);
        mesh.name = obj.name;
        normalized.add(mesh);
      });
      resolvedTemplateCache.set(kind, normalized);
      return normalized;
    });
    templateCache.set(kind, cached);
  }
  return cached;
}

/** Pre-fetch all pickup GLB templates once at startup so level builds attach synchronously. */
export function preloadItemTemplates(): void {
  (['freeze', 'speed', 'phase'] as const).forEach((kind) => {
    void loadItemTemplate(kind).catch(() => {});
  });
}

/**
 * High-definition multi-part Sculta GLB pickup presentation:
 * - freeze: cryo stasis titanium lantern with faceted ice crystal cluster & orbiting frost ring
 * - speed:  kinetic turbo thruster with sculpted golden chevron core & swept accelerator vanes
 * - phase:  quantum armillary gyroscope with dual counter-rotating gimbal rings & amethyst prism
 *
 * Uses crisp studio IBL reflections and an offset exterior key light (no hazy fog spheres
 * or blurry additive cones) so every chamfer, crystal facet, and gimbal bevel reads razor-sharp.
 */
export class ItemPickup {
  readonly group = new THREE.Group();
  readonly kind: ItemKind;
  readonly col: number;
  readonly row: number;
  collected = false;

  private readonly visualsRoot = new THREE.Group();
  private readonly artifactRoot = new THREE.Group();
  private readonly fallbackMesh: THREE.Mesh;
  private readonly padBase: THREE.Mesh;
  private readonly padCollar: THREE.Mesh;
  private readonly ring: THREE.Mesh;
  private readonly floorGlow: THREE.Mesh;
  /** Light color & dynamic intensity fed into the fixed-size scene PointLight pool. */
  readonly lightColor: THREE.Color;
  private lightIntensity = 4.2;

  private readonly baseY = 0.96;
  private time: number;
  private disposed = false;
  private collecting = false;
  private vanished = false;
  private renderVisible = true;
  private collectElapsed = 0;
  private collectStartY = 0;
  private collectOnDone: (() => void) | null = null;
  private static readonly LIGHT_OFFSET_X = 0.48;
  private static readonly LIGHT_OFFSET_Y = 0.68;
  private static readonly LIGHT_OFFSET_Z = 0.52;

  private spinCore: THREE.Object3D | null = null;
  private spinOuter: THREE.Object3D | null = null;
  private spinInner: THREE.Object3D | null = null;
  private readonly emissiveMaterials: Array<{ mat: THREE.MeshStandardMaterial; base: number }> = [];
  private readonly clonedMaterials: THREE.Material[] = [];
  private readonly localDisposables: Array<THREE.BufferGeometry | THREE.Material> = [];

  constructor(kind: ItemKind, col: number, row: number, x: number, z: number, phase: number) {
    this.kind = kind;
    this.col = col;
    this.row = row;
    this.time = phase;
    this.group.name = `pickup-${kind}-${col}-${row}`;
    this.group.position.set(x, this.baseY, z);

    const def = ITEMS[kind];
    const color = new THREE.Color(def.color);
    const prims = getSharedPrimitives();

    this.group.add(this.visualsRoot);
    this.visualsRoot.add(this.artifactRoot);

    // Lightweight faceted fallback crystal while the GLB artifact finishes fetching.
    const fbMat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.75,
      roughness: 0.14,
      metalness: 0.25,
      flatShading: true,
    });
    this.fallbackMesh = new THREE.Mesh(prims.fbGeo, fbMat);
    this.artifactRoot.add(this.fallbackMesh);
    this.localDisposables.push(fbMat);

    // Sleek, low-profile machined gunmetal octagonal base pad resting cleanly at y = 0
    this.padBase = new THREE.Mesh(prims.padGeo, prims.padMat);
    this.padBase.position.y = -this.baseY + 0.028;
    this.visualsRoot.add(this.padBase);

    // Stepped inner machined steel collar
    this.padCollar = new THREE.Mesh(prims.collarGeo, prims.collarMat);
    this.padCollar.position.y = -this.baseY + 0.064;
    this.visualsRoot.add(this.padCollar);

    // Razor-crisp thin glowing accent torus inlay seated cleanly around the emitter collar
    const ringMat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 1.35,
      roughness: 0.15,
      metalness: 0.1,
    });
    this.ring = new THREE.Mesh(prims.ringGeo, ringMat);
    this.ring.rotation.x = Math.PI / 2;
    this.ring.position.y = -this.baseY + 0.060;
    this.visualsRoot.add(this.ring);
    this.emissiveMaterials.push({ mat: ringMat, base: 1.35 });
    this.localDisposables.push(ringMat);

    // Subtle crisp floor contact glow (low opacity so it never washes out silhouettes)
    const glowMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.09,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.floorGlow = new THREE.Mesh(prims.glowGeo, glowMat);
    this.floorGlow.rotation.x = -Math.PI / 2;
    this.floorGlow.position.y = -this.baseY + 0.010;
    this.visualsRoot.add(this.floorGlow);
    this.localDisposables.push(glowMat);

    // Offset exterior raking key light spec — bound dynamically to the game's fixed-size
    // PointLight pool so NUM_POINT_LIGHTS stays tiny and constant across every level & pickup.
    this.lightColor = color.clone().lerp(new THREE.Color('#ffffff'), 0.32);

    const cached = resolvedTemplateCache.get(this.kind);
    if (cached) {
      this.attachArtifact(cached, color);
    } else {
      void this.loadArtifact(color);
    }
  }

  /** Toggle visual mesh visibility when frustum/wall-occluded without dropping nearby corner light spill. */
  setRenderVisible(visible: boolean): void {
    if (this.renderVisible === visible) return;
    this.renderVisible = visible;
    this.visualsRoot.visible = visible && !this.vanished;
  }

  /** Desired pooled PointLight intensity (0 once collected & vanished). */
  get activeLightIntensity(): number {
    if (this.disposed || !this.group.visible || this.vanished) return 0;
    return this.lightIntensity;
  }

  /** World-space position of this item's raking highlight light. */
  getLightWorldPosition(target: THREE.Vector3): THREE.Vector3 {
    return target.set(
      this.group.position.x + ItemPickup.LIGHT_OFFSET_X,
      this.group.position.y + ItemPickup.LIGHT_OFFSET_Y,
      this.group.position.z + ItemPickup.LIGHT_OFFSET_Z,
    );
  }

  private attachArtifact(template: THREE.Object3D, accentColor: THREE.Color): void {
    const clone = template.clone(true);
    clone.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      // Keep default frustumCulled = true (bounding spheres are precomputed on normalized geometry)
      // so off-screen items cost 0 GPU draw calls & 0 vertex shading.
      const name = obj.name.toLowerCase();

      const rawMat = obj.material as THREE.MeshStandardMaterial;
      const mat = rawMat.clone();
      this.clonedMaterials.push(mat);
      const matName = mat.name.toLowerCase();

      const isGlowTrim = name.includes('accent') || matName.includes('glow');
      const isCrystalCore =
        name.includes('core') ||
        matName.includes('crystal') ||
        matName.includes('plasma') ||
        matName.includes('amethyst');

      if (isGlowTrim) {
        mat.emissive.copy(accentColor).lerp(new THREE.Color('#ffffff'), 0.28);
        mat.emissiveIntensity = 1.25;
        mat.roughness = 0.14;
        mat.metalness = 0.1;
        this.emissiveMaterials.push({ mat, base: 1.25 });
      } else if (isCrystalCore) {
        // Crisp faceted jewel core: high specular contrast + controlled emissive so every facet edge pops!
        mat.flatShading = true;
        mat.roughness = 0.08;
        mat.metalness = 0.18;
        mat.envMapIntensity = 1.95;
        mat.emissive.copy(accentColor);
        mat.emissiveIntensity = 0.62;
        mat.needsUpdate = true;
        this.emissiveMaterials.push({ mat, base: 0.62 });
      } else {
        // Precision machined metal cage / fins / gimbals: deep contrast + gleaming IBL highlights, zero muddy glow wash!
        mat.metalness = Math.max(0.86, mat.metalness);
        mat.roughness = Math.min(0.24, Math.max(0.14, mat.roughness));
        mat.envMapIntensity = 1.75;
        mat.emissive.copy(accentColor).multiplyScalar(0.12);
        mat.emissiveIntensity = 0.08;
        this.emissiveMaterials.push({ mat, base: 0.08 });
      }
      obj.material = mat;

      if (name.includes('core')) this.spinCore = obj;
      else if (name.includes('outer_gimbal') || name.includes('orbit_ring')) this.spinOuter = obj;
      else if (name.includes('inner_gimbal')) this.spinInner = obj;
    });

    this.artifactRoot.remove(this.fallbackMesh);
    this.artifactRoot.add(clone);
  }

  private async loadArtifact(accentColor: THREE.Color): Promise<void> {
    try {
      const template = await loadItemTemplate(this.kind);
      if (this.disposed) return;
      this.attachArtifact(template, accentColor);
    } catch (error) {
      console.warn(`[Echo Maze] Failed to load pickup model ${this.kind}:`, error);
    }
  }

  update(delta: number, elapsed: number): void {
    if (this.collecting) {
      this.updateCollect(delta);
      return;
    }
    if (this.collected) return;
    this.time += delta;

    // Update light shimmer cheaply, but skip mesh transforms & material writes when occluded.
    const shimmer = 0.5 + 0.5 * Math.sin(this.time * 3.4);
    this.lightIntensity = 3.6 + shimmer * 1.1;
    if (!this.renderVisible || !this.group.visible) {
      void elapsed;
      return;
    }

    // Float only the artifact cleanly above the grounded machined emitter pad
    const bob = Math.sin(this.time * 2.1) * 0.10;
    this.artifactRoot.position.y = bob;

    // Gentle whole-assembly rotation + independent mechanical counter-rotation
    this.artifactRoot.rotation.y += delta * 0.85;
    if (this.spinCore) {
      this.spinCore.rotation.y += delta * 1.4;
    }
    if (this.spinOuter) {
      this.spinOuter.rotation.y -= delta * 1.9;
      if (this.kind === 'phase') this.spinOuter.rotation.x += delta * 0.9;
    }
    if (this.spinInner) {
      this.spinInner.rotation.z += delta * 2.4;
      this.spinInner.rotation.x -= delta * 1.3;
    }
    if (this.artifactRoot.children.includes(this.fallbackMesh)) {
      this.fallbackMesh.rotation.y += delta * 1.2;
      this.fallbackMesh.rotation.x += delta * 0.5;
    }

    for (const entry of this.emissiveMaterials) {
      entry.mat.emissiveIntensity = entry.base * (0.88 + shimmer * 0.28);
    }
    (this.floorGlow.material as THREE.MeshBasicMaterial).opacity = 0.065 + shimmer * 0.045;
    void elapsed;
  }

  private updateCollect(delta: number): void {
    const duration = 0.28;
    this.collectElapsed += delta;
    const k = Math.min(1, this.collectElapsed / duration);

    // Pop up + rapid spin + emissive flash + sleek shrink-out while keeping all
    // PBR materials opaque (never flipping material.transparent avoids #define OPAQUE
    // shader recompilation on pickup).
    const rise = 1 - (1 - k) * (1 - k);
    this.artifactRoot.position.y = this.collectStartY + rise * 1.05;
    this.artifactRoot.rotation.y += delta * 11.5;

    const popEnd = 0.28;
    const artifactScale =
      k <= popEnd
        ? 1 + 0.28 * (k / popEnd)
        : Math.max(0.001, 1.28 * (1 - ((k - popEnd) / (1 - popEnd)) ** 1.6));
    this.artifactRoot.scale.setScalar(artifactScale);

    const ringScale = k < 0.45 ? 1 + (k / 0.45) * 0.45 : Math.max(0.001, 1.45 * (1 - (k - 0.45) / 0.55));
    this.ring.scale.setScalar(ringScale);
    const padScale = k < 0.4 ? 1 : Math.max(0.001, 1 - (k - 0.4) / 0.6);
    this.padBase.scale.setScalar(padScale);
    this.padCollar.scale.setScalar(padScale);

    const flash = k <= popEnd ? 1 + 1.15 * (k / popEnd) : Math.max(0, 2.15 * (1 - (k - popEnd) / (1 - popEnd)));
    for (const entry of this.emissiveMaterials) {
      entry.mat.emissiveIntensity = entry.base * flash;
    }
    (this.floorGlow.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.14;
    this.lightIntensity = Math.max(0, (1 - k) ** 1.35 * 4.8);

    if (k >= 1) {
      this.collecting = false;
      this.vanished = true;
      this.visualsRoot.visible = false;
      this.lightIntensity = 0;
      const done = this.collectOnDone;
      this.collectOnDone = null;
      done?.();
    }
  }

  /** Pop + rise + flash-vanish when claimed by player or hunter (driven by update(delta)). */
  animateCollect(onDone: () => void): void {
    if (this.collected) return;
    this.collected = true;
    this.collecting = true;
    this.vanished = false;
    this.visualsRoot.visible = true;
    this.collectElapsed = 0;
    this.collectStartY = this.artifactRoot.position.y;
    this.collectOnDone = onDone;
  }

  reset(): void {
    this.collected = false;
    this.collecting = false;
    this.vanished = false;
    this.renderVisible = true;
    this.collectElapsed = 0;
    this.collectOnDone = null;
    this.visualsRoot.visible = true;
    this.artifactRoot.scale.setScalar(1);
    this.artifactRoot.position.y = 0;
    this.ring.scale.setScalar(1);
    this.padBase.scale.setScalar(1);
    this.padCollar.scale.setScalar(1);
    this.lightIntensity = 4.2;
  }

  dispose(): void {
    this.disposed = true;
    this.collecting = false;
    this.collectOnDone = null;
    this.clonedMaterials.forEach((m) => m.dispose());
    this.clonedMaterials.length = 0;
    this.emissiveMaterials.length = 0;
    this.localDisposables.forEach((d) => d.dispose());
    this.localDisposables.length = 0;
  }
}
