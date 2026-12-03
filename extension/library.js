import { db, uid } from './lib/db.js';
import { render, esc, fmt, SHOT_RE } from './lib/md.js';
import { zip } from './lib/zip.js';

const $ = (id) => document.getElementById(id);
let notes = [], folders = [], filter = 'all', cur = null, urls = [];

const toast = (t) => { $('toast').textContent = t; $('toast').classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => $('toast').classList.remove('on'), 2600); };
const dateStr = (ms) => new Date(ms).toLocaleDateString();
const videoAt = (n, t) => n.kind === 'youtube' ? `${n.url}&t=${Math.floor(t)}s` : n.url;
const safeName = (s) => (s || '视频笔记').replace(/[\\/:*?"<>|#%&{}$!'`@+=]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || '视频笔记';
function mathIn(el) {
  if (window.renderMathInElement) renderMathInElement(el, { delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }], throwOnError: false });
}

async function load() {
  notes = (await db.getAll('notes')).sort((a, b) => b.createdAt - a.createdAt);
  folders = (await db.getAll('folders')).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

/* ---------------- sidebar ---------------- */
function drawSide() {
  const count = (f) => notes.filter((n) => f === 'all' || (n.folder || '') === f).length;
  const item = (id, name, del) => `<li class="${filter === id ? 'on' : ''}"><button class="f" data-f="${esc(id)}"><span>${esc(name)}</span><small>${count(id)}</small></button>${del ? `<button class="x" data-ren="${esc(id)}" title="重命名">✎</button><button class="x" data-del="${esc(id)}" title="删除文件夹">✕</button>` : ''}</li>`;
  $('fixed').innerHTML = item('all', '全部笔记') + item('', '未分类');
  $('folders').innerHTML = folders.map((f) => item(f.id, f.name, true)).join('');
  $('move').innerHTML = '<option value="">未分类</option>' + folders.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('');
}
document.querySelector('.side').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.f !== undefined) { filter = b.dataset.f; location.hash = ''; drawSide(); drawList(); }
  else if (b.dataset.ren) {
    const f = folders.find((x) => x.id === b.dataset.ren);
    const name = prompt('文件夹名称', f.name);
    if (name && name.trim()) { f.name = name.trim(); await db.put('folders', f); await refresh(); }
  } else if (b.dataset.del) {
    const f = folders.find((x) => x.id === b.dataset.del);
    if (!confirm(`删除文件夹“${f.name}”？里面的笔记会移到“未分类”，不会被删除。`)) return;
    for (const n of notes.filter((n) => n.folder === f.id)) { n.folder = ''; await db.put('notes', n); }
    await db.del('folders', f.id); if (filter === f.id) filter = 'all'; await refresh();
  }
});
$('newf').addEventListener('click', async () => {
  const name = prompt('新文件夹名称，例如：数学 / 机器学习');
  if (!name || !name.trim()) return;
  const f = { id: uid(), name: name.trim() };
  await db.put('folders', f); filter = f.id; await refresh();
});

/* ---------------- list ---------------- */
const thumbs = new Map();
async function thumb(n) {
  const sh = (n.shots || []).find((s) => s.img); if (!sh) return '';
  if (thumbs.has(sh.img)) return thumbs.get(sh.img);
  const rec = await db.get('images', sh.img); if (!rec) return '';
  const u = URL.createObjectURL(rec.blob); thumbs.set(sh.img, u); return u;
}
async function drawList() {
  const q = $('q').value.trim().toLowerCase();
  const list = notes.filter((n) => (filter === 'all' || (n.folder || '') === filter) && (!q || (n.title + '\n' + n.md).toLowerCase().includes(q)));
  $('ltitle').textContent = q ? `搜索“${$('q').value.trim()}”` : filter === 'all' ? '全部笔记' : filter === '' ? '未分类' : (folders.find((f) => f.id === filter)?.name || '');
  $('lcount').textContent = `${list.length} 篇`;
  if (!list.length) {
    $('grid').innerHTML = `<div class="empty"><b>${q ? '没有找到' : '还没有笔记'}</b>${q ? '换个关键词试试。' : '打开一个 YouTube 视频，点浏览器右上角的 SimpVideo 图标，选好选项后点“生成图文笔记”。'}</div>`;
    return;
  }
  const html = await Promise.all(list.map(async (n) => {
    const t = await thumb(n);
    const fname = folders.find((f) => f.id === n.folder)?.name || '未分类';
    return `<button class="nc" data-id="${esc(n.id)}"><div class="th">${t ? `<img src="${t}" alt="">` : '无截图'}</div><div class="tx"><b>${esc(n.title)}</b><small>${esc(fname)} · ${dateStr(n.createdAt)} · ${(n.shots || []).filter((s) => s.img).length} 张图</small></div></button>`;
  }));
  $('grid').innerHTML = html.join('');
}
$('grid').addEventListener('click', (e) => { const b = e.target.closest('.nc'); if (b) location.hash = b.dataset.id; });
$('q').addEventListener('input', () => { if (location.hash) location.hash = ''; drawList(); });

