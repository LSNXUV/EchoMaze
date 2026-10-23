import * as THREE from 'three';
import { CELL, WALL_HEIGHT, WALL_THICKNESS } from './config';
import { cellCentre, type Level } from './level';
import { ECHO_MEMORY_SECONDS, visibilityAt, type RevealState } from './visibility';
import { acquireIndustrialTextures } from './industrial-textures';
import { createIndustrialMaterial, type RevealedMaterial } from './industrial-material';

export interface RevealParams { playerPos: THREE.Vector3; echo: RevealState; time: number }
export interface WorldHandles {
  group: THREE.Group;
  walls: THREE.InstancedMesh;
  wallMaterial: RevealedMaterial;
  wallCount: number;
  floorMaterial: RevealedMaterial;
  ceilingMaterial: RevealedMaterial;
  exitGroup: THREE.Group;
  updateReveal(params: RevealParams): void;
  dispose(): void;
}

function createContactMap(level: Level): THREE.DataTexture {
  // Static wall-distance contact shading: deterministic, no screen-space pass.
  const width = level.cols * 8, height = level.rows * 8, data = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const x = (col + 0.5) / width * level.cols * CELL - level.cols * CELL / 2;
    const z = (row + 0.5) / height * level.rows * CELL - level.rows * CELL / 2;
    let distance = Infinity;
    for (const wall of level.wallSegments) {
      const along = wall.axis === 'x' ? x : z, normal = wall.axis === 'x' ? z : x;
      const da = Math.max(wall.start - along, 0, along - wall.end);
      const dn = Math.max(0, Math.abs(normal - wall.fixed) - WALL_THICKNESS / 2);
      distance = Math.min(distance, Math.hypot(da, dn));
    }
    const value = Math.round((0.37 + 0.63 * (1 - Math.exp(-distance * 3.6))) * 255);
    const i = (row * width + col) * 4; data[i] = data[i + 1] = data[i + 2] = value; data[i + 3] = 255;
  }
  const map = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  map.name = 'static-wall-contact-map'; map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true; return map;
}

function addServiceKit(level: Level, group: THREE.Group, steel: RevealedMaterial,
  wall: RevealedMaterial, geometry: THREE.BufferGeometry[]): void {
  const transform = new THREE.Object3D();
  const baseGeometry = new THREE.BoxGeometry(1, 0.14, 0.09); geometry.push(baseGeometry);
  const base = new THREE.InstancedMesh(baseGeometry, wall, level.wallSegments.length * 2);
  base.name = 'recessed-wall-skirts';
  level.wallSegments.forEach((segment, index) => {
    for (const [sideIndex, side] of [-1, 1].entries()) {
      transform.position.set(segment.axis === 'x' ? (segment.start + segment.end) / 2 : segment.fixed + side * 0.23,
        0.09, segment.axis === 'x' ? segment.fixed + side * 0.23 : (segment.start + segment.end) / 2);
      transform.rotation.set(0, segment.axis === 'x' ? 0 : Math.PI / 2, 0);
      transform.scale.set(segment.end - segment.start, 1, 1); transform.updateMatrix();
      base.setMatrixAt(index * 2 + sideIndex, transform.matrix);
    }
  });
  base.computeBoundingSphere(); group.add(base);
  const pipeGeometry = new THREE.CylinderGeometry(0.065, 0.065, 1, 10);
  const supportGeometry = new THREE.BoxGeometry(1, 0.085, 0.11);
  geometry.push(pipeGeometry, supportGeometry);
  const positions = Array.from({ length: level.cols }, (_, col) => (col - (level.cols - 1) / 2) * CELL);
  const pipes = new THREE.InstancedMesh(pipeGeometry, steel, positions.length * 2);
  pipes.name = 'ceiling-service-pipes';
  for (const [index, x] of positions.entries()) for (let side = 0; side < 2; side++) {
    transform.position.set(x + (side ? 0.42 : -0.42), WALL_HEIGHT - 0.24, 0);
    transform.rotation.set(Math.PI / 2, 0, 0); transform.scale.set(1, level.rows * CELL, 1); transform.updateMatrix();
    pipes.setMatrixAt(index * 2 + side, transform.matrix);
  }
  pipes.computeBoundingSphere(); group.add(pipes);
  const supports = new THREE.InstancedMesh(supportGeometry, steel, level.cols * level.rows);
  supports.name = 'overhead-pipe-hangers';
  for (let row = 0; row < level.rows; row++) for (let col = 0; col < level.cols; col++) {
    const centre = cellCentre(col, row, level.cols, level.rows);
    transform.position.set(centre.x, WALL_HEIGHT - 0.15, centre.z);
    transform.rotation.set(0, 0, 0); transform.scale.set(1.32, 1, 1); transform.updateMatrix();
    supports.setMatrixAt(row * level.cols + col, transform.matrix);
  }
  supports.computeBoundingSphere(); group.add(supports);
}

