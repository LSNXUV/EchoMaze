import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';

interface NailongTemplate {
  scene: THREE.Object3D;
  animations: THREE.AnimationClip[];
  scale: number;
  offsetY: number;
}

const TARGET_HEIGHT = 1.84;
const FROZEN_EMISSIVE_TINT = new THREE.Color('#7dd3fc');

let templatePromise: Promise<NailongTemplate> | null = null;
let resolvedTemplate: NailongTemplate | null = null;

function loadTemplate(): Promise<NailongTemplate> {
  if (!templatePromise) {
    const url = new URL('models/nailong.glb', document.baseURI).href;
    templatePromise = new GLTFLoader().loadAsync(url).then((gltf) => {
      gltf.scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(gltf.scene);
      const height = Math.max(0.01, box.max.y - box.min.y);
      const scale = TARGET_HEIGHT / height;
      const offsetY = -box.min.y * scale;
      const tpl: NailongTemplate = {
        scene: gltf.scene,
        animations: gltf.animations ?? [],
        scale,
        offsetY,
      };
      resolvedTemplate = tpl;
      return tpl;
    });
  }
  return templatePromise;
}

/** Pre-fetch the rigged Nailong GLB once at startup so level builds attach synchronously. */
export function preloadMilkDragonTemplate(): void {
  void loadTemplate().catch(() => {});
}

interface EmissiveEntry {
  material: THREE.MeshStandardMaterial;
  baseEmissiveIntensity: number;
  baseEmissive: THREE.Color;
}

/**
 * Custom multi-material rigged Nailong (Milk Dragon) chaser with skeletal
 * AnimationMixer blending seamlessly across idle, walk, run (speed-driven)
 * and a dynamic arms-out jumpscare lunge pose.
 */
export class MilkDragonModel {
  readonly group = new THREE.Group();
  readonly loaded: Promise<void>;
  modelRoot: THREE.Object3D | null = null;

  private disposed = false;
  private readonly fallback = new THREE.Group();
  private readonly fallbackGeometry: THREE.BufferGeometry[] = [];
  private readonly fallbackMaterial = new THREE.MeshStandardMaterial({
    color: '#F5C528',
    roughness: 0.45,
    metalness: 0,
    emissive: '#F5C528',
    emissiveIntensity: 0.28,
  });

  /** Desired body/rim light state fed into EchoMazeGame's fixed-size PointLight pool. */
  readonly bodyLightColor = new THREE.Color('#FFE6B3');
  readonly rimLightColor = new THREE.Color('#FFD27A');
  bodyLightIntensity = 2.6;
  rimLightIntensity = 1.0;

  private mixer: THREE.AnimationMixer | null = null;
  private idleAction: THREE.AnimationAction | null = null;
  private walkAction: THREE.AnimationAction | null = null;
  private runAction: THREE.AnimationAction | null = null;

  private readonly clonedMaterials: THREE.Material[] = [];
  private readonly emissiveEntries: EmissiveEntry[] = [];
  private readonly bones = new Map<string, THREE.Object3D>();
  private readonly boneRestQuat = new Map<string, THREE.Quaternion>();

  private smoothSpeed = 0;
  private currentGait: 'idle' | 'walk' | 'run' | 'jumpscare' = 'idle';
  private jumpscareActive = false;
  private renderVisible = true;
  private pendingMixerDelta = 0;

  constructor() {
    this.group.name = 'nailong';

    // Lightweight yellow placeholder until the rigged GLB resolves.
    for (const [radius, y] of [[0.52, 0.72], [0.42, 1.52]]) {
      const geo = new THREE.SphereGeometry(radius, 14, 10);
      const mesh = new THREE.Mesh(geo, this.fallbackMaterial);
      mesh.position.y = y;
      this.fallback.add(mesh);
      this.fallbackGeometry.push(geo);
    }
    this.group.add(this.fallback);
    if (resolvedTemplate) {
      this.attachTemplate(resolvedTemplate);
      this.loaded = Promise.resolve();
    } else {
      this.loaded = this.loadModel();
    }
  }

  /** Toggle mesh rendering based on camera frustum visibility without affecting scene lights. */
  setRenderVisible(visible: boolean): void {
    if (this.renderVisible === visible) return;
    this.renderVisible = visible;
    this.group.visible = visible;
    if (visible && this.mixer && !this.jumpscareActive && this.pendingMixerDelta > 0) {
      this.mixer.update(Math.min(0.25, this.pendingMixerDelta));
      this.pendingMixerDelta = 0;
    }
  }

