import * as THREE from 'three';
import { Builder } from './builder.js';
import { touch } from './device.js';
import { ADJUSTMENTS, MAX_LAYERS, fill, newLayer, readDesign, settle } from './design.js';
import { PATTERNS, drawPattern, drawText, loadImage, paletteOf } from './engine/artwork.js';
import { Car } from './engine/car.js';
import { FINISHES } from './engine/shader.js';
import { ROOM_LABELS, Stage } from './engine/stage.js';
import { filmName, filmsFor } from './films.js';
import { HISTORY } from './engine/zones.js';
import { Handles } from './handles.js';
import { $, $$, api, chip, el, formOf, press, toast } from './ui.js';

const root = $('#studio');
const id = root.dataset.car;
const mine = root.dataset.mine === 'yes';
const path = `/${id}`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

let info, stage, car, design, handles;
let selected = null; // layer id
let tab = 'film';
let grab = 'move'; // what dragging does while an image is selected
const trim = { zone: 'body', tool: 'fill', brush: 0.14, mirror: true, picking: false };
const palettes = new Map(); // asset -> colours

// --- opening the car -------------------------------------------------------------------

const builder = new Builder($('#building'));

async function open() {
  builder.start();
  info = await api(path);
  if (info.photo) builder.photo(`/api/cars${path}/photo.jpg`);
  if (info.status !== 'ready') {
    await waitForBuild();
    if (info.status === 'failed') return showFailure();
  }
  const from = builder.target;
  const note = (loaded, total) => `${(loaded / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB`;
  builder.update({ percent: from + 1, label: 'Bringing it into the studio' });
  stage = new Stage($('#view'));
  recover();
  design = readDesign(info.design, info.meta);
  car = await Car.load(stage, `/api/cars${path}/model.glb`, info.meta, {
    sample: info.sample,
    onProgress: ({ loaded, total }) => {
      if (total) builder.update({ percent: from + (97 - from) * (loaded / total), label: 'Bringing it into the studio', note: note(loaded, total) });
    },
  });
  if (design.turned) car.turn();
  builder.update({ percent: 98, label: 'Finding paint, windows and wheels' });
  await sleep(30);
  if (info.mask) await car.zones.load(`/api/cars${path}/mask.png?v=${info.version}`);
  else car.detect(design);
  await Promise.all(design.layers.map((layer) => render(layer).catch(() => { layer.hidden = true; })));
  car.apply(design);
  stage.room(design.room);
  $$('[data-ready]').forEach((n) => { n.hidden = false; });
  stage.resize();
  stage.view('hero', true);
  if (mine) setUpEditing();
  setUpViewing();
  window.studio = { stage, car, get design() { return design; } }; // for poking at in the console
  await builder.finish();
  if (design.film.on) car.reveal();
}

/** Phones take the graphics back from pages left in the background. Everything is saved, so load again. */
function recover() {
  stage.canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    stage.paused = true;
    const again = () => {
      if (document.hidden) return;
      const last = Number(sessionStorage.getItem('reloaded'));
      if (Date.now() - last < 60_000) {
        info = { error: 'This device ran out of graphics memory. Close other tabs or apps, then reload the page.' };
        return showFailure();
      }
      sessionStorage.setItem('reloaded', Date.now());
      location.reload();
    };
    document.addEventListener('visibilitychange', again);
    saving.finally(again);
  });
}

async function waitForBuild() {
  let misses = 0;
  while (!['ready', 'failed'].includes(info.status)) {
    const p = info.progress;
    if (p) {
      builder.update({
        percent: p.percent * 0.96, label: p.label,
        note: `${Math.round(info.elapsed)} seconds so far${p.estimated ? '. The AI step is estimated from typical builds.' : ''}`,
      });
    } else builder.update({ percent: 1, label: 'Getting in line' });
    await sleep(900);
    try {
      info = await api(path);
      misses = 0;
    } catch (error) {
      if (++misses > 8) throw error;
    }
  }
}

function showFailure() {
  builder.stop();
  $('#building').hidden = true;
  $('#failed').hidden = false;
  $('#failed-why').textContent = info.error;
}

$('#retry')?.addEventListener('click', async () => {
  try {
    await api(`${path}/retry`, { method: 'POST' });
    location.reload();
  } catch (error) { toast(error.message, { bad: true }); }
});

// --- artwork ---------------------------------------------------------------------------

/** Draw a layer's pixels into the shared texture. */
async function render(layer) {
  let source;
  if (layer.kind === 'pattern') source = drawPattern(layer.pattern, layer.colors, 2048);
  else if (layer.kind === 'text') {
    source = await drawText(layer);
    layer.aspect = source.width / source.height;
  } else {
    source = await loadImage(`/api/cars${path}/assets/${layer.asset}`);
    if (!palettes.has(layer.asset)) palettes.set(layer.asset, paletteOf(source));
  }
  car.art.put(layer.id, source);
  return source;
}

const thumbs = new Map();
function thumbOf(layer) {
  if (layer.kind === 'image') return `/api/cars${path}/assets/${layer.asset}`;
  const key = JSON.stringify([layer.pattern, layer.colors, layer.text, layer.font, layer.color, layer.plate, layer.plateColor]);
  if (!thumbs.has(key) && layer.kind === 'pattern') thumbs.set(key, drawPattern(layer.pattern, layer.colors, 96).toDataURL());
  return thumbs.get(key);
}

