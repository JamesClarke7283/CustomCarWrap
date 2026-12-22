// Loads a car, straightens it into car space, and connects its materials to the wrap.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ArtStore } from './art-store.js';
import { BLENDS, FINISHES, FOLDS, MODES, TILES, createUniforms, wrapMaterial } from './shader.js';
import { Zones } from './zones.js';

export const LENGTH = 4.5;
const RAD = Math.PI / 180;
const STEP = 0.05;

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

export class Car {
  static async load(stage, url, meta, { sample = false, onProgress } = {}) {
    const gltf = await new GLTFLoader().loadAsync(url, onProgress);
    return new Car(stage, gltf.scene, meta, sample);
  }

  constructor(stage, source, meta, sample) {
    this.stage = stage;
    this.meta = meta;
    this.sample = sample;
    this.uniforms = createUniforms();
    this.art = new ArtStore(stage.renderer.capabilities.getMaxAnisotropy());
    this.uniforms.uArt.value = this.art.texture;
    this.group = new THREE.Group();
    this.meshes = [];

    const place = new THREE.Matrix4().makeScale(LENGTH, LENGTH, LENGTH)
      .multiply(new THREE.Matrix4().fromArray(meta.matrix));
    source.updateMatrixWorld(true);
    const parts = [];
    source.traverse((node) => {
      if (!node.isMesh) return;
      const geometry = node.geometry.clone();
      geometry.applyMatrix4(new THREE.Matrix4().multiplyMatrices(place, node.matrixWorld));
      const role = this.role(node, geometry);
      const mesh = new THREE.Mesh(geometry, wrapMaterial(node.material, this.uniforms, role));
      mesh.userData.role = role;
      if (role.glass) {
        Object.assign(mesh.material, { transparent: true, opacity: 0.42, transmission: 0, roughness: 0.04 });
        mesh.material.color.set(0x0c1114);
        mesh.renderOrder = 2;
      }
      mesh.castShadow = true;
      mesh.receiveShadow = !role.glass;
      this.meshes.push(mesh);
      this.group.add(mesh);
      if (role.zone < 0) {
        mesh.userData.part = parts.length;
        parts.push({ mesh, maskUv: role.maskUv, zone: role.starts });
      }
    });
    this.zones = new Zones(stage.renderer, parts, meta);
    this.uniforms.uMask.value = this.zones.texture;
    stage.scene.add(this.group);
    stage.footprint(meta.size);
    stage.shadows();
  }

  /** The sample car has named parts; a generated one is a single skin that relies on the mask. */
  role(node, geometry) {
    if (!this.sample) return { zone: -1, maskUv: 'uv' };
    const material = node.material.name;
    if (geometry.attributes.uv1) {
      if (material.startsWith('Glass')) return { zone: -1, maskUv: 'uv1', starts: 'glass', glass: true };
      return { zone: -1, maskUv: 'uv1', starts: material.startsWith('Paint 1') ? 'body' : 'bare' };
    }
    return { zone: material.startsWith('Rim') ? 3 : 0 };
  }

  /** Swap nose and tail, for cars whose direction was guessed wrong. */
  turn() {
    this.meta = { ...this.meta, wheels: this.meta.wheels.map((w) => ({ ...w, x: -w.x })) };
    this.zones.meta = this.meta;
    this.outline = this.bonnet = null;
    for (const mesh of this.meshes) {
      mesh.geometry.rotateY(Math.PI);
      mesh.geometry.computeBoundingSphere();
      delete mesh.userData.links;
    }
    this.stage.shadows();
  }

  detect(options) {
    this.zones.detect(options);
    if (this.sample) this.coverInsert();
    this.stage.invalidate();
  }

  /** The sample car has a bare carbon panel in its hood. Wrap it, or artwork there has a hole. */
  coverInsert() {
    const mesh = this.meshes.find((m) => m.material.name.startsWith('Paint 2'));
    if (!mesh) return;
    const { index, attributes: { position: p } } = mesh.geometry;
    const triangles = [];
    for (let t = 0; t < index.count / 3; t++) {
      const v = [0, 1, 2].map((k) => index.getX(t * 3 + k));
      const mean = (get) => (get(v[0]) + get(v[1]) + get(v[2])) / 3;
      if (mean((i) => p.getX(i)) > 1.35 && mean((i) => p.getY(i)) > 0.7 && Math.abs(mean((i) => p.getZ(i))) < 0.8) triangles.push(t);
    }
    this.zones.fill('body', mesh.userData.part, triangles);
  }