/* ---------------- reader ---------------- */
async function imgUrls(n) {
  urls.forEach((u) => URL.revokeObjectURL(u)); urls = [];
  const out = [];
  for (const sh of n.shots || []) {
    let u = '';
    if (sh.img) { const rec = await db.get('images', sh.img); if (rec) { u = URL.createObjectURL(rec.blob); urls.push(u); } }
    out.push(u);
  }
  return out;
}
function shotHtml(n, srcs) {
  return (i, t, label, caption) => {
    const src = srcs[i];
    const cap = `<figcaption><button class="ts" data-t="${t}">${label}</button>${esc(caption || '')}</figcaption>`;
    return `<figure class="shot">${src ? `<img src="${src}" alt="${esc(caption || label)}">` : `<div class="miss">${label} · 未截图</div>`}${cap}</figure>`;
  };
}
async function openNote(id) {
  const n = notes.find((x) => x.id === id);
  if (!n) { location.hash = ''; return; }
  cur = n;
  $('listView').hidden = true; $('reader').classList.add('on');
  const srcs = await imgUrls(n);
  const got = srcs.filter(Boolean).length, total = (n.shots || []).length;
  $('meta').innerHTML = `${dateStr(n.createdAt)} · <a href="${esc(n.url)}" target="_blank" rel="noopener">打开原视频</a>${total ? ` · 截图 ${got}/${total}` : ''}`;
  $('body').innerHTML = render(n.md, { shot: shotHtml(n, srcs), ts: (t, label) => `<button class="ts" data-t="${t}">${label}</button>` });
  mathIn($('body'));
  $('wall').innerHTML = (n.shots || []).map((s, i) => srcs[i]
    ? `<figure><img src="${srcs[i]}" alt=""><figcaption><button class="ts" data-t="${s.t}">${s.label}</button>${esc(s.caption)}</figcaption></figure>` : '').join('')
    || '<div class="empty" style="grid-column:1/-1">这条笔记还没有截图。点上面的“补截图”。</div>';
  $('move').value = n.folder || '';
  $('recap').textContent = total && got === total ? '重新截图' : '补截图';
  $('recap').hidden = !total;
  setTab('note');
  scrollTo(0, 0);
}
function setTab(v) {
  $('tabs').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === v));
  $('body').hidden = v !== 'note'; $('wall').hidden = v !== 'wall';
}
$('tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTab(b.dataset.v); });
$('back').addEventListener('click', () => { location.hash = ''; });
document.querySelector('.paper').addEventListener('click', (e) => {
  const ts = e.target.closest('.ts');
  if (ts && cur) { window.open(videoAt(cur, +ts.dataset.t), '_blank', 'noopener'); return; }
  const img = e.target.closest('figure img');
  if (img) { $('lb').querySelector('img').src = img.src; $('lb').classList.add('on'); }
});
$('lb').addEventListener('click', () => $('lb').classList.remove('on'));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('lb').classList.remove('on'); });

$('move').addEventListener('change', async () => { cur.folder = $('move').value; await db.put('notes', cur); await refresh(true); toast('已移动'); });
$('del').addEventListener('click', async () => {
  if (!confirm(`删除“${cur.title}”？笔记和截图都会删除，无法恢复。`)) return;
  await db.delNote(cur); cur = null; location.hash = ''; await refresh(); toast('已删除');
});
$('recap').addEventListener('click', async () => {
  const n = cur; const force = $('recap').textContent === '重新截图';
  if (n.kind !== 'youtube') {
    const origin = new URL(n.url).origin + '/*';
    const ok = await chrome.permissions.request({ origins: [origin] }).catch(() => false);
    if (!ok) return toast('需要允许访问这个网站才能截图');
  }
  toast('正在打开视频截图，请保持那个标签页在前台…');
  const r = await chrome.runtime.sendMessage({ type: 'recapture', noteId: n.id, force });
  if (r?.error) toast('截图失败：' + r.error);
});

