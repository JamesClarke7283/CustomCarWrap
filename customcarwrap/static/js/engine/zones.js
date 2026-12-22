// Which parts of the car take the wrap. The mask lives in the model's own UV space:
// red = body, green = glass, blue = rims. Black is left as it came.

import * as THREE from 'three';
import { phone } from '../device.js';

export const ZONES = { body: [1, 0, 0], glass: [0, 1, 0], rims: [0, 0, 1], bare: [0, 0, 0] };
const SIZE = 2048;
export const HISTORY = phone ? 4 : 8; // each step is a full-size mask

const UNWRAP_VERTEX = (uv) => /* glsl */ `
${uv === 'uv1' ? 'attribute vec2 uv1;' : ''}
varying vec3 vP, vN; varying vec2 vUv, vMap;
void main() { vP = position; vN = normal; vMap = uv; vUv = ${uv}; gl_Position = vec4(${uv} * 2.0 - 1.0, 0.0, 1.0); }`;

const QUAD_VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

function flat(options) {
  return new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, side: THREE.DoubleSide, ...options });
}

export class Zones {
  /** @param parts meshes that own mask space: [{mesh, maskUv, zone}] */
  constructor(renderer, parts, meta) {
    this.renderer = renderer;
    this.parts = parts;
    this.meta = meta;
    this.uv = parts[0]?.maskUv ?? 'uv';
    this.camera = new THREE.Camera();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene().add(this.quad);
    this.flatScene = new THREE.Scene();
    this.proxies = parts.map(({ mesh }) => {
      const proxy = new THREE.Mesh(mesh.geometry);
      proxy.frustumCulled = false;
      this.flatScene.add(proxy);
      return proxy;
    });
    const target = () =>
      new THREE.WebGLRenderTarget(SIZE, SIZE, { depthBuffer: false, generateMipmaps: false });
    this.raw = target();
    this.shown = target();
    this.covered = target();
    this.past = [];
    this.future = [];
    this.spare = [];
    this.makeTarget = target;

    this.brush = flat({
      transparent: true,
      vertexShader: UNWRAP_VERTEX(this.uv),
      fragmentShader: /* glsl */ `
        uniform vec3 a, b, facing, color; uniform float radius; uniform bool mirror;
        varying vec3 vP, vN;
        float stroke(vec3 p, vec3 n) {
          vec3 ab = b - a;
          float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-9), 0.0, 1.0);
          return (1.0 - smoothstep(radius * 0.93, radius, distance(p, a + ab * t))) * step(-0.1, dot(n, facing));
        }
        void main() {
          float k = stroke(vP, vN);
          vec3 f = vec3(1.0, 1.0, -1.0);
          if (mirror) k = max(k, stroke(vP * f, vN * f));
          if (k <= 0.0) discard;
          gl_FragColor = vec4(color, k);
        }`,
      uniforms: {
        a: { value: new THREE.Vector3() }, b: { value: new THREE.Vector3() },
        facing: { value: new THREE.Vector3() }, color: { value: new THREE.Vector3() },
        radius: { value: 0.1 }, mirror: { value: true },
      },
    });
    this.solid = flat({
      vertexShader: UNWRAP_VERTEX(this.uv),
      fragmentShader: 'uniform vec3 color; void main() { gl_FragColor = vec4(color, 1.0); }',
      uniforms: { color: { value: new THREE.Vector3() } },
    });
    this.copy = flat({
      vertexShader: QUAD_VERTEX,
      fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.0); }',
      uniforms: { map: { value: null } },
    });
    // Bleed each UV island outwards a few texels so bilinear filtering never picks up a gap.
    this.grow = flat({
      vertexShader: QUAD_VERTEX,
      fragmentShader: /* glsl */ `
        uniform sampler2D map, covered; varying vec2 vUv;
        void main() {
          vec4 here = texture2D(map, vUv);
          if (texture2D(covered, vUv).r < 0.5) {
            for (int r = 1; r <= 3; r++) for (int k = 0; k < 8; k++) {
              float t = float(k) * 0.785398;
              vec2 at = vUv + round(vec2(cos(t), sin(t)) * float(r)) / ${SIZE}.0;
              if (texture2D(covered, at).r > 0.5) { gl_FragColor = vec4(texture2D(map, at).rgb, 1.0); return; }
            }
          }
          gl_FragColor = vec4(here.rgb, 1.0);
        }`,
      uniforms: { map: { value: null }, covered: { value: this.covered.texture } },
    });
    this.detector = flat({
      vertexShader: UNWRAP_VERTEX(this.uv),
      fragmentShader: /* glsl */ `
        uniform sampler2D map, packed; uniform bool hasPacked;
        uniform vec3 paint; uniform vec2 surface, door; uniform float tolerance, top, half_; uniform vec4 wheels[2];
        varying vec3 vP, vN; varying vec2 vMap;
        vec3 lab(vec3 c) {
          vec3 x = mat3(0.4124, 0.2126, 0.0193, 0.3576, 0.7152, 0.1192, 0.1805, 0.0722, 0.9505) * c / vec3(0.9505, 1.0, 1.089);
          vec3 f = mix(7.787 * x + 0.13793, pow(max(x, 0.0), vec3(1.0 / 3.0)), step(0.008856, x));
          return vec3(1.16 * f.y - 0.16, 5.0 * (f.x - f.y), 2.0 * (f.y - f.z));
        }
        void main() {
          vec3 c = texture2D(map, vMap).rgb;
          vec2 finish = hasPacked ? texture2D(packed, vMap).gb : vec2(0.3, 0.0);
          float rough = finish.x;
          vec3 n = normalize(vN);
          vec3 d = lab(c) - lab(paint);
          float chroma = length(lab(paint).yz);
          // Colourful paint is told apart by hue; white, grey and black only by lightness.
          float apart = length(vec3(d.x * mix(0.9, 0.45, smoothstep(0.05, 0.3, chroma)), d.yz * 1.3));
          float light = dot(c, vec3(0.2126, 0.7152, 0.0722));
          float wheel = 9.0;
          for (int i = 0; i < 2; i++) wheel = min(wheel, distance(vP.xy, wheels[i].xy) / wheels[i].z);
          bool outer = abs(vP.z) > wheels[0].w;
          bool floorPan = n.y < -0.7 && vP.y < top * 0.28;
          bool roof = n.y > 0.94 && vP.y > top * 0.88;
          bool mirror = abs(vP.z) > half_ * 0.95;
          // The same hue in deep shade is still paint, if the finish agrees.
          vec2 hue = lab(c).yz, own = lab(paint).yz;
          bool shaded = hasPacked && light < 0.07 && chroma > 0.1 && length(hue) > 0.05 && abs(finish.x - surface.x) < 0.12 && abs(finish.y - surface.y) < 0.16
            && dot(normalize(hue), normalize(own)) > 0.9 && vP.y < top * 0.68;
          // Generated paint can run from navy on the doors to bright blue on the roof. Its hue holds.
          bool sameHue = chroma > 0.15 && length(hue) > max(0.12, chroma * 0.4) && dot(normalize(hue), normalize(own)) > 0.94;
          bool colourMatch = (apart < tolerance && rough < 0.66) || shaded || sameHue;
          // A pale streak with the paint's own finish is a reflection baked into it. Lamps share
          // that finish, so leave the headlights to colour alone; tail lights are too red to match.
          bool streak = hasPacked && abs(finish.x - surface.x) < 0.11 && abs(finish.y - surface.y) < 0.14
            && light > 0.1 && length(lab(c).yz) < 0.3 && vP.y < top * 0.68 && (vP.x < 1.72 || vP.y < top * 0.4);
          bool aboveBelt = vP.y > top * 0.66 && !roof && !mirror && abs(vP.x) < 2.0;
          // Black paint, black glass and a black grille share a colour. Around the windows and on the
          // nose, only count what also has the same finish as the doors.
          bool black = hasPacked && chroma < 0.1 && lab(paint).x < 0.2;
          bool lid = n.y > 0.9 && vP.y < top * 0.8;
          bool nose = vP.x > 1.8 && n.x > 0.4 && vP.y < top * 0.66;
          if (black && ((aboveBelt && !lid) || nose)) {
            colourMatch = apart < tolerance * 0.6 && abs(finish.x - door.x) < 0.06 && abs(finish.y - door.y) < 0.1;
            streak = false;
          }
          vec3 zone = vec3(0.0);
          bool rubber = light < 0.02 && rough > 0.7;
          // Judged against this car's paint, because some models give glass a mirror finish.
          bool glassy = hasPacked && rough < 0.14 && surface.x - rough > 0.08 && vP.y > top * 0.6 && !roof && apart > tolerance * 0.6;
          if (wheel < 0.92 && outer) { if (!rubber && (wheel < 0.76 || light > 0.03) && abs(n.z) > 0.15) zone.b = 1.0; }
          else if (glassy) zone.g = 1.0;
          else if ((colourMatch || streak) && !floorPan) zone.r = 1.0;
          else if (aboveBelt) zone.g = 1.0;
          gl_FragColor = vec4(zone, 1.0);
        }`,
      uniforms: {
        map: { value: null }, packed: { value: null }, hasPacked: { value: false },
        paint: { value: new THREE.Color() }, tolerance: { value: 0.3 }, top: { value: 1 }, half_: { value: 1 },
        surface: { value: new THREE.Vector2() }, door: { value: new THREE.Vector2() },
        wheels: { value: [new THREE.Vector4(), new THREE.Vector4()] },
      },
    });
    // Blur inside each island. The wrap cuts at 50%, so this turns stair-steps into a clean line.
    this.soften = flat({
      vertexShader: QUAD_VERTEX,
      fragmentShader: /* glsl */ `
        uniform sampler2D map, covered; varying vec2 vUv;
        void main() {
          vec3 sum = vec3(0.0); float total = 0.0;
          for (int y = -4; y <= 4; y++) for (int x = -4; x <= 4; x++) {
            vec2 at = vUv + vec2(x, y) / ${SIZE}.0;
            float w = exp(-float(x * x + y * y) / 9.0) * step(0.5, texture2D(covered, at).r);
            sum += texture2D(map, at).rgb * w; total += w;
          }
          gl_FragColor = vec4(sum / max(total, 1e-5), 1.0);
        }`,
      uniforms: { map: { value: null }, covered: { value: this.covered.texture } },
    });
    // Drop specks and fill pinholes: a 7x7 majority vote inside each island.
    this.tidy = flat({
      vertexShader: QUAD_VERTEX,
      fragmentShader: /* glsl */ `
        uniform sampler2D map, covered; varying vec2 vUv;
        void main() {
          vec3 votes = vec3(0.0); float seen = 0.0;
          for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) {
            vec2 at = vUv + vec2(x, y) / ${SIZE}.0;
            float c = step(0.5, texture2D(covered, at).r);
            votes += texture2D(map, at).rgb * c; seen += c;
          }
          gl_FragColor = vec4(step(vec3(0.5), votes / max(seen, 1.0)), 1.0);
        }`,
      uniforms: { map: { value: null }, covered: { value: this.covered.texture } },
    });

    this.solid.uniforms.color.value.set(1, 1, 1);
    this.clear(this.covered);
    this.drawParts(this.solid, this.covered);
    this.clear(this.raw);
  }

  get texture() {
    return this.shown.texture;
  }

  run(scene, target) {
    const { renderer } = this;
    const before = renderer.getRenderTarget();
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    renderer.render(scene, this.camera);
    renderer.setRenderTarget(before);
    renderer.autoClear = auto;
  }

  clear(target) {
    const { renderer } = this;
    const before = renderer.getRenderTarget();
    const color = renderer.getClearColor(new THREE.Color());
    const alpha = renderer.getClearAlpha();
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    renderer.setClearColor(color, alpha);
    renderer.setRenderTarget(before);
  }

  drawParts(material, target, only) {
    this.proxies.forEach((proxy, i) => {
      proxy.visible = only === undefined || only === i;
      proxy.material = material;
    });
    this.run(this.flatScene, target);
  }

  drawQuad(material, source, target) {
    material.uniforms.map.value = source;
    this.quad.material = material;
    this.run(this.quadScene, target);
  }

  /** quick skips edge smoothing, which is too slow to repeat for every brush dab. */
  publish(quick = false) {
    if (quick) return this.drawQuad(this.grow, this.raw.texture, this.shown);
    const soft = this.spare.pop() ?? this.makeTarget();
    this.drawQuad(this.soften, this.raw.texture, soft);
    this.drawQuad(this.grow, soft.texture, this.shown);
    this.spare.push(soft);
  }

  isBody(uv) {
    const at = (v) => Math.min(SIZE - 1, Math.max(0, Math.floor(v * SIZE)));
    const pixel = new Uint8Array(4);
    this.renderer.readRenderTargetPixels(this.raw, at(uv.x), at(uv.y), 1, 1, pixel);
    return pixel[0] > 127;
  }

  // --- history -----------------------------------------------------------------

  snapshot() {
    const target = this.spare.pop() ?? this.makeTarget();
    this.drawQuad(this.copy, this.raw.texture, target);
    return target;
  }

  /** Call before an edit that should be undoable. */
  remember() {
    this.past.push(this.snapshot());
    if (this.past.length > HISTORY) this.spare.push(this.past.shift());
    this.spare.push(...this.future.splice(0));
  }

  step(from, to) {
    if (!from.length) return false;
    to.push(this.snapshot());
    const target = from.pop();
    this.drawQuad(this.copy, target.texture, this.raw);
    this.spare.push(target);
    this.publish();
    return true;
  }

  undo() { return this.step(this.past, this.future); }
  redo() { return this.step(this.future, this.past); }

  // --- edits -------------------------------------------------------------------

  paint(zone, from, to, facing, radius, mirror) {
    const u = this.brush.uniforms;
    u.a.value.copy(from);
    u.b.value.copy(to);
    u.facing.value.copy(facing);
    u.color.value.fromArray(ZONES[zone]);
    u.radius.value = radius;
    u.mirror.value = mirror;
    this.drawParts(this.brush, this.raw);
    this.publish(true);
  }

  /** Fill a set of triangles of one part. */
  fill(zone, part, triangles) {
    const source = this.parts[part].mesh.geometry;
    const index = source.index;
    const picked = new Uint32Array(triangles.length * 3);
    triangles.forEach((t, i) => {
      for (let k = 0; k < 3; k++) picked[i * 3 + k] = index ? index.getX(t * 3 + k) : t * 3 + k;
    });
    const subset = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(source.attributes)) subset.setAttribute(name, attribute);
    subset.setIndex(new THREE.BufferAttribute(picked, 1));
    const proxy = this.proxies[part];
    proxy.geometry = subset;
    this.solid.uniforms.color.value.fromArray(ZONES[zone]);
    this.drawParts(this.solid, this.raw, part);
    proxy.geometry = source;
    subset.index = null;
    this.publish();
  }

  /** Guess every zone. Returns after publishing. */
  detect({ paint, tolerance }) {
    this.clear(this.raw);
    this.parts.forEach(({ mesh, zone }, i) => {
      if (zone !== undefined) {
        this.solid.uniforms.color.value.fromArray(ZONES[zone]);
        this.drawParts(this.solid, this.raw, i);
        return;
      }
      const u = this.detector.uniforms;
      const { size, wheels } = this.meta;
      u.map.value = mesh.material.map;
      u.packed.value = mesh.material.roughnessMap;
      u.hasPacked.value = Boolean(mesh.material.roughnessMap);
      u.paint.value.set(paint);
      u.tolerance.value = tolerance;
      u.top.value = size[1] * 4.5;
      u.half_.value = size[2] * 4.5 * 0.5;
      u.surface.value.fromArray(this.meta.surface ?? [9, 9]);
      u.door.value.fromArray(this.meta.door ?? this.meta.surface ?? [9, 9]);
      [0, 1].forEach((k) => {
        const w = wheels[k];
        if (w) u.wheels.value[k].set(w.x * 4.5, w.y * 4.5, w.r * 4.5, size[2] * 4.5 * 0.22);
        else u.wheels.value[k].set(99, 99, 1, 0);
      });
      const rough = this.spare.pop() ?? this.makeTarget();
      this.clear(rough);
      this.drawParts(this.detector, rough, i);
      this.drawQuad(this.tidy, rough.texture, this.raw);
      this.drawQuad(this.tidy, this.raw.texture, rough);
      this.drawQuad(this.copy, rough.texture, this.raw);
      this.spare.push(rough);
    });
    this.publish();
  }

  // --- saving ------------------------------------------------------------------

  async toBlob() {
    const pixels = new Uint8Array(SIZE * SIZE * 4);
    this.renderer.readRenderTargetPixels(this.raw, 0, 0, SIZE, SIZE, pixels);
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
    const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE });
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), SIZE, SIZE), 0, 0);
    return new Promise((done) => canvas.toBlob(done, 'image/png'));
  }

  async load(url) {
    const texture = await new THREE.TextureLoader().loadAsync(url);
    texture.flipY = false;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    this.drawQuad(this.copy, texture, this.raw);
    texture.dispose();
    this.publish();
  }

  dispose() {
    for (const t of [this.raw, this.shown, this.covered, ...this.past, ...this.future, ...this.spare]) t.dispose();
  }
}
