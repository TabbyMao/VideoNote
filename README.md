# VideoNote · 视频变笔记

- 代码仓库：https://github.com/TabbyMao/VideoNote
- 网站地址：https://videonote-vcx.pages.dev

贴一个视频链接（或上传视频文件），Gemini 同时听讲解、看画面，生成带时间戳的结构化笔记。点时间戳会跳到视频对应位置。

- **YouTube**：公开视频直接交给 Gemini（私享 / 不公开视频不支持）
- **视频文件直链**（.mp4 / .webm / .mov 等）和**带 `<video>` 或 og:video 的普通网页**：服务器下载后转交 Gemini
- **上传本地视频**：100 MB 以内（Cloudflare 免费版的请求大小上限）
- B 站、抖音、Netflix 等加密或分段加载的网站读不到，先下载视频再上传

## 两部分

1. **网站 + 后端**（`public/`、`functions/`）：部署在 Cloudflare Pages，保存你的 Gemini key。网站本身可以贴链接生成文字笔记（手机也能用）。
2. **Chrome 扩展**（`extension/`）：在视频页面一键生成**带截图的图文笔记**。Gemini 在线看视频并挑出关键时刻，扩展在你正在看的页面里直接截取这些时刻的画面（原画质，不下载视频），笔记存进扩展自带的笔记库（文件夹、搜索、导出 Markdown / HTML）。

扩展依赖第 1 部分的后端，所以先部署网站。

## 结构

```
public/index.html          网站页面（固定浅色主题）
extension/                 Chrome 扩展（截图 + 笔记库）
functions/api/prepare.js   把链接 / 文件变成 Gemini 能读的视频
functions/api/notes.js     调用 Gemini，流式返回笔记
lib/gemini.js              共用函数
```

## 1. 申请 Gemini API key（免费）

1. 打开 https://aistudio.google.com ，用 Google 账号登录，同意条款。
2. 左侧点 **Get API key**，然后点 **Create API key**（第一次会自动帮你建一个 Google Cloud 项目）。
3. 复制生成的 key（新 key 以 `AQ.` 开头，旧格式以 `AIza` 开头，两种都能用）。**不要发给别人，也不要写进代码或提交到 GitHub。**
4. 不绑信用卡就是免费额度：YouTube 视频每天最多 8 小时，另有每分钟 / 每天的请求次数上限。不够用再去绑卡升级。

## 2. 部署到 Cloudflare Pages

1. 代码已在 GitHub：`TabbyMao/VideoNote`。
2. Cloudflare 后台 → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**，选这个仓库。
3. 构建设置：Framework preset 选 **None**，Build command **留空**，Build output directory 填 `public`。
4. 部署完成后进入项目 → **Settings** → **Variables and Secrets**，添加：
   - `GEMINI_API_KEY`（类型选 **Secret**）：第 1 步的 key
   - `ACCESS_CODE`（Secret，可选）：自己定一个访问码。设了以后，没有访问码、也没填自己 key 的人用不了你的额度
   - `GEMINI_MODEL`（可选）：默认 `gemini-3.8-flash`；如果 Google 换了型号名，在这里改
   - `GEMINI_FALLBACK_MODELS`（可选）：主模型繁忙（503）或额度用完时依次改用的备用模型，默认 `gemini-3.6-flash,gemini-3.5-flash-lite`
5. 回到 **Deployments**，点最新一次部署右边的 **⋯ → Retry deployment**，让变量生效。
6. 打开 `https://<项目名>.pages.dev`，点右上角“设置”，填上访问码。

## 3. 安装 Chrome 扩展

1. Chrome 地址栏打开 `chrome://extensions`，打开右上角 **Developer mode（开发者模式）**。
2. 点 **Load unpacked（加载已解压的扩展程序）**，选择 `extension` 文件夹。
3. 点浏览器右上角的拼图图标，把“VideoNote”固定到工具栏。
4. 点扩展图标 → **设置**：
   - 笔记网站地址：`https://<项目名>.pages.dev`
   - 访问码：和 Cloudflare 里的 `ACCESS_CODE` 一样
5. 打开一个 YouTube 视频，点扩展图标 → 选好语言 / 详细程度 → **生成图文笔记**。
   进度显示在页面右下角；截图时视频会自动跳几下，结束后回到原来的位置。截图时请让这个标签页保持在前台。
6. 完成后点“打开笔记”，或者在扩展小窗里点“打开笔记库”。

**笔记库**：左侧文件夹 + 全文搜索；每篇笔记有“笔记 / 截图”两种视图；点时间戳会在新标签页打开视频对应位置；“补截图 / 重新截图”会重新打开视频截图；可导出 Markdown（.zip，含 images 文件夹）或单个 HTML 文件。

**支持哪些视频**：YouTube 公开视频最好用；直接播放视频文件的网页也可以；B 站等加密或分段加载的网站暂不支持；Netflix 等有版权保护的视频无法截图。

**注意**：笔记和截图保存在这台电脑的 Chrome 里。卸载扩展会一起删除，重要的笔记记得导出。如果后端用的是自定义域名（不是 pages.dev），需要在 `extension/manifest.json` 的 `host_permissions` 里加上这个域名。

## 给别人用：每人用自己的 Gemini key

网站和扩展的“设置”里都可以填 **自己的 Gemini API key**：
- 填了自己的 key → 不需要访问码，用的是他自己的免费额度，不会消耗你的
- 没填 key → 用网站主人在 Cloudflare 里设置的 `GEMINI_API_KEY`；如果设置了 `ACCESS_CODE`，就需要输入访问码

所以你可以放心设置 `ACCESS_CODE`：自己用访问码（或自己的 key），把网址分享给朋友时，让他们去 https://aistudio.google.com/apikey 免费申请一个 key 填进去就行。
访客的 key 只保存在他自己的浏览器里，每次请求时经过这个网站的后端转发给 Google，网站不会存储它。

## 网页上的扩展下载

网页底部有“Notes with screenshots”一节，提供 `public/videonote-extension.zip` 下载和安装步骤；扩展里已预填网站地址 `https://videonote-vcx.pages.dev`。
修改 `extension/` 之后，运行下面的命令重新打包，再提交：

```bash
node scripts/pack-extension.mjs
```

## 本地调试（可选）

```bash
npm i -g wrangler
echo 'GEMINI_API_KEY=你的key' > .dev.vars
wrangler pages dev public
```

`.dev.vars` 已在 `.gitignore` 里，不会被提交。