export function buildWorld(level: Level): WorldHandles {
  const group = new THREE.Group(); group.name = 'maze-world';
  const { cols, rows, wallSegments } = level;
  const textures = acquireIndustrialTextures();
  const contactMap = createContactMap(level), size = new THREE.Vector2(cols * CELL, rows * CELL);
  const wallMaterial = createIndustrialMaterial('wall', textures, contactMap, size);
  const floorMaterial = createIndustrialMaterial('floor', textures, contactMap, size);
  const ceilingMaterial = createIndustrialMaterial('ceiling', textures, contactMap, size);
  const steelMaterial = createIndustrialMaterial('steel', textures, contactMap, size);
  const materials = [wallMaterial, floorMaterial, ceilingMaterial, steelMaterial];
  const geometry: THREE.BufferGeometry[] = [];

  const wallGeometry = new THREE.BoxGeometry(1, WALL_HEIGHT, WALL_THICKNESS); geometry.push(wallGeometry);
  const walls = new THREE.InstancedMesh(wallGeometry, wallMaterial, wallSegments.length);
  walls.name = 'solid-maze-walls';
  const transform = new THREE.Object3D();
  wallSegments.forEach((segment, index) => {
    transform.position.set(segment.axis === 'x' ? (segment.start + segment.end) / 2 : segment.fixed,
      WALL_HEIGHT / 2, segment.axis === 'x' ? segment.fixed : (segment.start + segment.end) / 2);
    transform.rotation.y = segment.axis === 'x' ? 0 : Math.PI / 2;
    transform.scale.set(segment.end - segment.start, 1, 1); transform.updateMatrix();
    walls.setMatrixAt(index, transform.matrix);
  });
  walls.instanceMatrix.needsUpdate = true; walls.computeBoundingSphere(); group.add(walls);
  const planeGeometry = new THREE.PlaneGeometry(cols * CELL, rows * CELL); geometry.push(planeGeometry);
  const floor = new THREE.Mesh(planeGeometry, floorMaterial); floor.name = 'maze-floor'; floor.rotation.x = -Math.PI / 2;
  const ceiling = new THREE.Mesh(planeGeometry, ceilingMaterial); ceiling.name = 'maze-ceiling';
  ceiling.rotation.x = Math.PI / 2; ceiling.position.y = WALL_HEIGHT;
  group.add(floor, ceiling); addServiceKit(level, group, steelMaterial, wallMaterial, geometry);

  const exitCentre = cellCentre(level.exit.col, level.exit.row, cols, rows);
  const exitGroup = new THREE.Group(); exitGroup.name = 'exit-gate'; exitGroup.position.set(exitCentre.x, 0, exitCentre.z);
  const gateMaterial = new THREE.MeshBasicMaterial({ color: '#ffb347', side: THREE.DoubleSide });
  const ringGeometry = new THREE.RingGeometry(0.95, 1.25, 48); geometry.push(ringGeometry);
  const gateRing = new THREE.Mesh(ringGeometry, gateMaterial); gateRing.rotation.x = -Math.PI / 2;
  gateRing.position.y = 0.04; exitGroup.add(gateRing);
  const pillarGeometry = new THREE.CylinderGeometry(0.1, 0.14, 2.6, 6); geometry.push(pillarGeometry);
  for (let index = 0; index < 4; index++) {
    const angle = index / 4 * Math.PI * 2, pillar = new THREE.Mesh(pillarGeometry, gateMaterial);
    pillar.position.set(Math.cos(angle) * 1.05, 1.3, Math.sin(angle) * 1.05); exitGroup.add(pillar);
  }
  group.add(exitGroup);

  const updateReveal = ({ playerPos, echo }: RevealParams): void => {
    for (const material of materials) {
      const u = material.uniforms;
      u.uPlayerPos.value.copy(playerPos); u.uEchoOrigin.value.set(echo.originX, 0, echo.originZ);
      u.uEchoElapsed.value = echo.elapsed; u.uEchoRange.value = echo.range; u.uEchoActive.value = echo.active ? 1 : 0;
      u.uEchoMemory.value = echo.memorySeconds ?? ECHO_MEMORY_SECONDS;
    }
    exitGroup.visible = visibilityAt(exitCentre.x, exitCentre.z, playerPos.x, playerPos.z, echo) > 0.01;
  };
  let disposed = false;
  return { group, walls, wallMaterial, floorMaterial, ceilingMaterial, wallCount: wallSegments.length, exitGroup, updateReveal,
    dispose: () => {
      if (disposed) return; disposed = true;
      group.traverse((object) => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
      geometry.forEach((geo) => geo.dispose()); materials.forEach((material) => material.dispose());
      gateMaterial.dispose(); contactMap.dispose(); textures.dispose();
    },
  };
}
