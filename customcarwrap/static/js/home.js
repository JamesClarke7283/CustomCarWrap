import { Car } from './engine/car.js';
import { Stage } from './engine/stage.js';
import { newDesign } from './design.js';
import { HERO_WRAPS } from './films.js';
import { touch } from './device.js';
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
  complain();
  photo = file;
  $('#drop-title').textContent = file.name || 'Pasted photo';
  $('#drop-hint').textContent = touch ? 'Tap to use a different one' : 'Click to use a different one';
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

/**
 * Only for photos near the server's size limit. Anything else goes up untouched: browsers shrink
 * differently, and the server recognises a photo it has already built by its exact contents.
 */
async function lighter(file) {
  if (file.size < 15e6) return file;
  try {
    const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.94));
    return blob && blob.size < file.size ? new File([blob], file.name || 'photo.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; } // the server can still try to read it
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!photo) return;
  const button = $('#chosen .btn-main');
  button.disabled = true;
  complain();
  const body = new FormData();
  const picture = await lighter(photo);
  if (picture.size > 24e6) {
    button.disabled = false;
    return complain('That photo is over 24 MB. Export a smaller copy and try again.');
  }
  body.append('photo', picture);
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
    $('#delete-model').checked = false;
    dialog.onclose = async () => {
      if (dialog.returnValue !== 'yes') return;
      try {
        await api(`/${item.dataset.car}${$('#delete-model').checked ? '?model=1' : ''}`, { method: 'DELETE' });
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
    const flat = matchMedia('(orientation: landscape) and (max-height: 32rem)').matches; // a phone on its side
    const upright = innerHeight > innerWidth;
    if (upright) { // sit in the gap between the headline and the upload box
      const box = $('#hero-stage').getBoundingClientRect();
      const gap = ($('h1').getBoundingClientRect().bottom + form.getBoundingClientRect().top) / 2 - box.top;
      stage.offset = [-0.01, gap / box.height - 0.5];
    } else stage.offset = flat ? [-0.2, 0.08] : [0.1, 0.1];
    stage.resize();
    stage.view('hero', true);
    stage.camera.position.multiplyScalar(upright ? 1.25 : 1.12);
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
