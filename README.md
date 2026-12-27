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
- 已清理不可达或不再适用的原官方项目链接（官网、应用商店、原作者仓库/邮箱等）与 `CNAME`。

## 更新记录

### v2.3.33（恢复浏览器同步，保留安全修复）

- 按用户要求，设置与 API Key 重新保存到 `chrome.storage.sync` 的单一 `config` 对象（`settingsStorageVersion: 2`）。浏览器账号同步开启时，这些设置会在同一账号的 Chrome 设备间同步；API Key 以明文保存在扩展存储中，由浏览器账号与同步机制保护，扩展不额外加密。
- `apiHistory`（仅地址/模型，不含 API Key）、`adCache`、`subtitle`、`prompt`、`banModels` 仍只保存到本机 `chrome.storage.local`；历史与缓存不跨设备同步，也不上传共享库。
- 升级迁移：优先沿用现有 `sync.config`，否则从旧 sync 顶层设置，或从 v2.3.32 留在 local 的设置迁回 `sync.config`；旧 `uid`、`cfApi*` 与 local 设置副本会被清理，保留用户原配置。
- 保留 v2.3.32 的全部安全/可靠性修复；仍不含 Cloudflare KV/D1、免费 API Token、社区共享缓存、遥测与免费额度门禁。

### v2.3.32（本分支安全与可靠性重构）

- **安全**：移除所有向 `innerHTML` 插入 AI、缓存或接口文本的路径；API 历史改用 `textContent`，畸形 URL 不会再中断弹窗加载。
- **输入校验**：新增 `ad-utils.js`，统一校验 AI 返回、本地缓存与人工纠错结果（字段类型、有限数值、`0 <= start < end <= duration`、排序后不重叠、数量与文本长度上限）。
- **运行生命周期**：导航切换时先清理旧状态；轮询与快捷键监听做启动幂等；以 `generation + AbortController` 防止旧视频的异步结果落到新视频。
- **超时处理**：为字幕/音频/登录/弹窗等待、AI 请求、DashScope 任务轮询、后台消息设置总超时与取消；服务停止时拒绝挂起弹窗。
- **后台收紧**：校验消息发送方；DashScope 请求只允许固定主机、路径与方法；统一检查 `response.ok`、响应类型、大小与超时。
- **设置迁移（v2.3.32 临时策略）**：v2.3.32 曾把 `chrome.storage.sync` 的旧设置一次性迁移到 `chrome.storage.local` 后清空 sync；v2.3.33 已恢复 sync 保存设置与 API Key（见上），并迁移保留用户配置；旧 Cloudflare 字段与 `uid` 会被清理。
- **移除额度门禁**：删除本地估算的“每月 36,000 秒免费额度”及手动改额度入口，不再因为本地计数归零而阻止使用你自己的阿里云额度。
- **权限收敛**：移除重复的 `https://dashscope.aliyuncs.com/*` 主机权限（已由 `https://*.aliyuncs.com/*` 覆盖）。

> 从旧版本升级：旧仓库/发行包中的硬编码 Cloudflare Bearer 不会因升级失效，请务必在 Cloudflare 控制台撤销；若曾用旧版本，建议同时在阿里云与模型服务商处轮换相应 API Key。

### v2.3.29（上游历史版本）

- 本地额度统计：按 API Key 与自然月估算 `paraformer-v2` / `paraformer-v1` 剩余额度并自动切换。**该功能已在本分支删除**，不再提供额度估算或自动切换，音频转写固定使用 `paraformer-v2`。

### v2.3.28（上游历史版本）

- 自定义 API 可使用 `http://localhost:<端口>` 或 `http://127.0.0.1:<端口>` 连接本机兼容服务；其他远程 API 必须使用 HTTPS。

### v2.3.27（上游历史版本）

- 修复部分 Chromium 浏览器无法在独立扩展弹窗中申请自定义 API 域名权限的问题；工具栏弹窗不可用时改为在普通标签页中授权（#23）。