  get gaitState(): 'idle' | 'walk' | 'run' | 'jumpscare' {
    return this.currentGait;
  }

  private attachTemplate(tpl: NailongTemplate): void {
    const wrapper = new THREE.Group();
    wrapper.name = 'nailong-rig-wrapper';

    const instance = SkeletonUtils.clone(tpl.scene);
    // BoneDry authors locomotion forward along +X; rotate -90 deg around Y so +X -> +Z
    // matching EchoMaze hunter navigation and camera-space jumpscare orientation.
    instance.rotation.y = -Math.PI / 2;
    instance.scale.setScalar(tpl.scale);
    instance.position.y = tpl.offsetY;

    instance.traverse((object) => {
      if (object instanceof THREE.Bone || object.type === 'Bone') {
        this.bones.set(object.name, object);
        this.boneRestQuat.set(object.name, object.quaternion.clone());
      }
      if (!(object instanceof THREE.Mesh)) return;
      // Frustum visibility is evaluated once per hunter group via setRenderVisible(),
      // so individual skinned sub-meshes stay visible whenever their hunter is in view.
      object.frustumCulled = false;

      const enhanceMaterial = (raw: THREE.Material): THREE.Material => {
        const cloned = raw.clone();
        this.clonedMaterials.push(cloned);
        if (cloned instanceof THREE.MeshStandardMaterial) {
          const name = cloned.name.toLowerCase();
          if (name.includes('pupil')) {
            // Glossy deadpan jet-black frog pupil catches crisp studio specular dot naturally
            cloned.color.set('#050507');
            cloned.emissive.set('#020204');
            cloned.emissiveIntensity = 0.01;
            cloned.roughness = 0.03;
            cloned.metalness = 0.05;
            cloned.envMapIntensity = 2.0;
          } else if (name.includes('eye_green') || name.includes('eye')) {
            // Iconic bulging mint-green frog eyeball with glassy wet luster
            cloned.color.set('#7ec86c');
            cloned.emissive.set('#4f9940');
            cloned.emissiveIntensity = 0.14;
            cloned.roughness = 0.06;
            cloned.metalness = 0.02;
            cloned.envMapIntensity = 1.35;
          } else if (name.includes('mouth')) {
            cloned.color.set('#140d07');
            cloned.emissive.set('#080502');
            cloned.emissiveIntensity = 0.02;
            cloned.roughness = 0.42;
          } else {
            // Rich warm butter-yellow/cream/olive satin shading: readable in dark corridors
            // without washing out into pale lemon under studio IBL + headlamp lighting.
            cloned.emissive.copy(cloned.color);
            cloned.emissiveIntensity = 0.10;
            cloned.envMapIntensity = 0.24;
          }
          this.emissiveEntries.push({
            material: cloned,
            baseEmissiveIntensity: cloned.emissiveIntensity,
            baseEmissive: cloned.emissive.clone(),
          });
        }
        return cloned;
      };

      if (Array.isArray(object.material)) {
        object.material = object.material.map(enhanceMaterial);
      } else if (object.material) {
        object.material = enhanceMaterial(object.material);
      }
    });

    wrapper.add(instance);
    this.modelRoot = wrapper;
    this.group.remove(this.fallback);
    this.group.add(wrapper);

    if (tpl.animations.length > 0) {
      this.mixer = new THREE.AnimationMixer(instance);
      const byName = new Map(tpl.animations.map((clip) => [clip.name.toLowerCase(), clip]));
      const idleClip = byName.get('idle') ?? tpl.animations[0];
      const walkClip = byName.get('walk') ?? idleClip;
      const runClip = byName.get('run') ?? walkClip;

      this.idleAction = this.mixer.clipAction(idleClip);
      this.walkAction = this.mixer.clipAction(walkClip);
      this.runAction = this.mixer.clipAction(runClip);

      this.idleAction.play();
      this.walkAction.play();
      this.runAction.play();

      this.idleAction.setEffectiveWeight(1);
      this.walkAction.setEffectiveWeight(0);
      this.runAction.setEffectiveWeight(0);

      // Evaluate initial frame immediately so skinned geometry is bound before first render.
      this.mixer.update(0.001);
    }
  }

  private async loadModel(): Promise<void> {
    try {
      const tpl = await loadTemplate();
      if (this.disposed) return;
      this.attachTemplate(tpl);
    } catch (error) {
      console.warn('[Echo Maze] Model unavailable; yellow fallback active.', error);
    }
  }

