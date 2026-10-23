import * as THREE from 'three';
import { ITEMS, type ItemKind } from './config';

/**
 * Pickup presentation.
 *
 * Each item kind gets a distinct silhouette, not just a different colour: the
 * player must be able to identify it in a half-second echo flash. Freeze is a
 * crystalline octahedron, surge is a sharp tetra, phase is a torus knot.
 */
export class ItemPickup {
  readonly group = new THREE.Group();
  readonly kind: ItemKind;
  readonly col: number;
  readonly row: number;
  collected = false;

  private core: THREE.Mesh;
  private halo: THREE.Mesh;
  private ring: THREE.Mesh;
  private light: THREE.PointLight;
  private baseY: number;
  private time: number;
  private pedestal: THREE.Mesh | null = null;
  private beacon: THREE.Mesh | null = null;
  private readonly disposables: Array<THREE.BufferGeometry | THREE.Material> = [];

  constructor(kind: ItemKind, col: number, row: number, x: number, z: number, phase: number) {
    this.kind = kind;
    this.col = col;
    this.row = row;
    this.baseY = 0.85;
    this.time = phase;
    this.group.position.set(x, this.baseY, z);

    const def = ITEMS[kind];
    const color = new THREE.Color(def.color);

    const geometry =
      kind === 'freeze'
        ? new THREE.OctahedronGeometry(0.40, 0)
        : kind === 'speed'
          ? new THREE.TetrahedronGeometry(0.40, 0)
          : new THREE.TorusKnotGeometry(0.24, 0.09, 64, 8, 2, 3);

    this.core = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 1.35,
        roughness: 0.18,
        metalness: 0.3,
        flatShading: kind !== 'phase',
      }),
    );
    this.group.add(this.core);

    this.halo = new THREE.Mesh(
      new THREE.SphereGeometry(0.52, 16, 12),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.1,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.group.add(this.halo);

    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.48, 32),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = -0.82;
    this.group.add(this.ring);

    this.light = new THREE.PointLight(color, 2.2, 7, 2);
    this.group.add(this.light);

    // Pedestal: a faint disc of light on the floor under the item. Without it
    // items were invisible until the player was almost on top of them, which
    // made collecting feel like bumping into things rather than finding them.
    const pedestalGeo = new THREE.CircleGeometry(0.55, 24);
    const pedestal = new THREE.Mesh(
      pedestalGeo,
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.16,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    pedestal.rotation.x = -Math.PI / 2;
    pedestal.position.y = -0.83;
    this.group.add(pedestal);
    this.pedestal = pedestal;
    this.disposables.push(pedestalGeo);

    // Vertical beacon: a thin column so the item is visible across a room.
    const beaconGeo = new THREE.CylinderGeometry(0.06, 0.14, 1.5, 10, 1, true);
    const beacon = new THREE.Mesh(
      beaconGeo,
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.1,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    beacon.position.y = 0.1;
    this.group.add(beacon);
    this.beacon = beacon;
    this.disposables.push(beaconGeo);
  }

  update(delta: number, elapsed: number): void {
    if (this.collected) return;
    this.time += delta;
    const bob = Math.sin(this.time * 1.9) * 0.12;
    this.group.position.y = this.baseY + bob;
    this.core.rotation.y += delta * 1.1;
    this.core.rotation.x += delta * 0.42;
    this.ring.rotation.z = this.time * 0.7;

    const shimmer = 0.5 + 0.5 * Math.sin(this.time * 3.4);
    (this.core.material as THREE.MeshStandardMaterial).emissiveIntensity = 1.0 + shimmer * 0.75;
    (this.halo.material as THREE.MeshBasicMaterial).opacity = 0.06 + shimmer * 0.07;
    this.light.intensity = 1.6 + shimmer * 1.4;

    if (this.pedestal) {
      (this.pedestal.material as THREE.MeshBasicMaterial).opacity = 0.1 + shimmer * 0.12;
    }
    if (this.beacon) {
      (this.beacon.material as THREE.MeshBasicMaterial).opacity = 0.05 + shimmer * 0.07;
      this.beacon.scale.x = 1 + shimmer * 0.15;
      this.beacon.scale.z = 1 + shimmer * 0.15;
    }
    void elapsed;
  }

  /** Pop + rise + fade. Returns the seconds the animation needs. */
  animateCollect(onDone: () => void): void {
    this.collected = true;
    const startY = this.group.position.y;
    const start = performance.now();
    const duration = 280;

    const tick = (): void => {
      const k = Math.min(1, (performance.now() - start) / duration);
      this.group.position.y = startY + k * 1.1;
      this.group.scale.setScalar(1 + 0.7 * k);
      const mat = this.core.material as THREE.MeshStandardMaterial;
      mat.transparent = true;
      mat.opacity = 1 - k;
      (this.halo.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.12;
      (this.ring.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.45;
      this.light.intensity = (1 - k) * 1.6;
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
    this.group.scale.setScalar(1);
    this.group.position.y = this.baseY;
    const mat = this.core.material as THREE.MeshStandardMaterial;
    mat.opacity = 1;
    mat.transparent = false;
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this.core.geometry.dispose();
    (this.core.material as THREE.Material).dispose();
    this.halo.geometry.dispose();
    (this.halo.material as THREE.Material).dispose();
    this.ring.geometry.dispose();
    (this.ring.material as THREE.Material).dispose();
  }
}
