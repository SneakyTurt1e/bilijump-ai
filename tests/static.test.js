'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const extensionDir = path.join(root, 'BilibiliAiSkip');
const read = file => fs.readFileSync(path.join(extensionDir, file), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const popupHtml = read('popup.html');
const contentJs = read('content.js');
const popupJs = read('popup.js');
const backgroundJs = read('background.js');

test('manifest 与 package 版本一致，且为 Chrome MV3', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.equal(manifest.browser_specific_settings, undefined);
  assert.equal(manifest.applications, undefined);
});

test('manifest 权限保持最小集合，内容脚本先加载校验库', () => {
  assert.deepEqual(manifest.permissions, ['storage', 'declarativeNetRequestWithHostAccess']);
  assert.deepEqual(manifest.host_permissions, [
    'https://*.aliyuncs.com/*',
    '*://*.bilivideo.com/*',
    '*://*.bilivideo.cn/*',
    '*://*.mountaintoys.cn/*',
    '*://*.yirujs.com/*',
    '*://*.akamaized.net/*',
    '*://*.szbdyd.com/*',
    '*://*.acgvideo.com/*',
    '*://*.hdslb.com/*',
    '*://*.biliapi.net/*',
    '*://api.bilibili.com/*'
  ]);
  assert.deepEqual(manifest.optional_host_permissions, [
    'https://*/*',
    'http://localhost/*',
    'http://127.0.0.1/*'
  ]);
  assert.deepEqual(manifest.content_scripts[0].js, ['ad-utils.js', 'shared-utils.js', 'content.js']);
  assert.deepEqual(manifest.content_scripts[0].matches, [
    '*://*.bilibili.com/video/*',
    '*://*.bilibili.com/list/watchlater*'
  ]);
});

test('弹窗只加载本地脚本，密钥输入框使用密码类型', () => {
  assert.match(popupHtml, /<script src="shared-utils\.js"><\/script>\s*<script src="popup\.js"><\/script>/);
  assert.match(popupHtml, /<input[^>]*type="password"[^>]*id="apiKey"/);
  assert.match(popupHtml, /<input[^>]*type="password"[^>]*id="aliApiKey"/);
  assert.doesNotMatch(popupHtml, /id="apiKey"[^>]*type="text"/);
  assert.doesNotMatch(popupHtml, /id="aliApiKey"[^>]*type="text"/);
});

test('设置与 API Key 保存到 sync，历史记录只写 local 且不含密钥', () => {
  assert.match(popupJs, /storageSet\('sync',\s*\{config:/);
  assert.match(popupJs, /storageSet\('local',\s*\{apiHistory:\s*updatedHistory\}\)/);
  assert.doesNotMatch(backgroundJs, /chrome\.storage\.sync\.clear\(\)/);
  assert.match(backgroundJs, /chrome\.storage\.sync\.set\(/);
  assert.match(contentJs, /chrome\.storage\.sync\.get\('config'\)/);
  const historyStart = popupJs.indexOf('const persistSettings');
  const historyEnd = popupJs.indexOf('const flushSave');
  const persistBody = popupJs.slice(historyStart, historyEnd);
  assert.match(persistBody, /normalizeApiHistory/);
  assert.doesNotMatch(persistBody, /apiHistory[^\n]*apiKey/);
  assert.match(persistBody, /url:\s*settings\.apiURL,\s*model:\s*settings\.apiModel/);
  assert.match(persistBody, /prevConfig|previousConfig/);
});

test('扩展代码中不残留社区缓存与遥测端点', () => {
  // 后台保留了对旧版本机字段的一次性清理；它不是网络端点，扫描前仅移除这行清理语句。
  const backgroundWithoutLegacyCleanup = backgroundJs.replace(
    /chrome\.storage\.local\.remove\(\['uid', 'cfApiKey', 'cfApiURL'\]\);/g,
    ''
  );
  for (const source of [contentJs, popupJs, backgroundWithoutLegacyCleanup, read('shared-utils.js'), read('ad-utils.js')]) {
    assert.doesNotMatch(source, /cloudflare|workers\.dev|oooo\.uno|cfApiKey|cfApiURL/i);
    assert.doesNotMatch(source, /telemetry|analytics|sentry/i);
    assert.doesNotMatch(source, /getAliUsage|setAliRemaining|recordAliUsage|ALI_MONTHLY_QUOTA_SECONDS|getLocalAliUsage|showAliUsage|loadAliUsage|本月剩余额度|本地额度统计/);
  }
});

test('动态内容使用文本节点或表单值，不向 innerHTML 插入用户/AI 文本', () => {
  // 仅允许静态结构模板；模板中的插值只能是长度上限常量，不能是广告/接口返回的文本。
  const innerHtmlTemplates = [...contentJs.matchAll(/\.innerHTML\s*=\s*`([\s\S]*?)`;/g)];
  assert.equal(innerHtmlTemplates.length, 3);
  for (const [, template] of innerHtmlTemplates) {
    for (const [, expression] of template.matchAll(/\$\{([^}]*)\}/g)) {
      assert.match(expression.trim(), /^adUtils\.MAX_[A-Z_]+$/);
    }
  }
  assert.doesNotMatch(contentJs, /\.innerHTML\s*\+=/);
  assert.match(contentJs, /productNameInput\.value\s*=\s*typeof ad\.product_name/);
  assert.match(contentJs, /adContentTextarea\.value\s*=\s*typeof ad\.ad_content/);
});

test('关键超时与取消设施存在', () => {
  assert.match(contentJs, /AUDIO_UNLOCK_TIMEOUT_MS/);
  assert.match(contentJs, /TASK_POLL_TIMEOUT_MS/);
  assert.match(contentJs, /new AbortController\(\)/);
  assert.match(contentJs, /function beginGeneration\(\)/);
  assert.match(contentJs, /function stopAdSkipping\(\)/);
  assert.match(contentJs, /chrome\.runtime\.lastError/);
});

test('音频下载带 Range、遍历多镜像，并为全部 CDN 域名设置 Referer', () => {
  assert.match(backgroundJs, /'Range':\s*'bytes=0-'/);
  assert.match(backgroundJs, /requestDomains:\s*\[\.\.\.shared\.BILIBILI_AUDIO_CDN_DOMAINS\]/);
  assert.match(backgroundJs, /resourceTypes:\s*\['xmlhttprequest',\s*'other'\]/);
  assert.match(backgroundJs, /downloadBilibiliAudio\(/);
  assert.match(backgroundJs, /response\.status !== 200 && response\.status !== 206/);
  assert.match(contentJs, /shared\.collectBilibiliAudioUrls\(playData\?\.data\?\.dash\?\.audio\)/);
  assert.match(contentJs, /audioUrls:\s*audioURLs/);
  assert.match(contentJs, /const shared = globalThis\.BilibiliAiSkipShared/);
});