### v2.3.26（上游历史版本）

- 解决 CORS 限制问题，增加自定义 API 主机权限授权。

### v2.3.25（上游历史版本）

- 音频直接上传至阿里云百炼临时 OSS，不再依赖音频代理服务。

### v2.3.24（上游历史版本）

- 增加 API Key 历史记录功能。**本分支的接口历史只保存在本机且不再包含 API Key。**

### v2.3.10（上游历史版本）

- 增加 UP 主 / 标签过滤：命中过滤规则的长视频不进行广告识别。

### 更早更新回顾（上游历史）

- **v2.3.9**：增加 AI 重新识别；修改图标。
- **v2.3.8**：增加人工纠错；键盘快捷键。
- **v2.3.6**：修复已知问题并优化 AI 提示词。
- **v2.3.5**：进度条高亮广告区间。
- **v2.3.4**：曾增加内置免费 API 与第三方 API 预设；**免费 API 已在本分支移除**。
- **v2.3.3**：曾上架 Chrome 应用商店（本分支不提供商店链接）。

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
- **音频转写**：后台 service worker 下载 Bilibili 音频（仅 `*.bilivideo.com` / `*.bilivideo.cn`），申请阿里云百炼临时 OSS 上传策略并上传音频，再提交异步转写任务、轮询结果、下载转写文本。使用模型固定为 `paraformer-v2`。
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
| `declarativeNetRequestWithHostAccess` | 仅在下载 Bilibili 音频时，为 bilivideo 请求设置同站 `Referer` |
| `https://*.aliyuncs.com/*` | 调用阿里云百炼 DashScope、上传临时 OSS 与获取转写结果 |
| `*://*.bilivideo.com/*`、`*://*.bilivideo.cn/*` | 后台下载 Bilibili 音频流（仅音频分支） |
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
- `BilibiliAiSkip/shared-utils.js`：API URL 规范化、主机权限 origin、历史清洗、DashScope 端点白名单。
- `BilibiliAiSkip/content.js`：运行生命周期、字幕/音频获取、UI 注入、纠错。
- `BilibiliAiSkip/background.js`：设置迁移、LLM 与 DashScope/OSS 请求、Bilibili 音频下载。
- `BilibiliAiSkip/popup.*`：设置界面。
- `tests/`：`node:test` 单元、静态断言与后台设置迁移测试（mock `chrome.storage`）；`scripts/build.js`：复制扩展文件到 `dist/`。

## 常见问题

- **为什么需要 API 密钥？** 广告识别调用你配置的模型；无字幕时的音频转写调用阿里云百炼。扩展不提供共享或免费 Token。
- **音频分析为什么需要等待？** 需要下载音频、上传临时 OSS 并等待异步转写，通常在 1 分钟左右，取决于视频长度和服务器响应。
- **为什么不显示剩余额度了？** 旧版按本地常量估算的额度不是真实余额，且会误拦付费额度；现在请在阿里云百炼控制台查看用量与余额。
- **识别失败怎么办？** 检查 API Key、端点、模型名与主机授权；确认视频有字幕，或已开启并确认音频分析；查看后台 service worker 控制台日志。
- **数据会同步到其他设备吗？** 设置与 API Key 会通过 `chrome.storage.sync` 随浏览器账号同步（需开启浏览器同步）；识别/转写缓存、接口历史、转写文本与纠错只保存在本机，不会同步。
- **卸载/清除数据后还能恢复吗？** 本机缓存、接口历史与纠错不能恢复；同一浏览器账号的同步设置/API Key 可能仍保留在浏览器同步数据中，可在浏览器账号或扩展同步设置中清理。本分支没有作者侧云端备份或共享缓存。

## 许可证

本项目采用 MIT 许可证，详见 [LICENSE](LICENSE)。原作者署名与历史记录保留；本分支的改动同样以 MIT 许可证发布。
