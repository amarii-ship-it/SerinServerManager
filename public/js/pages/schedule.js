// Schedule: restarts, backups, stops, starts and commands on a timer.
import { get, api, h, switchEl, when, toast, fail, emptyState } from '../core.js';
import { ic } from '../icons.js';

export const key = 'schedule';
const ACTIONS = { restart: ['Restart', 'restart'], backup: ['Backup', 'backup'], stop: ['Stop', 'stop'], start: ['Start', 'play'], command: ['Command', 'console'] };
const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function describe(s) {
  if (s.when.type === 'every') return s.when.hours === 1 ? 'Every hour' : `Every ${s.when.hours} hours`;
  const d = s.when.days;
  const days = d.length === 7 ? 'Every day' : d.length === 5 && [1, 2, 3, 4, 5].every((x) => d.includes(x)) ? 'Weekdays' : d.map((x) => DAY_NAMES[x]).join(', ');
  return `${days} at ${s.when.time}`;
}

export async function mount(ctx) {
  const { id } = ctx;
  let items = await get(`/api/servers/${id}/schedules`);
  const el = h('div', { class: 'page', style: { maxWidth: '1100px' } });
  const listBox = h('div', { class: 'col', style: { gap: '10px' } });
  const editorBox = h('div');

  async function save(next, msg) {
    try { items = await api('PUT', `/api/servers/${id}/schedules`, { items: next }); render(); if (msg) toast(msg, { kind: 'ok', timeout: 2000 }); return true; } catch (e) { fail(e); return false; }
  }

  function render() {
    listBox.replaceChildren(...(items.length ? items.map((s) => {
      const [label, icoName] = ACTIONS[s.action];
      const row = h('section', { class: 'card sched' + (s.enabled ? '' : ' off') },
        h('span', { class: 'em-ic', style: { margin: 0, width: '44px', height: '44px', flex: '0 0 auto' }, html: ic(icoName) }),
        h('div', { class: 'col grow', style: { minWidth: 0 } },
          h('b', { class: 'txt', style: { fontSize: '16px' } }, s.action === 'command' ? `/${s.command}` : label),
          h('span', { class: 'muted' }, describe(s), s.next ? ` · Next: ${when(s.next)}` : '')),
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => edit(s) }, 'Edit'),
        switchEl(s.enabled, (on) => save(items.map((x) => (x.id === s.id ? { ...x, enabled: on } : x))), `${label} on`),
        h('button', { type: 'button', class: 'icon-btn', style: { width: '34px', height: '34px' }, 'aria-label': 'Delete', 'data-tip': 'Delete', html: ic('trash'), onclick: async () => {
          const before = items;
          if (!(await save(items.filter((x) => x.id !== s.id)))) return;
          toast(`Deleted ${label.toLowerCase()} schedule`, { actions: [{ label: 'Undo', run: () => save(before) }] });
        } }));
      return row;
    }) : [h('section', { class: 'card' }, emptyState('clock', 'Nothing scheduled'))]));
  }

  function edit(s) {
    const draft = s ? JSON.parse(JSON.stringify(s)) : { action: 'restart', when: { type: 'daily', time: '04:00', days: [0, 1, 2, 3, 4, 5, 6] }, warn: true, enabled: true, command: '' };
    const box = h('section', { class: 'card col', style: { gap: '16px' } });
    const draw = () => {
      const actSeg = h('div', { class: 'seg' }, Object.entries(ACTIONS).map(([k, [l]]) => h('button', { type: 'button', class: draft.action === k ? 'on' : '', onclick: () => { draft.action = k; draw(); } }, l)));
      const whenSeg = h('div', { class: 'seg' }, [['daily', 'At a time'], ['every', 'Repeat']].map(([k, l]) => h('button', { type: 'button', class: draft.when.type === k ? 'on' : '', onclick: () => { draft.when = k === 'daily' ? { type: 'daily', time: '04:00', days: [0, 1, 2, 3, 4, 5, 6] } : { type: 'every', hours: 6 }; draw(); } }, l)));
      let whenField;
      if (draft.when.type === 'daily') {
        const t = h('input', { class: 'in', type: 'time', value: draft.when.time, 'aria-label': 'Time', style: { width: '130px' } });
        t.addEventListener('input', () => { draft.when.time = t.value; });
        whenField = h('div', { class: 'row wrap', style: { gap: '10px' } }, t, h('div', { class: 'row', style: { gap: '4px' } }, DAYS.map((d, i) => h('button', { type: 'button', class: 'daychip' + (draft.when.days.includes(i) ? ' on' : ''), 'aria-label': DAY_NAMES[i], 'aria-pressed': String(draft.when.days.includes(i)), onclick: () => { const on = draft.when.days.includes(i); draft.when.days = on ? draft.when.days.filter((x) => x !== i) : [...draft.when.days, i].sort(); draw(); } }, d))));
      } else {
        const sel = h('select', { class: 'in', 'aria-label': 'Every' }, [1, 2, 3, 4, 6, 8, 12, 24, 48, 168].map((n) => h('option', { value: n, selected: draft.when.hours === n }, n === 1 ? 'Every hour' : n === 168 ? 'Every week' : n % 24 === 0 ? `Every ${n / 24} days`.replace('Every 1 days', 'Every day') : `Every ${n} hours`)));
        sel.addEventListener('change', () => { draft.when.hours = Number(sel.value); });
        whenField = sel;
      }
      const cmd = h('input', { class: 'in', value: draft.command, 'aria-label': 'Command' });
      cmd.addEventListener('input', () => { draft.command = cmd.value.replace(/^\//, ''); });
      box.replaceChildren(
        h('h3', { class: 'card-title', style: { margin: 0 } }, s ? 'Edit schedule' : 'New schedule'),
        h('div', { class: 'field' }, h('label', {}, 'Action'), actSeg),
        draft.action === 'command' ? h('div', { class: 'field' }, h('label', {}, 'Command'), cmd) : null,
        h('div', { class: 'field' }, h('label', {}, 'When'), whenSeg, whenField),
        ['restart', 'stop'].includes(draft.action) ? h('label', { class: 'row', style: { gap: '10px', fontWeight: 600, color: 'var(--text)' } }, switchEl(draft.warn, (on) => { draft.warn = on; }), 'Warn players 60 seconds before') : null,
        h('div', { class: 'row', style: { gap: '8px', justifyContent: 'flex-end' } },
          h('button', { type: 'button', class: 'btn ghost', onclick: () => editorBox.replaceChildren() }, 'Cancel'),
          h('button', { type: 'button', class: 'btn primary', onclick: async () => {
            if (draft.when.type === 'daily' && !draft.when.days.length) return toast('Pick at least one day.', { kind: 'err' });
            if (draft.action === 'command' && !draft.command.trim()) return toast('Type a command.', { kind: 'err' });
            if (await save(s ? items.map((x) => (x.id === s.id ? draft : x)) : [...items, draft], 'Saved')) editorBox.replaceChildren();
          } }, 'Save')));
    };
    draw();
    editorBox.replaceChildren(box);
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  el.append(h('div', { class: 'sec-title' }, h('h2', {}, 'Schedule'), h('button', { type: 'button', class: 'btn primary', html: ic('plus') + 'Add', onclick: () => edit(null) })), editorBox, listBox);
  render();
  return { el };
}
