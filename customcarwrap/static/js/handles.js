// Move, resize and rotate artwork directly on the car.

import * as THREE from 'three';
import { spotMatrix } from './engine/car.js';

const NS = 'http://www.w3.org/2000/svg';
const DEG = 180 / Math.PI;

/** The flat sheet a layer sits on, as seen from the current camera. */
export function sheetOf(layer, car, camera) {
  const { halfWidth: half } = car;
  let side = camera.position.z < 0 ? -1 : 1;
  const v = (x, y, z) => new THREE.Vector3(x, y, z);
  if (layer.mode === 'sides') {
    if (layer.side !== 'both') side = layer.side === 'right' ? 1 : -1;
    const m = layer.readable && side < 0 ? -1 : 1;
    return { normal: v(0, 0, side), world: (s, t) => v(m * s, t, side * half), local: (p) => [m * p.x, p.y] };
  }
  if (layer.mode === 'top') {
    const level = car.topAt(layer.y);
    return { normal: v(0, 1, 0), world: (s, t) => v(t, level, s), local: (p) => [p.z, p.x] };
  }
  if (layer.mode === 'front') return { normal: v(1, 0, 0), world: (s, t) => v(2.2, t, -s), local: (p) => [-p.z, p.y] };
  if (layer.mode === 'rear') return { normal: v(-1, 0, 0), world: (s, t) => v(-2.2, t, s), local: (p) => [p.z, p.y] };
  if (layer.mode === 'drape') {
    const m = layer.fold === 'sheet' ? side : 1;
    const f = layer.fold === 'read' && side < 0 ? -1 : 1;
    const half2 = layer.fold === 'sheet' ? 1 : side;
    const above = camera.position.y > Math.hypot(camera.position.x, camera.position.z) * 1.2;
    if (above) {
      return { normal: v(0, 1, 0), world: (s, t) => v(f * s, 1.4, -t * half2), local: (p) => [f * p.x, -p.z * half2] };
    }
    return { normal: v(0, 0, side), world: (s, t) => v(f * s, m * t + half + 1.4, side * half), local: (p) => [f * p.x, m * (p.y - half - 1.4)] };
  }
  const at = layer.mode === 'hood' ? car.hood : layer.spot;
  const into = spotMatrix(at), out = into.clone().invert();
  return {
    normal: v(...at.normal), world: (s, t) => v(s, t, 0).applyMatrix4(out),
    local: (p) => { const q = p.clone().applyMatrix4(into); return [q.x, q.y]; },
  };
}

export class Handles {
  /** @param on {get, edit, commit, moving, select} callbacks from the studio */
  constructor(svg, stage, car, on) {
    Object.assign(this, { svg, stage, car, on });
    this.ray = new THREE.Raycaster();
    const make = (tag, cls) => {
      const node = document.createElementNS(NS, tag);
      if (cls) node.setAttribute('class', cls);
      svg.append(node);
      return node;
    };
    this.box = make('polygon');
    this.stem = make('line');
    this.grips = [0, 1, 2, 3].map(() => make('rect', 'grip'));
    this.knob = make('circle', 'grip turn');
    this.knob.setAttribute('r', 8);
    this.grips.forEach((g) => { g.setAttribute('width', 14); g.setAttribute('height', 14); g.setAttribute('rx', 2); });
    this.box.addEventListener('pointerdown', (e) => this.begin(e, 'move'));
    this.grips.forEach((g) => g.addEventListener('pointerdown', (e) => this.begin(e, 'size')));
    this.knob.addEventListener('pointerdown', (e) => this.begin(e, 'turn'));
    // Zooming should still work with the pointer over a handle.
    svg.addEventListener('wheel', (e) => { e.preventDefault(); stage.canvas.dispatchEvent(new WheelEvent('wheel', e)); }, { passive: false });
    stage.onFrame(() => this.place());
  }