  /** Whether film goes on the surface under a hit, as opposed to glass, rubber or trim. */
  takesFilm(hit) {
    if (hit.mesh.userData.part === undefined) return false;
    return this.zones.isBody(this.zones.uv === 'uv1' ? hit.uv1 : hit.uv);
  }

  get halfWidth() { return this.meta.size[2] * LENGTH * 0.44; }
  get height() { return this.meta.size[1] * LENGTH; }

  /** Highest point along the centreline, in 5 cm steps from tail to nose. */
  get topline() {
    if (this.outline) return this.outline;
    const tops = new Float32Array(Math.ceil(LENGTH / STEP) + 1);
    for (const { geometry: { attributes: { position } } } of this.meshes) {
      for (let i = 0; i < position.count; i++) {
        if (Math.abs(position.getZ(i)) > 0.3) continue;
        const k = Math.round((position.getX(i) + LENGTH / 2) / STEP);
        if (k >= 0 && k < tops.length) tops[k] = Math.max(tops[k], position.getY(i));
      }
    }
    for (let k = 1; k < tops.length; k++) tops[k] ||= tops[k - 1];
    return (this.outline = tops);
  }

  topAt(x) {
    const tops = this.topline;
    return tops[Math.min(tops.length - 1, Math.max(0, Math.round((x + LENGTH / 2) / STEP)))];
  }

  /** A flat sheet fitted to the hood: its middle, the way it faces, and its size. */
  get hood() {
    if (this.bonnet) return this.bonnet;
    const slope = (x) => (this.topAt(x - 0.15) - this.topAt(x + 0.15)) / 0.3;
    // From the nose backwards: the bumper curves over into the hood, which ends at the windscreen.
    let front = 2.1;
    while (front > 1.6 && slope(front) > 0.6) front -= STEP;
    let back = front - 0.45;
    while (back > 0.3 && slope(back) < 0.36) back -= STEP;
    const xs = [];
    for (let x = back; x <= front; x += STEP) xs.push(x);
    const mean = (f) => xs.reduce((sum, x) => sum + f(x), 0) / xs.length;
    const x = mean((v) => v), y = mean((v) => this.topAt(v));
    const fall = -mean((v) => (v - x) * (this.topAt(v) - y)) / mean((v) => (v - x) ** 2);
    const normal = new THREE.Vector3(fall, 1, 0).normalize().toArray();
    return (this.bonnet = { at: [x, y, 0], normal, edge: back - 0.15, length: front - back, width: this.halfWidth * 1.6 });
  }

  /** Which way the bodywork faces around a point, ignoring small dents and creases. */
  calmNormal({ point, normal }, radius = 0.22) {
    const sum = normal.clone(), n = new THREE.Vector3();
    for (const { geometry: { attributes } } of this.meshes) {
      const p = attributes.position.array, q = attributes.normal.array;
      for (let i = 0; i < p.length; i += 3) {
        const dx = p[i] - point.x, dy = p[i + 1] - point.y, dz = p[i + 2] - point.z;
        if (Math.abs(dx) > radius || Math.abs(dy) > radius || Math.abs(dz) > radius) continue;
        const near = 1 - (dx * dx + dy * dy + dz * dz) / (radius * radius);
        if (near <= 0 || n.set(q[i], q[i + 1], q[i + 2]).dot(normal) < 0.5) continue;
        sum.addScaledVector(n, near);
      }
    }
    return sum.normalize();
  }

