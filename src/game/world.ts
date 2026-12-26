import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CELL, WALL_HEIGHT, WALL_THICKNESS } from './config';
import { cellCentre, type Level } from './level';
import { ECHO_MEMORY_SECONDS, type RevealState } from './visibility';
import { acquireIndustrialTextures } from './industrial-textures';
import { createIndustrialMaterial, type RevealedMaterial } from './industrial-material';

export interface RevealParams {
  playerPos: THREE.Vector3;
  echo: RevealState;
  time: number;
}

export interface WorldHandles {
  group: THREE.Group;
  walls: THREE.InstancedMesh;
  wallMaterial: RevealedMaterial;
  wallCount: number;
  floorMaterial: RevealedMaterial;
  ceilingMaterial: RevealedMaterial;
  exitGroup: THREE.Group;
  setExitRenderVisible(visible: boolean): void;
  updateReveal(params: RevealParams): void;
  dispose(): void;
}

let exitGateTemplatePromise: Promise<THREE.Object3D> | null = null;
let resolvedExitGateTemplate: THREE.Object3D | null = null;

function loadExitGateTemplate(): Promise<THREE.Object3D> {
  if (!exitGateTemplatePromise) {
    const url = new URL('models/exit-gate.glb', document.baseURI).href;
    exitGateTemplatePromise = new GLTFLoader().loadAsync(url).then(({ scene }) => {
      scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(scene);
      const normalized = new THREE.Group();
      normalized.name = 'exit-gate-template';
      scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const geo = obj.geometry.clone();
        geo.applyMatrix4(obj.matrixWorld);
        geo.translate(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, obj.material);
        mesh.name = obj.name;
        normalized.add(mesh);
      });
      resolvedExitGateTemplate = normalized;
      return normalized;
    });
  }
  return exitGateTemplatePromise;
}

