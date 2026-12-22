// Wrapped area, measured by looking at the car from five sides. Each visible point is counted in
// the one view it faces most directly, corrected for its slant, so interiors don't add to it.

import * as THREE from 'three';
import { LENGTH } from './car.js';

const PIXELS = 360;
const SPAN = 5;

export function wrappedArea(car, stage) {
  const { renderer, scene } = stage;
  const target = new THREE.WebGLRenderTarget(PIXELS, PIXELS);
  const camera = new THREE.OrthographicCamera(-SPAN / 2, SPAN / 2, SPAN / 2, -SPAN / 2, 0.1, 20);
  const uniforms = { uMask: car.uniforms.uMask, axis: { value: new THREE.Vector3() } };
  const swapped = car.meshes.map((mesh) => {
    const { zone, maskUv } = mesh.userData.role;
    const kept = mesh.material;
    mesh.material = new THREE.ShaderMaterial({
      uniforms: { ...uniforms, uZone: { value: zone } },
      vertexShader: `${maskUv === 'uv1' ? 'attribute vec2 uv1;' : ''} varying vec3 vN; varying vec2 vM;
        void main() { vN = normal; vM = ${maskUv ?? 'vec2(0.0)'}; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform sampler2D uMask; uniform vec3 axis; uniform int uZone; varying vec3 vN; varying vec2 vM;
        void main() {
          vec3 n = normalize(vN), a = abs(n);
          float along = dot(n, axis);
          bool best = along >= max(a.x, max(a.y, a.z)) - 0.0001;
          float body = uZone < 0 ? step(0.5, texture2D(uMask, vM).r) : float(uZone == 1);
          gl_FragColor = vec4(best ? body * 0.5 / max(along, 0.5) : 0.0, 0.0, 0.0, 1.0);
        }`,
    });
    return () => { mesh.material.dispose(); mesh.material = kept; };
  });
  const hidden = [stage.ground];
  hidden.forEach((o) => { o.visible = false; });
  const pixels = new Uint8Array(PIXELS * PIXELS * 4);
  const old = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
  renderer.setClearColor(0x000000, 1);
  let sum = 0;
  for (const axis of [[0, 0, 1], [0, 0, -1], [0, 1, 0], [1, 0, 0], [-1, 0, 0]]) {
    uniforms.axis.value.set(...axis);
    camera.position.set(...axis).multiplyScalar(8).add(new THREE.Vector3(0, 0.7, 0));
    camera.up.set(...(axis[1] ? [1, 0, 0] : [0, 1, 0]));
    camera.lookAt(0, 0.7, 0);
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, PIXELS, PIXELS, pixels);
    for (let i = 0; i < pixels.length; i += 4) sum += pixels[i];
  }
  renderer.setRenderTarget(null);
  renderer.setClearColor(old, alpha);
  hidden.forEach((o) => { o.visible = true; });
  swapped.forEach((restore) => restore());
  target.dispose();
  stage.invalidate();
  const perPixel = (SPAN / PIXELS) ** 2;
  return ((sum / 255) * 2 * perPixel) / LENGTH ** 2; // for a car one metre long
}
