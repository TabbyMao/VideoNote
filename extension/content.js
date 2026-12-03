// Injected into the video page. Finds the main <video>, grabs frames at given times
// (seeking the page's own player — nothing is downloaded), and shows a small progress card.
(() => {
  if (window.__vnLoaded) return;
  window.__vnLoaded = true;

  const ICON = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='#ff5a36'/><rect x='5.5' y='7' width='21' height='14.5' rx='2.6' fill='none' stroke='#fff' stroke-width='2.4'/><path d='M14 11.3l5.2 3-5.2 3z' fill='#fff'/><path d='M16 21.5v3.6M11.5 25.6h9' stroke='#fff' stroke-width='2.4' stroke-linecap='round'/></svg>";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function mainVideo() {
    const vids = [...document.querySelectorAll('video')].filter((v) => v.duration > 0 || v.readyState > 0);
    if (!vids.length) return document.querySelector('video');
    return vids.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  }
  const ytId = () => {
    const u = new URL(location.href);
    if (/youtube\.com$/.test(u.hostname.replace(/^www\.|^m\./, ''))) {
      return u.searchParams.get('v') || (u.pathname.match(/^\/(shorts|live)\/([\w-]+)/) || [])[2] || '';
    }
    return '';
  };
  const isAd = () => !!document.querySelector('#movie_player.ad-showing, .html5-video-player.ad-showing');

  async function waitNoAd(max = 180000) {
    const t0 = Date.now();
    while (isAd() && Date.now() - t0 < max) {
      document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button')?.click();
      const v = mainVideo(); if (v && v.paused) { v.muted = true; v.play().catch(() => {}); }
      await sleep(1000);
    }
  }

  function info() {
    const v = mainVideo();
    let title = document.querySelector('meta[property="og:title"]')?.content || document.title;
    title = title.replace(/\s*-\s*YouTube\s*$/, '');
    return {
      pageUrl: location.href,
      title,
      videoId: ytId(),
      hasVideo: !!v,
      duration: v && isFinite(v.duration) && !isAd() ? v.duration : 0,
      src: v ? v.currentSrc || v.src || '' : '',
    };
  }

  // ---------- frame capture ----------
  let saved = null;
  async function captureStart() {
    await waitNoAd();
    const v = mainVideo();
    if (!v) throw new Error('页面上找不到视频');
    saved = { t: v.currentTime, paused: v.paused, muted: v.muted };
    v.pause();
  }
  async function captureEnd() {
    const v = mainVideo();
    if (v && saved) {
      v.currentTime = saved.t; v.muted = saved.muted;
      if (!saved.paused) v.play().catch(() => {});
    }
    saved = null;
  }
  function seek(v, t) {
    return new Promise((res) => {
      const done = () => { v.removeEventListener('seeked', done); res(); };
      v.addEventListener('seeked', done);
      v.currentTime = Math.min(Math.max(0, t), (v.duration || t + 1) - 0.05);
      setTimeout(done, 15000);
    });
  }
  const nextFrame = (v) => new Promise((res) => {
    if (v.requestVideoFrameCallback) { v.requestVideoFrameCallback(() => res()); setTimeout(res, 1200); }
    else setTimeout(res, 400);
  });
  function isBlank(ctx, w, h) {
    const d = ctx.getImageData(0, 0, w, h).data;
    let sum = 0, n = 0;
    for (let i = 0; i < d.length; i += 4 * 97) { sum += d[i] + d[i + 1] + d[i + 2]; n++; }
    return sum / n < 6;
  }
  async function grab(t) {
    await waitNoAd();
    const v = mainVideo();
    if (!v) throw new Error('页面上找不到视频');
    if (!v.paused) v.pause();
    for (let attempt = 0; attempt < 3; attempt++) {
      await seek(v, t + attempt * 0.4);
      await nextFrame(v);
      await sleep(120 + attempt * 300);
      if (!v.videoWidth) continue;
      const w = Math.min(v.videoWidth, 1600), h = Math.round((v.videoHeight * w) / v.videoWidth);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(v, 0, 0, w, h);
      try {
        if (isBlank(ctx, w, h) && attempt < 2) continue;
        return { dataUrl: c.toDataURL('image/jpeg', 0.86), w, h };
      } catch (e) {
        return { error: 'tainted' }; // cross-origin video without CORS, or DRM
      }
    }
    return { error: 'blank' };
  }

  // ---------- progress card (shadow DOM so the page's CSS can't touch it) ----------
  let host = null, root = null;
  function overlay({ state, text, sub, noteId }) {
    if (state === 'hide') { host?.remove(); host = null; return; }
    if (!host) {
      host = document.createElement('div');
      host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647';
      root = host.attachShadow({ mode: 'open' });
      document.documentElement.appendChild(host);
    }
    const color = state === 'error' ? '#b42318' : '#16181d';
    root.innerHTML = `
      <style>
        .c{font:14px/1.5 "Plus Jakarta Sans","Noto Sans SC",system-ui,sans-serif;color:${color};background:#fff;border-radius:16px;
           box-shadow:0 18px 50px -12px rgba(0,0,0,.35);padding:14px 16px;width:300px;display:flex;gap:12px;align-items:flex-start}
        .ic{flex:none;width:28px;height:28px}.ic svg{width:28px;height:28px;display:block}
        .sp{width:28px;height:28px;border-radius:50%;border:3px solid #eee;border-top-color:#ff5a36;animation:r .8s linear infinite;flex:none}
        @keyframes r{to{transform:rotate(360deg)}}
        b{display:block;font-weight:700} small{color:#5d6270;display:block;margin-top:2px;overflow-wrap:anywhere}
        .row{display:flex;gap:8px;margin-top:10px}
        button{font:inherit;border:0;border-radius:10px;padding:7px 12px;cursor:pointer;background:#eef0f3;color:#16181d}
        button.p{background:#ff5a36;color:#fff;font-weight:700}
      </style>
      <div class="c">
        ${state === 'busy' ? '<div class="sp"></div>' : '<div class="ic">' + ICON + '</div>'}
        <div style="flex:1;min-width:0"><b></b><small></small>
          ${state !== 'busy' ? `<div class="row">${noteId ? '<button class="p" data-a="open">打开笔记</button>' : ''}<button data-a="close">关闭</button></div>` : ''}
        </div>
      </div>`;
    root.querySelector('b').textContent = text || '';
    root.querySelector('small').textContent = sub || '';
    root.querySelector('[data-a=open]')?.addEventListener('click', () => { chrome.runtime.sendMessage({ type: 'openNote', noteId }); overlay({ state: 'hide' }); });
    root.querySelector('[data-a=close]')?.addEventListener('click', () => overlay({ state: 'hide' }));
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    (async () => {
      try {
        if (msg.type === 'info') return reply(info());
        if (msg.type === 'overlay') { overlay(msg); return reply(true); }
        if (msg.type === 'captureStart') { await captureStart(); return reply({ ok: true }); }
        if (msg.type === 'grab') return reply(await grab(msg.t));
        if (msg.type === 'captureEnd') { await captureEnd(); return reply({ ok: true }); }
        if (msg.type === 'ping') return reply({ ok: true, videoId: ytId(), url: location.href });
        reply(null);
      } catch (e) { reply({ error: e.message || String(e) }); }
    })();
    return true;
  });
})();