// --- history and saving ------------------------------------------------------------------

const past = [];
const future = [];
let before; // design as it was at the last commit

function commit() {
  const now = JSON.stringify(design);
  if (now === before) return;
  past.push({ design: before });
  if (past.length > 80) past.shift();
  future.length = 0;
  before = now;
  changed();
}

function changed() {
  $('#undo').disabled = !past.length;
  $('#redo').disabled = !future.length;
  queueSave();
}

/** Change the design now; record it once the person pauses or lets go. */
let pause;
function edit(change, { now = false } = {}) {
  change(design);
  car.apply(design);
  refresh();
  clearTimeout(pause);
  if (now) commit();
  else pause = setTimeout(commit, 450);
}

async function travel(from, to, maskStep) {
  clearTimeout(pause);
  commit();
  const entry = from.pop();
  if (!entry) return;
  if (entry.mask) {
    maskStep();
    to.push(entry);
    maskDirty = true;
  } else {
    to.push({ design: before });
    before = entry.design;
    const old = new Map(design.layers.map((l) => [l.id, l]));
    const turned = design.turned;
    design = JSON.parse(entry.design);
    if (design.turned !== turned) car.turn();
    for (const layer of design.layers) {
      const was = old.get(layer.id);
      if (!was || layer.kind !== 'image') await render(layer);
      old.delete(layer.id);
    }
    old.forEach((_, key) => car.art.drop(key));
    if (!design.layers.some((l) => l.id === selected)) selected = null;
    if (design.room !== stage.roomName) stage.room(design.room);
  }
  car.apply(design);
  refresh();
  changed();
}
const undo = () => travel(past, future, () => car.zones.undo());
const redo = () => travel(future, past, () => car.zones.redo());

function maskEdited() {
  // The mask keeps only a few steps, so older mask entries here would have nothing to restore.
  const masks = past.filter((e) => e.mask);
  if (masks.length >= HISTORY) past.splice(past.indexOf(masks[0]), 1);
  past.push({ mask: true });
  future.length = 0;
  maskDirty = true;
  stage.invalidate();
  changed();
}

let maskDirty = false;
let thumbDirty = false;
let saveTimer;
let saving = Promise.resolve();
function queueSave() {
  $('#saved').textContent = 'Saving';
  thumbDirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saving = saving.then(saveAll); }, 900);
}

async function saveAll() {
  try {
    await api(`${path}/design`, { method: 'PUT', json: design });
    if (maskDirty) {
      maskDirty = false;
      try {
        await api(`${path}/mask`, { method: 'PUT', form: formOf('mask', await car.zones.toBlob(), 'mask.png') });
      } catch (error) { maskDirty = true; throw error; }
    }
    if (thumbDirty && $('#split').hidden && !stage.paused) {
      thumbDirty = false;
      const zones = Boolean(car.uniforms.uShow.value);
      car.showZones(false);
      const shot = stage.portrait(1200, 800);
      car.showZones(zones);
      const blob = await new Promise((done) => shot.toBlob(done, 'image/jpeg', 0.86));
      await api(`${path}/thumb`, { method: 'PUT', form: formOf('thumb', blob, 'thumb.jpg') });
    }
    $('#saved').textContent = 'Saved';
  } catch (error) {
    $('#saved').textContent = 'Not saved';
    toast(`Your last change isn't saved. ${error.message}`, { bad: true });
  }
}

// A phone can close a page that's been switched away from without asking, so don't wait to save.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden || !before) return;
  clearTimeout(pause);
  commit();
  if ($('#saved').textContent !== 'Saving') return;
  clearTimeout(saveTimer);
  saving = saving.then(saveAll);
});

addEventListener('beforeunload', (e) => { if (mine && $('#saved').textContent === 'Saving') e.preventDefault(); });

// --- panels --------------------------------------------------------------------------------

const layerNow = () => design.layers.find((l) => l.id === selected);
const show = (selector, on) => { $(selector).hidden = !on; };

