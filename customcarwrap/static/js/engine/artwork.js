// Turns a layer into pixels: an uploaded image, a generated pattern, or lettering.

const make = (w, h = w) => {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  return [c, c.getContext('2d')];
};

// Deterministic, so a saved design looks identical when it's reopened.
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const S = 1024;

/** Draw something nine times so it wraps cleanly at the tile edges. */
const wrapped = (ctx, draw) => {
  for (const dx of [-S, 0, S]) for (const dy of [-S, 0, S]) {
    ctx.save();
    ctx.translate(dx, dy);
    draw();
    ctx.restore();
  }
};

const blobs = (ctx, color, count, size, rand) => {
  ctx.fillStyle = color;
  for (let i = 0; i < count; i++) {
    const x = rand() * S, y = rand() * S, r = size * (0.6 + rand() * 0.8), turn = rand() * 7, n = 9;
    const spikes = Array.from({ length: n }, () => 0.55 + rand() * 0.75);
    wrapped(ctx, () => {
      ctx.beginPath();
      for (let k = 0; k <= n; k++) {
        const at = (j) => {
          const a = turn + ((j % n) / n) * Math.PI * 2, d = r * spikes[j % n];
          return [x + Math.cos(a) * d * 1.5, y + Math.sin(a) * d * 0.8];
        };
        const [px, py] = at(k), [qx, qy] = at(k + 1);
        if (k === 0) ctx.moveTo((px + qx) / 2, (py + qy) / 2);
        else ctx.quadraticCurveTo(px, py, (px + qx) / 2, (py + qy) / 2);
      }
      ctx.fill();
    });
  }
};

export const PATTERNS = {
  stripes: {
    label: 'Racing stripes', colors: ['#f4f4f0', '#f4f4f0'], place: { mode: 'top', tile: 'once', w: 0.62, aspect: 0.13, reach: 0.9, y: 0 },
    draw(ctx, [a, b]) {
      ctx.fillStyle = a;
      ctx.fillRect(S * 0.02, 0, S * 0.4, S);
      ctx.fillStyle = b;
      ctx.fillRect(S * 0.58, 0, S * 0.4, S);
    },
  },
  rally: {
    label: 'Side bands', colors: ['#d7261e', '#f2a900', '#1b3f8b'], place: { mode: 'sides', tile: 'once', w: 4.7, aspect: 9, y: 0.62, reach: 0.6 },
    draw(ctx, colors) {
      colors.forEach((c, i) => {
        ctx.fillStyle = c;
        ctx.fillRect(0, S * (0.04 + i * 0.32), S, S * 0.27);
      });
    },
  },
  fade: {
    label: 'Dot fade', colors: ['#16212b'], place: { mode: 'sides', tile: 'once', w: 4.7, aspect: 3.3, y: 0.68, reach: 0.65 },
    draw(ctx, [a]) {
      ctx.fillStyle = a;
      const across = 66, down = 40;
      for (let i = 0; i < across; i++) for (let j = 0; j < down; j++) {
        const t = i / across;
        const r = Math.max(0, 1 - t * 1.25) * 0.78;
        if (r <= 0.03) continue;
        ctx.beginPath();
        ctx.ellipse(((i + (j % 2) / 2) / across) * S, ((j + 0.5) / down) * S, (S / across) * r, (S / down) * r, 0, 0, 7);
        ctx.fill();
      }
    },
  },
  camo: {
    label: 'Camo', colors: ['#59624a', '#2d3326', '#9a9573'], place: { w: 2.2 },
    draw(ctx, [a, b, c]) {
      const rand = random(11);
      ctx.fillStyle = a;
      ctx.fillRect(0, 0, S, S);
      blobs(ctx, c, 13, 105, rand);
      blobs(ctx, b, 16, 95, rand);
    },
  },
  digital: {
    label: 'Digital camo', colors: ['#7b8791', '#39434c', '#c4ccd1'], place: { w: 2 },
    draw(ctx, [a, b, c]) {
      const n = 64, cell = S / n, rand = random(5);
      ctx.fillStyle = a;
      ctx.fillRect(0, 0, S, S);
      for (const [color, count] of [[c, 34], [b, 40]]) {
        ctx.fillStyle = color;
        for (let i = 0; i < count; i++) {
          let x = Math.floor(rand() * n), y = Math.floor(rand() * n);
          for (let k = 0; k < 34; k++) {
            ctx.fillRect((x % n) * cell, (y % n) * cell, cell + 0.5, cell + 0.5);
            ctx.fillRect(((x + 1) % n) * cell, (y % n) * cell, cell + 0.5, cell + 0.5);
            if (rand() < 0.62) x = (x + (rand() < 0.5 ? 1 : n - 1)) % n;
            else y = (y + (rand() < 0.5 ? 1 : n - 1)) % n;
          }
        }
      }
    },
  },
  shards: {
    label: 'Shards', colors: ['#16212b', '#e23b2e', '#e8ebed'], place: { w: 2.6 },
    draw(ctx, [a, b, c]) {
      const rand = random(23);
      ctx.fillStyle = a;
      ctx.fillRect(0, 0, S, S);
      for (let i = 0; i < 26; i++) {
        const x = rand() * S, y = rand() * S, len = 180 + rand() * 420, thick = 14 + rand() * 80;
        ctx.fillStyle = i % 3 ? b : c;
        const lean = 0.35 + rand() * 0.2;
        wrapped(ctx, () => {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + len, y - len * lean);
          ctx.lineTo(x + len * 0.72, y - len * lean * 0.72 + thick);
          ctx.fill();
        });
      }
    },
  },
  hex: {
    label: 'Hex mesh', colors: ['#1d262e', '#46545f'], place: { w: 1.1 },
    draw(ctx, [a, b]) {
      ctx.fillStyle = a;
      ctx.fillRect(0, 0, S, S);
      ctx.strokeStyle = b;
      ctx.lineWidth = 12;
      const cols = 8, rows = 8, w = S / cols, h = S / rows;
      for (let j = -1; j <= rows; j++) for (let i = -1; i <= cols; i++) {
        const x = (i + (j & 1 ? 0.5 : 0)) * w, y = j * h;
        ctx.beginPath();
        ctx.moveTo(x, y + h * 0.33);
        ctx.lineTo(x + w / 2, y);
        ctx.lineTo(x + w, y + h * 0.33);
        ctx.lineTo(x + w, y + h);
        ctx.stroke();
      }
    },
  },
  checker: {
    label: 'Checker', colors: ['#f4f4f0', '#16212b'], place: { w: 0.9 },
    draw(ctx, [a, b]) {
      const n = 4, c = S / n;
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        ctx.fillStyle = (i + j) % 2 ? a : b;
        ctx.fillRect(i * c, j * c, c + 1, c + 1);
      }
    },
  },
};

