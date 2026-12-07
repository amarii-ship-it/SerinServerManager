// Files: browse, edit text files, upload, rename, delete with undo.
import { get, post, api, h, emptyState, unsavedNotice, setLeaveGuard, clearLeaveGuard, confirmBig, twoClick, plural, icon, bytes, when, menu, toast, fail, upload, pickFile } from '../core.js';
import { ic } from '../icons.js';

export const key = 'files';
const TEXT = /\.(txt|json|json5|toml|properties|yml|yaml|cfg|conf|ini|log|md|mcmeta|js|snbt|csv|xml|sh|bat|list)$/i;

export async function mount(ctx) {
  const { id } = ctx;
  let cwd = '';
  let rows = [];
  let selected = null;
  let picked = new Set();
  let query = '';
  const el = h('div', { class: 'page' });
  const crumbs = h('div', { class: 'crumbs grow' });
  const listBox = h('div', { class: 'table' });
  const bulk = h('div', { class: 'bulkbar hidden' });
  const findIn = h('input', { type: 'text', 'aria-label': 'Search files' });
  findIn.addEventListener('input', () => { query = findIn.value.toLowerCase(); if (mode === 'files') render(); });
  const findBox = h('div', { class: 'search', style: { flex: '0 1 280px', height: '36px' }, html: ic('search') }, findIn);
  const checkbox = (on, label, onChange) => { const c = h('input', { type: 'checkbox', class: 'ck', 'aria-label': label }); c.checked = on; c.addEventListener('click', (e) => e.stopPropagation()); c.addEventListener('change', () => onChange(c.checked)); return c; };

  let mode = 'files';
  let editorBack = null;
  async function open(path) {
    mode = 'files'; trashBtn.classList.remove('on');
    cwd = path; selected = null; picked = new Set(); query = ''; findIn.value = '';
    try { rows = await get(`/api/servers/${id}/files?path=${encodeURIComponent(cwd)}`); } catch (e) { fail(e); rows = []; }
    render();
  }
  const join = (n) => (cwd ? `${cwd}/${n}` : n);

  function render() {
    const parts = cwd ? cwd.split('/') : [];
    crumbs.replaceChildren(h('button', { type: 'button', onclick: () => open('') }, 'Server folder'), ...parts.flatMap((p, i) => [h('span', { class: 'sl' }, '/'), h('button', { type: 'button', onclick: () => open(parts.slice(0, i + 1).join('/')) }, p)]));
    const shown = rows.filter((f) => !query || f.name.toLowerCase().includes(query));
    const allOn = shown.length > 0 && shown.every((f) => picked.has(f.name));
    listBox.replaceChildren(
      h('div', { class: 'frow', style: { color: 'var(--muted)', fontWeight: 600 } }, checkbox(allOn, 'Select all', (on) => { for (const f of shown) on ? picked.add(f.name) : picked.delete(f.name); render(); }), h('span', {}, 'Name'), h('span', { class: 'sz' }, 'Size'), h('span', { class: 'dt' }, 'Modified'), h('span')),
      cwd && !query ? h('div', { class: 'frow', ondblclick: () => open(parts.slice(0, -1).join('/')) }, h('span'), h('span', { class: 'nm', html: ic('folder', 'fold') + '..' }), h('span'), h('span'), h('span')) : null,
      ...shown.map(fileRow),
      rows.length ? (shown.length ? null : h('div', { class: 'empty' }, 'Nothing matches.')) : emptyState('folder', 'Empty folder'));
    renderBulk();
  }

  function fileRow(f) {
    const more = h('button', { type: 'button', class: 'icon-btn', style: { width: '32px', height: '32px' }, 'aria-label': 'More', html: ic('dots') });
    const r = h('div', { class: 'frow' + (picked.has(f.name) ? ' sel' : ''), tabindex: '0' },
      checkbox(picked.has(f.name), f.name, (on) => { on ? picked.add(f.name) : picked.delete(f.name); r.classList.toggle('sel', on); renderBulk(); const all = listBox.querySelector('.frow .ck'); if (all) all.checked = rows.filter((x) => !query || x.name.toLowerCase().includes(query)).every((x) => picked.has(x.name)); }),
      h('span', { class: 'nm', html: ic(f.dir ? 'folder' : 'file', f.dir ? 'fold' : '') }),
      h('span', { class: 'sz muted' }, f.dir ? '' : bytes(f.size)), h('span', { class: 'dt muted' }, when(f.mtime)), more);
    r.children[1].append(f.name);
    const activate = () => (f.dir ? open(join(f.name)) : edit(join(f.name)));
    r.addEventListener('click', () => { selected = f; });
    r.addEventListener('dblclick', activate);
    r.addEventListener('keydown', (e) => { if (e.target !== r) return; if (e.key === 'Enter') activate(); if (e.key === 'Delete') del(f); });
    const items = () => [
      { label: f.dir ? 'Open' : 'Edit', run: activate },
      { label: 'Download', icon: 'download', run: () => { location.href = `/api/servers/${id}/files/download?path=${encodeURIComponent(join(f.name))}`; } },
      f.dir ? { label: 'Show in folder', icon: 'folder', run: () => post(`/api/servers/${id}/open`, { path: join(f.name) }).catch(fail) } : null,
      { label: 'Rename', icon: 'pencil', run: () => rename(f) },
      '-',
      { label: 'Delete', icon: 'trash', red: true, run: () => del(f) },
    ];
    r.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(e.clientX, e.clientY, items()); });
    more.addEventListener('click', (e) => { e.stopPropagation(); const b = more.getBoundingClientRect(); menu(b.left, b.bottom + 4, items()); });
    return r;
  }

  // Deletes go to the server's trash. Undo and Ctrl+Z put the last batch back.
  const undoStack = [];
  async function undoLast() {
    const batch = undoStack.pop();
    if (!batch) return;
    for (const entry of batch) await post(`/api/servers/${id}/files/restore`, { trash: entry }).catch(fail);
    if (mode === 'files') open(cwd); else showTrash();
  }
  async function deleteNames(names) {
    const done = [];
    for (const n of names) { try { done.push((await api('DELETE', `/api/servers/${id}/files?path=${encodeURIComponent(join(n))}`)).trash); } catch (e) { fail(e); } }
    if (!done.length) return;
    undoStack.push(done);
    await open(cwd);
    toast(done.length === 1 ? `Moved ${names[0]} to trash` : `Moved ${plural(done.length, 'item')} to trash`, { actions: [{ label: 'Undo', run: () => { const i = undoStack.indexOf(done); if (i >= 0) { undoStack.splice(i, 1); undoStack.push(done); undoLast(); } } }] });
  }
  const del = (f) => deleteNames([f.name]);
  function rename(f) {
    const r = [...listBox.querySelectorAll('.frow')].find((x) => x.children[1]?.textContent === f.name);
    const input = h('input', { class: 'in', value: f.name, style: { height: '30px' } });
    let finished = false;
    const done = async (save) => {
      if (finished) return; finished = true;
      const n = input.value.trim();
      if (save && n && n !== f.name) { try { await post(`/api/servers/${id}/files/rename`, { from: join(f.name), to: join(n) }); } catch (e) { fail(e); } }
      open(cwd);
    };
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());
    input.addEventListener('blur', () => done(true));
    r.children[1].replaceChildren(input); input.focus(); input.select();
  }
  function renderBulk() {
    bulk.classList.toggle('hidden', !picked.size);
    if (!picked.size) return;
    const names = [...picked];
    bulk.replaceChildren(
      h('b', { class: 'txt grow' }, `${names.length} selected`),
      h('button', { type: 'button', class: 'btn small', html: ic('download') + 'Download', onclick: async () => {
        try {
          if (names.length === 1 && !rows.find((x) => x.name === names[0])?.dir) { location.href = `/api/servers/${id}/files/download?path=${encodeURIComponent(join(names[0]))}`; return; }
          const r = await post(`/api/servers/${id}/files/zip`, { paths: names.map(join) });
          location.href = `/api/tmp/${encodeURIComponent(r.name)}`;
        } catch (e) { fail(e); }
      } }),
      h('button', { type: 'button', class: 'btn small danger', html: ic('trash') + 'Delete', onclick: async () => {
        if (names.length > 1 && !(await confirmBig({ title: `Delete ${plural(names.length, 'item')}?`, body: 'They stay in the trash for 7 days.', confirm: 'Delete' }))) return;
        deleteNames(names);
      } }),
      h('button', { type: 'button', class: 'sq-btn', 'aria-label': 'Clear selection', html: `<svg viewBox="0 0 24 24"><path d="M5 6.4 6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6z"/></svg>`, onclick: () => { picked = new Set(); render(); } }));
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
    const notice = unsavedNotice({ onSave: () => save(), onDiscard: () => { area.value = saved; area.dispatchEvent(new Event('input')); } });
    area.addEventListener('input', () => { saveBtn.disabled = area.value === saved; notice.show(!saveBtn.disabled); });
    area.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); }
      if (e.key === 'Tab') { e.preventDefault(); area.setRangeText('  ', area.selectionStart, area.selectionEnd, 'end'); area.dispatchEvent(new Event('input')); }
    });
    async function save() { try { await api('PUT', `/api/servers/${id}/files/content?path=${encodeURIComponent(path)}`, { text: area.value }); saved = area.value; saveBtn.disabled = true; notice.show(false); toast('Saved', { kind: 'ok', timeout: 1500 }); } catch (e) { fail(e); } }
    const back = () => { if (area.value !== saved) return notice.flash(); clearLeaveGuard(); editorBack = null; el.replaceChildren(...browser); open(cwd); };
    editorBack = back;
    setLeaveGuard(() => area.value !== saved);
    el.replaceChildren(h('div', { class: 'sec-title plain' }, h('div', { class: 'row', style: { gap: '10px' } }, h('button', { type: 'button', class: 'btn ghost', onclick: back }, '← Files'), h('h2', { class: 'mono', style: { font: '700 18px var(--mono)' } }, path)), saveBtn), h('div', { class: 'editor' }, area), notice.el);
    area.focus();
  }

  // ---------- trash ----------
  const trashBtn = h('button', { type: 'button', class: 'btn quiet', html: ic('trash') + 'Trash', onclick: () => (mode === 'trash' ? open(cwd) : showTrash()) });
  const ago = (t) => { const m = (Date.now() - t) / 60000; return m < 60 ? `${Math.max(1, Math.round(m))}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };
  async function showTrash() {
    mode = 'trash'; trashBtn.classList.add('on'); picked = new Set(); renderBulk();
    let items;
    try { items = await get(`/api/servers/${id}/trash`); } catch (e) { return fail(e); }
    crumbs.replaceChildren(h('button', { type: 'button', onclick: () => open(cwd) }, 'Server folder'), h('span', { class: 'sl' }, '/'), h('button', { type: 'button' }, 'Trash'));
    const restore = async (x) => { try { const r = await post(`/api/servers/${id}/files/restore`, { trash: x.entry }); toast(`Restored ${r.path}`, { kind: 'ok', timeout: 2500 }); showTrash(); } catch (e) { fail(e); } };
    const forever = (x) => twoClick(h('button', { type: 'button', class: 'btn small ghost', html: ic('trash') + 'Delete' }), 'Click again', async () => { try { await api('DELETE', `/api/servers/${id}/trash/${encodeURIComponent(x.entry)}`); showTrash(); } catch (e) { fail(e); } });
    listBox.replaceChildren(...(items.length ? [
      h('div', { class: 'row between', style: { padding: '10px 14px' } }, h('span', { class: 'muted' }, 'Cleared after 7 days.'),
        twoClick(h('button', { type: 'button', class: 'btn small danger', html: ic('trash') + 'Empty trash' }), 'Click again', async () => { try { await api('DELETE', `/api/servers/${id}/trash`); showTrash(); } catch (e) { fail(e); } })),
      ...items.map((x) => {
        const row = h('div', { class: 'trow' },
          h('span', { class: 'nm row', style: { gap: '10px' }, html: ic(x.dir ? 'folder' : 'file', x.dir ? 'fold' : '') }),
          h('span', { class: 'muted mono', style: { fontSize: '12.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, x.path.includes('/') ? x.path.split('/').slice(0, -1).join('/') : 'Server folder'),
          h('span', { class: 'muted' }, ago(x.deletedAt)),
          h('div', { class: 'row', style: { gap: '6px' } }, h('button', { type: 'button', class: 'btn small', html: ic('restart') + 'Restore', onclick: () => restore(x) }), forever(x)));
        row.firstChild.append(x.name);
        row.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(e.clientX, e.clientY, [{ label: 'Restore', icon: 'restart', run: () => restore(x) }, '-', { label: 'Delete forever', icon: 'trash', red: true, run: async () => { try { await api('DELETE', `/api/servers/${id}/trash/${encodeURIComponent(x.entry)}`); showTrash(); } catch (e) { fail(e); } } }]); });
        return row;
      })] : [emptyState('trash', 'Trash is empty')]));
  }
  const onKey = (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || e.shiftKey) return;
    if (e.target.closest?.('input:not([type=checkbox]),textarea,[contenteditable]')) return;
    if (!el.isConnected || !undoStack.length) return;
    e.preventDefault(); undoLast();
  };
  document.addEventListener('keydown', onKey);

  const browser = [
    h('div', { class: 'sec-title' }, h('h2', {}, 'Files'), h('div', { class: 'row', style: { gap: '8px' } },
      trashBtn,
      h('button', { type: 'button', class: 'btn quiet', html: ic('folder') + 'Open folder', onclick: () => post(`/api/servers/${id}/open`, { path: cwd }).catch(fail) }),
      h('button', { type: 'button', class: 'btn quiet', html: ic('plus') + 'New folder', onclick: newFolder }),
      h('button', { type: 'button', class: 'btn primary', html: ic('upload') + 'Upload', onclick: async () => { const f = await pickFile('', true); if (f?.length) uploadFiles(f); } }))),
    h('div', { class: 'row', style: { gap: '12px' } }, crumbs, findBox), bulk, listBox,
  ];
  el.append(...browser);
  const mainEl = document.getElementById('main');
  const over = (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); };
  const drop = (e) => { e.preventDefault(); const f = [...(e.dataTransfer?.files || [])]; if (f.length) uploadFiles(f); };
  mainEl.addEventListener('dragover', over); mainEl.addEventListener('drop', drop);
  await open('');
  return {
    el,
    focus(sub, arg) { if (!arg && editorBack) return editorBack(); if (arg?.startsWith('edit:')) { const p = decodeURIComponent(arg.slice(5)); open(p.split('/').slice(0, -1).join('/')).then(() => edit(p)); } },
    destroy() { mainEl.removeEventListener('dragover', over); mainEl.removeEventListener('drop', drop); document.removeEventListener('keydown', onKey); },
  };
}
