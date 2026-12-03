// Shared helpers for the Pages Functions (Gemini API + small utilities)

export const API = 'https://generativelanguage.googleapis.com';
export const DEFAULT_MODEL = 'gemini-3.8-flash';

export function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export function fail(message, status = 400, code = 'error') {
  return json({ error: message, code }, status);
}

/** Optional access code: set ACCESS_CODE in Cloudflare to keep strangers from using your key. */
export function checkAccess(request, env) {
  if (!env.GEMINI_API_KEY) return fail('服务器还没配置 GEMINI_API_KEY', 500, 'config');
  if (!env.ACCESS_CODE) return null;
  const code = request.headers.get('x-access-code') || '';
  return code === env.ACCESS_CODE ? null : fail('访问码不对，请在右上角“设置”里填写', 401, 'auth');
}

/** Returns a canonical https://www.youtube.com/watch?v=ID URL, or '' if not YouTube. */
export function youtubeUrl(raw) {
  let u;
  try { u = new URL(raw.trim()); } catch { return ''; }
  const host = u.hostname.replace(/^www\.|^m\.|^music\./, '');
  let id = '';
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = u.searchParams.get('v') || '';
    const m = u.pathname.match(/^\/(shorts|embed|live|v)\/([\w-]{6,})/);
    if (!id && m) id = m[2];
  }
  return /^[\w-]{6,}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : '';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Streams bytes into the Gemini File API (resumable upload, one shot).
 * `body` is a ReadableStream, `size` its exact length in bytes.
 */
export async function uploadToGemini(env, body, size, mime, name) {
  const start = await fetch(`${API}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': env.GEMINI_API_KEY,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(size),
      'X-Goog-Upload-Header-Content-Type': mime,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: (name || 'video').slice(0, 120) } }),
  });
  const uploadUrl = start.headers.get('x-goog-upload-url');
  if (!start.ok || !uploadUrl) throw new Error(`Gemini 上传初始化失败（${start.status}）：${await start.text()}`);

  // Workers need a fixed-length stream to send a streamed body with Content-Length.
  const { readable, writable } = new FixedLengthStream(size);
  body.pipeTo(writable).catch(() => {});

  const up = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(size),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
    },
    body: readable,
  });
  if (!up.ok) throw new Error(`视频上传到 Gemini 失败（${up.status}）：${await up.text()}`);
  const { file } = await up.json();
  return file;
}

/** Waits until an uploaded file finishes processing (state ACTIVE). */
export async function waitActive(env, file, maxMs = 8 * 60 * 1000) {
  const t0 = Date.now();
  let f = file;
  while (f.state === 'PROCESSING' || f.state === 'STATE_UNSPECIFIED' || !f.state) {
    if (Date.now() - t0 > maxMs) throw new Error('Gemini 处理视频超时，请换短一点的视频再试');
    await sleep(3000);
    const r = await fetch(`${API}/v1beta/${f.name}`, { headers: { 'x-goog-api-key': env.GEMINI_API_KEY } });
    if (!r.ok) throw new Error(`查询视频处理状态失败（${r.status}）`);
    f = await r.json();
  }
  if (f.state === 'FAILED') throw new Error('Gemini 无法处理这个视频文件（格式不支持或文件损坏）');
  return f;
}

/** Finds a direct video URL inside an HTML page (og:video, twitter:player:stream, <video>/<source>). */
export function findVideoInHtml(html, base) {
  const pats = [
    /<meta[^>]+(?:property|name)=["']og:video:secure_url["'][^>]*content=["']([^"']+)/i,
    /<meta[^>]+(?:property|name)=["']og:video:url["'][^>]*content=["']([^"']+)/i,
    /<meta[^>]+(?:property|name)=["']og:video["'][^>]*content=["']([^"']+)/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']og:video(?::secure_url|:url)?["']/i,
    /<meta[^>]+(?:property|name)=["']twitter:player:stream["'][^>]*content=["']([^"']+)/i,
    /<video[^>]+src=["']([^"']+)/i,
    /<source[^>]+src=["']([^"']+\.(?:mp4|webm|mov|m4v)[^"']*)/i,
  ];
  for (const p of pats) {
    const m = html.match(p);
    if (m) {
      const raw = m[1].replace(/&amp;/g, '&');
      if (raw.startsWith('blob:')) continue;
      try { return new URL(raw, base).href; } catch {}
    }
  }
  return '';
}

export const VIDEO_EXT = /\.(mp4|webm|mov|m4v|mpeg|mpg|avi|wmv|3gp|flv)(\?|#|$)/i;

export function guessMime(url, header) {
  if (header && header.startsWith('video/')) return header.split(';')[0];
  const m = url.match(VIDEO_EXT);
  const map = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mpeg: 'video/mpeg',
    mpg: 'video/mpeg', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', '3gp': 'video/3gpp', flv: 'video/x-flv' };
  return (m && map[m[1].toLowerCase()]) || 'video/mp4';
}
