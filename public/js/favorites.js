// Favorite projects. One shared set so every heart on screen stays in step.
import { get, post, api, h, toast, fail } from './core.js';
import { ic } from './icons.js';

const ids = new Set();
const subs = new Set();
let loading = null;
const emit = () => subs.forEach((f) => f());

export const loadFavs = (force) => (!force && loading) || (loading = get('/api/favorites').then((items) => { ids.clear(); items.forEach((i) => ids.add(i.id)); emit(); }).catch(() => {}));
export const isFav = (id) => ids.has(id);
export const favCount = () => ids.size;
export const favIds = () => [...ids];
export function onFavs(fn) { subs.add(fn); return () => subs.delete(fn); }

export async function toggleFav(hit, { quiet = false } = {}) {
  const on = !ids.has(hit.id);
  on ? ids.add(hit.id) : ids.delete(hit.id);
  emit();
  try {
    const r = on
      ? await post('/api/favorites', { id: hit.id, slug: hit.slug, title: hit.title, author: hit.author, icon: hit.icon, tab: hit.tab })
      : await api('DELETE', `/api/favorites/${hit.id}`);
    if (typeof r.synced === 'string') toast(`Modrinth didn't save it: ${r.synced}`, { kind: 'err' });
    if (!on && !quiet) toast(`Removed ${hit.title} from favorites`, { actions: [{ label: 'Undo', run: () => toggleFav(hit, { quiet: true }) }] });
  } catch (e) {
    on ? ids.delete(hit.id) : ids.add(hit.id);
    emit();
    fail(e);
  }
}

export function favButton(hit, { big = false } = {}) {
  const b = h('button', { type: 'button', class: 'fav' + (big ? ' big' : '') });
  const paint = () => {
    if (!b.isConnected && b.dataset.mounted) return off();
    const on = ids.has(hit.id);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? 'Remove from favorites' : 'Favorite');
    b.dataset.tip = on ? 'Favorited' : 'Favorite';
  };
  const off = onFavs(paint);
  b.innerHTML = ic('heart');
  b.addEventListener('click', (e) => { e.stopPropagation(); toggleFav(hit); });
  requestAnimationFrame(() => { b.dataset.mounted = '1'; });
  paint();
  return b;
}