  castFrom(event) {
    const box = this.stage.canvas.getBoundingClientRect();
    this.ray.setFromCamera(
      new THREE.Vector2(((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2),
      this.stage.camera,
    );
    return this.ray;
  }

  onSheet(event, sheet, through) {
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(sheet.normal, through);
    const hit = this.castFrom(event).ray.intersectPlane(plane, new THREE.Vector3());
    return hit && sheet.local(hit);
  }

  begin(event, what) {
    if (event.button) return;
    const layer = this.on.get();
    if (!layer) return;
    event.preventDefault();
    const node = event.currentTarget;
    node.setPointerCapture(event.pointerId);
    const sheet = sheetOf(layer, this.car, this.stage.camera);
    const middle = [layer.x, layer.y];
    const through = sheet.world(...middle);
    const from = this.onSheet(event, sheet, through);
    const start = { x: layer.x, y: layer.y, w: layer.w, rotate: layer.rotate };
    // Lift a sticker by the point it was grabbed at, so it doesn't jump to the cursor.
    const anchor = layer.mode === 'spot' ? this.toScreen(new THREE.Vector3(...layer.spot.at)) : null;
    const grab = anchor && [event.clientX - anchor[0], event.clientY - anchor[1]];
    const angle = (p) => Math.atan2(p[1] - middle[1], p[0] - middle[0]) * DEG;
    const span = (p) => Math.hypot(p[0] - middle[0], p[1] - middle[1]);
    const move = (e) => {
      if (what === 'move' && anchor) {
        const hit = this.car.hit(this.castFrom({ clientX: e.clientX - grab[0], clientY: e.clientY - grab[1] }));
        // Over glass it would vanish, so it waits at the edge until the pointer is back on bodywork.
        if (hit && this.car.takesFilm(hit)) this.on.edit((l) => { l.spot = { at: hit.point.toArray(), normal: this.car.calmNormal(hit).toArray() }; l.x = l.y = 0; });
        return;
      }
      const to = this.onSheet(e, sheet, through);
      if (!to || !from) return;
      this.on.edit((l) => {
        if (what === 'move') {
          l.x = start.x + to[0] - from[0];
          l.y = start.y + to[1] - from[1];
          if (l.mode === 'hood') { // further than this and it's under the windscreen
            const { width, length } = this.car.hood;
            l.x = THREE.MathUtils.clamp(l.x, -width / 2, width / 2);
            l.y = THREE.MathUtils.clamp(l.y, -length / 2, length / 2);
          }
        }
        if (what === 'size') l.w = Math.min(14, Math.max(0.05, (start.w * span(to)) / Math.max(0.02, span(from))));
        if (what === 'turn') {
          let turn = start.rotate + angle(to) - angle(from);
          turn = ((turn + 540) % 360) - 180;
          const square = Math.round(turn / 45) * 45;
          l.rotate = e.shiftKey || Math.abs(turn - square) < 2 ? square : Math.round(turn * 10) / 10;
        }
      });
    };
    const end = () => {
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', end);
      node.removeEventListener('pointercancel', end);
      this.on.commit();
    };
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
  }

  toScreen(point) {
    const box = this.stage.canvas.getBoundingClientRect();
    const p = point.clone().project(this.stage.camera);
    return [box.left + ((p.x + 1) / 2) * box.width, box.top + ((1 - p.y) / 2) * box.height, p.z];
  }

  place() {
    const layer = this.on.get();
    const sheet = layer && !layer.hidden && sheetOf(layer, this.car, this.stage.camera);
    // Seen from behind, the handles would act backwards.
    const visible = sheet && sheet.normal.dot(this.stage.camera.position.clone().sub(sheet.world(layer.x, layer.y))) > 0.15;
    this.svg.toggleAttribute('hidden', !visible);
    if (!visible) return;
    const box = this.stage.canvas.getBoundingClientRect();
    const c = Math.cos(layer.rotate / DEG), s = Math.sin(layer.rotate / DEG);
    const w = layer.w / 2, h = w / layer.aspect;
    const at = (dx, dy) => {
      const [x, y] = this.toScreen(sheet.world(layer.x + dx * c - dy * s, layer.y + dx * s + dy * c));
      return [x - box.left, y - box.top];
    };
    const corners = [at(-w, h), at(w, h), at(w, -h), at(-w, -h)];
    this.box.setAttribute('points', corners.map((p) => p.join()).join(' '));
    this.box.style.pointerEvents = this.on.moving() ? 'fill' : 'none';
    // A sheet bigger than the view would leave its corners off-screen, so pull grips back in.
    const pad = 16;
    const inside = ([x, y]) => [Math.min(box.width - pad, Math.max(pad, x)), Math.min(box.height - pad, Math.max(pad, y))];
    corners.forEach((p, i) => {
      const [x, y] = inside(p);
      this.grips[i].setAttribute('x', x - 7);
      this.grips[i].setAttribute('y', y - 7);
    });
    const top = at(0, h), centre = at(0, 0);
    const length = Math.hypot(top[0] - centre[0], top[1] - centre[1]) || 1;
    const knob = inside([top[0] + ((top[0] - centre[0]) / length) * 30, top[1] + ((top[1] - centre[1]) / length) * 30]);
    const [x1, y1] = inside(top);
    this.stem.setAttribute('x1', x1);
    this.stem.setAttribute('y1', y1);
    this.stem.setAttribute('x2', knob[0]);
    this.stem.setAttribute('y2', knob[1]);
    this.knob.setAttribute('cx', knob[0]);
    this.knob.setAttribute('cy', knob[1]);
  }
}
