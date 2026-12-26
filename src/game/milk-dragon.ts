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
 * AnimationMixer blending seamlessly across idle, walk, and run (speed-driven),
 * and freezing cleanly upright during the camera-space head-closeup jumpscare.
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
  private readonly boneRestPos = new Map<string, THREE.Vector3>();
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
        this.boneRestPos.set(object.name, object.position.clone());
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
          if (cloned.map) {
            // Textured PBR material (v3 standing Naiwa with baked Normal + ORM + painted Albedo/Eye):
            // Keep base color white so texture sRGB values render authentically, and drive subtle
            // corridor self-illumination through emissiveMap so black pupils and dark mouth stay crisp.
            cloned.color.set('#ffffff');
            cloned.emissive.set('#ffffff');
            cloned.emissiveMap = cloned.map;
            if (name.includes('eye')) {
              cloned.emissiveIntensity = 0.14;
              cloned.roughness = 0.05;
              cloned.metalness = 0.02;
              cloned.envMapIntensity = 1.65;
            } else {
              cloned.emissiveIntensity = 0.11;
              cloned.envMapIntensity = 0.36;
            }
          } else if (name.includes('pupil')) {
            cloned.color.set('#050507');
            cloned.emissive.set('#020204');
            cloned.emissiveIntensity = 0.01;
            cloned.roughness = 0.03;
            cloned.metalness = 0.05;
            cloned.envMapIntensity = 2.0;
          } else if (name.includes('eye_green') || name.includes('eye')) {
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
        this.walkAction.setEffectiveTimeScale(THREE.MathUtils.clamp(this.smoothSpeed / 2.1, 0.60, 1.75));
        this.runAction.setEffectiveTimeScale(THREE.MathUtils.clamp(this.smoothSpeed / 3.35, 0.80, 1.95));

        if (this.renderVisible) {
          this.mixer.update(clampedDelta + Math.min(0.25, this.pendingMixerDelta));
          this.pendingMixerDelta = 0;
        } else {
          // Defer skeletal bone evaluation while off-screen; catches up smoothly on re-entry.
          this.pendingMixerDelta = Math.min(0.25, this.pendingMixerDelta + clampedDelta);
        }

        // Biomechanical waddle & forward sprint lean are authored cleanly inside the clips;
        // add only a subtle dynamic chase lean scaled by aggression.
        if (this.modelRoot) {
          this.modelRoot.rotation.z = 0;
          this.modelRoot.rotation.x = aggression * 0.025 * runW;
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

  private resetToRestPose(): void {
    this.boneRestPos.forEach((pos, name) => {
      const bone = this.bones.get(name);
      if (bone) bone.position.copy(pos);
    });
    this.boneRestQuat.forEach((quat, name) => {
      const bone = this.bones.get(name);
      if (bone) bone.quaternion.copy(quat);
    });
    this.bones.forEach((bone) => {
      bone.scale.set(1, 1, 1);
    });
    if (this.modelRoot) {
      this.modelRoot.position.set(0, 0, 0);
      this.modelRoot.rotation.set(0, 0, 0);
    }
    this.fallback.position.set(0, 0, 0);
    this.fallback.rotation.set(0, 0, 0);
    this.group.updateMatrixWorld(true);
  }

  /**
   * Stop all locomotion immediately and hold the neutral upright rest pose during the
   * 1.25s camera-space close-up so only Naiwa's motionless head fills the frame staring straight ahead.
   */
  animateJumpscare(_elapsed: number): void {
    this.currentGait = 'jumpscare';
    if (!this.jumpscareActive) {
      this.jumpscareActive = true;
      this.pendingMixerDelta = 0;
      this.setRenderVisible(true);
      if (this.mixer && this.idleAction && this.walkAction && this.runAction) {
        this.mixer.timeScale = 0;
        this.idleAction.setEffectiveWeight(0);
        this.walkAction.setEffectiveWeight(0);
        this.runAction.setEffectiveWeight(0);
      }
      this.resetToRestPose();
    } else {
      this.setRenderVisible(true);
    }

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
    this.resetToRestPose();
    if (this.mixer) {
      this.mixer.timeScale = 1;
    }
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
