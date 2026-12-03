const $ = (id) => document.getElementById(id);
const DEFAULTS = { backend: 'https://videonote-vcx.pages.dev', code: '', gkey: '', opts: { lang: 'zh', level: 'std', detail: 'high' } };
let s, tab;

function msg(t, err) { $('msg').textContent = t || ''; $('msg').classList.toggle('err', !!err); }

function syncSegs() {
  document.querySelectorAll('.seg').forEach((seg) => {
    seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === s.opts[seg.dataset.k]));
  });
}
document.querySelectorAll('.seg').forEach((seg) => seg.addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  s.opts[seg.dataset.k] = b.dataset.v; syncSegs();
  await chrome.storage.local.set({ opts: s.opts });
}));

function showSettings(on) {
  $('set').classList.toggle('on', on); $('main').style.display = on ? 'none' : '';
  $('backend').value = s.backend; $('code').value = s.code; $('gkey').value = s.gkey;
}
$('gear').addEventListener('click', () => showSettings(!$('set').classList.contains('on')));
$('saveSet').addEventListener('click', async () => {
  let b = $('backend').value.trim().replace(/\/+$/, '');
  if (b && !/^https:\/\//.test(b)) b = 'https://' + b.replace(/^http:\/\//, '');
  s.backend = b; s.code = $('code').value.trim(); s.gkey = $('gkey').value.trim();
  await chrome.storage.local.set({ backend: s.backend, code: s.code, gkey: s.gkey });
  showSettings(false);
});
$('lib').addEventListener('click', (e) => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL('library.html') }); });

function describe(job) {
  const u = tab?.url || '';
  const isYT = /youtube\.com\/(watch|shorts|live)/.test(u);
  const ok = /^https?:/.test(u);
  $('vid').innerHTML = '';
  const b = document.createElement('b'); b.textContent = (tab?.title || '').replace(/\s*-\s*YouTube$/, '') || '当前页面';
  const sm = document.createElement('span');
  sm.textContent = !ok ? '这个页面不能使用（请打开一个视频网页）'
    : isYT ? 'YouTube 视频 · Gemini 在线观看 + 页面内截图'
    : '会尝试读取页面上的视频（加密或分段的视频，如 B 站，读不到）';
  $('vid').append(b, sm);
  $('go').disabled = !ok || !!job;
  if (job) msg(job.text + ' 进度显示在视频页面右下角。');
}

(async () => {
  s = await chrome.storage.local.get(DEFAULTS);
  s.opts = { ...DEFAULTS.opts, ...s.opts };
  syncSegs();
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const job = tab ? await chrome.runtime.sendMessage({ type: 'status', tabId: tab.id }) : null;
  describe(job);
  if (!s.backend || (!s.gkey && !s.code)) { showSettings(true); }
})();

$('go').addEventListener('click', async () => {
  if (!s.backend) return showSettings(true);
  $('go').disabled = true;
  const r = await chrome.runtime.sendMessage({ type: 'start', tabId: tab.id, opts: { focus: $('focus').value.trim() } });
  if (r?.error) { msg(r.error, true); $('go').disabled = false; return; }
  msg('已开始。进度显示在视频页面右下角，可以关掉这个小窗口。');
  setTimeout(() => window.close(), 1600);
});