export function drawPattern(name, colors, size = S) {
  const [c, ctx] = make(size);
  ctx.scale(size / S, size / S);
  PATTERNS[name].draw(ctx, colors);
  return c;
}

export const FONTS = {
  wide: { label: 'Wide', css: '900 200px "Anybody"', stretch: 'ultra-expanded' },
  tall: { label: 'Tall', css: '800 200px "Anybody"', stretch: 'ultra-condensed' },
  plain: { label: 'Plain', css: '700 200px "Instrument Sans"', stretch: 'normal' },
  serif: { label: 'Serif', css: 'italic 700 200px Georgia, "Noto Serif", serif', stretch: 'normal' },
};

export async function drawText({ text, font, color, plate, plateColor }) {
  const face = FONTS[font] ?? FONTS.wide;
  await document.fonts.load(face.css, text).catch(() => {});
  const words = text.trim() || ' ';
  const [, probe] = make(8);
  probe.font = face.css;
  probe.fontStretch = face.stretch;
  const box = probe.measureText(words);
  const up = box.actualBoundingBoxAscent, down = box.actualBoundingBoxDescent;
  const inkW = Math.max(20, box.actualBoundingBoxLeft + box.actualBoundingBoxRight), inkH = Math.max(20, up + down);
  let w = inkW + 24, h = inkH + 24;
  if (plate === 'round') w = h = Math.hypot(inkW, inkH) * 1.12;
  if (plate === 'bar') { w = inkW + 110; h = inkH + 80; }
  const k = Math.min(3, 2048 / Math.max(w, h));
  const [c, ctx] = make(Math.ceil(w * k), Math.ceil(h * k));
  ctx.scale(k, k);
  if (plate !== 'none') {
    ctx.fillStyle = plateColor;
    ctx.beginPath();
    if (plate === 'round') ctx.arc(w / 2, h / 2, w / 2 - 1, 0, 7);
    else ctx.rect(0, 0, w, h);
    ctx.fill();
  }
  ctx.font = face.css;
  ctx.fontStretch = face.stretch;
  ctx.fillStyle = color;
  ctx.fillText(words, (w - inkW) / 2 + box.actualBoundingBoxLeft, (h - inkH) / 2 + up);
  return c;
}

export async function loadImage(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

/** Main colours of an image, most common first, skipping near-duplicates. */
export function paletteOf(source, count = 6) {
  const [, ctx] = make(72);
  ctx.drawImage(source, 0, 0, 72, 72);
  const p = ctx.getImageData(0, 0, 72, 72).data;
  const bins = new Map();
  for (let i = 0; i < p.length; i += 4) {
    if (p[i + 3] < 128) continue;
    const key = ((p[i] >> 5) << 6) | ((p[i + 1] >> 5) << 3) | (p[i + 2] >> 5);
    const b = bins.get(key) ?? [0, 0, 0, 0];
    b[0] += p[i]; b[1] += p[i + 1]; b[2] += p[i + 2]; b[3]++;
    bins.set(key, b);
  }
  const found = [];
  for (const [r, g, b, n] of [...bins.values()].sort((x, y) => y[3] - x[3])) {
    const c = [r / n, g / n, b / n];
    if (found.every((f) => Math.hypot(f[0] - c[0], f[1] - c[1], f[2] - c[2]) > 48)) found.push(c);
    if (found.length === count) break;
  }
  return found.map((c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`);
}
