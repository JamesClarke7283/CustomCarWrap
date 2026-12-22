// Renderer, camera, lighting and floor. Draws only when something changed.

import * as THREE from 'three';
import { phone } from '../device.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const VIEWS = {
  hero: [4.6, 1.7, 4.4],
  right: [0, 1.0, 6.8],
  left: [0, 1.0, -6.8],
  front: [6.6, 1.1, 0.01],
  rear: [-6.6, 1.3, 0.01],
  top: [-0.01, 10, 0],
  hood: [5.3, 4.1, 0],
};

/** How much further back the camera stands so a narrow screen still fits the whole car. */
const pullback = (aspect) => (aspect < 1.25 ? Math.min(2.1, (1.25 / aspect) ** 0.8 * (aspect < 0.8 ? 1.2 : 1)) : 1);

// Rooms are built from glowing panels: [width, height, position, brightness, colour]
const ROOMS = {
  studio: {
    label: 'Studio', walls: 0x70787d, floor: 0x9aa1a5, ambient: 0.8, sun: 2.1, exposure: 1.08,
    panels: [
      [9, 0.7, [0, 4.6, 1.7], 11], [9, 0.7, [0, 4.6, -1.7], 11], [9, 1.6, [0, 1.8, 7], 2.6],
      [9, 1.6, [0, 1.8, -7], 2.6], [2.4, 2.4, [8, 2.2, 0], 4], [2.4, 2.4, [-8, 2.2, 0], 3],
    ],
  },
  daylight: {
    label: 'Daylight', walls: 0x86a6bf, floor: 0x77756f, ambient: 0.9, sun: 3.2, exposure: 0.95,
    panels: [[5, 5, [3, 8, 4], 14, 0xfff2dc], [14, 6, [0, 8.5, -2], 1.8, 0xd8ebff]],
  },
  dusk: {
    label: 'Dusk', walls: 0x4a4668, floor: 0x3a3338, ambient: 0.7, sun: 1.3, exposure: 1.1,
    panels: [
      [16, 1.1, [0, 1.2, -9], 9, 0xff8a4a], [12, 1.4, [6, 1.6, 8], 2.6, 0xff9d73],
      [12, 5, [0, 8, 0], 0.9, 0x7d8fe0],
    ],
  },
  night: {
    label: 'Garage', walls: 0x15181c, floor: 0x22262a, ambient: 0.4, sun: 0.7, exposure: 1.2,
    panels: [
      [10, 0.16, [0, 4.4, 0.6], 34], [10, 0.16, [0, 4.4, -0.6], 34], [10, 0.16, [0, 4.0, 2.8], 24],
      [10, 0.16, [0, 4.0, -2.8], 24], [0.3, 3, [8, 1.6, 3], 9], [0.3, 3, [-8, 1.6, -3], 9],
    ],
  },
};
export const ROOM_LABELS = Object.fromEntries(Object.entries(ROOMS).map(([k, r]) => [k, r.label]));

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: true, alpha: true, powerPreference: 'high-performance',
    });
    this.renderer.toneMapping = THREE.NeutralToneMapping; // keeps film colours close to their hex
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.autoUpdate = false;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 60);
    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, {
      enableDamping: true, dampingFactor: 0.09, enablePan: false, minDistance: 2.2, maxDistance: 18,
      maxPolarAngle: Math.PI * 0.497, rotateSpeed: 0.8, autoRotateSpeed: 1.6,
    });
    this.controls.target.set(0, 0.62, 0);
    this.controls.addEventListener('change', () => this.invalidate());
    this.controls.addEventListener('start', () => { this.flight = null; });

    this.sun = new THREE.DirectionalLight(0xffffff, 1.6);
    this.sun.position.set(1.4, 7, 1.8);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.setScalar(phone ? 1024 : 2048);
    this.sun.shadow.radius = 5;
    this.sun.shadow.normalBias = 0.03;
    Object.assign(this.sun.shadow.camera, { left: -3.4, right: 3.4, top: 3.4, bottom: -3.4, near: 1, far: 14 });
    this.scene.add(this.sun);

    this.floor = new THREE.Mesh(
      new THREE.PlaneGeometry(14, 14).rotateX(-Math.PI / 2),
      new THREE.ShadowMaterial({ opacity: 0.26 }),
    );
    this.floor.receiveShadow = true;
    this.contact = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: contactTexture(), transparent: true, depthWrite: false, toneMapped: false }),
    );
    this.contact.position.y = 0.003;
    this.contact.renderOrder = -1;
    this.contact.visible = false; // until there is a car to stand on it
    this.ground = new THREE.Group().add(this.floor, this.contact);
    this.scene.add(this.ground);

    this.offset = 0;
    this.listeners = new Set();
    this.dirty = true;
    this.view('hero', true);
    this.room('studio');
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.resize();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  room(name) {
    const room = ROOMS[name] ?? ROOMS.studio;
    const scene = new THREE.Scene();
    const box = new THREE.BoxGeometry(20, 10, 20);
    const walls = new THREE.MeshBasicMaterial({ color: room.walls, side: THREE.BackSide });
    const floor = new THREE.MeshBasicMaterial({ color: room.floor, side: THREE.BackSide });
    const shell = new THREE.Mesh(box, [walls, walls, walls, floor, walls, walls]);
    shell.position.y = 4.4;
    scene.add(shell);
    for (const [w, h, at, power, color = 0xffffff] of room.panels) {
      const glow = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      glow.color.set(color).multiplyScalar(power);
      const panel = new THREE.Mesh(new THREE.PlaneGeometry(w, h), glow);
      panel.position.set(...at);
      panel.lookAt(0, 0.6, 0);
      scene.add(panel);
    }
    const generator = new THREE.PMREMGenerator(this.renderer);
    this.environment?.dispose();
    this.environment = generator.fromScene(scene, 0.012);
    generator.dispose();
    scene.traverse((o) => { o.geometry?.dispose(); [o.material].flat().forEach((m) => m?.dispose()); });
    this.scene.environment = this.environment.texture;
    this.scene.environmentIntensity = room.ambient;
    this.sun.intensity = room.sun;
    this.renderer.toneMappingExposure = room.exposure;
    this.roomName = ROOMS[name] ? name : 'studio';
    this.canvas.parentElement.dataset.room = this.roomName;
    this.invalidate();
  }

  view(name, instant = false) {
    const to = new THREE.Vector3(...VIEWS[name]);
    if (name !== 'top') to.multiplyScalar(pullback(this.camera.aspect));
    if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.flight = null;
      this.camera.position.copy(to);
      this.controls.update();
    } else {
      const centre = this.controls.target;
      const polar = (v) => new THREE.Spherical().setFromVector3(v.clone().sub(centre));
      const a = polar(this.camera.position);
      const b = polar(to);
      b.theta = a.theta + THREE.MathUtils.euclideanModulo(b.theta - a.theta + Math.PI, Math.PI * 2) - Math.PI;
      this.flight = { a, b, start: performance.now() };
    }
    this.invalidate();
  }

  /** Shift the picture sideways so the car isn't hidden behind a panel. */
  shift(fractionX, fractionY = 0) {
    this.offset = [fractionX, fractionY];
    this.resize();
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement;
    if (!w || !h) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
    this.renderer.setSize(w, h, false);
    // Turning a phone or resizing the tools changes the shape, so keep the car the same share of it.
    const nearer = pullback(w / h) / pullback(this.camera.aspect);
    if (this.offset !== undefined && nearer !== 1) {
      const { target } = this.controls;
      this.camera.position.sub(target).multiplyScalar(nearer).add(target);
      if (this.flight) { this.flight.a.radius *= nearer; this.flight.b.radius *= nearer; }
    }
    this.camera.aspect = w / h;
    if (this.offset) this.camera.setViewOffset(w, h, -w * this.offset[0], -h * this.offset[1], w, h);
    this.camera.updateProjectionMatrix();
    this.invalidate();
    // Resizing wipes the canvas; without this it flashes empty until the next frame.
    if (!this.paused) this.draw();
  }

  footprint(size) {
    this.contact.visible = true;
    this.contact.scale.set(4.5 * 1.16, 1, size[2] * 4.5 * 1.12);
  }

  shadows() {
    this.renderer.shadowMap.needsUpdate = true;
    this.invalidate();
  }

  invalidate() { this.dirty = true; }
  onFrame(fn) { this.listeners.add(fn); }

  loop(now) {
    requestAnimationFrame(this.loop);
    if (this.paused) return;
    if (this.flight) {
      const { a, b, start } = this.flight;
      const t = Math.min(1, (now - start) / 700);
      const k = 1 - (1 - t) ** 3;
      const s = new THREE.Spherical(
        THREE.MathUtils.lerp(a.radius, b.radius, k), THREE.MathUtils.lerp(a.phi, b.phi, k),
        THREE.MathUtils.lerp(a.theta, b.theta, k),
      );
      this.camera.position.setFromSpherical(s).add(this.controls.target);
      if (t === 1) this.flight = null;
      this.dirty = true;
    }
    this.controls.update();
    if (!this.dirty) return;
    this.dirty = false;
    this.draw();
    for (const fn of this.listeners) fn();
  }

  draw() { this.renderer.render(this.scene, this.camera); }

  /** The whole car from the corner nearest to where the camera is now. */
  portrait(width, height) {
    const { x, z } = this.camera.position;
    const from = new THREE.Vector3(...VIEWS.hero);
    from.x *= x < -1 ? -1 : 1;
    from.z *= z < 0 ? -1 : 1;
    return this.capture(width, height, { from });
  }

  /** Render once at any size and hand back a canvas. */
  capture(width, height, { background = true, from } = {}) {
    const { renderer, camera } = this;
    const kept = { position: camera.position.clone(), turn: camera.quaternion.clone() };
    if (from) { camera.position.copy(from); camera.lookAt(this.controls.target); }
    const ratio = renderer.getPixelRatio();
    const size = renderer.getSize(new THREE.Vector2());
    const { aspect } = camera;
    const view = camera.view && { ...camera.view };
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    camera.clearViewOffset();
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    this.draw();
    const out = Object.assign(document.createElement('canvas'), { width, height });
    const ctx = out.getContext('2d');
    if (background) paintBackdrop(ctx, width, height, this.roomName);
    ctx.drawImage(this.canvas, 0, 0);
    renderer.setPixelRatio(ratio);
    renderer.setSize(size.x, size.y, false);
    camera.position.copy(kept.position);
    camera.quaternion.copy(kept.turn);
    camera.aspect = aspect;
    if (view?.enabled) camera.setViewOffset(view.fullWidth, view.fullHeight, view.offsetX, view.offsetY, view.width, view.height);
    camera.updateProjectionMatrix();
    this.draw();
    return out;
  }
}

// Same two stops as .stage[data-room] in the stylesheet.
export const BACKDROPS = {
  studio: ['#eef1f2', '#c3cacd'], daylight: ['#d5e6f3', '#b9b7b0'],
  dusk: ['#7c7596', '#4a4149'], night: ['#30363c', '#191c1f'],
};

export function paintBackdrop(ctx, w, h, room) {
  const [near, far] = BACKDROPS[room] ?? BACKDROPS.studio;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, near);
  g.addColorStop(1, far);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function contactTexture() {
  const c = Object.assign(document.createElement('canvas'), { width: 256, height: 128 });
  const ctx = c.getContext('2d');
  // Only the shadow lands on the canvas. ctx.filter would be simpler, but Safari ignores it.
  Object.assign(ctx, { shadowColor: 'rgba(8,12,16,.72)', shadowBlur: 18, shadowOffsetX: 512 });
  ctx.beginPath();
  ctx.roundRect(24 - 512, 20, 208, 88, 26);
  ctx.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
