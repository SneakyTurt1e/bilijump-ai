# Bilibili AI Skip

一个通过 AI 识别并跳过 Bilibili 视频中植入广告的 Chrome / Chromium 扩展。

> 本项目**不提供内置免费 API Token**，也**不使用社区共享缓存**。广告识别需要你自行配置兼容 OpenAI 接口的模型 API；无字幕视频的音频转写需要自行配置阿里云百炼 API Key，并按阿里云规则计费。
>
> 推荐优先使用手动跳过；AI 可能识别错误。

## 本分支改动（Chrome 专用）

- 只支持 Chrome / Chromium 内核浏览器（Manifest V3，最低 Chrome 102）；已移除 Firefox 与 Surge 脚本。
- 已移除 Cloudflare KV / D1、硬编码凭据、共享广告/字幕缓存、社区纠错库、跳过统计与活跃用户上报。
- 识别结果、转写缓存、人工纠错与接口历史只保存在本机 `chrome.storage.local`，不跨设备同步、不上传共享库。
- 设置与 API Key 按要求保存在 `chrome.storage.sync` 的 `config` 中，通过浏览器自身的账号同步机制跨设备同步（需浏览器开启同步）；API Key 输入框为密码类型，接口历史只保存地址/模型，不保存或展示 Key。
- 不再读取任何远程默认配置或“免费额度”开关；音频转写固定使用 `paraformer-v2`，你是否可用、剩余多少额度以阿里云百炼控制台为准。
- 已清理不再适用的原项目官网、应用商店与联系邮箱链接及 `CNAME`；来源与署名见下节。

## 来源与署名

