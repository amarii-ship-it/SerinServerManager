// Backups: create, restore, download, delete, schedule.
import { get, post, api, h, emptyState, switchEl, bytes, when, toast, fail, trackTask, twoClick, makeTestCopy } from '../core.js';
import { ic } from '../icons.js';

export const key = 'backups';

export async function mount(ctx) {
  const { id } = ctx;
  let d = await get(`/api/servers/${id}`);
  const el = h('div', { class: 'page' });
  const listBox = h('section', { class: 'card' });
  async function load() {
    let list = [];
    try { list = await get(`/api/servers/${id}/backups`); } catch (e) { fail(e); }
    listBox.replaceChildren(h('h3', { class: 'card-title' }, `Saved backups (${list.length})`),
      list.length ? list.map((b) => {
        const restore = twoClick(h('button', { type: 'button', class: 'btn small' }, 'Restore'), 'Click again', async () => {
          if (!['offline', 'crashed'].includes(d.status)) return toast('Stop the server first.', { kind: 'err' });
          try { trackTask(await post(`/api/servers/${id}/backups/${encodeURIComponent(b.file)}/restore`), { doneText: `Restored ${when(b.at)}` }); } catch (e) { fail(e); }
        });
        const del = twoClick(h('button', { type: 'button', class: 'btn small ghost', 'aria-label': 'Delete', html: ic('trash') }), 'Click again', async () => { try { await api('DELETE', `/api/servers/${id}/backups/${encodeURIComponent(b.file)}`); load(); } catch (e) { fail(e); } });
        return h('div', { class: 'list-row' }, h('span', { html: ic('backup'), style: { color: 'var(--accent)', display: 'grid' } }), h('div', { class: 'col grow' }, h('b', { class: 'txt' }, when(b.at)), h('span', { class: 'muted', style: { fontSize: '12px' } }, bytes(b.size))), b.auto ? h('span', { class: 'tag' }, 'Automatic') : null,
          h('a', { class: 'btn small ghost', href: `/api/servers/${id}/backups/${encodeURIComponent(b.file)}/download`, 'data-tip': 'Download', 'aria-label': 'Download', html: ic('download') }), restore, del);
      }) : emptyState('backup', 'No backups yet'));
  }
  const patch = async (b) => { try { d = { ...d, ...(await api('PATCH', `/api/servers/${id}`, b)) }; } catch (e) { fail(e); } };
  const keep = h('select', { class: 'in', 'aria-label': 'Automatic backups to keep' }, [3, 5, 10, 20, 50].map((n) => h('option', { value: n, selected: (d.backupKeep || 10) === n }, String(n))));
  keep.addEventListener('change', () => patch({ backupKeep: Number(keep.value) }));
  el.append(
    h('div', { class: 'sec-title' }, h('h2', {}, 'Backups'), h('div', { class: 'row', style: { gap: '8px' } },
      h('button', { type: 'button', class: 'btn quiet', html: ic('folder') + 'Open folder', onclick: () => post(`/api/servers/${id}/backups/open`).catch(fail) }),
      h('button', { type: 'button', class: 'btn quiet', html: ic('copy') + 'Test copy', 'data-tip': 'A copy to try changes on', onclick: () => makeTestCopy(id, ctx.go, ctx.refreshState) }),
      h('button', { type: 'button', class: 'btn primary', html: ic('backup') + 'Create backup', onclick: async () => { try { trackTask(await post(`/api/servers/${id}/backups`), { doneText: 'Backup created', onDone: load }); } catch (e) { fail(e); } } }))),
    h('section', { class: 'card row between wrap', style: { gap: '12px' } },
      h('div', { class: 'row', style: { gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Automatic backups'), h('a', { class: 'btn small', href: `#/s/${id}/schedule`, html: ic('clock') + 'Schedule' })),
      h('label', { class: 'row', style: { gap: '10px', fontWeight: 600 } }, 'Keep', keep)),
    listBox);
  load();
  return { el, onEvent(ev) { if (ev.serverId === id && ev.type === 'status') d.status = ev.status; if (ev.type === 'task' && ev.task.serverId === id && ev.task.status === 'done') load(); } };
}