const FORMAT = {
  cm: (v) => `${Math.round(v * 100 * (design.length / 4.5))} cm`,
  '%': (v) => `${Math.round(v * 100)}%`,
  '°': (v) => `${Math.round(v)}°`,
  '±': (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`,
};

function setSlider(input, value) {
  if (document.activeElement !== input || Number(input.value) !== value) input.value = value;
  input.style.setProperty('--fill', `${((input.value - input.min) / (input.max - input.min)) * 100}%`);
  const out = input.parentElement.querySelector('output');
  if (out) out.textContent = (FORMAT[input.dataset.unit] ?? String)(value);
}

function refresh() {
  if (!mine) return;
  const { film } = design;

  press($('#finishes'), film.finish);
  $('#film-name').textContent = film.on ? filmName(film) : 'Factory paint';
  $$('#swatches .chip').forEach((c) => c.setAttribute('aria-pressed', String(film.on && c.dataset.key === `${film.color}${film.finish === 'shift' ? film.color2 : ''}`)));
  $$('#image-palette .chip').forEach((c) => c.setAttribute('aria-pressed', String(film.on && c.dataset.key === film.color)));
  $('#film-color').value = film.color;
  if (document.activeElement !== $('#film-hex')) $('#film-hex').value = film.color;
  $('#film-color2').value = film.color2;
  show('#film2-row', film.finish === 'shift');
  $('#film-off').setAttribute('aria-pressed', String(!film.on));

  drawLayers();
  drawLayerForm();

  setSlider($('[name=tint]'), design.glass.tint);
  $('#wheels-on').setAttribute('aria-pressed', String(design.wheels.on));
  $('#wheel-color').value = design.wheels.color;
  press($('[data-choice=wheelFinish]'), design.wheels.finish);
  press($('#rooms'), design.room);
  if (document.activeElement !== $('#car-length')) $('#car-length').value = design.length;
  if (document.activeElement !== $('#film-price')) $('#film-price').value = design.price || '';

  press($('[data-choice=zone]'), trim.zone);
  press($('[data-choice=tool]'), trim.tool);
  show('#brush-row', trim.tool === 'brush');
  show('#mirror-row', trim.tool === 'brush');
  setSlider($('[name=brush]'), trim.brush);
  setSlider($('[name=tolerance]'), design.tolerance);
  $('#paint-color').value = design.paint;
  $('#pick-paint').setAttribute('aria-pressed', String(trim.picking));

  show('#grab', tab === 'graphics' && layerNow());
  press($('#grab'), grab);
  stage.invalidate();
}

let drawnLayers = '';
function drawLayers() {
  const key = JSON.stringify([selected, design.layers.map((l) => [l.id, l.name, l.hidden, thumbOf(l)])]);
  if (key === drawnLayers) return;
  drawnLayers = key;
  const { layers } = design;
  show('#layers-block', layers.length);
  show('#no-layers', !layers.length);
  $('#layer-count').textContent = `${layers.length} of ${MAX_LAYERS}`;
  const button = (label, text, act, disabled = false) =>
    el('button', { type: 'button', class: 'icon-btn mini', title: label, 'aria-label': label, disabled, onclick: act }, text);
  $('#layers').replaceChildren(...layers.map((layer, i) => {
    const thumb = thumbOf(layer);
    const move = (by) => edit(() => { layers.splice(i, 1); layers.splice(i + by, 0, layer); }, { now: true });
    return el('li', { class: `layer-row ${layer.hidden ? 'opacity-50' : ''}`, 'aria-current': String(layer.id === selected) },
      el('button', { type: 'button', class: 'flex min-w-0 flex-1 items-center gap-2.5 text-left touch:basis-full', onclick: () => select(layer.id === selected ? null : layer.id) },
        el('span', { class: 'thumb-checks grid size-10 shrink-0 place-items-center overflow-hidden rounded-sm text-lg font-bold' },
          thumb ? el('img', { src: thumb, alt: '', class: 'size-full object-cover' }) : 'Aa'),
        el('span', { class: 'truncate text-sm font-medium' }, layer.name)),
      button('Bring forward', '↑', () => move(1), i === layers.length - 1),
      button('Send back', '↓', () => move(-1), i === 0),
      button(layer.hidden ? 'Show' : 'Hide', $(layer.hidden ? '#icon-shut' : '#icon-eye').content.cloneNode(true), () => edit(() => { layer.hidden = !layer.hidden; }, { now: true })),
      button('Duplicate', '⧉', () => duplicate(layer), layers.length >= MAX_LAYERS),
      button('Remove', '✕', () => removeLayer(layer.id)));
  }).reverse());
}

const AXES = {
  drape: ['Along', 'Up and over'], sides: ['Along', 'Height'], top: ['Across', 'Along'], hood: ['Across', 'Along'],
  front: ['Across', 'Height'], rear: ['Across', 'Height'],
};

function drawLayerForm() {
  const layer = layerNow();
  show('#layer', layer);
  if (!layer) return;
  const form = $('#layer');
  for (const name of ['w', 'rotate', 'x', 'y', 'reach', 'opacity', 'brightness', 'contrast', 'saturation', 'hue', 'knockout']) setSlider(form.elements[name], layer[name]);
  for (const name of ['mode', 'side', 'fold', 'tile', 'blend', 'font', 'plate']) press($(`[data-choice=${name}]`, form), layer[name]);
  const { mode } = layer;
  if (AXES[mode]) ['x', 'y'].forEach((name, i) => { form.elements[name].previousElementSibling.textContent = AXES[mode][i]; });
  $$('[data-planar]', form).forEach((n) => { n.hidden = mode === 'spot'; });
  show('#side-row', mode === 'sides');
  show('#reach-row', mode !== 'drape');
  show('#fold-row', mode === 'drape');
  show('#readable-row', mode === 'sides' || (mode === 'spot' && layer.both));
  form.elements.readable.checked = layer.readable;
  show('#both-row', mode === 'spot');
  form.elements.both.checked = layer.both;
  $('#flip').setAttribute('aria-pressed', String(layer.flip));
  show('#text-fields', layer.kind === 'text');
  if (layer.kind === 'text') {
    if (document.activeElement !== form.elements.text) form.elements.text.value = layer.text;
    form.elements.color.value = layer.color;
    form.elements.plateColor.value = layer.plateColor;
    show('#plate-color', layer.plate !== 'none');
  }
  show('#pattern-fields', layer.kind === 'pattern');
  if (layer.kind === 'pattern') {
    const box = $('#pattern-colors');
    if (box.dataset.for !== layer.id) {
      box.dataset.for = layer.id;
      box.replaceChildren(...layer.colors.map((_, i) => el('input', {
        type: 'color', class: 'h-10 w-12 touch:h-11', 'aria-label': `Pattern colour ${i + 1}`,
        oninput: (e) => { edit(() => { layerNow().colors[i] = e.target.value; }); redraw(); },
      })));
    }
    $$('input', box).forEach((input, i) => { input.value = layer.colors[i]; });
  }
}

/** Re-render the selected layer's pixels, at most once per frame. */
let redrawing;
function redraw() {
  redrawing ??= requestAnimationFrame(async () => {
    redrawing = null;
    const layer = layerNow();
    if (!layer) return;
    await render(layer);
    car.apply(design);
    refresh();
  });
}

function select(layerId) {
  selected = layerId;
  if (layerId) grab = 'move';
  refresh();
}

function removeLayer(layerId) {
  edit(() => { design.layers = design.layers.filter((l) => l.id !== layerId); }, { now: true });
  car.art.drop(layerId);
  if (selected === layerId) select(design.layers.at(-1)?.id ?? null);
}

const roomLeft = () => {
  if (design.layers.length < MAX_LAYERS) return true;
  toast(`A car holds ${MAX_LAYERS} images at once. Remove one to add another.`, { bad: true });
  return false;
};

async function place(layer) {
  if (!roomLeft()) return;
  await render(layer);
  edit(() => design.layers.push(layer), { now: true });
  select(layer.id);
}

async function duplicate(layer) {
  if (!roomLeft()) return;
  const twin = newLayer({ ...structuredClone(layer), id: undefined, name: `${layer.name} copy` });
  twin.id = newLayer({}).id;
  if (twin.mode !== 'spot') twin.x += 0.25;
  await place(twin);
}

async function addImages(files) {
  for (const file of files) {
    if (!roomLeft()) return;
    try {
      const { asset } = await api(`${path}/assets`, { method: 'POST', form: formOf('image', file) });
      const image = await loadImage(`/api/cars${path}/assets/${asset}`);
      const layer = newLayer({
        kind: 'image', asset, name: file.name?.replace(/\.\w+$/, '') || 'Image', aspect: image.naturalWidth / image.naturalHeight,
      });
      // The first picture covers the car; later ones, usually logos, start smaller on the sides.
      if (design.layers.length) { layer.mode = 'sides'; settle(layer, car); } else fill(layer, car);
      await place(layer);
      drawImagePalette();
    } catch (error) { toast(error.message, { bad: true }); }
  }
}

function addPattern(name) {
  const p = PATTERNS[name];
  const layer = newLayer({ kind: 'pattern', pattern: name, name: p.label, colors: [...p.colors], mode: 'drape', tile: 'repeat', y: -1, w: 2, ...p.place });
  return place(layer);
}

function addText() {
  const layer = newLayer({
    kind: 'text', name: 'Lettering', text: 'YOUR NAME', font: 'wide', color: '#14202a', plate: 'none', plateColor: '#ffffff', mode: 'sides', aspect: 5,
  });
  settle(layer, car);
  layer.w = 2.2;
  return place(layer).then(() => { const f = $('#layer').elements.text; f.focus(); f.select(); });
}

function changeMode(mode) {
  const layer = layerNow();
  edit(() => {
    layer.mode = mode;
    if (mode === 'spot') layer.spot = spotInView();
    settle(layer, car);
    if (mode === 'spot') layer.tile = 'once';
  }, { now: true });
  const view = { top: 'top', hood: 'hood', front: 'front', rear: 'rear' }[mode];
  if (view) stage.view(view);
  else if (mode === 'sides' && Math.abs(stage.camera.position.z) < 2) stage.view('right');
}

/** The surface in the middle of the screen, or the right-hand door. */
function spotInView() {
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(0, 0), stage.camera);
  const hit = car.hit(ray);
  return hit ? { at: hit.point.toArray(), normal: car.calmNormal(hit).toArray() } : { at: [0, 0.65, car.halfWidth], normal: [0, 0, 1] };
}

function drawSwatches() {
  const { film } = design;
  $('#swatches').replaceChildren(...filmsFor(film.finish).map((f) => {
    const node = chip({ ...f, finish: film.finish, onclick: () => wear(f.color, f.color2) });
    node.dataset.key = f.color + (film.finish === 'shift' ? f.color2 : '');
    return node;
  }));
}

function drawImagePalette() {
  const colours = [...new Set(design.layers.flatMap((l) => palettes.get(l.asset) ?? []))].slice(0, 12);
  show('#from-image', colours.length);
  $('#image-palette').replaceChildren(...colours.map((color) => {
    const node = chip({ name: color, color, finish: design.film.finish === 'shift' ? 'gloss' : design.film.finish, onclick: () => wear(color) });
    node.dataset.key = color;
    return node;
  }));
}

function wear(color, color2, sweep = true) {
  edit(({ film }) => { film.on = true; film.color = color; if (color2) film.color2 = color2; }, { now: sweep });
  if (sweep) car.reveal();
}

function openTab(name) {
  tab = name;
  for (const t of $$('[role=tab]')) {
    const on = t.id === `tab-${name}`;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    show(`#${t.getAttribute('aria-controls')}`, on);
  }
  trim.picking = false;
  car.showZones(name === 'trim');
  if (name === 'graphics' && !layerNow()) selected = design.layers.at(-1)?.id ?? null;
  if (name === 'film') drawImagePalette();
  if (name === 'extras') estimate();
  refresh();
}

