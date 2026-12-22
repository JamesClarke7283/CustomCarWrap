// The wrap itself. Artwork is projected from object space every frame, not baked into the
// model's texture, so graphics stay sharp and seam-free whatever UV layout the AI produced.
//
// Car space: +X forward, +Y up, +Z the car's right-hand side, 4.5 units long, wheels on y=0.

import * as THREE from 'three';

export const MAX_LAYERS = 8;
export const MODES = { sides: 0, top: 1, front: 2, rear: 3, drape: 4, spot: 5, hood: 6 };
export const FOLDS = { sheet: 0, mirror: 1, read: 2 };
export const TILES = { once: 0, repeat: 1, mirror: 2 };
export const BLENDS = { normal: 0, multiply: 1, screen: 2, overlay: 3 };

// [roughness, metalness, clearcoat, clearcoat roughness], flake, weave (1 carbon, 2 brushed)
export const FINISHES = {
  gloss: { label: 'Gloss', surface: [0.36, 0.0, 1.0, 0.03], flake: 0, weave: 0 },
  satin: { label: 'Satin', surface: [0.44, 0.15, 0.35, 0.38], flake: 0, weave: 0 },
  matte: { label: 'Matte', surface: [0.72, 0.0, 0.0, 0.5], flake: 0, weave: 0 },
  metallic: { label: 'Metallic', surface: [0.36, 0.8, 1.0, 0.04], flake: 1, weave: 0 },
  shift: { label: 'Colour shift', surface: [0.3, 0.75, 1.0, 0.04], flake: 0.5, weave: 0 },
  chrome: { label: 'Chrome', surface: [0.05, 1.0, 0.0, 0.05], flake: 0, weave: 0 },
  brushed: { label: 'Brushed', surface: [0.34, 1.0, 0.15, 0.3], flake: 0, weave: 2 },
  carbon: { label: 'Carbon', surface: [0.42, 0.35, 1.0, 0.03], flake: 0, weave: 1 },
};

export function createUniforms() {
  const vectors = () => Array.from({ length: MAX_LAYERS }, () => new THREE.Vector4());
  return {
    uMask: { value: null },
    uArt: { value: null },
    uCount: { value: 0 },
    uA: { value: vectors() }, // mode, tile, opacity, blend
    uB: { value: vectors() }, // x, y, width, height
    uC: { value: vectors() }, // cos, sin, facing threshold, readable (drape: fold, hood: rear edge)
    uD: { value: vectors() }, // brightness, contrast, saturation, hue
    uE: { value: vectors() }, // white knock-out, slot, side, flip
    uM: { value: Array.from({ length: MAX_LAYERS }, () => new THREE.Matrix4()) },
    uFilm: { value: new THREE.Vector4(1, 1, 1, 0) }, // sRGB colour, on/off
    uFilm2: { value: new THREE.Vector4(1, 1, 1, 0) }, // sRGB second colour, shift on/off
    uSurface: { value: new THREE.Vector4(0.36, 0, 1, 0.03) },
    uTexture: { value: new THREE.Vector2(0, 0) }, // flake, weave
    uTint: { value: 0 },
    uRim: { value: new THREE.Vector4(0, 0, 0, 0) }, // sRGB colour, on/off
    uRimSurface: { value: new THREE.Vector4(0.36, 0, 1, 0.03) },
    uWipe: { value: new THREE.Vector3(0, 0, 0) }, // on, x position, squeegee highlight
    uShow: { value: 0 }, // tint the zones while trimming
  };
}

export const WRAP_GLSL = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2D uMask;
uniform sampler2DArray uArt;
uniform int uCount;
uniform vec4 uA[${MAX_LAYERS}], uB[${MAX_LAYERS}], uC[${MAX_LAYERS}], uD[${MAX_LAYERS}], uE[${MAX_LAYERS}];
uniform mat4 uM[${MAX_LAYERS}];
uniform vec4 uFilm, uFilm2, uSurface, uRim, uRimSurface;
uniform vec2 uTexture;
uniform vec3 uWipe;
uniform float uTint, uShow;
uniform int uZone; // -1 read the mask, 0 bare, 1 body, 2 glass, 3 rim
varying vec3 vCar;
varying vec3 vCarNormal;
varying vec2 vMaskUv;

struct Wrap { vec3 color; float rough; float metal; float coat; float coatRough; float flake; };