/* ---------------- export ---------------- */
function mdForExport(n, imgName) {
  let i = 0;
  return n.md.replace(SHOT_RE, (m, label, caption) => {
    const k = i++; const file = imgName(k);
    const cap = (caption || '').trim();
    return file ? `![${cap || label}](${file})\n*${label}${cap ? ' · ' + cap : ''}*` : `*（${label} 画面未截图）*`;
  }).replace(/\[(\d{1,2}:\d{2}(?::\d{2})?)\](?!\()/g, (m, t) => n.kind === 'youtube' ? `[${t}](${videoAt(n, t.split(':').map(Number).reduce((a, b) => a * 60 + b, 0))})` : m)
    + `\n\n---\n来源：${n.url}\n`;
}
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
$('expMd').addEventListener('click', async () => {
  const n = cur, files = [], names = [];
  for (const [k, sh] of (n.shots || []).entries()) {
    const rec = sh.img && await db.get('images', sh.img);
    if (rec) { const nm = `images/${String(k + 1).padStart(2, '0')}-${sh.label.replace(/:/g, '')}.jpg`; names[k] = nm; files.push({ name: nm, data: new Uint8Array(await rec.blob.arrayBuffer()) }); }
  }
  const base = safeName(n.title);
  files.unshift({ name: base + '.md', data: mdForExport(n, (k) => names[k]) });
  download(zip(files), base + '.zip');
});
$('expHtml').addEventListener('click', async () => {
  const n = cur, srcs = [];
  for (const sh of n.shots || []) {
    const rec = sh.img && await db.get('images', sh.img);
    srcs.push(rec ? await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(rec.blob); }) : '');
  }
  const box = document.createElement('div');
  box.innerHTML = render(n.md, { shot: shotHtml(n, srcs), ts: (t, label) => `<a class="ts" href="${esc(videoAt(n, t))}">${label}</a>` });
  mathIn(box);
  const css = `body{margin:0;background:#f4f5f7;color:#16181d;font:16px/1.75 "Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif}
main{max-width:860px;margin:32px auto;background:#fff;border-radius:18px;padding:clamp(22px,4vw,48px)}
h2{font-size:28px;line-height:1.25;margin:0 0 6px}h3{font-size:19px;margin:30px 0 8px}
.ts{display:inline-block;background:#fff1ed;color:#e8431f;font-weight:700;font-size:12.5px;border-radius:7px;padding:0 7px;margin-right:6px;text-decoration:none}
figure{margin:12px 0 16px}figure img{width:100%;max-width:640px;border-radius:12px;display:block}figcaption{font-size:13.5px;color:#5d6270;margin-top:6px}
.miss{color:#9aa0ab}table{border-collapse:collapse}th,td{border-bottom:1px solid #e6e8ec;padding:8px 10px;text-align:left}
code{background:#eef0f3;border-radius:6px;padding:1px 6px}blockquote{margin:10px 0;padding:8px 14px;border-radius:12px;background:#fff1ed}
.src{color:#9aa0ab;font-size:13px;margin-top:30px}.src a{color:#e8431f}`;
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(n.title)}</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.47/dist/katex.min.css"><style>${css}</style></head>
<body><main>${box.innerHTML}<p class="src">来源：<a href="${esc(n.url)}">${esc(n.url)}</a></p></main></body></html>`;
  download(new Blob([html], { type: 'text/html' }), safeName(n.title) + '.html');
});

/* ---------------- routing ---------------- */
async function route() {
  const id = decodeURIComponent(location.hash.slice(1));
  if (id) await openNote(id);
  else { cur = null; $('reader').classList.remove('on'); $('listView').hidden = false; await drawList(); }
}
async function refresh(keepReader) {
  await load(); drawSide();
  if (keepReader && cur) cur = notes.find((n) => n.id === cur.id) || null;
  else await route();
}
addEventListener('hashchange', route);
chrome.runtime.onMessage.addListener((m) => {
  if (m.type === 'noteUpdated') refresh().then(() => { if (cur && cur.id === m.noteId) openNote(m.noteId); toast('笔记已更新'); });
});

(async () => { await load(); drawSide(); await route(); })();
