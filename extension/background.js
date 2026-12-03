// Background worker: calls your Cloudflare backend (Gemini), then asks the page to grab screenshots
// at the moments Gemini picked, and stores everything in the extension's own database.
import { db, uid } from './lib/db.js';
import { parseShots } from './lib/md.js';

const DEFAULTS = { backend: 'https://videonote-vcx.pages.dev', code: '', gkey: '', opts: { lang: 'zh', level: 'std', detail: 'high' } };
const settings = () => chrome.storage.local.get(DEFAULTS);
const jobs = new Map(); // tabId -> {state, text}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// MV3 workers go idle after ~30 s; touching an extension API keeps a long job alive.
let alive = 0, aliveTimer = null;
function hold() { if (alive++ === 0) aliveTimer = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000); }
function release() { if (--alive <= 0) { alive = 0; clearInterval(aliveTimer); } }

async function inject(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
}
const send = (tabId, msg) => chrome.tabs.sendMessage(tabId, msg);
const overlay = (tabId, o) => send(tabId, { type: 'overlay', ...o }).catch(() => {});
function setJob(tabId, j) { if (j) jobs.set(tabId, j); else jobs.delete(tabId); chrome.runtime.sendMessage({ type: 'jobUpdate', tabId, job: j || null }).catch(() => {}); }

async function api(path, body) {
  const s = await settings();
  if (!s.backend) throw new Error('请先点扩展图标，填写你的笔记网站地址');
  const base = s.backend.replace(/\/+$/, '');
  const r = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-access-code': s.code || '', 'x-gemini-key': s.gkey || '' },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    let m = `出错了（${r.status}）`;
    try { m = (await r.json()).error || m; } catch {}
    throw new Error(m);
  }
  return r;
}

async function streamNotes(prep, opts, onProgress) {
  const r = await api('/api/notes', { fileUri: prep.fileUri, mimeType: prep.mimeType, opts });
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = '', md = '', why = '';
  // Google's stream uses \r\n line endings; normalise them before splitting into events.
  const handle = (evt) => {
    for (const line of evt.split('\n')) {
      if (!line.startsWith('data:')) continue;
      let j; try { j = JSON.parse(line.slice(5)); } catch { continue; }
      if (j.error) throw new Error(j.error.message || 'Gemini 出错');
      if (j.promptFeedback?.blockReason) why = `被拦截（${j.promptFeedback.blockReason}）`;
      const c = j.candidates?.[0];
      if (c?.finishReason && !['STOP', 'MAX_TOKENS'].includes(c.finishReason)) why = `中途停止（${c.finishReason}）`;
      for (const p of c?.content?.parts || []) if (p.text && !p.thought) md += p.text;
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true }).replace(/\r/g, '');
    let k;
    while ((k = buf.indexOf('\n\n')) >= 0) { handle(buf.slice(0, k)); buf = buf.slice(k + 2); }
    if (done) { if (buf.trim()) handle(buf); break; }
    onProgress(md.length);
  }
  if (!md.trim()) throw new Error(why ? `Gemini ${why}，没有生成笔记，换个视频试试` : 'Gemini 没有返回内容，请重试或换个视频');
  return md;
}

async function captureShots(tabId, note, onProgress) {
  const todo = note.shots.map((s, i) => ({ s, i })).filter((x) => !x.s.img);
  if (!todo.length) return { ok: 0, total: 0 };
  const st = await send(tabId, { type: 'captureStart' });
  if (st?.error) throw new Error(st.error);
  let ok = 0, problem = '';
  try {
    for (const [n, { s, i }] of todo.entries()) {
      onProgress(n + 1, todo.length);
      const r = await send(tabId, { type: 'grab', t: s.t });
      if (r?.dataUrl) {
        const blob = await (await fetch(r.dataUrl)).blob();
        const key = `${note.id}:${i}`;
        await db.put('images', { key, blob });
        note.shots[i].img = key; ok++;
      } else if (r?.error === 'tainted') { problem = '这个网站不允许读取视频画面（跨域或版权保护），无法截图'; break; }
    }
  } finally {
    await send(tabId, { type: 'captureEnd' }).catch(() => {});
    await db.put('notes', note);
  }
  return { ok, total: todo.length, problem };
}