vec3 toSrgb(vec3 c) { return pow(max(c, 0.0), vec3(1.0 / 2.2)); }
vec3 toLinear(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
float hash3(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }

vec3 readZones() {
  if (uZone < 0) return smoothstep(0.42, 0.58, texture2D(uMask, vMaskUv).rgb);
  return vec3(uZone == 1, uZone == 2, uZone == 3);
}

// Continuous sheet laid over the roof and down both sides. Folds: 0 one sheet running side to
// side, 1 upright on both sides and mirrored at the centreline, 2 upright and never mirrored.
vec2 drape(vec3 p, float fold) {
  float s = p.z < 0.0 && fold < 0.5 ? -1.0 : 1.0;
  return vec2(fold > 1.5 && p.z < 0.0 ? -p.x : p.x, -s * (abs(p.z) + 1.4 - p.y));
}

// Where a point lands on layer i's sheet, in car units.
vec2 land(int i, vec3 p, vec3 n) {
  int mode = int(uA[i].x);
  bool readable = uC[i].w > 0.5;
  if (mode == ${MODES.sides}) return vec2(readable && n.z < 0.0 ? -p.x : p.x, p.y);
  if (mode == ${MODES.top}) return vec2(p.z, p.x);
  if (mode == ${MODES.front}) return vec2(-p.z, p.y);
  if (mode == ${MODES.rear}) return vec2(p.z, p.y);
  if (mode == ${MODES.drape}) return drape(p, uC[i].w);
  bool other = uE[i].z > 0.5 && (uM[i] * vec4(p, 1.0)).z < -0.6;
  vec3 q = (uM[i] * vec4(other ? p * vec3(1.0, 1.0, -1.0) : p, 1.0)).xyz;
  if (other && readable) q.x = -q.x;
  return q.xy;
}

// How strongly layer i applies here, from the way the surface faces.
float facing(int i, vec3 p, vec3 n) {
  int mode = int(uA[i].x);
  float limit = uC[i].z, side = uE[i].z;
  if (mode == ${MODES.hood} && p.x < uC[i].w) return 0.0;
  float f;
  if (mode == ${MODES.sides}) {
    if (side > 0.5 && (side > 1.5) != (n.z < 0.0)) return 0.0;
    f = abs(n.z);
  } else if (mode == ${MODES.top}) f = n.y;
  else if (mode == ${MODES.front}) f = n.x;
  else if (mode == ${MODES.rear}) f = -n.x;
  else if (mode == ${MODES.drape}) return 1.0;
  else {
    vec3 a = vec3(uM[i][0].z, uM[i][1].z, uM[i][2].z);
    float depth = (uM[i] * vec4(p, 1.0)).z;
    f = dot(a, n);
    if (uE[i].z > 0.5 && depth < -0.6) {
      vec3 flip = vec3(1.0, 1.0, -1.0);
      depth = (uM[i] * vec4(p * flip, 1.0)).z;
      f = dot(a, n * flip);
    }
    f *= step(abs(depth), mode == ${MODES.hood} ? 0.35 : 0.6);
  }
  return smoothstep(limit - 0.06, limit + 0.06, f);
}

vec4 sampleArt(int i, vec2 st, vec2 dx, vec2 dy) {
  vec4 B = uB[i], C = uC[i], D = uD[i], E = uE[i];
  mat2 turn = mat2(C.x, -C.y, C.y, C.x);
  vec2 q = turn * (st - B.xy) / B.zw;
  vec2 gx = turn * dx / B.zw, gy = turn * dy / B.zw;
  if (E.w > 0.5) { q.x = -q.x; gx.x = -gx.x; gy.x = -gy.x; }
  int tile = int(uA[i].y);
  float cover = 1.0;
  vec2 uv = q + 0.5;
  if (tile == ${TILES.once}) {
    vec2 soft = max(abs(gx) + abs(gy), 1e-5);
    vec2 edge = clamp((0.5 - abs(q)) / soft + 0.5, 0.0, 1.0);
    cover = edge.x * edge.y;
    if (cover <= 0.0) return vec4(0.0);
    uv = clamp(uv, 0.001, 0.999);
  } else if (tile == ${TILES.mirror}) uv = 1.0 - abs(mod(uv, 2.0) - 1.0);
  vec4 t = textureGrad(uArt, vec3(uv.x, 1.0 - uv.y, E.y), vec2(gx.x, -gx.y), vec2(gy.x, -gy.y));
  vec3 c = toSrgb(t.rgb);
  if (E.x > 0.001) t.a *= smoothstep(E.x * 0.5, E.x * 0.5 + 0.12, distance(c, vec3(1.0)));
  if (D.w != 0.0) {
    const vec3 k = vec3(0.57735);
    c = c * cos(D.w) + cross(k, c) * sin(D.w) + k * dot(k, c) * (1.0 - cos(D.w));
  }
  c = mix(vec3(dot(c, vec3(0.299, 0.587, 0.114))), c, 1.0 + D.z);
  c = clamp((c - 0.5) * (1.0 + D.y) + 0.5 + D.x, 0.0, 1.0);
  return vec4(c, t.a * cover);
}

vec3 blendArt(int mode, vec3 below, vec3 art) {
  if (mode == ${BLENDS.multiply}) return below * art;
  if (mode == ${BLENDS.screen}) return 1.0 - (1.0 - below) * (1.0 - art);
  if (mode == ${BLENDS.overlay}) return mix(2.0 * below * art, 1.0 - 2.0 * (1.0 - below) * (1.0 - art), step(0.5, below));
  return art;
}

void applyWrap(inout Wrap w, vec3 px, vec3 py, float viewFacing) {
  vec3 n = normalize(vCarNormal);
  vec3 zones = readZones();
  float body = zones.r;
  if (uWipe.x > 0.5) body *= smoothstep(uWipe.y - 0.004, uWipe.y + 0.004, vCar.x);
  w.flake = 0.0;

  if (body > 0.001) {
    vec3 base = toSrgb(w.color);
    vec4 surface = vec4(w.rough, w.metal, w.coat, w.coatRough);
    float covered = 0.0;
    if (uFilm.w > 0.5) {
      base = uFilm.rgb;
      if (uFilm2.w > 0.5) base = mix(uFilm.rgb, uFilm2.rgb, smoothstep(0.12, 0.72, 1.0 - viewFacing));
      surface = uSurface;
      covered = 1.0;
      w.flake = uTexture.x * body;
      vec2 sheet = abs(n.x) > 0.75 ? vec2(vCar.y, vCar.z) : drape(vCar, 0.0);
      if (uTexture.y > 1.5) {
        float grain = hash3(vec3(floor(sheet.y * 900.0), floor(sheet.x * 7.0), 3.0));
        base *= 0.9 + 0.2 * grain;
        surface.x += (grain - 0.5) * 0.16;
      } else if (uTexture.y > 0.5) {
        // 2x2 twill, 12 mm tows
        vec2 cell = sheet * 80.0;
        vec2 id = floor(cell), f = fract(cell);
        bool warp = mod(id.x + id.y, 4.0) < 2.0;
        float tow = warp ? f.x : f.y;
        float shade = 0.55 + 0.75 * sin(tow * 3.14159) * (warp ? 1.0 : 0.7);
        float fade = clamp(1.6 - fwidth(sheet.x) * 80.0 * 1.6, 0.0, 1.0);
        base *= mix(0.9, shade, fade);
      }
    }
    for (int i = 0; i < ${MAX_LAYERS}; i++) {
      if (i >= uCount) break;
      float strength = facing(i, vCar, n) * uA[i].z;
      if (strength <= 0.001) continue;
      vec2 st = land(i, vCar, n);
      vec4 art;
      // The nose and tail face along X, where a draped sheet would smear. Fold it over instead.
      float fold = int(uA[i].x) == ${MODES.drape} ? smoothstep(0.6, 0.85, abs(n.x)) : 0.0;
      if (fold < 1.0) art = sampleArt(i, st, land(i, vCar + px, n) - st, land(i, vCar + py, n) - st);
      if (fold > 0.0) {
        float e = n.x < 0.0 ? -1.0 : 1.0;
        float z = uC[i].w > 0.5 ? abs(vCar.z) : vCar.z, q = z < 0.0 ? -1.0 : 1.0;
        float back = uC[i].w > 1.5 && vCar.z < 0.0 ? -1.0 : 1.0;
        vec2 a = vec2(back * e * (2.0 + 0.9 - vCar.y), -(z + q * 0.5));
        float m = uC[i].w > 0.5 && vCar.z < 0.0 ? -1.0 : 1.0;
        vec4 end = sampleArt(i, a, vec2(-back * e * px.y, -m * px.z), vec2(-back * e * py.y, -m * py.z));
        art = fold < 1.0 ? mix(art, end, fold) : end;
      }
      float alpha = art.a * strength;
      base = mix(base, blendArt(int(uA[i].w), base, art.rgb), alpha);
      if (uFilm.w > 0.5) {
        // Printed vinyl isn't metallic, except on chrome where the film shows through.
        surface.y = mix(surface.y, surface.y * (uTexture.y > 0.5 || uSurface.x < 0.1 ? 0.6 : 0.2), alpha);
      } else surface = mix(surface, uSurface, alpha);
      covered = max(covered, alpha);
    }
    float amount = body * covered;
    w.color = mix(w.color, toLinear(base), amount);
    w.rough = mix(w.rough, surface.x, amount);
    w.metal = mix(w.metal, surface.y, amount);
    w.coat = mix(w.coat, surface.z, amount);
    w.coatRough = mix(w.coatRough, surface.w, amount);
  }

  if (zones.g > 0.001 && uTint > 0.0) {
    float g = zones.g * uTint;
    w.color = mix(w.color, vec3(0.004), g);
    w.rough = mix(w.rough, 0.05, g);
    w.metal = mix(w.metal, 0.0, g);
    w.coat = mix(w.coat, 1.0, g);
    w.coatRough = mix(w.coatRough, 0.03, g);
  }
  if (zones.b > 0.001 && uRim.w > 0.5) {
    // A generated wheel is one painted disc, so keep its dark gaps between the spokes.
    float spoke = uZone < 0 ? mix(0.06, 1.0, smoothstep(0.004, 0.1, dot(w.color, vec3(0.2126, 0.7152, 0.0722)))) : 1.0;
    w.color = mix(w.color, toLinear(uRim.rgb) * spoke, zones.b);
    w.rough = mix(w.rough, uRimSurface.x, zones.b);
    w.metal = mix(w.metal, uRimSurface.y, zones.b);
    w.coat = mix(w.coat, uRimSurface.z, zones.b);
    w.coatRough = mix(w.coatRough, uRimSurface.w, zones.b);
  }
}
`;

const VARYINGS = 'varying vec3 vCar;\nvarying vec3 vCarNormal;\nvarying vec2 vMaskUv;\n';

/** Clone a glTF material into one that carries the wrap. */
export function wrapMaterial(source, shared, { zone, maskUv }) {
  const material = new THREE.MeshPhysicalMaterial();
  THREE.MeshStandardMaterial.prototype.copy.call(material, source);
  if (source.isMeshPhysicalMaterial) {
    material.clearcoat = source.clearcoat;
    material.clearcoatRoughness = source.clearcoatRoughness;
  }
  material.defines = { STANDARD: '', PHYSICAL: '' };
  const coat = { value: material.clearcoat };
  const coatRough = { value: material.clearcoatRoughness };
  material.clearcoat = 1; // compiles the clearcoat path in; the shader sets the real amount
  const uZone = { value: zone };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared, { uZone, uOwnCoat: coat, uOwnCoatRough: coatRough });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${maskUv === 'uv1' ? 'attribute vec2 uv1;' : ''}\n${VARYINGS}`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\nvCar = position; vCarNormal = normal; vMaskUv = ${maskUv ?? 'vec2(0.0)'};`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uOwnCoat, uOwnCoatRough;\n${WRAP_GLSL}`)
      .replace(
        '#include <clearcoat_normal_fragment_maps>',
        `#include <clearcoat_normal_fragment_maps>
        Wrap wrapped = Wrap(diffuseColor.rgb, roughnessFactor, metalnessFactor, uOwnCoat, uOwnCoatRough, 0.0);
        applyWrap(wrapped, dFdx(vCar), dFdy(vCar), abs(dot(normal, normalize(vViewPosition))));
        diffuseColor.rgb = wrapped.color;
        roughnessFactor = wrapped.rough;
        metalnessFactor = wrapped.metal;
        if (wrapped.flake > 0.0) {
          vec3 cell = floor(vCar * 420.0);
          float near = clamp(1.5 - length(fwidth(vCar)) * 420.0 * 0.5, 0.0, 1.0);
          vec3 jitter = vec3(hash3(cell), hash3(cell + 17.0), hash3(cell + 43.0)) - 0.5;
          normal = normalize(normal + jitter * 0.22 * wrapped.flake * near);
        }
        if (uZone == 2) diffuseColor.a = mix(diffuseColor.a, 0.97, uTint);`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
        material.clearcoat = wrapped.coat;
        material.clearcoatRoughness = clamp(wrapped.coatRough + geometryRoughness, 0.045, 1.0);`,
      )
      .replace(
        '#include <opaque_fragment>',
        `if (uShow > 0.0) {
          vec3 zone = readZones();
          vec3 tone = zone.r * vec3(1.0, 0.45, 0.0) + zone.g * vec3(0.05, 0.3, 0.95) + zone.b * vec3(0.0, 0.5, 0.2);
          float on = max(zone.r, max(zone.g, zone.b));
          outgoingLight = mix(outgoingLight * 0.55, tone * (0.35 + 0.65 * abs(dot(normal, normalize(vViewPosition)))), on * 0.75 * uShow);
        }
        if (uWipe.x > 0.5 && uWipe.z > 0.0) {
          float edge = 1.0 - smoothstep(0.0, 0.05, abs(vCar.x - uWipe.y));
          outgoingLight += edge * uWipe.z * readZones().r;
        }
        #include <opaque_fragment>`,
      );
  };
  material.customProgramCacheKey = () => `wrap-${maskUv}`;
  return material;
}