function createContactMap(level: Level): THREE.DataTexture {
  // Static wall-distance contact shading: deterministic, no screen-space pass.
  const width = level.cols * 8;
  const height = level.rows * 8;
  const data = new Uint8Array(width * height * 4);
  const halfT = WALL_THICKNESS / 2;
  const worldW = level.cols * CELL;
  const worldH = level.rows * CELL;
  const halfW = worldW * 0.5;
  const halfH = worldH * 0.5;
  const segments = level.wallSegments;
  const segCount = segments.length;
  // Pre-unpack segments into flat typed arrays and skip distant segments (at d >= 1.6m
  // exp(-d * 3.6) < 0.003, which rounds identically to 255).
  const maxD = 1.6;
  const maxD2 = maxD * maxD;
  const ax = new Float32Array(segCount);
  const bx = new Float32Array(segCount);
  const az = new Float32Array(segCount);
  const bz = new Float32Array(segCount);
  for (let i = 0; i < segCount; i += 1) {
    const s = segments[i];
    if (s.axis === 'x') {
      ax[i] = s.start;
      bx[i] = s.end;
      az[i] = s.fixed - halfT;
      bz[i] = s.fixed + halfT;
    } else {
      ax[i] = s.fixed - halfT;
      bx[i] = s.fixed + halfT;
      az[i] = s.start;
      bz[i] = s.end;
    }
  }

  for (let row = 0; row < height; row += 1) {
    const z = ((row + 0.5) / height) * worldH - halfH;
    for (let col = 0; col < width; col += 1) {
      const x = ((col + 0.5) / width) * worldW - halfW;
      let minD2 = maxD2;
      for (let i = 0; i < segCount; i += 1) {
        const dz = z < az[i] ? az[i] - z : z > bz[i] ? z - bz[i] : 0;
        if (dz * dz >= minD2) continue;
        const dx = x < ax[i] ? ax[i] - x : x > bx[i] ? x - bx[i] : 0;
        const d2 = dx * dx + dz * dz;
        if (d2 < minD2) {
          minD2 = d2;
          if (minD2 === 0) break;
        }
      }
      const value = minD2 >= maxD2 ? 255 : Math.round((0.37 + 0.63 * (1 - Math.exp(-Math.sqrt(minD2) * 3.6))) * 255);
      const idx = (row * width + col) * 4;
      data[idx] = data[idx + 1] = data[idx + 2] = value;
      data[idx + 3] = 255;
    }
  }
  const map = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  map.name = 'static-wall-contact-map';
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

function addServiceKit(
  level: Level,
  group: THREE.Group,
  steel: RevealedMaterial,
  wall: RevealedMaterial,
  geometry: THREE.BufferGeometry[],
): void {
  const transform = new THREE.Object3D();

  // 1. Stepped architectural baseboard plinth + top concrete cornice trim along wall segments
  const baseGeometry = new THREE.BoxGeometry(1, 0.16, 0.08);
  const corniceGeometry = new THREE.BoxGeometry(1, 0.12, 0.07);
  geometry.push(baseGeometry, corniceGeometry);

  const base = new THREE.InstancedMesh(baseGeometry, steel, level.wallSegments.length * 2);
  base.name = 'industrial-steel-skirting';
  const cornice = new THREE.InstancedMesh(corniceGeometry, wall, level.wallSegments.length * 2);
  cornice.name = 'ceiling-cornice-trim';

  level.wallSegments.forEach((segment, index) => {
    const midAlong = (segment.start + segment.end) / 2;
    const len = segment.end - segment.start;
    const rotY = segment.axis === 'x' ? 0 : Math.PI / 2;
    for (const [sideIndex, side] of [-1, 1].entries()) {
      const offset = side * (WALL_THICKNESS / 2 + 0.025);
      const px = segment.axis === 'x' ? midAlong : segment.fixed + offset;
      const pz = segment.axis === 'x' ? segment.fixed + offset : midAlong;

      transform.position.set(px, 0.08, pz);
      transform.rotation.set(0, rotY, 0);
      transform.scale.set(len, 1, 1);
      transform.updateMatrix();
      base.setMatrixAt(index * 2 + sideIndex, transform.matrix);

      transform.position.set(px, WALL_HEIGHT - 0.06, pz);
      transform.updateMatrix();
      cornice.setMatrixAt(index * 2 + sideIndex, transform.matrix);
    }
  });
  base.computeBoundingSphere();
  cornice.computeBoundingSphere();
  base.renderOrder = -1;
  cornice.renderOrder = -1;
  group.add(base, cornice);

  // 2. Twin overhead industrial conduit pipes with periodic machined steel flange couplings
  const pipeGeometry = new THREE.CylinderGeometry(0.068, 0.068, 1, 8, 1, true);
  const flangeGeometry = new THREE.CylinderGeometry(0.098, 0.098, 0.09, 8);
  const supportGeometry = new THREE.BoxGeometry(1, 0.10, 0.13);
  const dropRodGeometry = new THREE.CylinderGeometry(0.018, 0.018, 0.24, 5, 1, true);
  geometry.push(pipeGeometry, flangeGeometry, supportGeometry, dropRodGeometry);

  const positions = Array.from({ length: level.cols }, (_, col) => (col - (level.cols - 1) / 2) * CELL);
  const pipes = new THREE.InstancedMesh(pipeGeometry, steel, positions.length * 2);
  pipes.name = 'ceiling-service-pipes';
  for (const [index, x] of positions.entries()) {
    for (let side = 0; side < 2; side += 1) {
      transform.position.set(x + (side ? 0.44 : -0.44), WALL_HEIGHT - 0.25, 0);
      transform.rotation.set(Math.PI / 2, 0, 0);
      transform.scale.set(1, level.rows * CELL, 1);
      transform.updateMatrix();
      pipes.setMatrixAt(index * 2 + side, transform.matrix);
    }
  }
  pipes.computeBoundingSphere();
  pipes.renderOrder = -1;
  group.add(pipes);

  const cellCount = level.cols * level.rows;
  const flanges = new THREE.InstancedMesh(flangeGeometry, steel, cellCount * 2);
  flanges.name = 'pipe-flange-couplings';
  const supports = new THREE.InstancedMesh(supportGeometry, steel, cellCount);
  supports.name = 'overhead-pipe-hangers';
  const rods = new THREE.InstancedMesh(dropRodGeometry, steel, cellCount * 2);
  rods.name = 'hanger-suspension-rods';

  for (let row = 0; row < level.rows; row += 1) {
    for (let col = 0; col < level.cols; col += 1) {
      const idx = row * level.cols + col;
      const centre = cellCentre(col, row, level.cols, level.rows);

      // Cross-channel steel ceiling hanger bar
      transform.position.set(centre.x, WALL_HEIGHT - 0.15, centre.z);
      transform.rotation.set(0, 0, 0);
      transform.scale.set(1.38, 1, 1);
      transform.updateMatrix();
      supports.setMatrixAt(idx, transform.matrix);

      // Twin flange coupling collars + vertical threaded suspension rods
      for (let side = 0; side < 2; side += 1) {
        const sx = centre.x + (side ? 0.44 : -0.44);
        transform.position.set(sx, WALL_HEIGHT - 0.25, centre.z);
        transform.rotation.set(Math.PI / 2, 0, 0);
        transform.scale.set(1, 1, 1);
        transform.updateMatrix();
        flanges.setMatrixAt(idx * 2 + side, transform.matrix);

        transform.position.set(centre.x + (side ? 0.56 : -0.56), WALL_HEIGHT - 0.12, centre.z);
        transform.rotation.set(0, 0, 0);
        transform.scale.set(1, 1, 1);
        transform.updateMatrix();
        rods.setMatrixAt(idx * 2 + side, transform.matrix);
      }
    }
  }
  flanges.computeBoundingSphere();
  supports.computeBoundingSphere();
  rods.computeBoundingSphere();
  flanges.renderOrder = -1;
  supports.renderOrder = -1;
  rods.renderOrder = -1;
  group.add(flanges, supports, rods);
}

export function buildWorld(level: Level, maxAnisotropy = 16): WorldHandles {
  const group = new THREE.Group();
  group.name = 'maze-world';
  const { cols, rows, wallSegments } = level;
  const textures = acquireIndustrialTextures(maxAnisotropy);
  const contactMap = createContactMap(level);
  const size = new THREE.Vector2(cols * CELL, rows * CELL);
  const wallMaterial = createIndustrialMaterial('wall', textures, contactMap, size);
  const floorMaterial = createIndustrialMaterial('floor', textures, contactMap, size);
  const ceilingMaterial = createIndustrialMaterial('ceiling', textures, contactMap, size);
  const steelMaterial = createIndustrialMaterial('steel', textures, contactMap, size);
  const materials = [wallMaterial, floorMaterial, ceilingMaterial, steelMaterial];
  const geometry: THREE.BufferGeometry[] = [];
  const extraDisposables: Array<THREE.BufferGeometry | THREE.Material> = [];

  // Core solid maze walls — exact 1:1 matrices with collision boxes in level.wallSegments.
  const wallGeometry = new THREE.BoxGeometry(1, WALL_HEIGHT, WALL_THICKNESS);
  geometry.push(wallGeometry);
  const walls = new THREE.InstancedMesh(wallGeometry, wallMaterial, wallSegments.length);
  walls.name = 'solid-maze-walls';
  const transform = new THREE.Object3D();
  wallSegments.forEach((segment, index) => {
    transform.position.set(
      segment.axis === 'x' ? (segment.start + segment.end) / 2 : segment.fixed,
      WALL_HEIGHT / 2,
      segment.axis === 'x' ? segment.fixed : (segment.start + segment.end) / 2,
    );
    transform.rotation.y = segment.axis === 'x' ? 0 : Math.PI / 2;
    transform.scale.set(segment.end - segment.start, 1, 1);
    transform.updateMatrix();
    walls.setMatrixAt(index, transform.matrix);
  });
  walls.instanceMatrix.needsUpdate = true;
  walls.computeBoundingSphere();
  walls.renderOrder = -3;

  // Lightweight depth-only wall prepass (~2.6k tris on Hard, 1 draw call) populates the
  // Z-buffer with frontmost walls first so hardware Early-Z rejects all occluded back walls,
  // floors, ceilings, and 53k-tri ceiling pipe/flange service kit before running PBR shaders.
  const depthPrepassMat = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  depthPrepassMat.name = 'solid-maze-walls-depth-prepass';
  extraDisposables.push(depthPrepassMat);
  const wallsDepthPrepass = new THREE.InstancedMesh(wallGeometry, depthPrepassMat, wallSegments.length);
  wallsDepthPrepass.name = 'solid-maze-walls-depth-prepass';
  wallsDepthPrepass.instanceMatrix.array.set(walls.instanceMatrix.array);
  wallsDepthPrepass.instanceMatrix.needsUpdate = true;
  wallsDepthPrepass.computeBoundingSphere();
  wallsDepthPrepass.renderOrder = -4;
  group.add(wallsDepthPrepass, walls);

  const planeGeometry = new THREE.PlaneGeometry(cols * CELL, rows * CELL);
  geometry.push(planeGeometry);
  const floor = new THREE.Mesh(planeGeometry, floorMaterial);
  floor.name = 'maze-floor';
  floor.rotation.x = -Math.PI / 2;
  floor.renderOrder = -2;
  const ceiling = new THREE.Mesh(planeGeometry, ceilingMaterial);
  ceiling.name = 'maze-ceiling';
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.y = WALL_HEIGHT;
  ceiling.renderOrder = -2;
  group.add(floor, ceiling);
  addServiceKit(level, group, steelMaterial, wallMaterial, geometry);

  // Heroic industrial-sci-fi Extraction Gate (Sculta GLB + animated portal energy effects)
  const exitCentre = cellCentre(level.exit.col, level.exit.row, cols, rows);
  const exitGroup = new THREE.Group();
  exitGroup.name = 'exit-gate';
  exitGroup.position.set(exitCentre.x, 0, exitCentre.z);

  // Visual sub-group can be occlusion-culled independently while exitLight/exitRimLight remain
  // permanently attached to exitGroup so NUM_POINT_LIGHTS stays constant (zero mid-run recompiles).
  const exitVisuals = new THREE.Group();
  exitVisuals.name = 'exit-gate-visuals';
  exitGroup.add(exitVisuals);

  // Instant fallback outline while GLB resolves
  const fallbackGroup = new THREE.Group();
  const fallbackMat = new THREE.MeshBasicMaterial({ color: '#ffb347', side: THREE.DoubleSide });
  const fallbackRingGeo = new THREE.RingGeometry(0.92, 1.18, 32);
  const fallbackRing = new THREE.Mesh(fallbackRingGeo, fallbackMat);
  fallbackRing.rotation.x = -Math.PI / 2;
  fallbackRing.position.y = 0.05;
  fallbackGroup.add(fallbackRing);
  exitVisuals.add(fallbackGroup);
  extraDisposables.push(fallbackRingGeo, fallbackMat);

  // Sleek low-haze rising golden extraction portal energy curtain
  const vortexGeo = new THREE.CylinderGeometry(0.84, 0.92, 2.52, 40, 1, true);
  const vortexMat = new THREE.MeshBasicMaterial({
    color: '#ffb84d',
    transparent: true,
    opacity: 0.06,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const vortexMesh = new THREE.Mesh(vortexGeo, vortexMat);
  vortexMesh.position.y = 1.40;
  exitVisuals.add(vortexMesh);
  extraDisposables.push(vortexGeo, vortexMat);

  // Crisp animated floating golden energy rings pulsing inside the extraction portal
  const holoRingGeo = new THREE.TorusGeometry(0.78, 0.014, 12, 56);
  const holoRingMat = new THREE.MeshBasicMaterial({
    color: '#ffd685',
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const holoRingLow = new THREE.Mesh(holoRingGeo, holoRingMat);
  holoRingLow.rotation.x = Math.PI / 2;
  holoRingLow.position.y = 0.35;
  const holoRingHigh = new THREE.Mesh(holoRingGeo, holoRingMat);
  holoRingHigh.rotation.x = Math.PI / 2;
  holoRingHigh.position.y = 1.65;
  exitVisuals.add(holoRingLow, holoRingHigh);
  extraDisposables.push(holoRingGeo, holoRingMat);

  // Warm core beacon light + exterior raking architectural rim light strictly scoped to exitGroup
  const exitLight = new THREE.PointLight('#ffbe5c', 5.2, 7.5, 2);
  exitLight.position.set(0, 1.85, 0);
  const exitRimLight = new THREE.PointLight('#ffe2b8', 3.4, 7.0, 2);
  exitRimLight.position.set(1.55, 2.35, 1.55);
  exitGroup.add(exitLight, exitRimLight);

  let beaconCrystal: THREE.Object3D | null = null;
  const gateEmissives: Array<{ mat: THREE.MeshStandardMaterial; base: number }> = [];
  let disposed = false;

  const attachGateTemplate = (template: THREE.Object3D): void => {
    const gateClone = template.clone(true);
    gateClone.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      // Bounding spheres are precomputed on normalized geometry so Three.js culls the gate when off-screen.
      const name = obj.name.toLowerCase();
      const rawMat = obj.material as THREE.MeshStandardMaterial;
      const mat = rawMat.clone();
      extraDisposables.push(mat);

      if (name.includes('beacon') || mat.name.toLowerCase().includes('beacon')) {
        // Crisp faceted glowing golden extraction crystal (no blown-out wash!)
        mat.flatShading = true;
        mat.roughness = 0.08;
        mat.metalness = 0.20;
        mat.envMapIntensity = 1.85;
        mat.emissive.set('#ffaa2b');
        mat.emissiveIntensity = 0.85;
        mat.needsUpdate = true;
        gateEmissives.push({ mat, base: 0.85 });
      } else if (name.includes('amber') || mat.name.toLowerCase().includes('glow')) {
        mat.emissive.set('#ffaa2b');
        mat.emissiveIntensity = 1.25;
        mat.roughness = 0.16;
        gateEmissives.push({ mat, base: 1.25 });
      } else {
        // Precision brushed gunmetal & bronze-steel pylons lit crisply by studio IBL + raking lights
        mat.metalness = 0.86;
        mat.roughness = 0.25;
        mat.envMapIntensity = 1.55;
        mat.emissive.set('#2a241d');
        mat.emissiveIntensity = 0.14;
      }
      obj.material = mat;

      if (name.includes('beacon_crystal')) {
        beaconCrystal = obj;
      }
    });
    exitVisuals.remove(fallbackGroup);
    exitVisuals.add(gateClone);
  };

  if (resolvedExitGateTemplate) {
    attachGateTemplate(resolvedExitGateTemplate);
  } else {
    void loadExitGateTemplate()
      .then((template) => {
        if (disposed) return;
        attachGateTemplate(template);
      })
      .catch((error) => {
        console.warn('[Echo Maze] Failed to load exit-gate.glb:', error);
      });
  }

  group.add(exitGroup);

  const updateReveal = ({ playerPos, echo, time }: RevealParams): void => {
    for (const material of materials) {
      const u = material.uniforms;
      u.uPlayerPos.value.copy(playerPos);
      u.uEchoOrigin.value.set(echo.originX, 0, echo.originZ);
      u.uEchoElapsed.value = echo.elapsed;
      u.uEchoRange.value = echo.range;
      u.uEchoActive.value = echo.active ? 1 : 0;
      u.uEchoMemory.value = echo.memorySeconds ?? ECHO_MEMORY_SECONDS;
    }

    // Like ItemPickup, the extraction gate remains self-illuminated in darkness:
    // opaque maze walls still occlude it via the depth buffer and clip unrevealed
    // wall fragments to exact #000000 via visibilityAt(), so no light leaks through.
    const exitDx = playerPos.x - exitCentre.x;
    const exitDz = playerPos.z - exitCentre.z;
    const exitNear = exitDx * exitDx + exitDz * exitDz <= 14 * 14;
    if (exitVisuals.visible || exitNear) {
      const pulse = 0.5 + 0.5 * Math.sin(time * 2.8);
      if (exitVisuals.visible) {
        vortexMat.opacity = 0.042 + pulse * 0.038;
        holoRingMat.opacity = 0.42 + pulse * 0.32;

        // Rising extraction rings loop smoothly upward from floor platform to overhead emitter canopy
        const cycleA = (time * 0.42) % 1;
        const cycleB = (time * 0.42 + 0.5) % 1;
        holoRingLow.position.y = 0.22 + cycleA * 2.38;
        holoRingLow.scale.setScalar(1.06 - cycleA * 0.24);
        holoRingHigh.position.y = 0.22 + cycleB * 2.38;
        holoRingHigh.scale.setScalar(1.06 - cycleB * 0.24);

        if (beaconCrystal) {
          beaconCrystal.rotation.y = time * 1.15;
          beaconCrystal.position.y = Math.sin(time * 2.4) * 0.06;
        }
        for (const entry of gateEmissives) {
          entry.mat.emissiveIntensity = entry.base * (0.88 + pulse * 0.28);
        }
      }
      exitLight.intensity = 4.2 + pulse * 1.6;
      exitRimLight.intensity = 3.0 + pulse * 0.8;
    } else {
      exitLight.intensity = 0;
      exitRimLight.intensity = 0;
    }
  };

  return {
    group,
    walls,
    wallMaterial,
    floorMaterial,
    ceilingMaterial,
    wallCount: wallSegments.length,
    exitGroup,
    setExitRenderVisible: (visible: boolean) => {
      exitVisuals.visible = visible;
    },
    updateReveal,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      group.traverse((object) => {
        if (object instanceof THREE.InstancedMesh) object.dispose();
      });
      geometry.forEach((geo) => geo.dispose());
      materials.forEach((material) => material.dispose());
      extraDisposables.forEach((d) => d.dispose());
      contactMap.dispose();
      textures.dispose();
    },
  };
}