let area;
async function estimate() {
  const { wrappedArea } = await import('./engine/measure.js');
  area = wrappedArea(car, stage);
  drawEstimate();
}

// Film is cut in rectangles far bigger than the panels. Trade guides put a mid-size saloon at
// 13 to 20 m off a 1.52 m roll, which is about 2.4 times the surface this measures on one.
const CUTTING = 2.4;

function estimateNumbers() {
  const metres = area * design.length ** 2;
  const order = metres * CUTTING;
  return { metres, order, roll: order / 1.52, cost: order * design.price };
}

function drawEstimate() {
  if (area === undefined) return;
  const { metres, order, roll, cost } = estimateNumbers();
  const row = (label, value, strong) => el('div', { class: `flex justify-between gap-4 ${strong ? 'text-base font-semibold' : ''}` }, el('dt', {}, label), el('dd', { class: 'tabular-nums' }, value));
  $('#estimate').replaceChildren(
    row('Surface covered', `${metres.toFixed(1)} m²`), row('Film to order', `${order.toFixed(1)} m²`),
    row('Off a 1.52 m roll', `${roll.toFixed(1)} m`, true),
    ...(design.price > 0 ? [row('Film cost', cost.toLocaleString(undefined, { maximumFractionDigits: 0 }), true)] : []),
  );
}

