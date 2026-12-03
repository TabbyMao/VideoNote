// POST /api/prepare
// Turns whatever the user gave into something Gemini can watch:
//  - JSON {url}: YouTube → passed straight through; video file / page with a video → uploaded to Gemini
//  - raw video bytes (Content-Type video/*, header x-file-name) → uploaded to Gemini
// Returns {fileUri, mimeType?, title?, kind}

import { access, fail, json, youtubeUrl, uploadToGemini, waitActive, findVideoInHtml, guessMime, VIDEO_EXT } from '../../lib/gemini.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MAX_BYTES = 2 * 1024 ** 3; // Gemini File API free-tier limit (2 GB)

export async function onRequestPost({ request, env }) {
  const a = access(request, env);
  if (a.denied) return a.denied;
  env = a.env;

  const ctype = request.headers.get('content-type') || '';
  try {
    // ---- 1. Uploaded file -------------------------------------------------
    if (ctype.startsWith('video/') || ctype === 'application/octet-stream') {
      const size = Number(request.headers.get('content-length') || 0);
      if (!size) return fail('没读到文件大小，请重新选择文件');
      const name = decodeURIComponent(request.headers.get('x-file-name') || 'video');
      const mime = ctype.startsWith('video/') ? ctype : guessMime(name);
      const file = await waitActive(env, await uploadToGemini(env, request.body, size, mime, name));
      return json({ kind: 'file', fileUri: file.uri, mimeType: file.mimeType || mime, title: name });
    }

    // ---- 2. A link ----------------------------------------------------------
    const { url } = await request.json().catch(() => ({}));
    if (!url || !/^https?:\/\//i.test(url.trim())) return fail('请贴一个以 http 开头的视频链接');

    const yt = youtubeUrl(url);
    if (yt) return json({ kind: 'youtube', fileUri: yt });

    let videoUrl = url.trim();
    let res = await fetch(videoUrl, { headers: { 'user-agent': UA, accept: '*/*' }, redirect: 'follow' });
    let type = (res.headers.get('content-type') || '').toLowerCase();

    // A web page: look for a direct video address inside it.
    if (!type.startsWith('video/') && !VIDEO_EXT.test(new URL(res.url).pathname)) {
      if (!type.includes('html')) return fail('这个链接既不是视频文件也不是网页，无法读取', 422, 'unsupported');
      const html = (await res.text()).slice(0, 2_000_000);
      const found = findVideoInHtml(html, res.url);
      if (!found) {
        return fail('这个网站没有公开可下载的视频地址（比如 B 站、抖音、Netflix 这类会加密或分段加载视频）。可以先把视频下载到电脑或手机，再用“上传文件”。', 422, 'unsupported');
      }
      videoUrl = found;
      res = await fetch(videoUrl, { headers: { 'user-agent': UA, referer: url }, redirect: 'follow' });
      type = (res.headers.get('content-type') || '').toLowerCase();
    }

    if (!res.ok) return fail(`视频地址打不开（${res.status}），可能需要登录或已失效`, 422, 'unsupported');
    if (type.includes('mpegurl') || /\.m3u8/i.test(res.url)) {
      return fail('这是直播流 / 分段视频（m3u8），没法直接读取，请下载后上传文件', 422, 'unsupported');
    }
    const size = Number(res.headers.get('content-length') || 0);
    if (!size) return fail('视频服务器没有提供文件大小，无法转交给 Gemini，请下载后上传文件', 422, 'unsupported');
    if (size > MAX_BYTES) return fail('视频超过 2 GB，Gemini 免费版处理不了', 413, 'too_big');

    const mime = guessMime(res.url, type);
    const name = decodeURIComponent(new URL(res.url).pathname.split('/').pop() || 'video');
    const file = await waitActive(env, await uploadToGemini(env, res.body, size, mime, name));
    return json({ kind: 'link', fileUri: file.uri, mimeType: file.mimeType || mime, title: name, videoUrl: res.url });
  } catch (e) {
    return fail(e.message || String(e), 502, 'upstream');
  }
}
