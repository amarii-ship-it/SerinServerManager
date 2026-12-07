// Render a Modrinth project description (Markdown mixed with HTML) as safe DOM.
// Markdown is converted to HTML, then everything is parsed in an inert document and rebuilt
// from an allowlist: no scripts, styles, event handlers or non-https links survive.

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(s) {
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => { codes.push(esc(c)); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, '<img alt="$1" src="$2">');
  s = s.replace(/\[([^\]]+)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, '<a href="$2">$1</a>');
  s = s.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => `<strong>${a || b}</strong>`);
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/(^|[\s(])(https:\/\/[^\s<)]+)/g, '$1<a href="$2">$2</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

function toHtml(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  let list = null;
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const endList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush(); endList();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }
    let m;
    if (!line.trim()) { flush(); endList(); continue; }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { flush(); endList(); out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flush(); endList(); out.push('<hr>'); continue; }
    if ((m = /^\s*>\s?(.*)$/.exec(line))) { flush(); endList(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); continue; }
    if ((m = /^\s*([-*+]|\d+\.)\s+(.*)$/.exec(line))) {
      flush();
      const kind = /\d/.test(m[1]) ? 'ol' : 'ul';
      if (list !== kind) { endList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline(m[2])}</li>`);
      continue;
    }
    if (/^\s*</.test(line)) { flush(); endList(); out.push(line); continue; } // raw HTML block
    endList();
    para.push(line.trim());
  }
  flush(); endList();
  return out.join('\n');
}

const TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'A', 'IMG', 'STRONG', 'B', 'EM', 'I', 'U', 'DEL', 'S', 'CODE', 'PRE', 'BLOCKQUOTE', 'BR', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'CENTER', 'DIV', 'SPAN', 'DETAILS', 'SUMMARY', 'SUB', 'SUP', 'SMALL']);
const httpsOnly = (u) => /^https:\/\//i.test(String(u || '').trim());

function clean(node, out) {
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { out.append(document.createTextNode(n.textContent)); continue; }
    if (n.nodeType !== 1) continue;
    if (!TAGS.has(n.tagName)) { if (!['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'FORM'].includes(n.tagName)) clean(n, out); continue; }
    const el = document.createElement(n.tagName === 'CENTER' ? 'div' : n.tagName);
    if (n.tagName === 'CENTER' || n.getAttribute('align') === 'center') el.className = 'md-center';
    if (n.tagName === 'A' && httpsOnly(n.getAttribute('href'))) { el.href = n.getAttribute('href'); el.target = '_blank'; el.rel = 'noopener'; }
    if (n.tagName === 'IMG') {
      if (!httpsOnly(n.getAttribute('src'))) continue;
      el.src = n.getAttribute('src'); el.alt = n.getAttribute('alt') || ''; el.loading = 'lazy';
      const w = Number(n.getAttribute('width')); if (w > 0 && w < 2000) el.style.width = `${w}px`;
    }
    clean(n, el);
    out.append(el);
  }
  return out;
}

/** Returns a div with the rendered, sanitized description. */
export function renderMarkdown(md) {
  const doc = new DOMParser().parseFromString(`<body>${toHtml(md)}</body>`, 'text/html');
  const box = document.createElement('div');
  box.className = 'md';
  return clean(doc.body, box);
}
