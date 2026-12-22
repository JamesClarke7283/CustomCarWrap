// [name, colour, second colour for colour-shift films]
const solid = [
  ['Ice white', '#f3f5f5'], ['Bone', '#dcd6c6'], ['Putty', '#b9b2a2'], ['Cement', '#9a9d9c'],
  ['Battleship', '#697178'], ['Slate', '#3f474e'], ['Pitch black', '#0d0f11'], ['Guards red', '#c8141c'],
  ['Oxblood', '#6d0f1b'], ['Burnt orange', '#d9541a'], ['Papaya', '#ff7a1a'], ['Taxi yellow', '#ffc400'],
  ['Highlighter', '#d8f020'], ['Lime', '#7fc41c'], ['Racing green', '#0f4a32'], ['Olive drab', '#5a5f3a'],
  ['Mint', '#a6dcc4'], ['Petrol', '#0b5563'], ['Riviera', '#2c8fd1'], ['Cobalt', '#1546b8'],
  ['Midnight', '#141f46'], ['Lilac', '#b9a5dd'], ['Grape', '#54278f'], ['Hot pink', '#ef2f8b'],
  ['Blush', '#efb9c0'], ['Bronze', '#8a6239'], ['Gunmetal', '#4b545c'], ['Champagne', '#cbb48c'],
];
const shift = [
  ['Beetle wing', '#0e7a5a', '#6a1fa8'], ['Petrol slick', '#1a3fc2', '#c31f8d'], ['Sunset', '#d13a1c', '#e0a51c'],
  ['Mystic', '#5320a8', '#1fb5c9'], ['Lagoon', '#0c7fc2', '#25c281'], ['Magma', '#7a0f1c', '#f2811d'],
  ['Pearl', '#e9e4ee', '#f0b9d6'], ['Oil spill', '#1a1f2b', '#3f6fb5'], ['Venom', '#8bbf12', '#0d5c46'],
  ['Rose gold', '#b86a5c', '#e8c37a'],
];

const list = (rows) => rows.map(([name, color, color2]) => ({ name, color, color2 }));
export const filmsFor = (finish) => list(finish === 'shift' ? shift : solid);
export const filmName = (film) =>
  filmsFor(film.finish).find((f) => f.color === film.color && (film.finish !== 'shift' || f.color2 === film.color2))?.name
  ?? film.color.toUpperCase();

export const HERO_WRAPS = [
  { name: 'Papaya, gloss', color: '#ff7a1a', finish: 'gloss' },
  { name: 'Beetle wing, colour shift', color: '#0e7a5a', color2: '#6a1fa8', finish: 'shift' },
  { name: 'Riviera, satin', color: '#2c8fd1', finish: 'satin' },
  { name: 'Slate, matte', color: '#3f474e', finish: 'matte' },
  { name: 'Ice white, gloss', color: '#f3f5f5', finish: 'gloss' },
  { name: 'Racing green, metallic', color: '#0f4a32', finish: 'metallic' },
  { name: 'Grape, chrome', color: '#8a5bd0', finish: 'chrome' },
  { name: 'Carbon', color: '#3a4046', finish: 'carbon' },
];
