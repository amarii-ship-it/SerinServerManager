// Server software identity: logo, brand color and label, used anywhere a server type shows.
import { LOADER_SVG } from './loaders.js';

export const SOFTWARE = {
  vanilla: { label: 'Vanilla', color: '#7cc35a' },
  paper: { label: 'Paper', color: '#eeaaaa' },
  purpur: { label: 'Purpur', color: '#c3abf7' },
  fabric: { label: 'Fabric', color: '#dbb69b' },
  forge: { label: 'Forge', color: '#959eef' },
  neoforge: { label: 'NeoForge', color: '#f99e6b' },
};

// Original pixel grass block (not Mojang's artwork).
export const GRASS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" shape-rendering="crispEdges">
<polygon points="16,2 30,9 16,16 2,9" fill="#6fbf4a"/>
<polygon points="9,6 11,5 13,6 11,7" fill="#8fd65f"/><polygon points="19,5 21,4 23,5 21,6" fill="#8fd65f"/><polygon points="15,10 17,9 19,10 17,11" fill="#5aa53a"/><polygon points="22,9 24,8 26,9 24,10" fill="#8fd65f"/><polygon points="7,10 9,9 11,10 9,11" fill="#5aa53a"/>
<polygon points="2,9 16,16 16,30 2,23" fill="#8b5a3c"/>
<polygon points="16,16 30,9 30,23 16,30" fill="#6b432c"/>
<polygon points="2,9 16,16 16,19 13,17.5 13,19 10,16 10,17.5 7,14.5 7,16 4,13 4,14 2,12" fill="#5aa53a"/>
<polygon points="16,16 30,9 30,12 28,13 28,14.5 25,14.5 25,15.5 22,17 22,18 19,18 19,19 16,19" fill="#4b8f30"/>
<polygon points="5,18 7,19 7,20 5,19" fill="#a06b48"/><polygon points="10,22 12,23 12,24 10,23" fill="#74492f"/><polygon points="12,20 14,21 14,22 12,21" fill="#a06b48"/><polygon points="4,21 6,22 6,23 4,22" fill="#74492f"/>
<polygon points="20,22 22,21 22,22 20,23" fill="#553522"/><polygon points="25,18 27,17 27,18 25,19" fill="#7d5137"/><polygon points="23,25 25,24 25,25 23,26" fill="#553522"/>
</svg>`;

// Picture logos, used as they are.
export const PICTURE = { forge: 'img/forge.png', neoforge: 'img/neoforge.png', paper: 'img/paper.svg', fabric: 'img/fabric.png', purpur: 'img/purpur.png' };
const PIXEL = new Set(['neoforge', 'fabric']);
export const MODRINTH_IMG = 'img/modrinth.png';

/** Data URL for a software logo in its brand color (or a given color). */
export function logoUrl(type, color) {
  if (PICTURE[type]) return PICTURE[type];
  let svg = type === 'vanilla' ? GRASS_SVG : LOADER_SVG[type];
  if (!svg) return null;
  if (type !== 'vanilla') {
    svg = svg.replace(/currentColor/g, color || SOFTWARE[type]?.color || '#ece9ff');
    if (!/xmlns=/.test(svg)) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    if (/xlink:/.test(svg) && !/xmlns:xlink=/.test(svg)) svg = svg.replace('<svg', '<svg xmlns:xlink="http://www.w3.org/1999/xlink"');
  }
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

/** A rounded tile with the software logo on a tint of its color. */
export function softwareTile(type, size = 40) {
  const s = SOFTWARE[type] || SOFTWARE.vanilla;
  const el = document.createElement('span');
  el.className = 'soft-tile';
  el.style.width = el.style.height = size + 'px';
  el.style.borderRadius = Math.round(size * 0.28) + 'px';
  if (PICTURE[type]) {
    const img = document.createElement('img');
    img.src = PICTURE[type]; img.alt = '';
    img.style.width = img.style.height = size + 'px';
    img.style.borderRadius = el.style.borderRadius;
    if (PIXEL.has(type)) img.style.imageRendering = 'pixelated';
    el.append(img);
    return el;
  }
  el.style.background = `color-mix(in srgb, ${s.color} 16%, #19133d)`;
  el.style.boxShadow = `inset 0 0 0 1px color-mix(in srgb, ${s.color} 28%, transparent)`;
  const img = document.createElement('img');
  img.src = logoUrl(type);
  img.alt = '';
  img.style.width = img.style.height = Math.round(size * (type === 'vanilla' ? 0.72 : 0.58)) + 'px';
  el.append(img);
  return el;
}

/** Small inline logo for text rows. */
export function softwareGlyph(type, size = 15) {
  const img = document.createElement('img');
  img.src = logoUrl(type);
  img.alt = '';
  img.className = 'soft-glyph';
  img.style.width = img.style.height = size + 'px';
  if (PICTURE[type]) img.style.borderRadius = Math.max(2, Math.round(size * 0.22)) + 'px';
  if (PIXEL.has(type)) img.style.imageRendering = 'pixelated';
  return img;
}

/** The Modrinth mark (Serin's own alien, not Modrinth's logo). */
export function modrinthGlyph(size = 16) {
  const img = document.createElement('img');
  img.src = MODRINTH_IMG; img.alt = ''; img.className = 'soft-glyph';
  img.style.width = img.style.height = size + 'px';
  return img;
}
