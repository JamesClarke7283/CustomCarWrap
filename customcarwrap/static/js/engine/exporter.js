// Pictures, proof sheets, turntable video and a GLB with the wrap baked in.

import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { phone } from '../device.js';
import { WRAP_GLSL } from './shader.js';
import { paintBackdrop } from './stage.js';

export function save(blob, name) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

const png = (canvas) => new Promise((done) => canvas.toBlob(done, 'image/png'));

export async function picture(stage, { clear, large }) {
  const width = large ? 3840 : 1920;
  const height = Math.round(width / Math.max(1, Math.min(2.2, stage.camera.aspect)));
  return png(stage.capture(width, height, { background: !clear }));
}

export async function proofSheet(stage, { title, lines }) {
  const W = 2400, H = 1520, half = W / 2, tall = 560;
  const sheet = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  const camera = stage.camera, kept = camera.position.clone();
  const spots = [['Right', 'right', 0, 170], ['Left', 'left', half, 170], ['Front', 'front', 0, 190 + tall], ['Rear', 'rear', half, 190 + tall]];
  await document.fonts.load('800 60px "Anybody"');
  ctx.fillStyle = '#14202a';
  ctx.fontStretch = 'ultra-expanded';
  ctx.font = '800 60px "Anybody"';
  ctx.fillText(title, 50, 105, W - 100);
  ctx.fontStretch = 'normal';
  for (const [label, view, x, y] of spots) {
    stage.view(view, true);
    camera.position.sub(stage.controls.target).multiplyScalar(0.66).add(stage.controls.target);
    camera.lookAt(stage.controls.target);
    ctx.drawImage(stage.capture(half - 20, tall), x + 10, y);
    ctx.font = '600 28px "Instrument Sans"';
    ctx.fillStyle = '#14202a';
    ctx.fillText(label, x + 34, y + 46);
  }
  camera.position.copy(kept);
  stage.controls.update();
  ctx.font = '400 30px "Instrument Sans"';
  lines.forEach((line, i) => ctx.fillText(line, 50 + (i % 2) * half, 215 + tall * 2 + 60 + Math.floor(i / 2) * 52, half - 90));
  return png(sheet);
}

export async function turntable(stage, onProgress) {
  const type = ['video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
  if (!type) throw new Error("This browser can't record video. Try Chrome, Edge or Firefox.");
  const seconds = 8;
  const back = Object.assign(document.createElement('canvas'), { width: 8, height: 256 });
  paintBackdrop(back.getContext('2d'), 8, 256, stage.roomName);
  const texture = new THREE.CanvasTexture(back);
  texture.colorSpace = THREE.SRGBColorSpace;
  stage.scene.background = texture;
  const kept = stage.camera.position.clone();
  const from = new THREE.Spherical().setFromVector3(kept.clone().sub(stage.controls.target));
  const chunks = [];
  const recorder = new MediaRecorder(stage.canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 12_000_000 });
  recorder.ondataavailable = (e) => chunks.push(e.data);
  stage.paused = true;
  stage.controls.enabled = false;
  try {
    recorder.start();
    const start = performance.now();
    await new Promise((done) => {
      const step = (now) => {
        const t = Math.min(1, (now - start) / 1000 / seconds);
        const s = from.clone();
        s.theta += t * Math.PI * 2;
        stage.camera.position.setFromSpherical(s).add(stage.controls.target);
        stage.camera.lookAt(stage.controls.target);
        stage.draw();
        onProgress(t);
        if (t < 1) requestAnimationFrame(step);
        else done();
      };
      requestAnimationFrame(step);
    });
    await new Promise((done) => { recorder.onstop = done; recorder.stop(); });
  } finally {
    stage.paused = false;
    stage.controls.enabled = true;
    stage.scene.background = null;
    texture.dispose();
    stage.camera.position.copy(kept);
    stage.controls.update();
    stage.invalidate();
  }
  return { blob: new Blob(chunks, { type }), extension: type.includes('mp4') ? 'mp4' : 'webm' };
}

const FLAT = { depthTest: false, depthWrite: false, side: THREE.DoubleSide };