  /**
   * Drive skeletal idle / walk / run locomotion smoothly from actual ground speed (m/s).
   * - Low speed / stationary -> idle breathing + tail sway
   * - Patrol / normal pursuit (~1.0–3.2 m/s) -> rhythmic waddling walk
   * - Surge / high-speed pursuit (>3.2 m/s or surging) -> forward-leaning energetic sprint
   */
  animate(
    delta: number,
    time: number,
    speedMps: number,
    aggression: number,
    frozen: boolean,
    surging = false,
  ): void {
    this.jumpscareActive = false;
    const clampedDelta = Math.min(0.1, Math.max(0, delta));

    // Smooth speed slightly to avoid abrupt weight snapping around corners.
    const targetSpeed = frozen ? 0 : Math.max(0, speedMps);
    this.smoothSpeed = THREE.MathUtils.damp(this.smoothSpeed, targetSpeed, 10, clampedDelta);

    // Effective locomotion speed: surging after an echo pushes earlier into full run gait.
    const effectiveSpeed = this.smoothSpeed * (surging ? 1.18 : 1.0);

    // Blend weights: idle -> walk -> run strictly from speed
    let idleW = 1;
    let walkW = 0;
    let runW = 0;
    if (effectiveSpeed > 0.12) {
      const moveFactor = THREE.MathUtils.smoothstep(effectiveSpeed, 0.12, 0.85);
      // Walk dominates ~0.8..2.9 m/s; smoothly transitions into Run across 2.7..4.3 m/s.
      const runFactor = THREE.MathUtils.smoothstep(effectiveSpeed, 2.65, 4.25);
      idleW = 1 - moveFactor;
      walkW = moveFactor * (1 - runFactor);
      runW = moveFactor * runFactor;
    }

    this.currentGait = runW >= 0.5 ? 'run' : walkW >= 0.35 ? 'walk' : 'idle';

    if (this.mixer && this.idleAction && this.walkAction && this.runAction) {
      if (frozen) {
        // Freeze mid-stride like an ice statue while keeping lighting cue cool.
        this.mixer.timeScale = 0;
      } else {
        this.mixer.timeScale = 1;
        this.idleAction.setEffectiveWeight(idleW);
        this.walkAction.setEffectiveWeight(walkW);
        this.runAction.setEffectiveWeight(runW);

        // Scale clip playback cadence to match ground speed cleanly.
        this.idleAction.setEffectiveTimeScale(1.0);
        this.walkAction.setEffectiveTimeScale(THREE.MathUtils.clamp(this.smoothSpeed / 2.25, 0.55, 1.85));
        this.runAction.setEffectiveTimeScale(THREE.MathUtils.clamp(this.smoothSpeed / 3.45, 0.78, 2.05));

        if (this.renderVisible) {
          this.mixer.update(clampedDelta + Math.min(0.25, this.pendingMixerDelta));
          this.pendingMixerDelta = 0;
        } else {
          // Defer skeletal bone evaluation while off-screen; catches up smoothly on re-entry.
          this.pendingMixerDelta = Math.min(0.25, this.pendingMixerDelta + clampedDelta);
        }

        // Subtle secondary expressiveness: lively sprint lean + waddle roll + counter-wagging tail
        if (this.modelRoot) {
          const strideRate = runW > 0.5 ? 11.5 : 6.8;
          this.modelRoot.rotation.z = Math.sin(time * strideRate) * (0.022 * walkW + 0.032 * runW);
          this.modelRoot.rotation.x = runW * 0.09 + aggression * 0.03;
          this.modelRoot.position.y = 0;
        }
      }
    } else if (this.renderVisible) {
      // Fallback sphere animation while GLB is loading.
      const gait = frozen ? 0 : Math.min(1, this.smoothSpeed / 3.2);
      this.fallback.rotation.z = Math.sin(time * (3 + gait * 5)) * 0.045 * gait;
      this.fallback.position.y = Math.abs(Math.sin(time * 8)) * 0.022 * gait;
      this.fallback.rotation.x = frozen ? 0 : aggression * 0.055;
    }

    // Lighting & subtle frozen frost tint without repainting away Nailong's iconic yellow.
    for (const entry of this.emissiveEntries) {
      if (frozen) {
        entry.material.emissive.copy(entry.baseEmissive).lerp(FROZEN_EMISSIVE_TINT, 0.42);
        entry.material.emissiveIntensity = Math.min(1.0, entry.baseEmissiveIntensity + 0.14);
      } else {
        entry.material.emissive.copy(entry.baseEmissive);
        entry.material.emissiveIntensity = entry.baseEmissiveIntensity + (surging ? 0.05 : 0);
      }
    }
    this.bodyLightColor.set(frozen ? '#9ADBF5' : '#FFE6B3');
    this.bodyLightIntensity = (frozen ? 2.4 : 2.6) + aggression * 0.7;
    this.rimLightColor.set(frozen ? '#7DD3FC' : '#FFD27A');
    this.rimLightIntensity = frozen ? 1.5 : 0.9 + aggression * 0.45;
  }

