// All artwork shares one array texture, so eight layers cost the shader a single sampler.

import * as THREE from 'three';
import { phone } from '../device.js';

const SIZE = phone ? 1536 : 2048;
const LAYER_BYTES = SIZE * SIZE * 4;

export class ArtStore {
  constructor(anisotropy) {
    this.anisotropy = Math.min(phone ? 4 : 8, anisotropy);
    this.slots = new Map();
    this.free = [];
    this.scratch = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE });
    this.ctx = this.scratch.getContext('2d', { willReadFrequently: true });
    this.texture = this.build(1);
  }

  build(depth, previous) {
    const data = new Uint8Array(LAYER_BYTES * depth);
    if (previous) data.set(previous.image.data);
    const texture = new THREE.DataArrayTexture(data, SIZE, SIZE, depth);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = this.anisotropy;
    texture.needsUpdate = true;
    for (let i = previous?.image.depth ?? 0; i < depth; i++) this.free.push(i);
    previous?.dispose();
    return texture;
  }

  slot(id) { return this.slots.get(id); }

  /** source: canvas or image, stretched to a square; the shader restores its aspect. */
  put(id, source) {
    let slot = this.slots.get(id);
    if (slot === undefined) {
      if (!this.free.length) this.texture = this.build(this.texture.image.depth * 2, this.texture);
      slot = this.free.shift();
      this.slots.set(id, slot);
    }
    this.ctx.clearRect(0, 0, SIZE, SIZE);
    this.ctx.imageSmoothingQuality = 'high';
    this.ctx.drawImage(source, 0, 0, SIZE, SIZE);
    const pixels = this.ctx.getImageData(0, 0, SIZE, SIZE).data;
    fillTransparent(pixels);
    this.texture.image.data.set(pixels, slot * LAYER_BYTES);
    this.texture.addLayerUpdate(slot);
    this.texture.needsUpdate = true;
  }

  drop(id) {
    const slot = this.slots.get(id);
    if (slot === undefined) return;
    this.slots.delete(id);
    this.free.push(slot);
  }

  dispose() { this.texture.dispose(); }
}

// Clear pixels read back as black, which mipmapping would drag in as a dark fringe.
function fillTransparent(p) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < p.length; i += 64) if (p[i + 3] > 200) { r += p[i]; g += p[i + 1]; b += p[i + 2]; n++; }
  if (!n) return;
  r /= n; g /= n; b /= n;
  for (let i = 0; i < p.length; i += 4) if (p[i + 3] === 0) { p[i] = r; p[i + 1] = g; p[i + 2] = b; }
}