  /** Push a design into the shader. Artwork must already be in the store. */
  apply(design) {
    const u = this.uniforms;
    const { film, layers, glass, wheels } = design;
    const finish = FINISHES[film.finish] ?? FINISHES.gloss;
    u.uFilm.value.set(...rgb(film.color), film.on ? 1 : 0);
    u.uFilm2.value.set(...rgb(film.color2), film.finish === 'shift' ? 1 : 0);
    u.uSurface.value.set(...finish.surface);
    u.uTexture.value.set(finish.flake, finish.weave);
    u.uTint.value = glass.tint;
    const rim = FINISHES[wheels.finish] ?? FINISHES.gloss;
    u.uRim.value.set(...rgb(wheels.color), wheels.on ? 1 : 0);
    u.uRimSurface.value.set(...rim.surface);

    let count = 0;
    for (const layer of layers) {
      const slot = this.art.slot(layer.id);
      if (layer.hidden || slot === undefined) continue;
      const i = count++;
      const angle = layer.rotate * RAD;
      u.uA.value[i].set(MODES[layer.mode], TILES[layer.tile], layer.opacity, BLENDS[layer.blend]);
      u.uB.value[i].set(layer.x, layer.y, layer.w, layer.w / layer.aspect);
      u.uC.value[i].set(Math.cos(angle), Math.sin(angle), 0.86 - layer.reach * 0.84,
        layer.mode === 'drape' ? FOLDS[layer.fold] : layer.mode === 'hood' ? this.hood.edge : Number(layer.readable));
      u.uD.value[i].set(layer.brightness, layer.contrast, layer.saturation, layer.hue * RAD);
      const side = layer.mode === 'spot' ? (layer.both ? 1 : 0) : { both: 0, right: 1, left: 2 }[layer.side];
      u.uE.value[i].set(layer.knockout, slot, side, layer.flip ? 1 : 0);
      if (layer.mode === 'spot') u.uM.value[i].copy(spotMatrix(layer.spot));
      if (layer.mode === 'hood') u.uM.value[i].copy(spotMatrix(this.hood));
    }
    u.uCount.value = count;
    u.uArt.value = this.art.texture;
    this.stage.invalidate();
  }

  /** Slide the film on from nose to tail. */
  reveal(duration = 1100) {
    const wipe = this.uniforms.uWipe.value;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    cancelAnimationFrame(this.sweep);
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const k = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
      wipe.set(t < 1 ? 1 : 0, 2.35 - 4.7 * k, 0.9);
      this.stage.invalidate();
      if (t < 1) this.sweep = requestAnimationFrame(step);
    };
    step(start);
  }

  /** Before/after split. null switches it off. */
  compare(x) {
    cancelAnimationFrame(this.sweep);
    this.uniforms.uWipe.value.set(x === null ? 0 : 1, x ?? 0, 0);
    this.stage.invalidate();
  }

  showZones(on) {
    this.uniforms.uShow.value = on ? 1 : 0;
    this.stage.invalidate();
  }

  hit(ray) {
    const [first] = ray.intersectObjects(this.meshes, false);
    if (!first) return null;
    return {
      point: first.point, normal: first.normal ?? first.face.normal.clone(),
      mesh: first.object, face: first.faceIndex, uv: first.uv, uv1: first.uv1,
    };
  }

  /** Colour of the original texture under a hit, for the paint eyedropper. */
  colourAt(hit) {
    const { map } = hit.mesh.material;
    if (!map || !hit.uv) return null;
    const { data, width, height } = pixelsOf(map);
    const x = Math.min(width - 1, Math.floor(THREE.MathUtils.euclideanModulo(hit.uv.x, 1) * width));
    const y = Math.min(height - 1, Math.floor(THREE.MathUtils.euclideanModulo(hit.uv.y, 1) * height));
    const sum = [0, 0, 0];
    let n = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const at = (Math.min(height - 1, Math.max(0, y + dy)) * width + Math.min(width - 1, Math.max(0, x + dx))) * 4;
      sum.forEach((_, k) => { sum[k] += data[at + k]; });
      n++;
    }
    return `#${sum.map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join('')}`;
  }

  /** Grow a selection from one triangle across smooth, similarly coloured neighbours. */
  panelAt(hit) {
    const mesh = hit.mesh;
    if (mesh.userData.part === undefined) return null;
    const links = (mesh.userData.links ??= linkFaces(mesh));
    const { next, normals, colours } = links;
    const seen = new Uint8Array(normals.length / 3);
    const picked = [hit.face];
    seen[hit.face] = 1;
    const seed = colours && colours.subarray(hit.face * 3, hit.face * 3 + 3);
    for (let head = 0; head < picked.length; head++) {
      const f = picked[head];
      for (let k = 0; k < 3; k++) {
        const g = next[f * 3 + k];
        if (g < 0 || seen[g]) continue;
        const dot = normals[f * 3] * normals[g * 3] + normals[f * 3 + 1] * normals[g * 3 + 1] + normals[f * 3 + 2] * normals[g * 3 + 2];
        if (dot < 0.8) continue;
        if (seed) {
          const away = Math.hypot(colours[g * 3] - seed[0], colours[g * 3 + 1] - seed[1], colours[g * 3 + 2] - seed[2]);
          if (away > 0.2) continue;
        }
        seen[g] = 1;
        picked.push(g);
      }
    }
    return { part: mesh.userData.part, triangles: picked };
  }

  dispose() {
    this.stage.scene.remove(this.group);
    for (const mesh of this.meshes) { mesh.geometry.dispose(); mesh.material.dispose(); }
    this.zones.dispose();
    this.art.dispose();
  }
}

