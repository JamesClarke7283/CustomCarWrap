import { Car } from './engine/car.js';
import { Stage } from './engine/stage.js';
import { newDesign } from './design.js';
import { HERO_WRAPS } from './films.js';
import { $, $$, api, chip, press, toast } from './ui.js';

// --- upload ------------------------------------------------------------------------------

const form = $('#upload');
const drop = $('#drop');
let photo = null;
let quality = 'standard';

function complain(message) {
  const line = $('#upload-error');
  line.textContent = message ?? '';
  line.hidden = !message;
}

function choose(file) {
  if (!file || form.hasAttribute('aria-disabled')) return;
  if (!file.type.startsWith('image/')) return complain("That file isn't an image. Use a JPG, PNG or WebP.");
  if (file.size > 24e6) return complain('That photo is over 24 MB. Export a smaller copy and try again.');
  complain();
  photo = file;
  $('#drop-title').textContent = file.name || 'Pasted photo';
  $('#drop-hint').textContent = 'Click to use a different one';
  URL.revokeObjectURL(drop.dataset.url);
  drop.dataset.url = URL.createObjectURL(file);
  drop.style.background = `linear-gradient(rgb(255 255 255 / .78), rgb(255 255 255 / .78)), url("${drop.dataset.url}") center / cover`;
  $('#chosen').hidden = false;
}

$('#photo').addEventListener('change', (e) => choose(e.target.files[0]));
for (const type of ['dragover', 'dragleave', 'drop']) {
  document.addEventListener(type, (e) => {
    e.preventDefault();
    drop.toggleAttribute('data-over', type === 'dragover');
    if (type === 'drop') choose(e.dataTransfer.files[0]);
  });
}
document.addEventListener('paste', (e) => choose([...e.clipboardData.files][0]));
$('[data-choice=quality]').addEventListener('click', (e) => {
  if (!e.target.value) return;
  quality = e.target.value;
  press(e.currentTarget, quality);
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!photo) return;
  const button = $('#chosen .btn-main');
  button.disabled = true;
  complain();
  const body = new FormData();
  body.append('photo', photo);
  body.append('quality', quality);
  // XMLHttpRequest because fetch can't report upload progress.
  const request = new XMLHttpRequest();
  request.open('POST', '/api/cars');
  request.setRequestHeader('X-CCW', '1');
  request.responseType = 'json';
  request.upload.onprogress = ({ loaded, total }) => { button.textContent = `Uploading, ${Math.round((loaded / total) * 100)}%`; };
  const failed = (message) => {
    button.disabled = false;
    button.textContent = 'Build my car in 3D';
    complain(message);
  };
  request.onload = () => (request.status === 201 ? location.assign(`/studio/${request.response.id}`) : failed(request.response?.error ?? 'The upload failed. Try again.'));
  request.onerror = () => failed("Can't reach the server. Check your connection and try again.");
  request.send(body);
});

$('#sample').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try { location.assign(`/studio/${(await api('/sample', { method: 'POST' })).id}`); } catch (error) {
    e.target.disabled = false;
    toast(error.message, { bad: true });
  }
});

// --- your cars ----------------------------------------------------------------------------

for (const button of $$('[data-delete]')) {
  button.addEventListener('click', () => {
    const dialog = $('#confirm-delete');
    const item = button.closest('[data-car]');
    $('[data-name]', dialog).textContent = button.dataset.delete;
    dialog.returnValue = '';
    dialog.onclose = async () => {
      if (dialog.returnValue !== 'yes') return;
      try {
        await api(`/${item.dataset.car}`, { method: 'DELETE' });
        item.remove();
        toast(`Deleted ${button.dataset.delete}`);
      } catch (error) { toast(error.message, { bad: true }); }
    };
    dialog.showModal();
  });
}

// --- the car behind the headline -------------------------------------------------------------

async function hero() {
  const meta = await (await fetch('/api/cars/sample/meta')).json();
  const stage = new Stage($('#hero-stage canvas'));
  stage.controls.enabled = false;
  const place = () => {
    const wide = innerWidth >= 640;
    stage.offset = wide ? [0.1, 0.1] : [0, 0.02];
    stage.resize();
    stage.view('hero', true);
    if (wide) stage.camera.position.multiplyScalar(1.12);
  };
  addEventListener('resize', place);
  const car = await Car.load(stage, '/static/models/sample.glb', meta, { sample: true });
  car.detect({});
  const design = newDesign({ paint: '#8f1220' });
  design.glass.tint = 0.45;
  const deck = $('#hero-deck');
  const wear = ({ color, color2, finish }, node) => {
    Object.assign(design.film, { on: true, color, finish, color2: color2 ?? color });
    $$('.chip', deck).forEach((c) => c.setAttribute('aria-pressed', String(c === node)));
    car.apply(design);
    car.reveal(1300);
  };
  const chips = HERO_WRAPS.map((wrap) => {
    const node = chip({ ...wrap, onclick: () => wear(wrap, node) });
    return node;
  });
  deck.append(...chips);
  place();
  wear(HERO_WRAPS[0], chips[0]);
}
hero().catch((error) => console.error('The car preview could not start', error));
