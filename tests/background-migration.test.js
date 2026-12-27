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

const DEFAULTS = {
  aliApiKey: '',
  aliApiURL: 'https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription',
  aliTaskURL: 'https://dashscope.aliyuncs.com/api/v1/tasks/',
  apiKey: '',
  apiModel: '',
  apiURL: '',
  audioEnabled: true,
  autoAudio: false,
  autoJump: false,
  enabled: true,
  tagFilter: ''
};
const SETTING_KEYS = [
  'autoJump', 'enabled', 'tagFilter', 'apiKey', 'apiURL', 'apiModel',
  'audioEnabled', 'autoAudio', 'aliApiKey'
];

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function createArea(initial) {
  let data = clone(initial);
  return {
    async get(keys) {
      if (keys === null || keys === undefined) return clone(data);
      if (typeof keys === 'string') return keys in data ? { [keys]: clone(data[keys]) } : {};
      if (Array.isArray(keys)) {
        const result = {};
        for (const key of keys) if (key in data) result[key] = clone(data[key]);
        return result;
      }
      return {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) data[key] = clone(value);
    },
    async remove(keys) {
      for (const key of (Array.isArray(keys) ? keys : [keys])) delete data[key];
    },
    dump() {
      return clone(data);
    }
  };
}

function createBackground(localData, syncData) {
  const local = createArea(localData);
  const sync = createArea(syncData);
  const noopEvent = { addListener() {} };
  const chrome = {
    runtime: {
      id: 'test-extension-id',
      onMessage: noopEvent,
      onInstalled: noopEvent,
      onStartup: noopEvent
    },
    permissions: { onAdded: noopEvent },
    storage: { local, sync }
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
    fetch: async () => { throw new Error('fetch should not be called by migration tests'); }
  });
  context.importScripts = () => {
    vm.runInContext(sharedSource, context, { filename: 'shared-utils.js' });
  };
  vm.runInContext(backgroundSource, context, { filename: 'background.js' });
  return { context, local, sync };
}

test('后台模块加载且迁移函数可调用', () => {
  const { context } = createBackground({}, {});
  assert.equal(typeof context.initConfig, 'function');
});

test('全新安装把默认设置写入 sync.config，local 只保留运行数据', async () => {
  const { context, local, sync } = createBackground({}, {});
  await context.initConfig();
  assert.deepEqual(sync.dump(), { config: DEFAULTS, settingsStorageVersion: 2 });
  assert.deepEqual(local.dump(), { banModels: ['glm-4-flash'], apiHistory: [] });
});

test('v2.3.32 的 local 设置和 API Key 迁入 sync.config，并清理本地副本', async () => {
  const legacyConfig = {
    ...DEFAULTS,
    apiKey: 'sk-local-test',
    apiURL: 'https://api.example.com/v1/chat/completions',
    apiModel: 'test-model',
    aliApiKey: 'ali-local-test',
    enabled: false,
    autoJump: true
  };
  const { context, local, sync } = createBackground({
    config: legacyConfig,
    apiKey: 'sk-local-test',
    apiURL: 'https://api.example.com/v1/chat/completions',
    apiModel: 'test-model',
    aliApiKey: 'ali-local-test',
    enabled: false,
    autoJump: true,
    apiHistory: [{
      url: 'https://api.example.com/v1/chat/completions',
      model: 'test-model',
      apiKey: 'sk-must-be-removed'
    }],
    prompt: 'local prompt',
    banModels: ['local-ban'],
    adCache: { keep: true },
    uid: 'legacy-uid',
    cfApiKey: 'legacy-cf-key',
    cfApiURL: 'https://legacy.example.com'
  }, {});

  await context.initConfig();

  const synced = sync.dump();
  assert.deepEqual(synced, { config: legacyConfig, settingsStorageVersion: 2 });
  const storedLocal = local.dump();
  assert.deepEqual(storedLocal.adCache, { keep: true });
  assert.equal(storedLocal.prompt, 'local prompt');
  assert.deepEqual(storedLocal.banModels, ['local-ban']);
  assert.deepEqual(storedLocal.apiHistory, [{
    url: 'https://api.example.com/v1/chat/completions',
    model: 'test-model'
  }]);
  for (const key of [...SETTING_KEYS, 'config', 'settingsMigrated', 'settingsStorageVersion', 'uid', 'cfApiKey', 'cfApiURL']) {
    assert.equal(key in storedLocal, false, `local 不应残留 ${key}`);
  }
  assert.equal('apiKey' in storedLocal.apiHistory[0], false);
});

test('旧版 sync 顶层设置迁入 sync.config，历史去掉 Key 后改存 local', async () => {
  const { context, local, sync } = createBackground({}, {
    autoJump: true,
    enabled: false,
    tagFilter: '#广告',
    apiKey: 'sk-old-sync',
    apiURL: 'https://api.example.com/v1/chat/completions',
    apiModel: 'old-model',
    audioEnabled: false,
    autoAudio: true,
    aliApiKey: 'ali-old-sync',
    prompt: 'synced prompt',
    banModels: ['sync-ban'],
    apiHistory: [{
      url: 'https://api.example.com/v1/chat/completions',
      model: 'old-model',
      apiKey: 'sk-must-be-removed'
    }],
    settingsMigrated: true
  });

  await context.initConfig();

  assert.deepEqual(sync.dump(), {
    config: {
      ...DEFAULTS,
      autoJump: true,
      enabled: false,
      tagFilter: '#广告',
      apiKey: 'sk-old-sync',
      apiURL: 'https://api.example.com/v1/chat/completions',
      apiModel: 'old-model',
      audioEnabled: false,
      autoAudio: true,
      aliApiKey: 'ali-old-sync'
    },
    settingsStorageVersion: 2
  });
  const storedLocal = local.dump();
  assert.equal(storedLocal.prompt, 'synced prompt');
  assert.deepEqual(storedLocal.banModels, ['sync-ban']);
  assert.deepEqual(storedLocal.apiHistory, [{
    url: 'https://api.example.com/v1/chat/completions',
    model: 'old-model'
  }]);
  assert.equal('apiKey' in storedLocal.apiHistory[0], false);
});

test('空 sync.config 回退到 local 配置；已有 sync.config 不被旧 local 副本覆盖', async () => {
  const localOnly = {
    config: {
      ...DEFAULTS,
      apiKey: 'sk-from-local',
      apiURL: 'https://api.example.com/v1/chat/completions',
      apiModel: 'local-model'
    },
    apiKey: 'sk-from-local',
    apiURL: 'https://api.example.com/v1/chat/completions',
    apiModel: 'local-model'
  };
  const first = createBackground(localOnly, { config: {}, settingsStorageVersion: 2 });
  await first.context.initConfig();
  assert.equal(first.sync.dump().config.apiKey, 'sk-from-local');
  assert.equal(first.sync.dump().settingsStorageVersion, 2);
  assert.equal('apiKey' in first.local.dump(), false);

  const syncedConfig = {
    ...DEFAULTS,
    apiKey: 'sk-from-sync',
    apiURL: 'https://api.example.com/v1/chat/completions',
    apiModel: 'synced-model'
  };
  const second = createBackground({
    config: { ...localOnly.config, apiKey: 'sk-stale-local' },
    apiKey: 'sk-stale-local',
    uid: 'legacy-uid'
  }, { config: syncedConfig, settingsStorageVersion: 2 });
  await second.context.initConfig();
  assert.deepEqual(second.sync.dump(), { config: syncedConfig, settingsStorageVersion: 2 });
  assert.equal('apiKey' in second.local.dump(), false);
  assert.equal('uid' in second.local.dump(), false);
});
