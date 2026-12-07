// Files: browse, edit text files, upload, rename, delete with undo.
import { get, post, api, h, emptyState, icon, bytes, when, menu, toast, fail, upload, pickFile } from '../core.js';
import { ic } from '../icons.js';

export const key = 'files';
const TEXT = /\.(txt|json|json5|toml|properties|yml|yaml|cfg|conf|ini|log|md|mcmeta|js|snbt|csv|xml|sh|bat|list)$/i;

export async function mount(ctx) {
  const { id } = ctx;
  let cwd = '';
  let rows = [];
  let selected = null;
  const el = h('div', { class: 'page' });
  const crumbs = h('div', { class: 'crumbs' });
  const listBox = h('div', { class: 'table' });

  async function open(path) {
    cwd = path; selected = null;
    try { rows = await get(`/api/servers/${id}/files?path=${encodeURIComponent(cwd)}`); } catch (e) { fail(e); rows = []; }
    render();
  }
  const join = (n) => (cwd ? `${cwd}/${n}` : n);

  function render() {
    const parts = cwd ? cwd.split('/') : [];
    crumbs.replaceChildren(h('button', { type: 'button', onclick: () => open('') }, 'Server folder'), ...parts.flatMap((p, i) => [h('span', { class: 'sl' }, '/'), h('button', { type: 'button', onclick: () => open(parts.slice(0, i + 1).join('/')) }, p)]));
    listBox.replaceChildren(
      h('div', { class: 'frow', style: { color: 'var(--muted)', fontWeight: 600 } }, h('span', {}, 'Name'), h('span', { class: 'sz' }, 'Size'), h('span', { class: 'dt' }, 'Modified'), h('span')),
      cwd ? h('div', { class: 'frow', ondblclick: () => open(parts.slice(0, -1).join('/')) }, h('span', { class: 'nm', html: ic('folder', 'fold') + '..' }), h('span'), h('span'), h('span')) : null,
      ...rows.map(fileRow),
      rows.length ? null : emptyState('folder', 'Empty folder'));
  }

  function fileRow(f) {
    const more = h('button', { type: 'button', class: 'icon-btn', style: { width: '32px', height: '32px' }, 'aria-label': 'More', html: ic('dots') });
    const r = h('div', { class: 'frow', tabindex: '0' },
      h('span', { class: 'nm', html: ic(f.dir ? 'folder' : 'file', f.dir ? 'fold' : '') }),
      h('span', { class: 'sz muted' }, f.dir ? '' : bytes(f.size)), h('span', { class: 'dt muted' }, when(f.mtime)), more);
    r.firstChild.append(f.name);
    const activate = () => (f.dir ? open(join(f.name)) : edit(join(f.name)));
    r.addEventListener('click', () => { listBox.querySelectorAll('.frow.sel').forEach((x) => x.classList.remove('sel')); r.classList.add('sel'); selected = f; });
    r.addEventListener('dblclick', activate);
    r.addEventListener('keydown', (e) => { if (e.key === 'Enter') activate(); if (e.key === 'Delete') del(f); });
    const items = () => [
      { label: f.dir ? 'Open' : 'Edit', run: activate },
      f.dir ? { label: 'Show in folder', icon: 'folder', run: () => post(`/api/servers/${id}/open`, { path: join(f.name) }).catch(fail) } : { label: 'Download', icon: 'download', run: () => { location.href = `/api/servers/${id}/files/download?path=${encodeURIComponent(join(f.name))}`; } },
      { label: 'Rename', icon: 'pencil', run: () => rename(f) },
      '-',
      { label: 'Delete', icon: 'trash', red: true, run: () => del(f) },
    ];
    r.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(e.clientX, e.clientY, items()); });
    more.addEventListener('click', (e) => { e.stopPropagation(); const b = more.getBoundingClientRect(); menu(b.left, b.bottom + 4, items()); });
    return r;
  }

  async function del(f) {
    try {
      const res = await api('DELETE', `/api/servers/${id}/files?path=${encodeURIComponent(join(f.name))}`);
      const where = cwd;
      await open(cwd);
      toast(`Deleted ${f.name}`, { actions: [{ label: 'Undo', run: async () => { try { await post(`/api/servers/${id}/files/restore`, { trash: res.trash, path: where ? `${where}/${f.name}` : f.name }); open(cwd); } catch (e) { fail(e); } } }] });
    } catch (e) { fail(e); }
  }
  function rename(f) {
    const r = [...listBox.querySelectorAll('.frow')].find((x) => x.firstChild.textContent === f.name);
    const input = h('input', { class: 'in', value: f.name, style: { height: '30px' } });
    const done = async (save) => {
      const n = input.value.trim();
      if (save && n && n !== f.name) { try { await post(`/api/servers/${id}/files/rename`, { from: join(f.name), to: join(n) }); } catch (e) { fail(e); } }
      open(cwd);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
    input.addEventListener('blur', () => done(true));
    r.firstChild.replaceChildren(input); input.focus(); input.select();
  }
  async function newFolder() {
    let n = 'New folder'; let i = 2;
    while (rows.some((r) => r.name === n)) n = `New folder ${i++}`;
    try { await post(`/api/servers/${id}/files/mkdir`, { path: join(n) }); await open(cwd); rename(rows.find((r) => r.name === n)); } catch (e) { fail(e); }
  }
  async function uploadFiles(files) {
    for (const f of files) { try { await upload(`/api/servers/${id}/files/upload?path=${encodeURIComponent(cwd)}&name=${encodeURIComponent(f.name)}`, f); } catch (e) { fail(e); } }
    toast(`Uploaded ${files.length} file${files.length === 1 ? '' : 's'}`, { kind: 'ok', timeout: 2500 });
    open(cwd);
  }

  // ---------- editor ----------
  async function edit(path) {
    if (!TEXT.test(path) && !/(^|\/)[^.]+$/.test(path)) {
      location.href = `/api/servers/${id}/files/download?path=${encodeURIComponent(path)}`;
      return;
    }
    let text;
    try { ({ text } = await get(`/api/servers/${id}/files/content?path=${encodeURIComponent(path)}`)); } catch (e) { return fail(e); }
    const area = h('textarea', { spellcheck: 'false', 'aria-label': path });
    area.value = text;
    let saved = text;
    const saveBtn = h('button', { type: 'button', class: 'btn primary', disabled: true, onclick: save });
    saveBtn.textContent = 'Save';
    area.addEventListener('input', () => { saveBtn.disabled = area.value === saved; });
    area.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); }
      if (e.key === 'Tab') { e.preventDefault(); area.setRangeText('  ', area.selectionStart, area.selectionEnd, 'end'); area.dispatchEvent(new Event('input')); }
    });
    async function save() { try { await api('PUT', `/api/servers/${id}/files/content?path=${encodeURIComponent(path)}`, { text: area.value }); saved = area.value; saveBtn.disabled = true; toast('Saved', { kind: 'ok', timeout: 1500 }); } catch (e) { fail(e); } }
    const back = () => { if (area.value !== saved && !confirm('Discard unsaved changes?')) return; el.replaceChildren(...browser); open(cwd); };
    el.replaceChildren(h('div', { class: 'sec-title' }, h('div', { class: 'row', style: { gap: '10px' } }, h('button', { type: 'button', class: 'btn ghost', onclick: back }, '← Files'), h('h2', { class: 'mono', style: { font: '700 18px var(--mono)' } }, path)), saveBtn), h('div', { class: 'editor' }, area));
    area.focus();
  }

  const browser = [
    h('div', { class: 'sec-title' }, h('h2', {}, 'Files'), h('div', { class: 'row', style: { gap: '8px' } },
      h('button', { type: 'button', class: 'btn quiet', html: ic('folder') + 'Open folder', onclick: () => post(`/api/servers/${id}/open`, { path: cwd }).catch(fail) }),
      h('button', { type: 'button', class: 'btn quiet', html: ic('plus') + 'New folder', onclick: newFolder }),
      h('button', { type: 'button', class: 'btn primary', html: ic('upload') + 'Upload', onclick: async () => { const f = await pickFile('', true); if (f?.length) uploadFiles(f); } }))),
    crumbs, listBox,
  ];
  el.append(...browser);
  const mainEl = document.getElementById('main');
  const over = (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); };
  const drop = (e) => { e.preventDefault(); const f = [...(e.dataTransfer?.files || [])]; if (f.length) uploadFiles(f); };
  mainEl.addEventListener('dragover', over); mainEl.addEventListener('drop', drop);
  await open('');
  return {
    el,
    focus(sub, arg) { if (arg?.startsWith('edit:')) { const p = decodeURIComponent(arg.slice(5)); open(p.split('/').slice(0, -1).join('/')).then(() => edit(p)); } },
    destroy() { mainEl.removeEventListener('dragover', over); mainEl.removeEventListener('drop', drop); },
  };
}
