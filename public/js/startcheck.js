// Start with checks: shows the problems popup when the engine finds any.
import { post, h, modal, fail, trackTask, toast } from './core.js';
import { raw } from './icons.js';

const sv = (p) => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
const ERR = 'M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm-1 5v7h2V7zm0 9v2h2v-2z';
const WARN = 'M12 2 23 21H1zm-1 7v6h2V9zm0 8v2h2v-2z';

export async function startServer(id, { onFindMod } = {}) {
  try {
    const res = await post(`/api/servers/${id}/start`, {});
    if (res.started) return true;
    showProblems(id, res.problems, { onFindMod });
  } catch (e) { fail(e); }
  return false;
}

function showProblems(id, problems, { onFindMod }) {
  const rows = problems.map((p) => {
    const btn = h('button', { type: 'button', class: 'btn small', style: { height: '34px', fontSize: '13px', fontWeight: '600' } }, p.fix?.label || 'Fix');
    const row = h('div', { class: `problem ${p.severity}` },
      h('span', { class: 'ic', html: sv(`<path d="${p.severity === 'error' ? ERR : WARN}"/>`) }),
      h('div', { class: 'col grow', style: { gap: '2px' } }, h('b', {}, p.title), h('span', { style: { fontSize: '13px' } }, p.detail, p.link ? [' ', h('a', { href: p.link, target: '_blank', rel: 'noopener' }, 'Read the EULA')] : null)),
      p.fix ? btn : null);
    btn.addEventListener('click', async () => {
      if (p.fix.action === 'find-mod') { m.close(); onFindMod?.(p.fix.args.query); return; }
      btn.disabled = true;
      try {
        await post(`/api/servers/${id}/fix`, { action: p.fix.action, args: p.fix.args });
        row.classList.add('fixed');
        btn.replaceWith(h('span', { class: 'tag', style: { color: 'var(--ok)' } }, 'Fixed'));
        p.fixed = true;
        if (problems.every((x) => x.fixed)) { m.close(); startServer(id, { onFindMod }); }
      } catch (e) { btn.disabled = false; fail(e); }
    });
    return row;
  });
  const m = modal({
    title: `${problems.length} problem${problems.length === 1 ? '' : 's'} found`,
    body: h('div', { class: 'col', style: { gap: '6px' } }, rows),
    footer: [
      h('button', { type: 'button', class: 'btn ghost', style: { marginRight: 'auto' }, onclick: () => m.close() }, 'Cancel'),
      h('button', { type: 'button', class: 'btn', onclick: async () => { m.close(); try { await post(`/api/servers/${id}/start`, { skipChecks: true }); } catch (e) { fail(e); } } }, 'Start anyway'),
      h('button', { type: 'button', class: 'btn primary', html: `<svg class="i" viewBox="0 0 24 24">${raw.backup}</svg>Back up, then start`, onclick: async () => { m.close(); try { trackTask(await post(`/api/servers/${id}/backup-then-start`), { doneText: 'Backed up. Starting.' }); } catch (e) { fail(e); } } }),
    ],
  });
}
