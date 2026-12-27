'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const shared = require('../BilibiliAiSkip/shared-utils.js');

test('parseHttpUrl 只接受 HTTPS 或本机 HTTP', () => {
  assert.equal(shared.parseHttpUrl('https://api.example.com/v1/chat').hostname, 'api.example.com');
  assert.equal(shared.parseHttpUrl(' http://localhost:11434/v1 ').port, '11434');
  assert.equal(shared.parseHttpUrl('http://127.0.0.1:8080').hostname, '127.0.0.1');
  assert.equal(shared.parseHttpUrl('http://example.com'), null);
  assert.equal(shared.parseHttpUrl('http://localhost.evil.example'), null);
  assert.equal(shared.parseHttpUrl('https://user:pass@example.com'), null);
  assert.equal(shared.parseHttpUrl('javascript:alert(1)'), null);
  assert.equal(shared.parseHttpUrl(''), null);
  assert.equal(shared.parseHttpUrl(null), null);
});

test('getApiOrigin 与 getApiHost 规范化地址', () => {
  assert.equal(shared.getApiOrigin('https://api.example.com:8443/v1'), 'https://api.example.com/*');
  assert.equal(shared.getApiOrigin('http://localhost:11434/v1'), 'http://localhost/*');
  assert.equal(shared.getApiHost('https://api.example.com:8443/v1'), 'api.example.com:8443');
  assert.equal(shared.getApiOrigin('not a url'), null);
});

test('normalizeApiHistory 清洗、去重并截断到 MAX_HISTORY_ENTRIES', () => {
  const raw = [];
  for (let i = 0; i < 25; i++) raw.push({ url: `https://api${i}.example.com/v1`, model: `model-${i}` });
  raw.push(raw[0], { url: 'http://evil.example', model: 'bad' }, { url: 'https://a.example.com', model: '' }, null);
  const result = shared.normalizeApiHistory(raw);
  assert.equal(result.length, shared.MAX_HISTORY_ENTRIES);
  assert.deepEqual(result[0], { url: 'https://api5.example.com/v1', model: 'model-5' });
  assert.deepEqual(result.at(-1), { url: 'https://api24.example.com/v1', model: 'model-24' });

  const legacy = shared.normalizeApiHistory({
    one: { url: 'https://one.example.com', model: 'm1' },
    two: { url: 'https://one.example.com', model: 'm1' }
  });
  assert.deepEqual(legacy, [{ url: 'https://one.example.com/', model: 'm1' }]);
  assert.deepEqual(shared.normalizeApiHistory(undefined), []);
});

test('normalizeDashScopeEndpoint 仅允许规定的主机、路径与方法', () => {
  assert.deepEqual(
    shared.normalizeDashScopeEndpoint('https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription', 'post'),
    {
      url: 'https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription',
      method: 'POST',
      isSubmit: true
    }
  );
  assert.deepEqual(
    shared.normalizeDashScopeEndpoint('https://dashscope.aliyuncs.com/api/v1/tasks/task_abc-123', 'get'),
    {
      url: 'https://dashscope.aliyuncs.com/api/v1/tasks/task_abc-123',
      method: 'GET',
      isSubmit: false
    }
  );
});

test('normalizeDashScopeEndpoint 拒绝非法端点和请求方式', () => {
  const submit = 'https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription';
  const task = 'https://dashscope.aliyuncs.com/api/v1/tasks/task123';
  assert.throws(() => shared.normalizeDashScopeEndpoint(submit, 'GET'), /只允许 POST/);
  assert.throws(() => shared.normalizeDashScopeEndpoint(task, 'POST'), /只允许 GET/);
  assert.throws(() => shared.normalizeDashScopeEndpoint('http://dashscope.aliyuncs.com/api/v1/tasks/t1', 'GET'), /HTTPS/);
  assert.throws(() => shared.normalizeDashScopeEndpoint('https://dashscope.aliyuncs.com.evil.example/api/v1/tasks/t1', 'GET'), /主机/);
  assert.throws(() => shared.normalizeDashScopeEndpoint('https://dashscope.aliyuncs.com:444/api/v1/tasks/t1', 'GET'), /端口/);
  assert.throws(() => shared.normalizeDashScopeEndpoint('https://user@dashscope.aliyuncs.com/api/v1/tasks/t1', 'GET'), /凭据/);
  assert.throws(() => shared.normalizeDashScopeEndpoint('https://dashscope.aliyuncs.com/api/v1/tasks/', 'GET'), /路径/);
  assert.throws(() => shared.normalizeDashScopeEndpoint('https://dashscope.aliyuncs.com/api/v1/tasks/a/b', 'GET'), /路径/);
  assert.throws(() => shared.normalizeDashScopeEndpoint('https://dashscope.aliyuncs.com/api/v1/tasks/t1?x=1', 'GET'), /查询参数/);
  assert.throws(() => shared.normalizeDashScopeEndpoint('https://dashscope.aliyuncs.com/api/v1/uploads', 'GET'), /路径/);
  assert.throws(() => shared.normalizeDashScopeEndpoint(null, 'GET'), /无效/);
});
