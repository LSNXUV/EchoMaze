import * as THREE from 'three';

export const JUMPSCARE_SECONDS = 1.25;

/** Deterministic camera-space lunge; no flashing or full-screen shake. */
export function jumpscarePose(elapsed: number): { z: number; y: number; tilt: number } {
  const progress = THREE.MathUtils.clamp(elapsed / 0.2, 0, 1);
  const ease = 1 - (1 - progress) ** 3;
  const settle = elapsed > 0.2 ? Math.exp(-(elapsed - 0.2) * 7) : 0;
  return {
    z: THREE.MathUtils.lerp(-2.8, -0.96, ease),
    y: -1.49,
    tilt: settle * Math.sin((elapsed - 0.2) * 19) * 0.035,
  };
}

interface SavedTransform {
  object: THREE.Object3D;
  parent: THREE.Object3D | null;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
}

/**
 * Reuses the attacking hunter's actual uploaded model in a separate render pass.
 * Its +Z front faces the camera, independent of the player's yaw and pitch.
 * The world is frozen until the sequence finishes, then the model is restored.
 */
export class JumpscareSequence {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(58, 1, 0.05, 12);
  private readonly rig = new THREE.Group();
  private saved: SavedTransform | null = null;
  private elapsed = 0;

  /** Pre-compile skinned hunter shaders against jumpscare lighting so first scare has 0ms compile hitch. */
  precompile(renderer: THREE.WebGLRenderer, sampleObject: THREE.Object3D): void {
    if (this.active) return;
    const prevParent = sampleObject.parent;
    const prevPos = sampleObject.position.clone();
    const prevQuat = sampleObject.quaternion.clone();
    const prevScale = sampleObject.scale.clone();
    const prevVisible = sampleObject.visible;
    sampleObject.visible = true;
    this.rig.add(sampleObject);
    renderer.compile(this.scene, this.camera);
    if (prevParent) prevParent.add(sampleObject);
    else sampleObject.removeFromParent();
    sampleObject.position.copy(prevPos);
    sampleObject.quaternion.copy(prevQuat);
    sampleObject.scale.copy(prevScale);
    sampleObject.visible = prevVisible;
  }

  constructor() {
    this.scene.background = new THREE.Color('#030303');
    this.scene.add(this.rig);
    const fill = new THREE.HemisphereLight('#fff0cc', '#2a1f10', 0.72);
    const key = new THREE.DirectionalLight('#fff6e0', 1.45);
    key.position.set(1.2, 2.2, 2.1);
    const rim = new THREE.DirectionalLight('#ffdb94', 0.85);
    rim.position.set(-1.5, 2.0, -1.6);
    this.scene.add(fill, key, rim);
    // Preserve the subtle local front/rim point fill previously attached to the dragon rig.
    const rigKey = new THREE.PointLight('#FFE6B3', 0.25, 5.4, 2);
    rigKey.position.set(0, 1.52, 1.32);
    const rigRim = new THREE.PointLight('#FFD27A', 0.20, 4.0, 2);
    rigRim.position.set(0, 2.05, -0.95);
    this.rig.add(rigKey, rigRim);
  }

  setEnvironment(env: THREE.Texture | null): void {
    this.scene.environment = env;
    this.scene.environmentIntensity = 0.50;
  }

  get active(): boolean { return this.saved !== null; }
  get seconds(): number { return this.elapsed; }

  begin(object: THREE.Object3D): void {
    this.clear();
    this.saved = {
      object, parent: object.parent,
      position: object.position.clone(), quaternion: object.quaternion.clone(), scale: object.scale.clone(),
    };
    this.rig.add(object);
    object.position.set(0, 0, 0);
    object.quaternion.identity();
    object.scale.set(1, 1, 1);
    this.elapsed = 0;
    this.applyPose();
  }

  /** Returns true exactly when the sequence has reached its settlement time. */
  update(delta: number): boolean {
    if (!this.active) return false;
    this.elapsed = Math.min(JUMPSCARE_SECONDS, this.elapsed + Math.max(0, delta));
    this.applyPose();
    return this.elapsed >= JUMPSCARE_SECONDS;
  }

  private applyPose(): void {
    const pose = jumpscarePose(this.elapsed);
    this.rig.position.set(0, pose.y, pose.z);
    this.rig.rotation.set(0, 0, pose.tilt);
  }

  render(renderer: THREE.WebGLRenderer, width: number, height: number): boolean {
    if (!this.active) return false;
    const aspect = Math.max(1, width) / Math.max(1, height);
    if (this.camera.aspect !== aspect) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
    renderer.render(this.scene, this.camera);
    return true;
  }

  clear(): void {
    const saved = this.saved;
    if (!saved) return;
    if (saved.parent) saved.parent.add(saved.object);
    else saved.object.removeFromParent();
    saved.object.position.copy(saved.position);
    saved.object.quaternion.copy(saved.quaternion);
    saved.object.scale.copy(saved.scale);
    this.saved = null;
    this.elapsed = 0;
  }

  diagnostics(): Record<string, unknown> {
    return {
      active: this.active, elapsed: this.elapsed, duration: JUMPSCARE_SECONDS,
      facingCamera: this.active && Math.abs(this.saved!.object.rotation.y) < 0.001,
      modelName: this.saved?.object.name ?? null,
      pose: jumpscarePose(this.elapsed),
    };
  }
}