// --- wiring ----------------------------------------------------------------------------------

function setUpEditing() {
  before = JSON.stringify(design);
  $('#saved').textContent = 'Saved';
  if (!info.thumb) queueSave();

  handles = new Handles($('#handles'), stage, car, {
    get: () => (tab === 'graphics' && $('#split').hidden ? layerNow() : null),
    edit: (change) => edit(() => change(layerNow())),
    commit: () => { clearTimeout(pause); commit(); },
    moving: () => grab === 'move',
    clear: () => {
      const { top, bottom } = $('#stage').getBoundingClientRect();
      const views = $('#views').getBoundingClientRect(); // empty while hidden
      return { top: Math.max(0, $('#grab').getBoundingClientRect().bottom - top), bottom: views.height ? bottom - views.top : 0 };
    },
  });
  setUpPanel();

  for (const t of $$('[role=tab]')) t.addEventListener('click', () => openTab(t.id.slice(4)));
  $('[role=tablist]').addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const tabs = $$('[role=tab]');
    const next = tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length];
    next.focus();
    openTab(next.id.slice(4));
  });

  // Film
  $('#finishes').append(...Object.entries(FINISHES).map(([value, f]) => el('button', {
    type: 'button', value, onclick: () => {
      edit(({ film }) => {
        const was = film.finish;
        film.finish = value;
        film.on = true;
        if (value === 'shift' && was !== 'shift') { const [f0] = filmsFor('shift'); film.color = f0.color; film.color2 = f0.color2; }
      }, { now: true });
      drawSwatches();
      drawImagePalette();
      refresh();
    },
  }, f.label)));
  drawSwatches();
  drawImagePalette();
  $('#film-color').addEventListener('input', (e) => wear(e.target.value, null, false));
  $('#film-color2').addEventListener('input', (e) => edit(({ film }) => { film.color2 = e.target.value; }));
  $('#film-hex').addEventListener('change', (e) => {
    const hex = `#${e.target.value.replace('#', '').trim()}`.toLowerCase();
    const full = /^#[0-9a-f]{3}$/.test(hex) ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex;
    if (/^#[0-9a-f]{6}$/.test(full)) wear(full);
    else { toast('Use a six-digit code like #FF7A1A.', { bad: true }); e.target.value = design.film.color; }
  });
  $('#film-off').addEventListener('click', () => edit(({ film }) => { film.on = !film.on; }, { now: true }));

  // Images
  $('#add-images').addEventListener('change', (e) => { addImages([...e.target.files]); e.target.value = ''; });
  $('#add-text').addEventListener('click', addText);
  $('#toggle-patterns').addEventListener('click', (e) => {
    const box = $('#patterns');
    box.hidden = !box.hidden;
    e.currentTarget.setAttribute('aria-expanded', String(!box.hidden));
    if (box.childElementCount) return;
    box.append(...Object.entries(PATTERNS).map(([name, p]) => el('button', { type: 'button', class: 'grid gap-1 text-center text-xs font-medium', onclick: () => addPattern(name) },
      el('img', { src: drawPattern(name, p.colors, 160).toDataURL(), alt: '', class: 'thumb-checks aspect-square w-full rounded-sm' }), p.label)));
  });
  const form = $('#layer');
  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('input', (e) => {
    const { name, value, type, checked } = e.target;
    const layer = layerNow();
    if (!name || !layer) return;
    edit(() => {
      layer[name] = type === 'range' ? Number(value) : type === 'checkbox' ? checked : value;
      if (name === 'text') layer.name = value.trim() || 'Lettering';
    });
    if (['text', 'color', 'plateColor'].includes(name)) redraw();
  });
  form.addEventListener('click', (e) => {
    const button = e.target.closest('[data-choice] button');
    if (!button) return;
    const { choice } = button.closest('[data-choice]').dataset;
    if (choice === 'mode') return changeMode(button.value);
    edit(() => {
      const layer = layerNow();
      layer[choice] = button.value;
      if (choice === 'fold' && layer.kind === 'image') fill(layer, car);
    }, { now: true });
    if (['font', 'plate'].includes(choice)) redraw();
  });
  $('#fit').addEventListener('click', () => edit(() => fill(layerNow(), car), { now: true }));
  $('#flip').addEventListener('click', () => edit(() => { layerNow().flip = !layerNow().flip; }, { now: true }));
  $('#center').addEventListener('click', () => edit(() => {
    const { w } = layerNow();
    settle(layerNow(), car);
    layerNow().w = w;
    layerNow().x = 0;
  }, { now: true }));
  $('#reset-adjust').addEventListener('click', () => edit(() => Object.assign(layerNow(), ADJUSTMENTS), { now: true }));
  $('#grab').addEventListener('click', (e) => { if (e.target.value) { grab = e.target.value; refresh(); } });

  // Drop or paste pictures anywhere
  const view = $('#stage');
  view.addEventListener('dragover', (e) => e.preventDefault());
  view.addEventListener('drop', (e) => { e.preventDefault(); openTab('graphics'); addImages([...e.dataTransfer.files]); });
  addEventListener('paste', (e) => { if (e.clipboardData?.files.length) { openTab('graphics'); addImages([...e.clipboardData.files]); } });

  setUpTrim();

  // Extras
  $('[name=tint]').addEventListener('input', (e) => edit(({ glass }) => { glass.tint = Number(e.target.value); }));
  $('#wheels-on').addEventListener('click', () => edit(({ wheels }) => { wheels.on = !wheels.on; }, { now: true }));
  $('#wheel-color').addEventListener('input', (e) => edit(({ wheels }) => { wheels.on = true; wheels.color = e.target.value; }));
  $('[data-choice=wheelFinish]').addEventListener('click', (e) => { if (e.target.value) edit(({ wheels }) => { wheels.on = true; wheels.finish = e.target.value; }, { now: true }); });
  $('#rooms').append(...Object.entries(ROOM_LABELS).map(([value, label]) => el('button', { type: 'button', value, onclick: () => { stage.room(value); edit((d) => { d.room = value; }, { now: true }); } }, label)));
  $('#car-length').addEventListener('input', (e) => { const v = Number(e.target.value); if (v >= 2 && v <= 9) { edit((d) => { d.length = v; }); drawEstimate(); } });
  $('#film-price').addEventListener('input', (e) => { edit((d) => { d.price = Math.max(0, Number(e.target.value) || 0); }); drawEstimate(); });

  // Header
  $('#undo').addEventListener('click', undo);
  $('#redo').addEventListener('click', redo);
  $('#car-name').addEventListener('change', async (e) => {
    try {
      const { name } = await api(path, { method: 'PATCH', json: { name: e.target.value } });
      e.target.value = info.name = name;
      document.title = `${name} - CustomCarWrap`;
    } catch (error) { toast(error.message, { bad: true }); }
  });
  $('#share').addEventListener('click', () => {
    // Messengers show this picture under the link, so have it ready before the link is pasted.
    queueSave();
    clearTimeout(saveTimer);
    saving = saving.then(saveAll);
    $('#share-link').value = `${location.origin}/view/${id}`;
    $('#share-dialog').showModal();
  });
  $('#copy-link').addEventListener('click', async () => {
    const link = $('#share-link');
    try { await navigator.clipboard.writeText(link.value); } catch {
      // Browsers only allow the clipboard over HTTPS. On a home network, the old way still works.
      link.select();
      if (!document.execCommand('copy')) return;
    }
    $('#share-dialog').close();
    toast('Link copied');
  });
  show('#send-link', touch && navigator.share);
  $('#send-link').addEventListener('click', () => navigator.share({ title: info.name, url: $('#share-link').value }).catch(() => {}));

  addEventListener('keydown', (e) => {
    const typing = e.target.matches('input:not([type=range]):not([type=checkbox]), select, textarea') || $('dialog[open]');
    if (typing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    const layer = tab === 'graphics' && layerNow();
    if (!layer || e.ctrlKey || e.metaKey || e.target.matches('[type=range], [role=tab]')) return;
    const step = e.shiftKey ? 0.1 : 0.01;
    const keys = {
      ArrowLeft: (l) => { l.x -= step; }, ArrowRight: (l) => { l.x += step; }, ArrowUp: (l) => { l.y += step; }, ArrowDown: (l) => { l.y -= step; },
      '[': (l) => { l.rotate -= e.shiftKey ? 15 : 1; }, ']': (l) => { l.rotate += e.shiftKey ? 15 : 1; },
      '+': (l) => { l.w *= 1.04; }, '=': (l) => { l.w *= 1.04; }, '-': (l) => { l.w /= 1.04; },
    };
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); return removeLayer(layer.id); }
    if (keys[e.key]) { e.preventDefault(); edit(() => keys[e.key](layer)); }
  });

  refresh();
}

