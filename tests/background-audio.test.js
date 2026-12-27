'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const extensionDir = path.join(root, 'BilibiliAiSkip');
const sharedSource = fs.readFileSync(path.join(extensionDir, 'shared-utils.js'), 'utf8');
const backgroundSource = fs.readFileSync(path.join(extensionDir, 'background.js'), 'utf8');

function createBackground(fetchImpl) {
  const dnrCalls = [];
  const noopEvent = { addListener() {} };
  const emptyArea = {
    async get() { return {}; },
    async set() {},
    async remove() {}
  };
  const chrome = {
    runtime: {
      id: 'test-extension-id',
      onMessage: noopEvent,
      onInstalled: noopEvent,
      onStartup: noopEvent
    },
    permissions: { onAdded: noopEvent },
    storage: { local: emptyArea, sync: emptyArea },
    declarativeNetRequest: {
      async updateSessionRules(options) {
        dnrCalls.push(JSON.parse(JSON.stringify(options)));
      }
    }
  };
  const context = vm.createContext({
    chrome,
    console: { log() {}, warn() {}, error() {} },
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
    fetch: fetchImpl,
    Response,
    Blob
  });
  context.importScripts = () => {
    vm.runInContext(sharedSource, context, { filename: 'shared-utils.js' });
  };
  vm.runInContext(backgroundSource, context, { filename: 'background.js' });
  return { context, dnrCalls };
}

function audioResponse(bytes, status = 206) {
  return new Response(new Uint8Array(bytes), {
    status,
    headers: {
      'content-type': 'audio/mp4',
      'content-length': String(bytes.length)
    }
  });
}

test('音频下载带 Range 请求，并在 403 后回退到备用镜像', async () => {
  const calls = [];
  const responses = [
    new Response('forbidden', { status: 403, headers: { 'content-type': 'text/plain' } }),
    audioResponse([1, 2, 3, 4])
  ];
  const { context } = createBackground(async (url, options) => {
    calls.push({ url, options });
    return responses.shift();
  });

  const blob = await context.downloadBilibiliAudio([
    'https://upos-sz.bilivideo.com/a.m4s',
    'https://edge.mountaintoys.cn:4483/b.m4s'
  ]);

  assert.equal(blob.size, 4);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://upos-sz.bilivideo.com/a.m4s');
  assert.equal(calls[1].url, 'https://edge.mountaintoys.cn:4483/b.m4s');
  for (const call of calls) {
    assert.equal(call.options.method, 'GET');
    assert.equal(call.options.headers.Range, 'bytes=0-');
    assert.equal(call.options.cache, 'no-store');
  }
});

test('音频下载跳过 200 的 HTML 响应并继续下一个镜像', async () => {
  const calls = [];
  const responses = [
    new Response('<html>blocked</html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
    audioResponse([9, 8])
  ];
  const { context } = createBackground(async (url, options) => {
    calls.push({ url, options });
    return responses.shift();
  });

  const blob = await context.downloadBilibiliAudio([
    'https://upos-sz.bilivideo.com/a.m4s',
    'https://zz13.yirujs.com/b.m4s'
  ]);

  assert.equal(blob.size, 2);
  assert.equal(calls.length, 2);
});

test('所有镜像失败时汇总 HTTP 状态和网络错误', async () => {
  const calls = [];
  const { context } = createBackground(async url => {
    calls.push(url);
    if (calls.length === 1) return new Response('', { status: 403 });
    if (calls.length === 2) return new Response('', { status: 500 });
    throw new TypeError('network down');
  });

  await assert.rejects(
    context.downloadBilibiliAudio([
      'https://a.bilivideo.com/a.m4s',
      'https://b.bilivideo.com/b.m4s',
      'https://edge.mountaintoys.cn/c.m4s'
    ]),
    /Bilibili audio download failed after 3 mirror\(s\): .*HTTP 403.*HTTP 500.*network down/
  );
  assert.equal(calls.length, 3);
});

test('音频候选只允许白名单 CDN，非法域名不会发起请求', async () => {
  let calls = 0;
  const { context } = createBackground(async () => {
    calls++;
    return audioResponse([1]);
  });

  await assert.rejects(
    context.downloadBilibiliAudio(['https://evil.example/a.m4s']),
    /Unsupported Bilibili audio URL or host/
  );
  assert.equal(calls, 0);
});

test('声明长度超过 200 MB 时立即失败，不再尝试后续镜像', async () => {
  const calls = [];
  const tooBig = new Response(new Uint8Array([1]), {
    status: 206,
    headers: {
      'content-type': 'audio/mp4',
      'content-length': String(201 * 1024 * 1024)
    }
  });
  const { context } = createBackground(async url => {
    calls.push(url);
    return tooBig;
  });

  await assert.rejects(
    context.downloadBilibiliAudio([
      'https://a.bilivideo.com/a.m4s',
      'https://b.bilivideo.com/b.m4s'
    ]),
    /200 MB/
  );
  assert.equal(calls.length, 1);
});

test('ensureBilibiliAudioHeaders 为全部 CDN 域名设置 B 站 Referer', async () => {
  const { context, dnrCalls } = createBackground(async () => audioResponse([1]));

  await context.ensureBilibiliAudioHeaders();

  assert.equal(dnrCalls.length, 1);
  const rule = dnrCalls[0].addRules[0];
  assert.deepEqual(dnrCalls[0].removeRuleIds, [1]);
  assert.deepEqual(rule.action.requestHeaders, [{
    header: 'Referer',
    operation: 'set',
    value: 'https://www.bilibili.com/'
  }]);
  assert.deepEqual(rule.condition.requestDomains, [
    'bilivideo.com',
    'bilivideo.cn',
    'mountaintoys.cn',
    'yirujs.com',
    'akamaized.net',
    'szbdyd.com',
    'acgvideo.com',
    'hdslb.com',
    'biliapi.net'
  ]);
  assert.deepEqual(rule.condition.resourceTypes, ['xmlhttprequest', 'other']);
  for (const domain of ['bilivideo.com', 'bilivideo.cn', 'mountaintoys.cn', 'yirujs.com']) {
    assert.ok(rule.condition.requestDomains.includes(domain), `缺少 ${domain}`);
  }
});