function bake(car, renderer, mesh, uniforms, size, output) {
  const { maskUv, zone } = mesh.userData.role;
  const m = mesh.material;
  const target = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false });
  const grown = target.clone();
  const material = new THREE.ShaderMaterial({
    ...FLAT,
    uniforms: {
      ...uniforms, uZone: { value: zone }, map: { value: m.map }, packed: { value: m.roughnessMap },
      hasMap: { value: !!m.map }, hasPacked: { value: !!m.roughnessMap }, tone: { value: m.color },
      base: { value: new THREE.Vector2(m.roughness, m.metalness) }, output1: { value: output },
    },
    vertexShader: `${maskUv === 'uv1' ? 'attribute vec2 uv1;' : ''} varying vec3 vCar, vCarNormal; varying vec2 vMaskUv, vMap;
      void main() { vCar = position; vCarNormal = normal; vMaskUv = ${maskUv}; vMap = uv; gl_Position = vec4(${maskUv} * 2.0 - 1.0, 0.0, 1.0); }`,
    fragmentShader: `uniform sampler2D map, packed; uniform bool hasMap, hasPacked; uniform vec3 tone; uniform vec2 base; uniform int output1; varying vec2 vMap;
      ${WRAP_GLSL}
      void main() {
        vec3 c = tone; if (hasMap) c *= texture2D(map, vMap).rgb;
        vec2 rm = base; if (hasPacked) rm *= texture2D(packed, vMap).gb;
        Wrap w = Wrap(c, rm.x, rm.y, 0.0, 0.5, 0.0);
        applyWrap(w, dFdx(vCar), dFdy(vCar), 1.0);
        gl_FragColor = output1 == 0 ? vec4(toSrgb(w.color), 1.0) : vec4(1.0, mix(w.rough, max(0.12, w.coatRough), w.coat), w.metal, 1.0);
      }`,
  });
  const grow = new THREE.ShaderMaterial({
    ...FLAT, uniforms: { map: { value: target.texture } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D map; varying vec2 vUv;
      void main() {
        vec4 c = texture2D(map, vUv);
        for (int r = 1; r <= 6 && c.a < 0.5; r++) for (int k = 0; k < 8; k++) {
          float t = float(k) * 0.785398;
          vec4 s = texture2D(map, vUv + round(vec2(cos(t), sin(t)) * float(r)) / ${size}.0);
          if (s.a > 0.5) { c = s; break; }
        }
        gl_FragColor = vec4(c.rgb, 1.0);
      }`,
  });
  const camera = new THREE.Camera();
  const draw = (geometry, mat, to) => {
    const proxy = new THREE.Mesh(geometry, mat);
    proxy.frustumCulled = false;
    renderer.setRenderTarget(to);
    renderer.clear();
    renderer.render(new THREE.Scene().add(proxy), camera);
  };
  const alpha = renderer.getClearAlpha();
  renderer.setClearAlpha(0);
  draw(mesh.geometry, material, target);
  const quad = new THREE.PlaneGeometry(2, 2);
  draw(quad, grow, grown);
  const pixels = new Uint8ClampedArray(size * size * 4);
  renderer.readRenderTargetPixels(grown, 0, 0, size, size, new Uint8Array(pixels.buffer));
  renderer.setRenderTarget(null);
  renderer.setClearAlpha(alpha);
  for (const o of [target, grown, material, grow, quad]) o.dispose();
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  canvas.getContext('2d').putImageData(new ImageData(pixels, size, size), 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.userData.mimeType = 'image/jpeg';
  if (output === 0) texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export async function model(car, stage) {
  const size = Math.min(phone ? 2048 : 4096, stage.renderer.capabilities.maxTextureSize);
  // The before/after split must not be baked in.
  const uniforms = { ...car.uniforms, uWipe: { value: new THREE.Vector3() } };
  const scene = new THREE.Scene();
  const { uRim, uTint } = car.uniforms;
  for (const mesh of car.meshes) {
    const { role } = mesh.userData;
    const geometry = mesh.geometry.clone();
    const material = new THREE.MeshStandardMaterial();
    THREE.MeshStandardMaterial.prototype.copy.call(material, mesh.material);
    material.defines = { STANDARD: '' };
    if (role.glass) material.opacity = THREE.MathUtils.lerp(material.opacity, 0.97, uTint.value);
    else if (role.zone < 0) {
      const map = bake(car, stage.renderer, mesh, uniforms, size, 0);
      const packed = bake(car, stage.renderer, mesh, uniforms, size / 2, 1);
      material.color.set(0xffffff);
      material.roughness = material.metalness = 1;
      Object.assign(material, { map, roughnessMap: packed, metalnessMap: packed, normalMap: null, aoMap: null });
      if (role.maskUv === 'uv1') {
        geometry.setAttribute('uv', geometry.attributes.uv1);
        geometry.deleteAttribute('uv1');
      }
    } else if (role.zone === 3 && uRim.value.w > 0.5) {
      const { x, y, z } = uRim.value;
      material.color.setRGB(x, y, z, THREE.SRGBColorSpace);
      material.map = null;
    }
    scene.add(new THREE.Mesh(geometry, material));
  }
  const data = await new GLTFExporter().parseAsync(scene, { binary: true, maxTextureSize: size });
  scene.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
  stage.invalidate();
  return new Blob([data], { type: 'model/gltf-binary' });
}