/** Under the car, the tools can be dragged taller, or down to just their tabs. */
function setUpPanel() {
  const panel = $('#panel'), grip = $('#panel-grip');
  const least = () => grip.offsetHeight + $('[role=tablist]').offsetHeight;
  const stops = () => [least(), innerHeight * 0.46, innerHeight * 0.75];
  let stop = 1, drag = null;
  const settle = (to) => {
    stop = to;
    panel.style.setProperty('--panel', to === 0 ? `calc(${least()}px + env(safe-area-inset-bottom))` : ['', '46dvh', '75dvh'][to]);
    grip.setAttribute('aria-expanded', String(to > 0));
    $('#panel-body').inert = to === 0;
  };
  grip.addEventListener('pointerdown', (e) => {
    grip.setPointerCapture(e.pointerId);
    drag = { y: e.clientY, height: panel.offsetHeight, moved: false };
  });
  grip.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const by = drag.y - e.clientY;
    if (Math.abs(by) > 5) drag.moved = true;
    if (!drag.moved) return;
    const [low, , high] = stops();
    panel.style.setProperty('--panel', `${Math.min(high, Math.max(low, drag.height + by))}px`);
  });
  const drop = () => {
    if (drag?.moved) {
      const now = panel.offsetHeight;
      const gaps = stops().map((s) => Math.abs(s - now));
      settle(gaps.indexOf(Math.min(...gaps)));
    }
  };
  grip.addEventListener('pointerup', drop);
  grip.addEventListener('pointercancel', () => { drop(); drag = null; });
  grip.addEventListener('click', () => {
    if (!drag?.moved) settle(stop === 0 ? 1 : 0);
    drag = null;
  });
  $('[role=tablist]').addEventListener('click', (e) => { if (stop === 0 && e.target.closest('[role=tab]')) settle(1); });
  // Beside the car there is no grip, so nothing may stay folded away.
  addEventListener('resize', () => { if (!grip.offsetHeight) $('#panel-body').inert = false; else if (stop === 0) settle(0); });
}

