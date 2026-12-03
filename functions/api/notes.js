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
  if (!fileUri) return fail('缺少视频');

  const video = { file_data: { file_uri: fileUri, ...(mimeType ? { mime_type: mimeType } : {}) } };
  const body = {
    contents: [{ role: 'user', parts: [video, { text: buildPrompt(opts) }] }],
    generationConfig: {
      temperature: 0.3,
      ...(opts.detail === 'low' ? { mediaResolution: 'MEDIA_RESOLUTION_LOW' } : {}),
    },
  };
  const model = env.GEMINI_MODEL || DEFAULT_MODEL;

  const r = await fetch(`${API}/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
    method: 'POST',
    headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!r.ok) {
    const text = await r.text();
    let msg = text;
    try { msg = JSON.parse(text).error.message; } catch {}
    if (r.status === 429) return fail('Gemini 免费额度用完了（每分钟/每天有上限），稍后再试', 429, 'quota');
    if (r.status === 403 || /API key/i.test(msg)) return fail(env.OWN_KEY ? '你填的 Gemini API key 无效，请在“设置”里检查' : '网站的 Gemini API key 无效，请检查 Cloudflare 里的 GEMINI_API_KEY', 403, 'key');
    if (/token/i.test(msg) && /exceed|limit|long/i.test(msg)) {
      return fail('视频太长，超出模型能看的长度。试试把“画面细节”调成“低（长视频）”', 400, 'too_long');
    }
    if (/private|unlisted|not available|unavailable|cannot be accessed/i.test(msg)) {
      return fail('这个 YouTube 视频不是公开视频（私享/不公开/有地区或年龄限制），Gemini 看不到', 400, 'private');
    }
    return fail(`Gemini 出错（${r.status}）：${msg}`, 502, 'upstream');
  }

  return new Response(r.body, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' },
  });
}
