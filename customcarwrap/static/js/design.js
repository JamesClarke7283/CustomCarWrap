// The shape of a saved design, and sensible starting positions for each placement.

export const MAX_LAYERS = 8;

export const newDesign = (meta) => ({
  version: 1,
  film: { on: false, color: '#ff7a1a', color2: '#6a1fa8', finish: 'gloss' },
  layers: [],
  glass: { tint: 0 },
  wheels: { on: false, color: '#16191c', finish: 'satin' },
  room: 'studio',
  length: 4.5,
  price: 0,
  paint: meta.paint,
  tolerance: 0.3,
  turned: false,
});

export const ADJUSTMENTS = { tile: 'once', blend: 'normal', brightness: 0, contrast: 0, saturation: 0, hue: 0, knockout: 0 };

export const newLayer = (props) => ({
  id: crypto.randomUUID?.() ?? String(Math.random()).slice(2),
  name: 'Image', kind: 'image', aspect: 1, mode: 'drape', side: 'both', rotate: 0, opacity: 1,
  flip: false, readable: true, fold: 'mirror', both: false, hidden: false, spot: null, reach: 0.6,
  x: 0, y: 0, w: 2, ...ADJUSTMENTS, ...props,
});

/** Older or hand-edited designs may lack fields; fill them rather than fail. */
export function readDesign(saved, meta) {
  const base = newDesign(meta);
  if (!saved) return base;
  const out = { ...base, ...saved };
  for (const key of ['film', 'glass', 'wheels']) out[key] = { ...base[key], ...saved[key] };
  out.layers = (saved.layers ?? []).slice(0, MAX_LAYERS).map((l) => newLayer(l));
  return out;
}

/** Cover the area a placement can reach. */
export function fill(layer, car) {
  const cover = (width, height) => Math.max(width, height * layer.aspect);
  const { halfWidth: half, height } = car;
  if (layer.mode === 'drape') {
    const tall = layer.fold === 'sheet' ? 2 * (half + 1.3) : half + 1.3;
    Object.assign(layer, { x: 0, y: layer.fold === 'sheet' ? 0 : -tall / 2, w: cover(5.4, tall) });
  } else if (layer.mode === 'sides') Object.assign(layer, { x: 0, y: height * 0.48, w: cover(4.75, height * 0.92) });
  else if (layer.mode === 'top') Object.assign(layer, { x: 0, y: 0, w: cover(half * 2.1, 4.75) });
  else if (layer.mode === 'hood') Object.assign(layer, { x: 0, y: 0, w: cover(car.hood.width, car.hood.length * 1.15) });
  else if (layer.mode === 'spot') layer.w = 1.2;
  else Object.assign(layer, { x: 0, y: height * 0.45, w: cover(half * 2.2, height * 0.9) });
  layer.rotate = 0;
}

/** A comfortable starting size and position when the placement changes. */
export function settle(layer, car) {
  if (layer.kind === 'image' && layer.mode === 'drape') return fill(layer, car);
  const { halfWidth: half, height } = car;
  const spots = {
    drape: { x: 0, y: -(half + 0.55), w: 2.2 },
    sides: { x: -0.05, y: height * 0.44, w: Math.min(2.6, 0.75 * layer.aspect) },
    top: { x: 0, y: -0.25, w: Math.min(1, 0.9 * layer.aspect) },
    hood: { x: 0, y: 0, w: Math.min(car.hood.width * 0.72, car.hood.length * 0.7 * layer.aspect) },
    front: { x: 0, y: height * 0.42, w: Math.min(1.1, 0.35 * layer.aspect) },
    rear: { x: 0, y: height * 0.5, w: Math.min(1.1, 0.35 * layer.aspect) },
    spot: { x: 0, y: 0, w: Math.min(1.1, 0.5 * layer.aspect) },
  };
  Object.assign(layer, spots[layer.mode]);
}