function setUpTrim() {
  const canvas = stage.canvas;
  const pick = (name, key) => $(`[data-choice=${name}]`).addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) { trim[key] = b.value; trim.picking = false; refresh(); }
  });
  pick('zone', 'zone');
  pick('tool', 'tool');
  $('[name=brush]').addEventListener('input', (e) => { trim.brush = Number(e.target.value); refresh(); });
  $('#mirror').addEventListener('change', (e) => { trim.mirror = e.target.checked; });
  $('#paint-color').addEventListener('input', (e) => edit((d) => { d.paint = e.target.value; }));
  $('#pick-paint').addEventListener('click', () => { trim.picking = !trim.picking; car.showZones(!trim.picking); refresh(); });
  let wait;
  const detect = () => { car.zones.remember(); car.detect(design); maskEdited(); };
  $('[name=tolerance]').addEventListener('input', (e) => {
    edit((d) => { d.tolerance = Number(e.target.value); });
    clearTimeout(wait);
    wait = setTimeout(detect, 160);
  });
  $('#detect').addEventListener('click', detect);
  $('#turn-round').addEventListener('click', () => { edit((d) => { d.turned = !d.turned; car.turn(); }, { now: true }); });
  if (info.sample) { show('#detect-block', false); show('#facing-block', false); }

  let last = null, stroke = null, tap = null;
  const aim = (e) => car.hit(handles.castFrom(e));
  // Capture phase on the parent, so a stroke that starts on the car never reaches the orbit controls.
  $('#stage').addEventListener('pointerdown', (e) => {
    if (tab !== 'trim' || e.target !== canvas || e.button || !e.isTrusted) return; // untrusted: one we handed on below
    if (stroke && e.pointerId !== stroke.pointerId) {
      // A second finger means they want to look around: take the dab back and give both to the camera.
      last = null;
      car.zones.undo();
      const first = stroke;
      stroke = null;
      canvas.dispatchEvent(new PointerEvent('pointerdown', first));
      return;
    }
    tap = tap || (e.pointerType === 'touch' && handles.looking.size) ? null : e;
    if (trim.picking || trim.tool === 'fill' || !tap) return;
    const hit = aim(e);
    if (!hit) return;
    tap = null;
    e.stopPropagation();
    if (hit.mesh.userData.part === undefined) return toast("This part can't be re-marked on the sample car.");
    car.zones.remember();
    canvas.setPointerCapture(e.pointerId);
    last = hit;
    stroke = e;
    car.zones.paint(trim.zone, hit.point, hit.point, hit.normal, trim.brush / 2, trim.mirror);
    stage.invalidate();
  }, { capture: true });
  // Filling and colour picking wait for a tap, so a drag or pinch that starts on the car still turns it.
  canvas.addEventListener('pointerup', (e) => {
    const from = tap;
    tap = null;
    if (!from || tab !== 'trim' || from.pointerId !== e.pointerId || Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) > 6) return;
    if (!trim.picking && trim.tool !== 'fill') return;
    const hit = aim(from);
    if (!hit) return;
    if (trim.picking) {
      const colour = car.colourAt(hit);
      if (colour) { edit((d) => { d.paint = colour; }, { now: true }); detect(); }
      trim.picking = false;
      car.showZones(true);
      return refresh();
    }
    if (hit.mesh.userData.part === undefined) return toast("This part can't be re-marked on the sample car.");
    car.zones.remember();
    const panel = car.panelAt(hit);
    car.zones.fill(trim.zone, panel.part, panel.triangles);
    maskEdited();
  });
  canvas.addEventListener('pointercancel', () => { tap = null; });
  canvas.addEventListener('pointermove', (e) => {
    if (!last || e.pointerId !== stroke.pointerId) return;
    const hit = aim(e);
    if (!hit) return;
    // Don't smear across a gap when the pointer jumps from one surface to another.
    const near = hit.point.distanceTo(last.point) < 0.8;
    car.zones.paint(trim.zone, near ? last.point : hit.point, hit.point, hit.normal, trim.brush / 2, trim.mirror);
    last = hit;
    stage.invalidate();
  });
  const lift = () => { if (last) { last = stroke = null; car.zones.publish(); maskEdited(); } };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
}

