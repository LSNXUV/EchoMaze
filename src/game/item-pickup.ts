import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ITEMS, type ItemKind } from './config';

const ITEM_MODEL_PATHS: Record<ItemKind, string> = {
  freeze: 'models/item-freeze.glb',
  speed: 'models/item-speed.glb',
  phase: 'models/item-phase.glb',
};

const templateCache = new Map<ItemKind, Promise<THREE.Object3D>>();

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
        const mesh = new THREE.Mesh(geo, obj.material);
        mesh.name = obj.name;
        normalized.add(mesh);
      });
      return normalized;
    });
    templateCache.set(kind, cached);
  }
  return cached;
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

  private readonly artifactRoot = new THREE.Group();
  private readonly fallbackMesh: THREE.Mesh;
  private readonly padBase: THREE.Mesh;
  private readonly padCollar: THREE.Mesh;
  private readonly ring: THREE.Mesh;
  private readonly floorGlow: THREE.Mesh;
  private readonly keyLight: THREE.PointLight;

  private readonly baseY = 0.96;
  private time: number;
  private disposed = false;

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

    this.group.add(this.artifactRoot);

    // Lightweight faceted fallback crystal while the GLB artifact finishes fetching.
    const fbGeo = new THREE.OctahedronGeometry(0.30, 0);
    const fbMat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.75,
      roughness: 0.14,
      metalness: 0.25,
      flatShading: true,
    });
    this.fallbackMesh = new THREE.Mesh(fbGeo, fbMat);
    this.artifactRoot.add(this.fallbackMesh);
    this.localDisposables.push(fbGeo, fbMat);

    // Sleek, low-profile machined gunmetal octagonal base pad resting cleanly at y = 0
    const padGeo = new THREE.CylinderGeometry(0.39, 0.46, 0.055, 8);
    const padMat = new THREE.MeshStandardMaterial({
      color: '#20242c',
      metalness: 0.90,
      roughness: 0.24,
      envMapIntensity: 1.5,
      flatShading: true,
    });
    this.padBase = new THREE.Mesh(padGeo, padMat);
    this.padBase.position.y = -this.baseY + 0.028;
    this.group.add(this.padBase);
    this.localDisposables.push(padGeo, padMat);

    // Stepped inner machined steel collar
    const collarGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.032, 8);
    const collarMat = new THREE.MeshStandardMaterial({
      color: '#343b47',
      metalness: 0.92,
      roughness: 0.20,
      envMapIntensity: 1.6,
      flatShading: true,
    });
    this.padCollar = new THREE.Mesh(collarGeo, collarMat);
    this.padCollar.position.y = -this.baseY + 0.064;
    this.group.add(this.padCollar);
    this.localDisposables.push(collarGeo, collarMat);

    // Razor-crisp thin glowing accent torus inlay seated cleanly around the emitter collar
    const ringGeo = new THREE.TorusGeometry(0.355, 0.011, 12, 48);
    const ringMat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 1.35,
      roughness: 0.15,
      metalness: 0.1,
    });
    this.ring = new THREE.Mesh(ringGeo, ringMat);
    this.ring.rotation.x = Math.PI / 2;
    this.ring.position.y = -this.baseY + 0.060;
    this.group.add(this.ring);
    this.emissiveMaterials.push({ mat: ringMat, base: 1.35 });
    this.localDisposables.push(ringGeo, ringMat);

    // Subtle crisp floor contact glow (low opacity so it never washes out silhouettes)
    const glowGeo = new THREE.CircleGeometry(0.52, 32);
    const glowMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.09,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.floorGlow = new THREE.Mesh(glowGeo, glowMat);
    this.floorGlow.rotation.x = -Math.PI / 2;
    this.floorGlow.position.y = -this.baseY + 0.010;
    this.group.add(this.floorGlow);
    this.localDisposables.push(glowGeo, glowMat);

    // Offset exterior raking key light so outer metallic fins, cages & facets catch crisp highlights!
    this.keyLight = new THREE.PointLight(color.clone().lerp(new THREE.Color('#ffffff'), 0.32), 4.2, 6.8, 2);
    this.keyLight.position.set(0.48, 0.68, 0.52);
    this.group.add(this.keyLight);

    void this.loadArtifact(color);
  }

  private async loadArtifact(accentColor: THREE.Color): Promise<void> {
    try {
      const template = await loadItemTemplate(this.kind);
      if (this.disposed) return;

      const clone = template.clone(true);
      clone.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.frustumCulled = false;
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
    } catch (error) {
      console.warn(`[Echo Maze] Failed to load pickup model ${this.kind}:`, error);
    }
  }

  update(delta: number, elapsed: number): void {
    if (this.collected) return;
    this.time += delta;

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

    const shimmer = 0.5 + 0.5 * Math.sin(this.time * 3.4);
    for (const entry of this.emissiveMaterials) {
      entry.mat.emissiveIntensity = entry.base * (0.88 + shimmer * 0.28);
    }
    (this.floorGlow.material as THREE.MeshBasicMaterial).opacity = 0.065 + shimmer * 0.045;
    this.keyLight.intensity = 3.6 + shimmer * 1.1;
    void elapsed;
  }

  /** Pop + rise + fade when claimed by player or hunter. */
  animateCollect(onDone: () => void): void {
    this.collected = true;
    const startY = this.artifactRoot.position.y;
    const start = performance.now();
    const duration = 280;

    const tick = (): void => {
      if (this.disposed) return;
      const k = Math.min(1, (performance.now() - start) / duration);
      this.artifactRoot.position.y = startY + k * 1.05;
      this.artifactRoot.scale.setScalar(1 + 0.65 * k);
      this.artifactRoot.rotation.y += 0.18;

      for (const mat of this.clonedMaterials) {
        mat.transparent = true;
        mat.opacity = 1 - k;
      }
      const fbMat = this.fallbackMesh.material as THREE.MeshStandardMaterial;
      fbMat.transparent = true;
      fbMat.opacity = 1 - k;
      (this.ring.material as THREE.MeshStandardMaterial).transparent = true;
      (this.ring.material as THREE.MeshStandardMaterial).opacity = 1 - k;
      (this.floorGlow.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.09;
      this.keyLight.intensity = (1 - k) * 3.8;
      if (k < 1) {
        requestAnimationFrame(tick);
      } else {
        this.group.visible = false;
        onDone();
      }
    };
    requestAnimationFrame(tick);
  }

  reset(): void {
    this.collected = false;
    this.group.visible = true;
    this.artifactRoot.scale.setScalar(1);
    this.artifactRoot.position.y = 0;
    for (const mat of this.clonedMaterials) {
      mat.opacity = 1;
      mat.transparent = false;
    }
    const ringMat = this.ring.material as THREE.MeshStandardMaterial;
    ringMat.opacity = 1;
    ringMat.transparent = false;
  }

  dispose(): void {
    this.disposed = true;
    this.clonedMaterials.forEach((m) => m.dispose());
    this.clonedMaterials.length = 0;
    this.emissiveMaterials.length = 0;
    this.localDisposables.forEach((d) => d.dispose());
    this.localDisposables.length = 0;
  }
}