本仓库 fork 自 [nonomal/bilijump-ai](https://github.com/nonomal/bilijump-ai)，上游源头为原作者 [qingmeng1/bilijump-ai](https://github.com/qingmeng1/bilijump-ai)。原作者署名与 MIT 许可保留；本分支在原作者代码基础上做了 Chrome-only 清理与安全加固，详见下方更新记录。

## 更新记录

### v2.3.34

- 修复无字幕音频转写偶发的 `Bilibili audio download failed: 403`：音频下载请求携带 `Range: bytes=0-`，遍历 `dash.audio[]` 各音轨的 `base_url` 与 `backup_url`，并从主地址到备用镜像逐个回退；临时 OSS 上传的等待上限调整为 6 分钟。
- 将 B 站同站 `Referer` 规则与 manifest 主机权限扩展到音频地址可能重定向到的备用 CDN（`bilivideo.com/cn`、`mountaintoys.cn`、`yirujs.com` 等），下载地址仍须通过 CDN 域名白名单校验。

### v2.3.33

- 恢复设置与 API Key 的浏览器同步：保存到 `chrome.storage.sync` 的 `config`，浏览器开启同步时跨设备生效；接口历史、缓存、转写、提示词与黑名单仍保存在本机 `chrome.storage.local`。
- 自动兼容旧数据：优先保留现有 `sync.config`，否则从旧版 sync 顶层设置或 v2.3.32 的本地设置迁入；清理旧 `uid`、`cfApi*` 与本地设置副本。

### v2.3.32（本分支安全与可靠性重构）

- 完成 Chrome-only 清理：移除 Firefox/Surge、Cloudflare KV/D1、硬编码凭据、共享缓存、遥测与本地估算的“每月 36,000 秒免费额度”门禁。
- 加固扩展：移除不可信的 `innerHTML` 写入，统一校验 AI/缓存/纠错数据，补齐超时与取消，收紧后台请求与权限，并补充测试、构建和隐私文档。该版本曾临时将设置改存本机，v2.3.33 已恢复同步。

> 升级提醒：旧版本中硬编码的 Cloudflare 凭据不会因升级失效，请到 Cloudflare 控制台撤销；如曾使用旧版本，建议同时轮换模型与阿里云 API Key。

### 上游历史（v2.3.29 及更早）

- **v2.3.24–v2.3.29**：增加 API Key 历史、音频直传阿里云临时 OSS、自定义 API 主机授权与本地额度估算。额度估算及相关自动切换已在本分支移除，接口历史改为本机保存且不含 Key。
- **v2.3.10–v2.3.9**：增加 UP 主/标签过滤、AI 重新识别、人工纠错、快捷键与进度条广告高亮。
- **v2.3.4–v2.3.3**：增加内置免费 API 与第三方 API 预设、上架 Chrome 应用商店；免费 API、共享 Token 与商店链接均已在本分支移除。

## 功能特性

- **自动跳过广告**：AI 识别到广告后自动跳到片段末尾；支持在设置中关闭。
- **手动跳过**：未开启自动跳过时，在广告区间显示跳过按钮与倒计时。
- **字幕优先**：优先读取视频已有字幕；有字幕时不会进入音频上传/转写链路。
- **可选音频转写**：没有字幕时可使用音频分析。`audioEnabled` 是总开关；`autoAudio` 控制自动分析还是先弹窗询问。音频会上传到阿里云临时 OSS，并由百炼 `paraformer-v2` 异步转写。
- **本机缓存**：按视频 CID 保存识别结果、纠错结果与音频转写文本，只在本机复用，不共享、不联网同步。
- **人工纠错与 AI 重新识别**：可调整广告起止时间；重新识别结果只写入本机缓存。
- **自定义模型与端点**：支持任意兼容 OpenAI Chat Completions 的 HTTPS 端点（或本机 localhost / 127.0.0.1）。
- **过滤**：可按 UP 主/标签跳过识别；模型黑名单保存在本地。

## 安装（加载未打包扩展）

1. 打开 `chrome://extensions/`，启用右上角“开发者模式”。
2. 点击“加载已解压的扩展程序”，选择本仓库的 `BilibiliAiSkip/` 目录。
3. 如果使用打包产物，先运行 `npm run build`，再选择 `dist/BilibiliAiSkip/`。

扩展仅注入 `*.bilibili.com/video/*` 与 `*.bilibili.com/list/watchlater*` 页面。

## 使用方法

1. 点击工具栏扩展图标，在设置页填写：
   - 模型 API 地址、模型名与 API Key（用于广告识别）；
   - 如需要无字幕视频的 AI 识别，再填写阿里云百炼 API Key，并决定是否开启音频分析 / 自动音频分析；
   - 可按需启用“启用扩展”“自动跳过”“UP 主 / 标签过滤”。
2. 自定义远程 API 首次保存时需要授权对应主机权限；扩展只申请当前 API 地址所需的 origin。
3. 打开 B 站视频页或稍后再看页面。扩展会优先分析字幕；未开启音频分析时，无字幕视频不会跳过 AI 识别。
4. 广告区间会在进度条高亮；自动跳过关闭时会显示跳过按钮与倒计时。
5. 识别不准时，可点击播放器控制栏中的“纠错”按钮手动调整。

## 技术细节

- **广告识别**：把视频标题与带时间轴的字幕/转写文本发送给你配置的 LLM，要求返回 `ads[]`（起止时间、产品名、广告内容）与 `msg`。所有返回值都会经过本地校验后才缓存、展示或用于跳过。
- **音频转写**：后台 service worker 收集 `dash.audio[]` 所有音轨的主地址与备用地址（仅允许 B 站音频 CDN 白名单），带 `Range: bytes=0-` 与 B 站 `Referer` 逐个镜像下载（遇 403/5xx、HTML/JSON 响应、空内容或超时会回退）；申请阿里云百炼临时 OSS 上传策略并上传音频，再提交异步转写任务、轮询结果、下载转写文本。使用模型固定为 `paraformer-v2`。
- **数据存储**：`chrome.storage.sync` 的 `config` 保存设置与 API Key（`settingsStorageVersion: 2`；浏览器同步开启时跨设备同步）；`chrome.storage.local` 保存 `apiHistory`（仅地址/模型，不含 Key）、`adCache`、`subtitle`、`prompt` 与 `banModels` 等本机数据。升级时会把 v2.3.32 留在 local 的配置迁回 sync.config。
- **页面提示**：提示弹窗、进度条与纠错入口均由内容脚本注入；状态文案与 AI 文本通过 `textContent` / `.value` 写入。
- **超时与取消**：视频切换、请求超时、任务轮询上限与用户关闭确认弹窗都会中止对应异步流程。

## 隐私与数据流出

详细说明见 [PRIVACY.md](PRIVACY.md)。简要版：

- 扩展本身没有统计、遥测、广告 SDK，也不向作者控制的服务器发送数据。
- 访问 B 站接口/字幕/音频时，浏览器会按站点规则携带 B 站 Cookie；音频下载由后台完成。
- 选择“识别”时，**视频标题 + 字幕文本或音频转写文本 + 提示词 + 你的模型 API Key** 会发送到你配置的模型端点。
- 只有无字幕且你启用/确认音频分析时，**完整音频**才会上传至阿里云临时 OSS，并调用百炼转写；转写结果随后作为 LLM 输入发送。
- 识别结果、转写文本、纠错、接口历史与提示词/黑名单只保存在本机浏览器存储中；清除扩展数据或卸载扩展会清除它们。设置与 API Key 通过 `chrome.storage.sync` 随浏览器账号同步，由浏览器同步机制传输和保存，可能离开本机。
- 上述数据流不包括扩展作者收集数据的环节；模型服务商、阿里云与 B 站如何处理数据适用各自条款。

## 权限说明

| 权限 | 用途 |
|---|---|
| `storage` | 在 `chrome.storage.sync` 保存并同步设置/API Key；在 `chrome.storage.local` 保存接口历史、缓存、纠错、提示词与黑名单 |
| `declarativeNetRequestWithHostAccess` | 仅在下载 Bilibili 音频时，为音频 CDN 白名单域名请求设置同站 `Referer` |
| `https://*.aliyuncs.com/*` | 调用阿里云百炼 DashScope、上传临时 OSS 与获取转写结果 |
| `*://*.bilivideo.com/*`、`*://*.bilivideo.cn/*`、`*://*.mountaintoys.cn/*`、`*://*.yirujs.com/*` 等 | 后台下载 Bilibili 音频流及其备用/重定向 CDN（仅音频分支；白名单见 `shared-utils.js`） |
| `*://api.bilibili.com/*` | 读取视频元数据、字幕列表与音频流地址 |
| 可选：`https://*/*`、`http://localhost/*`、`http://127.0.0.1/*` | 仅在保存自定义 LLM API 地址时请求对应 origin，用于发送标题/字幕给所选模型 |

## 依赖与开发

运行扩展只需要兼容 Manifest V3 的 Chrome / Chromium（最低 102）。开发、测试与构建需要 Node.js 20.9 及以上：

```bash
npm install
npm run lint       # ESLint
npm run typecheck  # TypeScript 检查 JS（checkJs）
npm test           # 单元测试 + 静态检查
npm run build      # 生成 dist/BilibiliAiSkip
npm run verify     # lint + typecheck + test + build
```

- `BilibiliAiSkip/ad-utils.js`：广告 payload 解析、校验与规范化（浏览器和 Node 测试共用）。
- `BilibiliAiSkip/shared-utils.js`：API URL 规范化、主机权限 origin、历史清洗、DashScope 端点白名单、B 站音频 CDN 白名单与多音轨地址收集。
- `BilibiliAiSkip/content.js`：运行生命周期、字幕/音频获取、UI 注入、纠错。
- `BilibiliAiSkip/background.js`：设置迁移、LLM 与 DashScope/OSS 请求、Bilibili 音频下载。
- `BilibiliAiSkip/popup.*`：设置界面。
- `tests/`：`node:test` 单元、静态断言、后台设置迁移与音频下载回退测试（mock `chrome.storage` / `fetch`）；`scripts/build.js`：复制扩展文件到 `dist/`。

## 常见问题

- **为什么需要 API 密钥？** 广告识别调用你配置的模型；无字幕时的音频转写调用阿里云百炼。扩展不提供共享或免费 Token。
- **音频分析为什么需要等待？** 需要下载音频、上传临时 OSS 并等待异步转写，通常在 1 分钟左右，取决于视频长度和服务器响应。
- **音频下载提示 403 怎么办？** v2.3.34 已改为带 `Range` 的请求并遍历主/备 CDN 镜像；若仍失败，请查看后台 service worker 控制台中的镜像与状态码汇总，确认网络能够访问 B 站音频 CDN。
- **为什么不显示剩余额度了？** 旧版按本地常量估算的额度不是真实余额，且会误拦付费额度；现在请在阿里云百炼控制台查看用量与余额。
- **识别失败怎么办？** 检查 API Key、端点、模型名与主机授权；确认视频有字幕，或已开启并确认音频分析；查看后台 service worker 控制台日志。
- **数据会同步到其他设备吗？** 设置与 API Key 会通过 `chrome.storage.sync` 随浏览器账号同步（需开启浏览器同步）；识别/转写缓存、接口历史、转写文本与纠错只保存在本机，不会同步。
- **卸载/清除数据后还能恢复吗？** 本机缓存、接口历史与纠错不能恢复；同一浏览器账号的同步设置/API Key 可能仍保留在浏览器同步数据中，可在浏览器账号或扩展同步设置中清理。本分支没有作者侧云端备份或共享缓存。

## 许可证

本项目采用 MIT 许可证，详见 [LICENSE](LICENSE)。原作者署名与历史记录保留；本分支的改动同样以 MIT 许可证发布。
