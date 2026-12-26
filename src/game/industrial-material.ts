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
    // Stay strictly inside the selected atlas quadrant even at higher mip levels.
    vec2 inset = vec2(${(1.5 / ATLAS_SIZE).toFixed(7)});
    return uTileOffset + inset + fract(vIndustrialUv) * (0.5 - 2.0 * inset);
  }
  vec4 sampleIndustrialAtlas(sampler2D tex, vec2 dx, vec2 dy) {
    // Supply precomputed screen-space derivatives so hardware mipmap & anisotropic
    // filtering never spike at fract() wrap seams or across early-out darkness branches.
    return textureGrad(tex, industrialAtlasUv(), dx, dy);
  }
  float macroBreakup(vec3 p) {
    // Smooth, non-repeating multi-wavelength world modulation so long corridors
    // never show uniform tile repetition while preserving sharp local panel seams.
    float w1 = sin(p.x * 0.27 + p.z * 0.19) * cos(p.z * 0.31 - p.x * 0.13);
    float w2 = sin(p.x * 0.63 - p.z * 0.51 + p.y * 0.45);
    return w1 * 0.6 + w2 * 0.4;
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

const EARLY_DARK_CULL_PATCH = `
  vec2 indDx = dFdx(vIndustrialUv) * 0.41;
  vec2 indDy = dFdy(vIndustrialUv) * 0.41;
  float indVisibility = visibilityAt(vIndustrialPosition.xz);
  // Early-out pitch-black unrevealed fragments before 3x anisotropic atlas fetches,
  // PMREM IBL, and PBR point-light loops while still writing depth to occlude objects behind walls.
  if (indVisibility <= 0.0005) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
`;

// Guard every unrolled PointLight with zero-intensity and squared-distance early-out so
// inactive or distant pooled lights (7-9 out of 9 on most fragments) skip GGX PBR BRDF completely.
// Mathematically identical to Three.js's default loop because getDistanceAttenuation() returns 0
// at/beyond pointLight.distance and pointLight.color == 0 contributes 0 irradiance.
const LIGHTS_BEGIN_PATCH = `
  vec3 geometryPosition = - vViewPosition;
  vec3 geometryNormal = normal;
  vec3 geometryViewDir = ( isOrthographic ) ? vec3( 0, 0, 1 ) : normalize( vViewPosition );
  vec3 geometryClearcoatNormal = vec3( 0.0 );
  IncidentLight directLight;
  #if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )
    PointLight pointLight;
    vec3 plVec;
    float plMaxD;
    #pragma unroll_loop_start
    for ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) {
      pointLight = pointLights[ i ];
      if ( pointLight.color != vec3( 0.0 ) ) {
        plVec = pointLight.position - geometryPosition;
        plMaxD = pointLight.distance;
        if ( plMaxD <= 0.0 || dot( plVec, plVec ) < plMaxD * plMaxD ) {
          getPointLightInfo( pointLight, geometryPosition, directLight );
          if ( directLight.visible ) {
            RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
          }
        }
      }
    }
    #pragma unroll_loop_end
  #endif
  #if defined( RE_IndirectDiffuse )
    vec3 iblIrradiance = vec3( 0.0 );
    vec3 irradiance = getAmbientLightIrradiance( ambientLightColor );
  #endif
  #if defined( RE_IndirectSpecular )
    vec3 radiance = vec3( 0.0 );
    vec3 clearcoatRadiance = vec3( 0.0 );
  #endif
`;

const SURFACE_PATCH = `
  diffuseColor *= sampleIndustrialAtlas(map, indDx, indDy);
  float macroVar = macroBreakup(vIndustrialPosition);
  diffuseColor.rgb *= 1.0 + macroVar * 0.08;
  if (uIndustrialRole < 0.5) {
    // Grounded architectural base grime + subtle cornice shadow near ceiling
    float foot = 1.0 - smoothstep(0.04, 0.38, vIndustrialPosition.y);
    float top = 1.0 - smoothstep(0.02, 0.26, ${WALL_HEIGHT.toFixed(2)} - vIndustrialPosition.y);
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.48, 0.47, 0.45), foot * 0.68 + top * 0.34);
  }
`;

const ROUGHNESS_PATCH = `
  float roughnessFactor = roughness * sampleIndustrialAtlas(roughnessMap, indDx, indDy).g;
  roughnessFactor = clamp(roughnessFactor - macroBreakup(vIndustrialPosition * 1.35) * 0.08, 0.16, 0.98);
`;

const NORMAL_PATCH = `
  vec3 mapN = sampleIndustrialAtlas(normalMap, indDx, indDy).xyz * 2.0 - 1.0;
  mapN.xy *= normalScale;
  normal = normalize(tbn * mapN);
`;

const LIGHTING_PATCH = `
  // Virtual near-field tactical headlamp feeds the PBR BRDF cleanly. No real scene
  // light leaks past the final reveal mask or illuminates hidden corridor fragments.
  vec3 keyWorld = uPlayerPos + vec3(0.14, 0.24, 0.04);
  vec3 keyView = (viewMatrix * vec4(keyWorld, 1.0)).xyz;
  float keyDistance = length(keyWorld - vIndustrialPosition);
  IncidentLight industrialKey;
  industrialKey.direction = normalize(keyView - geometryPosition);
  industrialKey.color = vec3(1.0, 0.96, 0.90) * (3.25 / (1.0 + keyDistance * keyDistance * 0.12));
  industrialKey.visible = true;
  RE_Direct(industrialKey, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);

  // Crisp cool overhead bounce fill so beveled panels, coffered ceilings & steel pipes read sharply.
  IncidentLight bounceFill;
  bounceFill.direction = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
  bounceFill.color = vec3(0.44, 0.50, 0.58) * 0.24;
  bounceFill.visible = true;
  RE_Direct(bounceFill, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);

  float echoDist = distance(vIndustrialPosition.xz, uEchoOrigin.xz);
  float scanned = echoBrightness(echoDist);
  // Crisp sonar highlight along the active echo wavefront while retaining natural concrete color.
  vec3 echoTint = mix(vec3(0.88, 0.93, 1.0), vec3(1.0, 0.96, 0.86), smoothstep(0.15, 0.85, scanned));
  reflectedLight.indirectDiffuse += diffuseColor.rgb * (0.08 + scanned * 0.60 * echoTint);

  if (uIndustrialRole > 0.5 && uIndustrialRole < 2.5) {
    vec2 contactUv = vIndustrialPosition.xz / uWorldSize + 0.5;
    float contact = texture2D(uContactMap, contactUv).r;
    reflectedLight.directDiffuse *= contact;
    reflectedLight.indirectDiffuse *= contact;
    reflectedLight.directSpecular *= contact;
  }
`;

export function createIndustrialMaterial(
  role: SurfaceRole,
  textures: IndustrialTextures,
  contactMap: THREE.DataTexture,
  worldSize: THREE.Vector2,
): RevealedMaterial {
  const normalStrength = role === 'steel' ? 0.65 : role === 'ceiling' ? 0.90 : 1.05;
  const material = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    map: textures.color,
    normalMap: textures.normal,
    roughnessMap: textures.roughness,
    roughness: 1,
    metalness: role === 'steel' ? 0.72 : 0.05,
    normalScale: new THREE.Vector2(normalStrength, normalStrength),
    // Subtle IBL specular micro-sheen on concrete & crisp reflection on revealed steel;
    // visibilityAt() zeroes all unrevealed fragments to exact #000000 black afterward.
    envMapIntensity: role === 'steel' ? 0.92 : 0.08,
  }) as RevealedMaterial;
  material.name = `revealed-industrial-${role}`;
  const index = SURFACE_ROLES.indexOf(role);
  material.uniforms = {
    uTileOffset: { value: new THREE.Vector2((index % 2) * 0.5, Math.floor(index / 2) * 0.5) },
    uIndustrialRole: { value: index },
    uContactMap: { value: contactMap },
    uWorldSize: { value: worldSize },
    uPlayerPos: { value: new THREE.Vector3() },
    uEchoOrigin: { value: new THREE.Vector3() },
    uEchoElapsed: { value: -1 },
    uEchoRange: { value: 0 },
    uEchoActive: { value: 0 },
    uEchoMemory: { value: ECHO_MEMORY_SECONDS },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, material.uniforms);
    shader.vertexShader =
      'uniform float uIndustrialRole; varying vec3 vIndustrialPosition; varying vec2 vIndustrialUv;\n' +
      shader.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n' + VERTEX_PATCH);
    shader.fragmentShader = DECLARATIONS + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n' + EARLY_DARK_CULL_PATCH)
      .replace('#include <map_fragment>', SURFACE_PATCH)
      .replace('#include <roughnessmap_fragment>', ROUGHNESS_PATCH)
      .replace('#include <normal_fragment_maps>', NORMAL_PATCH)
      .replace('#include <lights_fragment_begin>', LIGHTS_BEGIN_PATCH)
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + LIGHTING_PATCH)
      .replace(
        '#include <opaque_fragment>',
        'outgoingLight *= indVisibility;\n#include <opaque_fragment>',
      );
  };
  material.customProgramCacheKey = () => 'echo-industrial-atlas-v6';
  return material;
}
