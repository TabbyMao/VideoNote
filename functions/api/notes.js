// POST /api/notes  {fileUri, mimeType?, opts:{lang, level, detail, focus}}
// Streams Gemini's answer back as server-sent events (Gemini's own SSE format).

import { API, DEFAULT_MODEL, access, fail } from '../../lib/gemini.js';

const LANG = {
  zh: '用简体中文写笔记；专业术语第一次出现时在括号里附英文原词',
  en: 'Write the notes in English',
  same: '用视频本身的语言写笔记',
};
const LEVEL = {
  brief: '简要：200–400 字，只保留主线和最重要的结论',
  std: '标准：按视频结构分节，每节 3–6 条要点，保留关键定义、论点、数据、步骤',
  study: '学习笔记：尽量详细。写清定义、定理/结论的准确陈述、推导或论证步骤；视频里举的例子要完整写出来；在难懂的地方补一句解释或一个小例子，并以“补充：”开头标明这是你补的',
};

function shotHint(sec) {
  const d = Number(sec) || 0;
  if (!d) return '一般配 6–15 张';
  const n = Math.max(3, Math.min(40, Math.round(d / 75)));
  return `这个视频约 ${Math.round(d / 60)} 分钟，配 ${n} 张左右`;
}

function buildPrompt(o = {}) {
  return `你是一个认真的学习助手。请完整观看这个视频——同时听讲解、看画面——然后写一份结构化笔记。

要求：
- ${LANG[o.lang] || LANG.zh}
- ${LEVEL[o.level] || LEVEL.std}
- 画面信息和口头信息同样重要：幻灯片、板书、屏幕上的字幕卡、图表、代码、产品包装上的关键信息都要写进笔记（板书/幻灯片上的公式要完整写出来）。
- 数学公式用 LaTeX：行内 $...$，独立公式 $$...$$。
${o.focus ? `- 用户特别关注：${String(o.focus).slice(0, 300)}\n` : ''}- 格式（Markdown）：
  第一行 “## 视频标题或主题”
  第二行 “**一句话总结：** …”
  然后用 “### 1. 小节名” 分节，节内用 “- ” 列要点，每个要点开头标出它在视频里的时间 [mm:ss]（超过一小时用 [h:mm:ss]）
  对比类内容可以用表格
  最后一节 “### 关键结论”，用编号列表
${o.shots ? `- 配图：在需要看画面才能理解的要点下面，单独起一行写 [[shot mm:ss|一句话说明这张图看什么]]。
  时间要选“这个画面最能说明问题”的那一秒：幻灯片/板书选内容写完整的时刻；连续变化的画面（实拍、演示、动作、实验、游戏、操作录屏）选关键状态最清楚、没有转场模糊的瞬间。
  ${shotHint(o.duration)}，宁缺毋滥；不要给纯口播、只有人脸的画面配图。
` : ''}- 只写视频里真实出现的内容，不要编造；时间戳要准确。
- 直接输出笔记，不要开场白和结尾客套话。`;
}

export async function onRequestPost({ request, env }) {
  const a = access(request, env);
  if (a.denied) return a.denied;
  env = a.env;

  const { fileUri, mimeType, opts = {} } = await request.json().catch(() => ({}));
  if (!fileUri) return fail('No video given.');

  const video = { file_data: { file_uri: fileUri, ...(mimeType ? { mime_type: mimeType } : {}) } };
  const body = {
    contents: [{ role: 'user', parts: [video, { text: buildPrompt(opts) }] }],
    generationConfig: {
      temperature: 0.3,
      ...(opts.detail === 'low' ? { mediaResolution: 'MEDIA_RESOLUTION_LOW' } : {}),
    },
  };
  // Try the main model; if Google says it's overloaded (503) or out of quota (429),
  // wait and retry once, then fall back to the next model in the list.
  const models = [env.GEMINI_MODEL || DEFAULT_MODEL,
    ...String(env.GEMINI_FALLBACK_MODELS ?? 'gemini-3.6-flash,gemini-3.5-flash-lite').split(',').map((m) => m.trim()).filter(Boolean)];
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  let r, model;
  outer: for (const m of models) {
    model = m;
    for (let attempt = 0; attempt < 2; attempt++) {
      r = await fetch(`${API}/v1beta/models/${m}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (r.ok) break outer;
      if (r.status === 503 && attempt === 0) { await sleep(3000); continue; }
      if (r.status === 503 || r.status === 429 || r.status === 404) continue outer; // try next model
      break outer; // other errors: report them
    }
  }

  if (!r.ok) {
    const text = await r.text();
    let msg = text;
    try { msg = JSON.parse(text).error.message; } catch {}
    if (r.status === 503) return fail('Gemini is very busy right now (all models tried). Please try again in a few minutes.', 503, 'busy');
    if (r.status === 429) return fail('Gemini\'s free quota is used up for now (there are per-minute and per-day limits). Try again later.', 429, 'quota');
    if (r.status === 403 || /API key/i.test(msg)) {
      const who = env.OWN_KEY ? 'Your Gemini API key (in Settings)' : "The site's Gemini API key (GEMINI_API_KEY in Cloudflare)";
      const hint = /SERVICE_DISABLED|has not been used|is disabled/i.test(text)
        ? ' The Gemini API is turned off for that Google Cloud project — enable "Generative Language API" for it.'
        : '';
      return fail(`${who} was rejected by Google.${hint} Google says: ${msg}`, 403, 'key');
    }
    if (/token/i.test(msg) && /exceed|limit|long/i.test(msg)) {
      return fail('The video is too long for the model. Set Visual detail to "Low · long videos" and try again.', 400, 'too_long');
    }
    if (/private|unlisted|not available|unavailable|cannot be accessed/i.test(msg)) {
      return fail('Gemini can\'t see this YouTube video — it isn\'t public (private, unlisted, or region/age restricted).', 400, 'private');
    }
    return fail(`Gemini error (${r.status}): ${msg}`, 502, 'upstream');
  }

  return new Response(r.body, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-model': model },
  });
}
