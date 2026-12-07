// Filled, literal icons. 24x24 viewBox.
const P = {
  console: '<path fill-rule="evenodd" d="M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm4.3 4.7L9.6 12l-2.3 2.3 1.4 1.4 3.7-3.7-3.7-3.7zM12.5 15v2h5v-2z"/>',
  config: '<rect x="2" y="5" width="20" height="2.4" rx="1.2"/><rect x="2" y="11" width="20" height="2.4" rx="1.2"/><rect x="2" y="17" width="20" height="2.4" rx="1.2"/><circle cx="8" cy="6.2" r="2.9"/><circle cx="16" cy="12.2" r="2.9"/><circle cx="10" cy="18.2" r="2.9"/>',
  folder: '<path d="M2.5 6a2 2 0 0 1 2-2h5l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z"/>',
  file: '<path fill-rule="evenodd" d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm7 1.5V9h5.5z"/>',
  datapack: '<path fill-rule="evenodd" d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm7 1.5V9h5.5zM8 13h8v2H8zm0 4h6v2H8z"/>',
  mods: '<path d="M10 2.5a2.5 2.5 0 0 1 2.5 2.5v1H17a1 1 0 0 1 1 1v4.5h1a2.5 2.5 0 0 1 0 5h-1V21a1 1 0 0 1-1 1h-4.5v-1.5a2 2 0 0 0-4 0V22H4a1 1 0 0 1-1-1v-4.5h1.5a2 2 0 0 0 0-4H3V7a1 1 0 0 1 1-1h3.5V5A2.5 2.5 0 0 1 10 2.5z"/>',
  cube: '<path d="M12 2l9 4.5-9 4.5-9-4.5z"/><path d="M3 8l8 4v10l-8-4z" opacity=".7"/><path d="M21 8l-8 4v10l8-4z" opacity=".45"/>',
  jar: '<rect x="6" y="2" width="12" height="4" rx="1.2"/><path d="M7 7.5h10c1.7 1.2 3 3 3 5.5v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-6c0-2.5 1.3-4.3 3-5.5z"/>',
  players: '<circle cx="12" cy="7.5" r="4.5"/><path d="M3.5 21c0-4.5 3.8-7 8.5-7s8.5 2.5 8.5 7z"/>',
  backup: '<rect x="2" y="3" width="20" height="5" rx="1.5"/><path fill-rule="evenodd" d="M3.5 9.5h17V19a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2zm5.5 2.5v2h6v-2z"/>',
  globe: '<path fill-rule="evenodd" d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 2.2c-1.5 1.9-2.4 4.8-2.4 7.8s.9 5.9 2.4 7.8c1.5-1.9 2.4-4.8 2.4-7.8s-.9-5.9-2.4-7.8zM4.3 11h15.4v2H4.3z"/>',
  gear: '<path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61zM12 15.6a3.6 3.6 0 1 1 0-7.2 3.6 3.6 0 0 1 0 7.2z"/>',
  play: '<path d="M6 3.5v17l14-8.5z"/>',
  stop: '<rect x="4" y="4" width="16" height="16" rx="3"/>',
  restart: '<path d="M12 4a8 8 0 1 0 7.7 10h-2.1A6 6 0 1 1 12 6c1.7 0 3.1.7 4.2 1.8L13 11h7V4l-2.4 2.4A8 8 0 0 0 12 4z"/>',
  copy: '<path d="M8 3h11a2 2 0 0 1 2 2v11h-2V5H8z"/><rect x="3" y="7" width="13" height="14" rx="2"/>',
  pencil: '<path d="M3 17.3V21h3.7L17.8 9.9l-3.7-3.7zM20.7 7c.4-.4.4-1 0-1.4l-2.3-2.3a1 1 0 0 0-1.4 0l-1.8 1.8 3.7 3.7z"/>',
  x: '<path d="M5 6.4 6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6z"/>',
  up: '<path d="M7 14l5-5 5 5z"/>', down: '<path d="M7 10l5 5 5-5z"/>',
  plus: '<path d="M11 4h2v7h7v2h-7v7h-2v-7H4v-2h7z"/>',
  import: '<path d="M11 3h2v9.2l3.3-3.3 1.4 1.4L12 16l-5.7-5.7 1.4-1.4 3.3 3.3z"/><path d="M3 15h2v4h14v-4h2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  upload: '<path d="M11 16V6.8L7.7 10.1 6.3 8.7 12 3l5.7 5.7-1.4 1.4L13 6.8V16z"/><path d="M3 15h2v4h14v-4h2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  download: '<path d="M11 3h2v9.2l3.3-3.3 1.4 1.4L12 16l-5.7-5.7 1.4-1.4 3.3 3.3z"/><path d="M3 15h2v4h14v-4h2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  search: '<path d="M10.5 3a7.5 7.5 0 0 1 6 12l4.7 4.6-1.5 1.5-4.6-4.7A7.5 7.5 0 1 1 10.5 3zm0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z"/>',
  trash: '<path d="M9 3h6l1 2h4v2H4V5h4zM5 9h14l-1.2 11.1A2 2 0 0 1 15.8 22H8.2a2 2 0 0 1-2-1.9z"/>',
  dots: '<circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/>',
  check: '<path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/>',
  warn: '<path d="M10.3 3.4a2 2 0 0 1 3.4 0l8.6 15a2 2 0 0 1-1.7 3H3.4a2 2 0 0 1-1.7-3z" fill="#f5c451"/><path d="M11 9h2v6h-2zm0 7.5h2v2h-2z" fill="#2a1f05"/>',
  errorDot: '<circle cx="12" cy="12" r="10"/><path d="M11 6h2v8h-2zm0 10h2v2h-2z" fill="#1d1440"/>',
  okDot: '<circle cx="12" cy="12" r="10" fill="#8ee0b5"/><path d="M10 15.2 7 12.2l-1.4 1.4 4.4 4.4 8-8-1.4-1.4z" fill="#0d2a22"/>',
  tri: '<path d="M12 2 23 21H1z"/>', circle: '<circle cx="12" cy="12" r="11"/>',
  link: '<path d="M14 3h7v7h-2V6.4l-8.3 8.3-1.4-1.4L17.6 5H14z"/><path d="M5 5h6v2H5v12h12v-6h2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/>',
  refresh: '<path d="M12 4a8 8 0 1 0 7.7 10h-2.1A6 6 0 1 1 12 6c1.7 0 3.1.7 4.2 1.8L13 11h7V4l-2.4 2.4A8 8 0 0 0 12 4z"/>',
  filter: '<path d="M3 5h18l-7 8.5V20l-4-2v-4.5z"/>',
  compass: '<path fill-rule="evenodd" d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm4.3 5.7-6.2 2.4-2.4 6.2 6.2-2.4zM12 10.6a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8z"/>',
  heart: '<path d="M12 21s-7.5-4.6-9.6-9.3C.9 8.3 3 4.5 6.7 4.5c2.1 0 3.6 1.1 4.3 2.4.7-1.3 2.2-2.4 4.3-2.4 3.7 0 5.8 3.8 4.3 7.2C19.5 16.4 12 21 12 21z"/>',
  clock: '<path fill-rule="evenodd" d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm-1 4v6.4l4.6 2.8 1-1.7-3.6-2.2V6z"/>',
  lock: '<path fill-rule="evenodd" d="M12 2a5 5 0 0 1 5 5v3h1a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h1V7a5 5 0 0 1 5-5zm0 2a3 3 0 0 0-3 3v3h6V7a3 3 0 0 0-3-3z"/>',
  unlock: '<path fill-rule="evenodd" d="M12 2a5 5 0 0 1 5 5h-2a3 3 0 0 0-6 0v3h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h1V7a5 5 0 0 1 5-5z"/>',
  left: '<path d="M15.4 5.4 14 4l-8 8 8 8 1.4-1.4L8.8 12z"/>', right: '<path d="M8.6 5.4 10 4l8 8-8 8-1.4-1.4 6.6-6.6z"/>',
  monitor: '<path d="M3 4h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-7v2h3v2H7v-2h3v-2H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/>',
  wifi: '<path d="M12 4c4 0 7.6 1.6 10.3 4.2l-1.5 1.5A12.5 12.5 0 0 0 12 6a12.5 12.5 0 0 0-8.8 3.7L1.7 8.2A14.5 14.5 0 0 1 12 4zm0 5c2.6 0 5 1 6.7 2.7l-1.5 1.5A7.4 7.4 0 0 0 12 11a7.4 7.4 0 0 0-5.2 2.2l-1.5-1.5A9.4 9.4 0 0 1 12 9zm0 5c1.2 0 2.3.5 3.1 1.3L12 18.4l-3.1-3.1c.8-.8 1.9-1.3 3.1-1.3z"/>',
  zip: '<path fill-rule="evenodd" d="M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm4 2v2h2V4zm2 2v2h2V6zm-2 2v2h2V8zm2 2v2h2v-2zm-2 2v4h4v-4z"/>',
  plug: '<path d="M8 2h2v5h4V2h2v5h2a1 1 0 0 1 1 1v3a6 6 0 0 1-5 5.9V22h-2v-5.1A6 6 0 0 1 5 11V8a1 1 0 0 1 1-1h2z"/>',
  shield: '<path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5z"/>',
  logo: '<path d="M3 3h15v5H8v5h10v15H3v-5h10v-5H3z" fill="#2b2470"/><path d="M1 1h15v5H6v5h10v15H1v-5h10v-5H1z" fill="url(#sgr)"/>',
};
export function ic(name, cls = '') {
  return `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[name] || ''}</svg>`;
}
export function logo(w = 30, h = 44) {
  return `<svg width="${w}" height="${h}" viewBox="0 0 19 29" role="img" aria-label="Serin Manager"><defs><linearGradient id="sgr" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6fd3cf"/><stop offset="1" stop-color="#5b7fe0"/></linearGradient></defs>${P.logo}</svg>`;
}
export const warnIcon = () => `<svg class="warn-ico" viewBox="0 0 24 24" role="img" aria-label="Problem">${P.warn}</svg>`;
export const raw = P;
