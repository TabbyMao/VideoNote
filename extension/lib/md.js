// Minimal Markdown renderer for Gemini notes: headings, lists, tables, quotes, bold, code,
// $$ blocks (left for KaTeX), [mm:ss] timestamps and [[shot mm:ss|caption]] screenshot markers.

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const secs = (t) => t.split(':').map(Number).reduce((a, b) => a * 60 + b, 0);
export const fmt = (s) => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${String(m).padStart(2, '0')}:${x}`;
};
export const SHOT_RE = /\[\[shot\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*(?:\|\s*([^\]]*))?\]\]/g;

export function parseShots(md) {
  const out = [];
  for (const m of md.matchAll(SHOT_RE)) out.push({ label: m[1], t: secs(m[1]), caption: (m[2] || '').trim() });
  return out;
}

export function render(md, { shot = () => '', ts = (t, label) => `<span class="ts">${label}</span>` } = {}) {
  const inline = (s) => {
    s = esc(s);
    s = s.replace(/\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g, (m, t) => ts(secs(t), t));
    return s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  };
  const L = md.split('\n');
  let h = '', list = null, i = 0, shotIdx = 0;
  const close = () => { if (list) { h += `</${list}>`; list = null; } };
  while (i < L.length) {
    const l = L[i].trimEnd();
    let m;
    if ((m = l.match(/^\s*\[\[shot\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*(?:\|\s*([^\]]*))?\]\]\s*$/))) {
      // a shot line inside a list stays attached to the list item above it
      const html = shot(shotIdx++, secs(m[1]), m[1], (m[2] || '').trim());
      if (list && h.endsWith('</li>')) h = h.slice(0, -5) + html + '</li>';
      else { close(); h += html; }
      i++; continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?[\s:|-]+\|?\s*$/.test(L[i + 1] || '') && (L[i + 1] || '').includes('-')) {
      close();
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      h += '<table><thead><tr>' + cells(l).map((c) => `<th>${c}</th>`).join('') + '</tr></thead><tbody>';
      i += 2;
      while (i < L.length && /^\s*\|.*\|\s*$/.test(L[i])) { h += '<tr>' + cells(L[i]).map((c) => `<td>${c}</td>`).join('') + '</tr>'; i++; }
      h += '</tbody></table>';
      continue;
    }
    if (l.trim() === '$$') {
      close();
      let j = i + 1; const buf = [];
      while (j < L.length && L[j].trim() !== '$$') buf.push(L[j++]);
      h += `<p class="mathblock">$$${esc(buf.join('\n'))}$$</p>`;
      i = j + 1; continue;
    }
    if (!l.trim()) close();
    else if ((m = l.match(/^(#{1,4})\s+(.*)/))) { close(); const n = Math.min(4, Math.max(2, m[1].length)); h += `<h${n}>${inline(m[2])}</h${n}>`; }
    else if ((m = l.match(/^\s*[-*•]\s+(.*)/))) { if (list !== 'ul') { close(); h += '<ul>'; list = 'ul'; } h += `<li>${inline(m[1])}</li>`; }
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== 'ol') { close(); h += '<ol>'; list = 'ol'; } h += `<li>${inline(m[1])}</li>`; }
    else if ((m = l.match(/^>\s?(.*)/))) { close(); h += `<blockquote>${inline(m[1])}</blockquote>`; }
    else { close(); h += `<p>${inline(l)}</p>`; }
    i++;
  }
  close();
  return h;
}
