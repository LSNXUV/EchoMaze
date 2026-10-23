import * as THREE from 'three';
import { WALL_HEIGHT } from './config';
import { ECHO_MEMORY_SECONDS, VISIBILITY_GLSL } from './visibility';
import { ATLAS_SIZE, SURFACE_ROLES, type IndustrialTextures, type SurfaceRole } from './industrial-textures';

export type RevealedMaterial = THREE.MeshStandardMaterial & { uniforms: Record<string, THREE.IUniform> };

const DECLARATIONS = `
  varying vec3 vIndustrialPosition;
  varying vec2 vIndustrialUv;
  uniform vec2 uTileOffset;
  uniform float uIndustrialRole;
  uniform sampler2D uContactMap;
  uniform vec2 uWorldSize;
  ${VISIBILITY_GLSL}
  vec2 industrialAtlasUv() {
    // Stay inside a tile, including at mip transitions; periodic grain has no seam.
    vec2 inset = vec2(${(1.5 / ATLAS_SIZE).toFixed(7)});
    return uTileOffset + inset + fract(vIndustrialUv) * (0.5 - 2.0 * inset);
  }
`;
const VERTEX_PATCH = `
  vec4 industrialWorld = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    industrialWorld = instanceMatrix * industrialWorld;
  #endif
  industrialWorld = modelMatrix * industrialWorld;
  vIndustrialPosition = industrialWorld.xyz;
  vec3 industrialNormal = inverseTransformDirection(normalize(transformedNormal), viewMatrix);
  if (uIndustrialRole > 0.5 && uIndustrialRole < 2.5) {
    vIndustrialUv = industrialWorld.xz / (uIndustrialRole < 1.5 ? 3.0 : 4.0);
  } else {
    vIndustrialUv = abs(industrialNormal.x) > 0.5 ? industrialWorld.zy : industrialWorld.xy;
    vIndustrialUv /= vec2(3.0, ${WALL_HEIGHT.toFixed(2)});
  }
  vNormalMapUv = vIndustrialUv;
`;
const SURFACE_PATCH = `
  diffuseColor *= texture2D(map, industrialAtlasUv());
  if (uIndustrialRole < 0.5) {
    float foot = 1.0 - smoothstep(0.06, 0.48, vIndustrialPosition.y);
    float top = 1.0 - smoothstep(0.02, 0.28, ${WALL_HEIGHT.toFixed(2)} - vIndustrialPosition.y);
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.42, 0.40, 0.36), foot * 0.82 + top * 0.32);
  }
`;
const NORMAL_PATCH = `
  vec3 mapN = texture2D(normalMap, industrialAtlasUv()).xyz * 2.0 - 1.0;
  mapN.xy *= normalScale;
  normal = normalize(tbn * mapN);
`;

const LIGHTING_PATCH = `
  // Virtual near-field light feeds the standard rough-surface BRDF. No scene
  // light can leak past the final reveal mask or reveal hidden wall fragments.
  vec3 keyWorld = uPlayerPos + vec3(0.16, 0.30, 0.04);
  vec3 keyView = (viewMatrix * vec4(keyWorld, 1.0)).xyz;
  float keyDistance = length(keyWorld - vIndustrialPosition);
  IncidentLight industrialKey;
  industrialKey.direction = normalize(keyView - geometryPosition);
  industrialKey.color = vec3(1.0, 0.97, 0.90) * (2.8 / (1.0 + keyDistance * keyDistance * 0.13));
  industrialKey.visible = true;
  RE_Direct(industrialKey, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  float scanned = echoBrightness(distance(vIndustrialPosition.xz, uEchoOrigin.xz));
  reflectedLight.indirectDiffuse += diffuseColor.rgb * (0.09 + scanned * 0.56);
  if (uIndustrialRole > 0.5 && uIndustrialRole < 2.5) {
    vec2 contactUv = vIndustrialPosition.xz / uWorldSize + 0.5;
    float contact = texture2D(uContactMap, contactUv).r;
    reflectedLight.directDiffuse *= contact;
    reflectedLight.indirectDiffuse *= contact;
    reflectedLight.directSpecular *= contact;
  }
`;


export function createIndustrialMaterial(role: SurfaceRole, textures: IndustrialTextures,
  contactMap: THREE.DataTexture, worldSize: THREE.Vector2): RevealedMaterial {
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', map: textures.color,
    normalMap: textures.normal, roughnessMap: textures.roughness, roughness: 1,
    metalness: role === 'steel' ? 0.38 : 0, normalScale: new THREE.Vector2(role === 'steel' ? 0.3 : 0.64, 0.64) }) as RevealedMaterial;
  material.name = `revealed-industrial-${role}`;
  const index = SURFACE_ROLES.indexOf(role);
  material.uniforms = {
    uTileOffset: { value: new THREE.Vector2((index % 2) * 0.5, Math.floor(index / 2) * 0.5) },
    uIndustrialRole: { value: index }, uContactMap: { value: contactMap }, uWorldSize: { value: worldSize },
    uPlayerPos: { value: new THREE.Vector3() }, uEchoOrigin: { value: new THREE.Vector3() },
    uEchoElapsed: { value: -1 }, uEchoRange: { value: 0 }, uEchoActive: { value: 0 },
    uEchoMemory: { value: ECHO_MEMORY_SECONDS },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, material.uniforms);
    shader.vertexShader = 'uniform float uIndustrialRole; varying vec3 vIndustrialPosition; varying vec2 vIndustrialUv;\n' +
      shader.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n' + VERTEX_PATCH);
    shader.fragmentShader = DECLARATIONS + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', SURFACE_PATCH)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness * texture2D(roughnessMap, industrialAtlasUv()).g;')
      .replace('#include <normal_fragment_maps>', NORMAL_PATCH)
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + LIGHTING_PATCH)
      .replace('#include <opaque_fragment>', 'outgoingLight *= visibilityAt(vIndustrialPosition.xz);\n#include <opaque_fragment>');
  };
  material.customProgramCacheKey = () => 'echo-industrial-atlas-v1';
  return material;
}
