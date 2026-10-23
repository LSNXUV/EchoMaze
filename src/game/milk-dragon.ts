import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

let template: Promise<THREE.Object3D> | null = null;
function loadTemplate(): Promise<THREE.Object3D> {
  if (!template) {
    const url = new URL('models/nailong.glb', document.baseURI).href;
    template = new GLTFLoader().loadAsync(url).then(({ scene }) => {
      scene.updateMatrixWorld(true);
      const normalized = new THREE.Group();
      // The export has centimetre and mirrored node transforms. Bake them
      // into geometry once; all instances then use metres, Y-up and +Z-front.
      scene.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        const geometry = object.geometry.clone().applyMatrix4(object.matrixWorld);
        if (object.matrixWorld.determinant() < 0 && geometry.index) {
          const index = geometry.index;
          for (let i = 0; i < index.count; i += 3) {
            const a = index.getX(i + 1); index.setX(i + 1, index.getX(i + 2)); index.setX(i + 2, a);
          }
          index.needsUpdate = true;
        }
        const material = object.material as THREE.Material;
        normalized.add(new THREE.Mesh(geometry, material));
      });
      const box = new THREE.Box3().setFromObject(normalized);
      const scale = 1.95 / (box.max.y - box.min.y);
      for (const child of normalized.children) {
        const mesh = child as THREE.Mesh;
        mesh.geometry.translate(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
        mesh.geometry.scale(scale, scale, scale);
        // The baked export already faces +Z, matching navigation. A half-turn
        // would make the hunter approach backwards, showing its back bumps.
        mesh.geometry.computeBoundingBox();
      }
      return normalized;
    });
  }
  return template;
}

/** Uploaded model, solid yellow. No UV painting or generated replacement. */
export class MilkDragonModel {
  readonly group = new THREE.Group();
  readonly loaded: Promise<void>;
  modelRoot: THREE.Object3D | null = null;
  private disposed = false;
  private fallback = new THREE.Group();
  private readonly skin = new THREE.MeshStandardMaterial({
    color: '#F5C528', roughness: 0.64, metalness: 0,
    emissive: '#F5C528', emissiveIntensity: 0.28,
  });
  private readonly bodyLight = new THREE.PointLight('#FFE1A0', 5.4, 5, 2);
  private readonly fallbackGeometry: THREE.BufferGeometry[] = [];

  constructor() {
    this.group.name = 'nailong';
    this.bodyLight.position.set(0, 1.55, 1.25);
    this.group.add(this.bodyLight);
    // Never leave an invisible hunter while the asset is still loading.
    for (const [radius, y] of [[0.56, 0.72], [0.45, 1.55]]) {
      const geo = new THREE.SphereGeometry(radius, 18, 14);
      const mesh = new THREE.Mesh(geo, this.skin);
      mesh.position.y = y; this.fallback.add(mesh); this.fallbackGeometry.push(geo);
    }
    this.group.add(this.fallback);
    this.loaded = this.loadModel();
  }

  private async loadModel(): Promise<void> {
    try {
      const source = await loadTemplate();
      if (this.disposed) return;
      this.modelRoot = source.clone(true);
      this.modelRoot.traverse((object) => {
        if (object instanceof THREE.Mesh) { object.material = this.skin; object.frustumCulled = false; }
      });
      this.group.remove(this.fallback);
      this.group.add(this.modelRoot);
    } catch (error) {
      console.warn('[Echo Maze] Model unavailable; yellow fallback active.', error);
    }
  }

  animate(time: number, walk: number, aggression: number, frozen: boolean): void {
    const target = this.modelRoot ?? this.fallback;
    const gait = frozen ? 0 : Math.min(1, walk);
    target.rotation.z = Math.sin(time * (3 + gait * 5)) * 0.045 * gait;
    target.position.y = Math.abs(Math.sin(time * 8)) * 0.022 * gait;
    target.rotation.x = frozen ? 0 : aggression * 0.055;
    // Keep the skin yellow even while frozen; the surrounding cool light is
    // enough to communicate the pickup without repainting the entire dragon.
    this.skin.emissiveIntensity = frozen ? 0.34 : 0.28;
    this.bodyLight.color.set(frozen ? '#B9DAE8' : '#FFE1A0');
    this.bodyLight.intensity = 5.4 + aggression * 1.3;
  }

  dispose(): void {
    this.disposed = true;
    this.skin.dispose();
    this.fallbackGeometry.forEach((geometry) => geometry.dispose());
    // Template geometry is shared by all instances; never dispose it here.
  }
}
