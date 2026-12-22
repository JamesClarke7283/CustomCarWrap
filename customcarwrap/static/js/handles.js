// Move, resize and rotate artwork directly on the car.

import * as THREE from 'three';
import { touch } from './device.js';
import { spotMatrix } from './engine/car.js';

const NS = 'http://www.w3.org/2000/svg';
const DEG = 180 / Math.PI;
const GRIP = touch ? 18 : 14;
const FINGER = 23; // radius a fingertip can reliably hit

const clampSize = (w) => Math.min(14, Math.max(0.05, w));
const wrapTurn = (degrees) => ((((degrees + 180) % 360) + 360) % 360) - 180;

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
    // Unseen circles under the grips, big enough for a finger.
    this.reach = touch ? [0, 1, 2, 3, 4].map(() => make('circle', 'reach')) : [];
    this.grips = [0, 1, 2, 3].map(() => make('rect', 'grip'));
    this.knob = make('circle', 'grip turn');
    this.knob.setAttribute('r', touch ? 10 : 8);
    this.grips.forEach((g) => { g.setAttribute('width', GRIP); g.setAttribute('height', GRIP); g.setAttribute('rx', 2); });
    this.box.addEventListener('pointerdown', (e) => this.begin(e, 'move'));
    [...this.grips, ...this.reach.slice(0, 4)].forEach((g) => g.addEventListener('pointerdown', (e) => this.begin(e, 'size')));
    [this.knob, ...this.reach.slice(4)].forEach((g) => g.addEventListener('pointerdown', (e) => this.begin(e, 'turn')));
    this.watchFingers();
    // Zooming should still work with the pointer over a handle.
    svg.addEventListener('wheel', (e) => { e.preventDefault(); stage.canvas.dispatchEvent(new WheelEvent('wheel', e)); }, { passive: false });
    stage.onFrame(() => this.place());
  }

  /** Keeps a second finger with whatever the first one is doing: the image, or the camera. */
  watchFingers() {
    const { canvas } = this.stage;
    this.looking = new Set(); // fingers the camera has
    this.held = null; // the drag in progress on the image
    canvas.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') this.looking.add(e.pointerId); });
    for (const type of ['pointerup', 'pointercancel']) addEventListener(type, (e) => this.looking.delete(e.pointerId), true);
    canvas.parentElement.addEventListener('pointerdown', (e) => {
      if (!this.held || e.pointerType !== 'touch' || e.pointerId === this.held.pointer) return;
      e.stopPropagation();
      e.preventDefault();
      this.held.join(e);
    }, { capture: true });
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
    if (this.looking.size && event.pointerType === 'touch') return void this.stage.canvas.dispatchEvent(new PointerEvent('pointerdown', event));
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
    let last = event, pinch = null;
    // Two fingers: spread to resize, twist to rotate, and carry it along between them.
    const join = (second) => {
      if (what !== 'move' || pinch) return;
      const now = this.on.get();
      const a = this.onSheet(last, sheet, through), b = this.onSheet(second, sheet, through);
      if (!now || !a || !b) return;
      pinch = {
        first: last, second, a, b, x: now.x, y: now.y, w: now.w, rotate: now.rotate, spot: Boolean(anchor),
        pointers: [event.pointerId, second.pointerId],
      };
    };
    const squeeze = (e) => {
      if (e.pointerId === pinch.pointers[0]) pinch.first = e;
      else if (e.pointerId === pinch.pointers[1]) pinch.second = e;
      else return;
      const a = this.onSheet(pinch.first, sheet, through), b = this.onSheet(pinch.second, sheet, through);
      if (!a || !b) return;
      const was = [pinch.b[0] - pinch.a[0], pinch.b[1] - pinch.a[1]], is = [b[0] - a[0], b[1] - a[1]];
      const grown = Math.hypot(...is) / Math.max(0.02, Math.hypot(...was));
      const turned = (Math.atan2(is[1], is[0]) - Math.atan2(was[1], was[0])) * DEG;
      this.on.edit((l) => {
        l.w = clampSize(pinch.w * grown);
        // A little twist always sneaks into a pinch, so ignore it until it's clearly meant.
        pinch.twisting ||= Math.abs(wrapTurn(turned)) > 8;
        if (pinch.twisting) {
          const turn = wrapTurn(pinch.rotate + turned), square = Math.round(turn / 45) * 45;
          l.rotate = Math.abs(turn - square) < 3 ? wrapTurn(square) : Math.round(turn * 10) / 10;
        }
        if (pinch.spot) return;
        l.x = pinch.x + (a[0] + b[0] - pinch.a[0] - pinch.b[0]) / 2;
        l.y = pinch.y + (a[1] + b[1] - pinch.a[1] - pinch.b[1]) / 2;
        this.keepOnHood(l);
      });
    };
    const move = (e) => {
      if (pinch) return squeeze(e);
      if (e.pointerId !== event.pointerId) return;
      last = e;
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
          this.keepOnHood(l);
        }
        if (what === 'size') l.w = clampSize((start.w * span(to)) / Math.max(0.02, span(from)));
        if (what === 'turn') {
          let turn = start.rotate + angle(to) - angle(from);
          turn = ((turn + 540) % 360) - 180;
          const square = Math.round(turn / 45) * 45;
          l.rotate = e.shiftKey || Math.abs(turn - square) < 2 ? square : Math.round(turn * 10) / 10;
        }
      });
    };
    // On the window, because the second finger may have landed on something else.
    const end = (e) => {
      if (e.pointerId !== event.pointerId && !pinch?.pointers.includes(e.pointerId)) return;
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      this.held = null;
      this.on.commit();
    };
    this.held = { pointer: event.pointerId, join };
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  }

  /** Any further and it's under the windscreen. */
  keepOnHood(layer) {
    if (layer.mode !== 'hood') return;
    const { width, length } = this.car.hood;
    layer.x = THREE.MathUtils.clamp(layer.x, -width / 2, width / 2);
    layer.y = THREE.MathUtils.clamp(layer.y, -length / 2, length / 2);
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
    // The buttons over the picture would cover them too, so stay between those.
    const pad = touch ? 20 : 16;
    const { top: roof, bottom: floor } = this.on.clear();
    const inside = ([x, y]) => [Math.min(box.width - pad, Math.max(pad, x)), Math.min(box.height - floor - pad, Math.max(roof + pad, y))];
    // On a small image, fingertip-sized corners would leave nothing in the middle to drag.
    const short = Math.min(Math.hypot(corners[0][0] - corners[1][0], corners[0][1] - corners[1][1]), Math.hypot(corners[1][0] - corners[2][0], corners[1][1] - corners[2][1]));
    const reach = Math.max(12, Math.min(FINGER, short * 0.35));
    const spread = (i, [x, y]) => { const r = this.reach[i]; if (r) { r.setAttribute('cx', x); r.setAttribute('cy', y); r.setAttribute('r', i === 4 ? FINGER : reach); } };
    corners.forEach((p, i) => {
      const [x, y] = inside(p);
      this.grips[i].setAttribute('x', x - GRIP / 2);
      this.grips[i].setAttribute('y', y - GRIP / 2);
      spread(i, [x, y]);
    });
    const top = at(0, h), centre = at(0, 0);
    const length = Math.hypot(top[0] - centre[0], top[1] - centre[1]) || 1;
    const knob = inside([top[0] + ((top[0] - centre[0]) / length) * 30, top[1] + ((top[1] - centre[1]) / length) * 30]);
    const [x1, y1] = inside(top);
    this.stem.setAttribute('x1', x1);
    this.stem.setAttribute('y1', y1);
    this.stem.setAttribute('x2', knob[0]);
    this.stem.setAttribute('y2', knob[1]);
    spread(4, knob);
    this.knob.setAttribute('cx', knob[0]);
    this.knob.setAttribute('cy', knob[1]);
  }
}