  /**
   * Dramatic close-up lunge pose played during the 1.25s camera-space jumpscare:
   * arms flung wide & reaching toward the player, slight forward pounce, menacing head jitter.
   */
  animateJumpscare(elapsed: number): void {
    this.currentGait = 'jumpscare';
    this.setRenderVisible(true);
    if (!this.jumpscareActive) {
      this.jumpscareActive = true;
      if (this.mixer && this.idleAction && this.walkAction && this.runAction) {
        this.idleAction.setEffectiveWeight(0);
        this.walkAction.setEffectiveWeight(0);
        this.runAction.setEffectiveWeight(0);
        // Reset every bone to its clean bind/rest orientation before posing the lunge.
        this.boneRestQuat.forEach((quat, name) => {
          const bone = this.bones.get(name);
          if (bone) bone.quaternion.copy(quat);
        });
      }
    }

    const lunge = 1 - (1 - THREE.MathUtils.clamp(elapsed / 0.22, 0, 1)) ** 3;
    const shiver = Math.sin(elapsed * 26) * 0.045 * Math.exp(-elapsed * 1.4);

    if (this.modelRoot) {
      this.modelRoot.position.set(0, 0, 0);
      this.modelRoot.rotation.set(0.08 * lunge, 0, shiver);
    }

    // Pose upper arms raised & reaching forward toward camera + lively menacing wiggle
    const poseBone = (name: string, rx: number, ry: number, rz: number): void => {
      const bone = this.bones.get(name);
      const rest = this.boneRestQuat.get(name);
      if (!bone || !rest) return;
      const offset = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'XYZ'));
      bone.quaternion.copy(rest).multiply(offset);
    };

    const wave = Math.sin(elapsed * 14) * 0.08;
    poseBone('chest', 0, 0, 0.12 * lunge);
    poseBone('head', shiver * 1.1, 0, -0.08 * lunge);
    poseBone('upper_arm_L', -0.45 * lunge, 0.65 * lunge + wave, 0.72 * lunge);
    poseBone('forearm_L', 0, 0.35 * lunge, 0.35 * lunge);
    poseBone('upper_arm_R', 0.45 * lunge, -0.65 * lunge - wave, 0.72 * lunge);
    poseBone('forearm_R', 0, -0.35 * lunge, 0.35 * lunge);

    // JumpscareSequence already provides bright directional + hemisphere + rim lights; dial down
    // local self-lights so Naiwa's glossy frog eyes and yellow pear face stay sculpted and crisp.
    for (const entry of this.emissiveEntries) {
      entry.material.emissive.copy(entry.baseEmissive);
      entry.material.emissiveIntensity = entry.baseEmissiveIntensity * 0.25;
    }
    this.bodyLightColor.set('#FFE6B3');
    this.bodyLightIntensity = 0.25;
    this.rimLightIntensity = 0.20;
  }

  /** Clear jumpscare override and return control cleanly to the AnimationMixer. */
  endJumpscare(): void {
    if (!this.jumpscareActive) return;
    this.jumpscareActive = false;
    if (this.modelRoot) {
      this.modelRoot.rotation.set(0, 0, 0);
      this.modelRoot.position.set(0, 0, 0);
    }
    this.boneRestQuat.forEach((quat, name) => {
      const bone = this.bones.get(name);
      if (bone) bone.quaternion.copy(quat);
    });
  }

  dispose(): void {
    this.disposed = true;
    this.mixer?.stopAllAction();
    this.mixer = null;
    if (this.modelRoot) {
      const disposedSkeletons = new Set<THREE.Skeleton>();
      this.modelRoot.traverse((object) => {
        if (object instanceof THREE.SkinnedMesh && object.skeleton && !disposedSkeletons.has(object.skeleton)) {
          disposedSkeletons.add(object.skeleton);
          object.skeleton.dispose();
        }
      });
    }
    this.clonedMaterials.forEach((material) => material.dispose());
    this.clonedMaterials.length = 0;
    this.emissiveEntries.length = 0;
    this.fallbackMaterial.dispose();
    this.fallbackGeometry.forEach((geometry) => geometry.dispose());
    // Shared GLB template geometries are reused across instances and never disposed per hunter.
  }
}
