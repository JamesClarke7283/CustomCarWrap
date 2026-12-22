// The build screen. The photo becomes a field of points that lifts into 3D as work progresses:
// the background drops away, the shape rises, then colour is squeegeed back on.

import * as THREE from 'three';
import { $ } from './ui.js';

const COLUMNS = 220;

export class Builder {
  constructor(root) {
    this.root = root;
    this.target = 0;
    this.shown = 0;
    this.started = performance.now();
    this.still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  async photo(url) {
    const image = new Image();
    image.src = url;
    try { await image.decode(); } catch { return; }
    if (this.done) return;
    const w = COLUMNS, h = Math.round(COLUMNS * Math.min(1.2, image.naturalHeight / image.naturalWidth));
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const place = new Float32Array(w * h * 3), color = new Float32Array(w * h * 3), seed = new Float32Array(w * h);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
      const p = i * 4;
      const light = (data[p] * 0.3 + data[p + 1] * 0.59 + data[p + 2] * 0.11) / 255;
      place.set([(x / w - 0.5) * 4, (0.5 - y / h) * 4 * (h / w), light], i * 3);
      color.set([data[p] / 255, data[p + 1] / 255, data[p + 2] / 255], i * 3);
      seed[i] = Math.random();
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(place, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
    geometry.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    this.uniforms = { p: { value: 0 }, time: { value: 0 }, size: { value: 4 }, high: { value: (4 * h) / w } };
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false,
      vertexShader: /* glsl */ `
        attribute vec3 color; attribute float seed;
        uniform float p, time, size, high;
        varying vec3 tone; varying float fade;
        void main() {
          vec2 at = position.xy; float light = position.z;
          vec2 q = at / vec2(1.55, high * 0.42);
          float away = length(q);
          float cut = smoothstep(0.06, 0.24, p), rise = smoothstep(0.12, 0.5, p);
          float outside = smoothstep(0.75, 1.15, away + (seed - 0.5) * 0.25);
          float bulge = sqrt(max(0.0, 1.0 - min(away * away, 1.0)));
          vec3 pos = vec3(at, rise * (bulge * 0.95 + (light - 0.5) * 0.35));
          float drop = outside * cut;
          pos.y -= drop * (0.6 + seed) * 2.2 * cut;
          pos.z -= drop * (1.0 + seed * 2.0);
          pos += 0.012 * rise * sin(time * 1.6 + seed * 40.0);
          float blade = mix(-2.2, 2.2, smoothstep(0.5, 0.97, p));
          float laid = 1.0 - smoothstep(blade - 0.05, blade + 0.05, at.x);
          float near = exp(-pow((at.x - blade) * 9.0, 2.0)) * step(0.5, p) * step(p, 0.99);
          pos.z += near * 0.16;
          float grey = dot(color, vec3(0.3, 0.59, 0.11));
          vec3 raw = mix(color, vec3(0.62, 0.72, 0.8) * (grey * 0.85 + 0.12), smoothstep(0.02, 0.2, p));
          tone = mix(raw, color * 1.12, laid * step(0.5, p)) + near * vec3(1.0, 0.72, 0.0);
          fade = (1.0 - drop * 0.96);
          vec4 mv = modelViewMatrix * vec4(pos, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = size * (1.0 + near * 0.8) * (0.82 + 0.3 * rise) / -mv.z;
        }`,
      fragmentShader: `varying vec3 tone; varying float fade;
        void main() { if (length(gl_PointCoord - 0.5) > 0.5) discard; gl_FragColor = vec4(tone, fade); }`,
    });
    const canvasEl = $('#cloud', this.root);
    this.renderer = new THREE.WebGLRenderer({ canvas: canvasEl, alpha: true, antialias: false });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.scene = new THREE.Scene();
    this.points = new THREE.Points(geometry, material);
    this.scene.add(this.points);
    this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 40);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.root);
    this.resize();
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.root;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.position.z = Math.max(6.4, 7.8 / this.camera.aspect);
    this.camera.updateProjectionMatrix();
    // Point size that just closes the gaps between columns.
    const dot = (4 / COLUMNS) * (h / (2 * Math.tan((36 * Math.PI) / 360)));
    this.uniforms.size.value = dot * 1.05 * this.renderer.getPixelRatio();
  }

  start() {
    const frame = (now) => {
      if (this.done) return;
      this.handle = requestAnimationFrame(frame);
      this.shown += (this.target - this.shown) * 0.045;
      if (this.target - this.shown < 0.05) this.shown = this.target;
      this.write(this.shown);
      if (!this.renderer) return;
      const t = (now - this.started) / 1000;
      this.uniforms.p.value = this.shown / 100;
      this.uniforms.time.value = this.still ? 0 : t;
      this.points.rotation.y = this.still ? -0.35 : Math.sin(t * 0.42) * 0.62 * Math.min(1, this.shown / 25);
      this.points.rotation.x = 0.06;
      this.points.position.y = 0.42;
      this.renderer.render(this.scene, this.camera);
    };
    this.handle = requestAnimationFrame(frame);
  }

  write(value) {
    const whole = Math.floor(value);
    const bar = $('#bar', this.root);
    bar.children[0].style.scale = `${value / 100} 1`;
    bar.children[1].style.left = `${value}%`;
    if (whole === this.whole) return;
    this.whole = whole;
    const percent = $('#percent', this.root);
    percent.textContent = `${whole}%`;
    percent.style.fontStretch = `${50 + value}%`; // stretches like film as it goes on
    bar.setAttribute('aria-valuenow', whole);
  }

  update({ percent, label, note = '' }) {
    this.target = Math.max(this.target, Math.min(100, percent));
    const line = $('#stage-label', this.root);
    if (label && line.textContent !== label) line.textContent = label;
    $('#stage-note', this.root).textContent = note;
  }

  async finish() {
    this.target = 100;
    if (!this.still && this.shown < 99) {
      await new Promise((done) => { const wait = () => (this.shown > 99 ? done() : setTimeout(wait, 40)); setTimeout(done, 1200); wait(); });
    }
    this.stop();
    if (!this.still) await this.root.animate({ opacity: [1, 0] }, { duration: 350, fill: 'forwards' }).finished;
    this.root.hidden = true;
  }

  stop() {
    this.done = true;
    cancelAnimationFrame(this.handle);
    this.observer?.disconnect();
    if (this.renderer) {
      this.points.geometry.dispose();
      this.points.material.dispose();
      this.renderer.dispose();
      this.renderer.forceContextLoss();
    }
  }
}