function setUpViewing() {
  $('#views').addEventListener('click', (e) => { const b = e.target.closest('button[value]'); if (b?.value) stage.view(b.value); });
  $('#spin').addEventListener('click', (e) => {
    const on = !stage.controls.autoRotate;
    stage.controls.autoRotate = on;
    e.currentTarget.setAttribute('aria-pressed', String(on));
    stage.invalidate();
  });
  $('#compare').addEventListener('click', (e) => {
    const on = $('#split').hidden;
    $('#split').hidden = !on;
    e.currentTarget.setAttribute('aria-pressed', String(on));
    car.compare(on ? Number($('#split input').value) : null);
    if (on) stage.view('right');
  });
  $('#split input').addEventListener('input', (e) => car.compare(-Number(e.target.value)));
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $('#export').addEventListener('click', () => $('#export-dialog').showModal());
  $('#export-dialog').addEventListener('click', (e) => {
    const { export: what } = e.target.closest('[data-export]')?.dataset ?? {};
    if (what) runExport(what);
  });
  $('#send-export').addEventListener('click', () => navigator.share({ files: [made] }).catch(() => {}));
  $('#copy-car')?.addEventListener('click', async () => {
    try { location.href = `/studio/${(await api(`${path}/copy`, { method: 'POST' })).id}`; } catch (error) { toast(error.message, { bad: true }); }
  });
}

/** Phones bury downloads in a folder, so also offer the share sheet, which reaches Photos and messages. */
let made = null;
function keep(save, blob, name) {
  save(blob, name);
  made = new File([blob], name, { type: blob.type.split(';')[0] });
  show('#send-export', touch && navigator.canShare?.({ files: [made] }));
}

async function runExport(what) {
  show('#send-export', false);
  const status = $('#export-status');
  const buttons = $$('[data-export]');
  buttons.forEach((b) => { b.disabled = true; });
  status.textContent = 'Working';
  const name = (info.name || 'car').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'car';
  const zones = car.uniforms.uShow.value;
  car.showZones(false);
  $('#split').hidden = true;
  $('#compare').setAttribute('aria-pressed', 'false');
  car.compare(null);
  await sleep(40);
  try {
    const { picture, proofSheet, turntable, model, save } = await import('./engine/exporter.js');
    if (what === 'image') keep(save, await picture(stage, { clear: $('#export-clear').checked, large: $('#export-4k').checked }), `${name}.png`);
    if (what === 'sheet') {
      if (area === undefined) { const { wrappedArea } = await import('./engine/measure.js'); area = wrappedArea(car, stage); }
      const { film, layers, glass } = design;
      const { metres, roll } = estimateNumbers();
      keep(save, await proofSheet(stage, {
        title: info.name,
        lines: [
          `Film: ${film.on ? `${filmName(film)}, ${FINISHES[film.finish].label.toLowerCase()} (${film.color.toUpperCase()})` : 'factory paint'}`,
          `Surface: ${metres.toFixed(1)} m², about ${roll.toFixed(1)} m off a 1.52 m roll, offcuts included`,
          `Images: ${layers.filter((l) => !l.hidden).map((l) => l.name).join(', ') || 'none'}`,
          `Window tint: ${Math.round(glass.tint * 100)}%    Wheels: ${design.wheels.on ? `${design.wheels.color.toUpperCase()} ${design.wheels.finish}` : 'as they are'}`,
        ],
      }), `${name}-proof.png`);
    }
    if (what === 'video') {
      const { blob, extension } = await turntable(stage, (t) => { status.textContent = `Recording, ${Math.round(t * 100)}%`; });
      keep(save, blob, `${name}-turntable.${extension}`);
    }
    if (what === 'model') keep(save, await model(car, stage), `${name}.glb`);
    status.textContent = 'Saved to your downloads.';
  } catch (error) {
    console.error(error);
    status.textContent = `That export didn't work. ${error.message}`;
  }
  buttons.forEach((b) => { b.disabled = false; });
  car.showZones(Boolean(zones));
}

open().catch((error) => {
  console.error(error);
  info = { error: `${error.message} Reload the page to try again.` };
  showFailure();
});