/** World to sticker space: x right, y up, z out of the surface. */
export function spotMatrix({ at, normal }) {
  const z = new THREE.Vector3(...normal).normalize();
  // Upright on the sides. On flat panels it reads from the nearer end of the car, and the change
  // from one to the other is gradual so a sticker never snaps round while it's being dragged.
  const flat = THREE.MathUtils.smoothstep(z.y, 0.55, 0.9);
  const guide = new THREE.Vector3(at[0] < -1.2 || z.x < -0.35 ? flat : -flat, 1 - flat, 0);
  const x = guide.clone().cross(z).normalize();
  const y = z.clone().cross(x);
  return new THREE.Matrix4().makeBasis(x, y, z).setPosition(...at).invert();
}

const pixelCache = new WeakMap();
function pixelsOf(texture) {
  let found = pixelCache.get(texture);
  if (!found) {
    const image = texture.image;
    const c = Object.assign(document.createElement('canvas'), { width: 1024, height: 1024 });
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, 1024, 1024);
    found = ctx.getImageData(0, 0, 1024, 1024);
    pixelCache.set(texture, found);
  }
  return found;
}

function linkFaces(mesh) {
  const { index, attributes: { position, uv } } = mesh.geometry;
  const faces = (index ? index.count : position.count) / 3;
  const corner = (i) => (index ? index.getX(i) : i);
  // Vertices are split along UV seams, so weld by position first.
  const ids = new Map();
  const welded = new Uint32Array(position.count);
  for (let i = 0; i < position.count; i++) {
    const key = `${Math.round(position.getX(i) * 8000)},${Math.round(position.getY(i) * 8000)},${Math.round(position.getZ(i) * 8000)}`;
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    welded[i] = id;
  }
  const next = new Int32Array(faces * 3).fill(-1);
  const normals = new Float32Array(faces * 3);
  const edges = new Map();
  const [a, b, c] = [0, 1, 2].map(() => new THREE.Vector3());
  const map = mesh.material.map && pixelsOf(mesh.material.map);
  const colours = map && new Float32Array(faces * 3);
  for (let f = 0; f < faces; f++) {
    const v = [0, 1, 2].map((k) => corner(f * 3 + k));
    [a, b, c].forEach((p, k) => p.fromBufferAttribute(position, v[k]));
    b.sub(a);
    c.sub(a);
    b.cross(c).normalize().toArray(normals, f * 3);
    if (map) {
      const s = (uv.getX(v[0]) + uv.getX(v[1]) + uv.getX(v[2])) / 3;
      const t = (uv.getY(v[0]) + uv.getY(v[1]) + uv.getY(v[2])) / 3;
      const at = (Math.min(1023, Math.floor(t * 1024)) * 1024 + Math.min(1023, Math.floor(s * 1024))) * 4;
      for (let k = 0; k < 3; k++) colours[f * 3 + k] = map.data[at + k] / 255;
    }
    for (let k = 0; k < 3; k++) {
      const [p, q] = [welded[v[k]], welded[v[(k + 1) % 3]]];
      const key = p < q ? p * 4194304 + q : q * 4194304 + p;
      const other = edges.get(key);
      if (other === undefined) edges.set(key, f * 3 + k);
      else {
        next[f * 3 + k] = Math.floor(other / 3);
        next[other] = f;
      }
    }
  }
  return { next, normals, colours };
}