async function runJob(tabId, extraOpts) {
  hold();
  try {
    setJob(tabId, { state: 'busy', text: '准备中…' });
    await inject(tabId);
    const inf = await send(tabId, { type: 'info' });
    if (!inf?.hasVideo) throw new Error('这个页面上没有找到视频');
    await overlay(tabId, { state: 'busy', text: '准备中…', sub: inf.title });

    let body;
    if (inf.videoId) body = { url: `https://www.youtube.com/watch?v=${inf.videoId}` };
    else if (/^https?:/i.test(inf.src)) body = { url: inf.src };
    else throw new Error('这个网站的视频是加密或分段加载的（比如 B 站），Gemini 读不到。目前支持 YouTube 和直接播放视频文件的网页。');

    const s = await settings();
    const opts = { ...s.opts, ...extraOpts, shots: true, duration: Math.round(inf.duration || 0) };
    if (!inf.videoId) await overlay(tabId, { state: 'busy', text: '正在把视频交给 Gemini…', sub: '在云端读取，不会下载到你的电脑' });
    const prep = await (await api('/api/prepare', body)).json();

    setJob(tabId, { state: 'busy', text: 'Gemini 正在看视频…' });
    await overlay(tabId, { state: 'busy', text: 'Gemini 正在看视频…', sub: '通常 20 秒到两分钟，可以继续做别的' });
    let last = 0;
    const md = await streamNotes(prep, opts, (n) => {
      if (n - last > 300) { last = n; overlay(tabId, { state: 'busy', text: 'Gemini 正在写笔记…', sub: `已写 ${n} 字` }); }
    });

    const title = ((md.match(/^##\s+(.*)/m) || [])[1] || inf.title || '未命名笔记').replace(/\*\*/g, '').trim();
    const note = {
      id: uid(), title, md, folder: '', createdAt: Date.now(),
      kind: inf.videoId ? 'youtube' : 'web',
      videoId: inf.videoId || '',
      url: inf.videoId ? `https://www.youtube.com/watch?v=${inf.videoId}` : inf.pageUrl,
      shots: parseShots(md).map((x) => ({ ...x, img: null })),
    };
    await db.put('notes', note);

    let sub = '';
    if (note.shots.length) {
      const now = await send(tabId, { type: 'ping' }).catch(() => null);
      const same = now && (inf.videoId ? now.videoId === inf.videoId : now.url === inf.pageUrl);
      if (!same) sub = '你切换了页面，截图没有截。可以在笔记里点“补截图”。';
      else {
        const res = await captureShots(tabId, note, (k, n) => {
          setJob(tabId, { state: 'busy', text: `截图 ${k}/${n}` });
          overlay(tabId, { state: 'busy', text: `正在截图 ${k}/${n}`, sub: '视频会自动跳动，完成后回到原来的位置' });
        });
        sub = res.problem || `${res.ok} 张截图`;
      }
    }
    setJob(tabId, null);
    await overlay(tabId, { state: 'done', text: '笔记已生成', sub, noteId: note.id });
    chrome.runtime.sendMessage({ type: 'noteUpdated', noteId: note.id }).catch(() => {});
  } catch (e) {
    setJob(tabId, null);
    await overlay(tabId, { state: 'error', text: '没能生成笔记', sub: e.message || String(e) });
  } finally { release(); }
}

// Re-take screenshots for a saved note: opens the video in a tab and grabs the missing frames.
async function recapture(noteId, force) {
  hold();
  let tab;
  try {
    const note = await db.get('notes', noteId);
    if (!note) throw new Error('找不到这条笔记');
    if (force) for (const sh of note.shots) { if (sh.img) await db.del('images', sh.img); sh.img = null; }
    tab = await chrome.tabs.create({ url: note.url, active: true });
    for (let i = 0; i < 60; i++) { const t = await chrome.tabs.get(tab.id); if (t.status === 'complete') break; await sleep(500); }
    await inject(tab.id);
    for (let i = 0; i < 60; i++) { const inf = await send(tab.id, { type: 'info' }); if (inf?.hasVideo && inf.duration > 0) break; await sleep(1000); }
    const res = await captureShots(tab.id, note, (k, n) => overlay(tab.id, { state: 'busy', text: `正在补截图 ${k}/${n}`, sub: '请保持这个标签页在前台' }));
    await overlay(tab.id, { state: 'done', text: '截图完成', sub: res.problem || `${res.ok} 张截图`, noteId });
    chrome.runtime.sendMessage({ type: 'noteUpdated', noteId }).catch(() => {});
    return { ok: true, ...res };
  } catch (e) {
    if (tab) overlay(tab.id, { state: 'error', text: '截图失败', sub: e.message });
    return { error: e.message || String(e) };
  } finally { release(); }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'start') {
    if (jobs.has(msg.tabId)) { reply({ error: '这个页面已经在生成了' }); return; }
    runJob(msg.tabId, msg.opts || {});
    reply({ ok: true });
  } else if (msg.type === 'status') {
    reply(jobs.get(msg.tabId) || null);
  } else if (msg.type === 'openNote') {
    chrome.tabs.create({ url: chrome.runtime.getURL('library.html#' + (msg.noteId || '')) });
  } else if (msg.type === 'recapture') {
    recapture(msg.noteId, msg.force).then(reply);
    return true;
  }
});
