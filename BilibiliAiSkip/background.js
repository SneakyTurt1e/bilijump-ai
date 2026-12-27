importScripts('shared-utils.js');

const shared = globalThis.BilibiliAiSkipShared;
const REQUEST_TIMEOUT_MS = 30000;
const OPENAI_TIMEOUT_MS = 120000;
const AUDIO_TIMEOUT_MS = 120000;
const AUDIO_DOWNLOAD_BUDGET_MS = 150000;
const BILIBILI_AUDIO_REFERER = 'https://www.bilibili.com/';
const MAX_JSON_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_AUDIO_BYTES = 200 * 1024 * 1024;
const SETTING_KEYS = ['autoJump', 'enabled', 'tagFilter', 'apiKey', 'apiURL', 'apiModel', 'audioEnabled', 'autoAudio', 'aliApiKey'];

function isTrustedSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  let senderUrl;
  try {
    senderUrl = new URL(sender.url || '');
  } catch {
    return false;
  }
  if (senderUrl.protocol === 'chrome-extension:' && senderUrl.hostname === chrome.runtime.id) {
    return true;
  }
  if (senderUrl.protocol !== 'https:' && senderUrl.protocol !== 'http:') return false;
  return senderUrl.hostname === 'bilibili.com' || senderUrl.hostname.endsWith('.bilibili.com');
}

/** @param {unknown} value @returns {value is Record<string, any>} */
function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object' || typeof message.action !== 'string') return;
  if (!isTrustedSender(sender)) {
    sendResponse({ success: false, error: 'Untrusted sender' });
    return;
  }

  const respond = promise => {
    promise
      .then(data => sendResponse({ success: true, data }))
      .catch(error => sendResponse({ success: false, error: error?.message || String(error) }));
    return true;
  };

  switch (message.action) {
    case 'fetchDashScope':
      return respond(fetchDashScopeRequest(message));
    case 'fetchOpenAI':
      return respond(fetchOpenAI(message.body));
    case 'openApiSettings':
      return respond(openApiSettings(sender.tab?.windowId, sender.tab?.id, message.origin));
    case 'reloadApiSourceTab':
      return respond(reloadApiSourceTab(message.origin));
    case 'uploadDashScopeTemp':
      return respond(uploadDashScopeTemp(
        message.audioUrls ?? message.audioUrl,
        message.apiKey,
        message.model || 'paraformer-v2'
      ));
    default:
      return;
  }
});

let apiPermissionReloadInProgress = false;

chrome.permissions.onAdded.addListener(permissions => {
  handleApiPermissionAdded(permissions).catch(error => {
    console.warn('Failed to refresh the API source tab:', error);
  });
});

async function handleApiPermissionAdded(permissions) {
  const grantedOrigins = permissions.origins || [];
  const { apiPermissionOrigin } = await chrome.storage.local.get('apiPermissionOrigin');
  if (apiPermissionOrigin && grantedOrigins.includes(apiPermissionOrigin)) {
    await reloadApiSourceTab(apiPermissionOrigin);
  }
}

async function openApiSettings(windowId, sourceTabId, origin) {
  if (Number.isInteger(sourceTabId) && typeof origin === 'string') {
    await chrome.storage.local.set({
      apiPermissionSourceTabId: sourceTabId,
      apiPermissionOrigin: origin
    });
  }

  if (chrome.action?.openPopup) {
    try {
      await chrome.action.openPopup(windowId === undefined ? undefined : { windowId });
      return;
    } catch {
      // Fall back when the toolbar popup cannot be opened programmatically.
    }
  }

  const createOptions = {
    url: chrome.runtime.getURL('popup.html'),
    active: true
  };

  if (Number.isInteger(windowId)) {
    createOptions.windowId = windowId;
  }

  await chrome.tabs.create(createOptions);
}

async function reloadApiSourceTab(origin) {
  if (apiPermissionReloadInProgress) return;
  apiPermissionReloadInProgress = true;
  try {
    const stored = /** @type {Record<string, any>} */ (await chrome.storage.local.get([
      'apiPermissionSourceTabId',
      'apiPermissionOrigin'
    ]));
    const { apiPermissionSourceTabId, apiPermissionOrigin } = stored;
    if (!Number.isInteger(apiPermissionSourceTabId) || !apiPermissionOrigin) return;
    if (origin && origin !== apiPermissionOrigin) return;
    if (!await chrome.permissions.contains({ origins: [String(apiPermissionOrigin)] })) return;

    await chrome.storage.local.remove(['apiPermissionSourceTabId', 'apiPermissionOrigin']);
    await chrome.tabs.reload(Number(apiPermissionSourceTabId));
  } finally {
    apiPermissionReloadInProgress = false;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function readLimitedText(response, maxBytes) {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`响应体超过上限（${maxBytes} 字节）`);
  }
  const text = await response.text();
  if (text.length > maxBytes) {
    throw new Error(`响应体超过上限（${maxBytes} 字节）`);
  }
  return text;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS, maxBytes = MAX_JSON_RESPONSE_BYTES) {
  const response = await fetchWithTimeout(url, options, timeoutMs);
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType && !contentType.includes('json') && !contentType.includes('text/plain')) {
    throw new Error(`API 返回了非 JSON 内容（${contentType}，HTTP ${response.status}）`);
  }
  const text = await readLimitedText(response, maxBytes);
  let data = null;
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`API 返回的 JSON 无法解析（HTTP ${response.status}）`);
    }
  }
  if (!response.ok) {
    const detail = data?.error?.message || data?.message || data?.error || response.statusText || 'Unknown error';
    throw new Error(`API request failed (${response.status}): ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
  }
  if (data === null) throw new Error('API 返回空响应');
  return data;
}

async function fetchDashScopeRequest(message) {
  const endpoint = shared.normalizeDashScopeEndpoint(message.url, message.method);
  const apiKey = typeof message.apiKey === 'string' ? message.apiKey.trim() : '';
  if (!apiKey) throw new Error('Missing DashScope API key');

  const headers = { Authorization: `Bearer ${apiKey}` };
  const options = { method: endpoint.method, headers };
  if (endpoint.isSubmit) {
    if (!isPlainObject(message.body)) throw new Error('Invalid DashScope request body');
    headers['Content-Type'] = 'application/json';
    headers['X-DashScope-Async'] = 'enable';
    if (message.ossResourceResolve) headers['X-DashScope-OssResourceResolve'] = 'enable';
    options.body = JSON.stringify(message.body);
  } else if (message.body !== undefined) {
    throw new Error('DashScope task query does not accept a body');
  }
  return fetchJsonWithTimeout(endpoint.url, options);
}

async function fetchOpenAI(body) {
  const stored = /** @type {Record<string, any>} */ (await chrome.storage.sync.get(null));
  let config = pickConfig(stored.config, stored);
  const hasSyncedSettings = (isPlainObject(stored.config) && Object.keys(stored.config).length > 0) ||
    SETTING_KEYS.some(key => stored[key] !== undefined);
  if (!hasSyncedSettings) {
    // 升级/迁移尚未完成时回退到 v2.3.32 的本机设置，避免首次请求误报缺少 Key。
    const local = /** @type {Record<string, any>} */ (await chrome.storage.local.get(null));
    config = pickConfig(local.config, local);
  }
  const url = shared.parseHttpUrl(config.apiURL);
  if (!url) throw new Error('Only HTTPS or local HTTP API URLs are supported');
  const apiKey = config.apiKey;
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new Error('Missing API key. Set it in the extension settings.');
  }
  if (!isPlainObject(body)) throw new Error('Invalid API request body');

  const origin = shared.getApiOrigin(url.href);
  if (!origin || !await chrome.permissions.contains({ origins: [origin] })) {
    throw new Error(`Missing API access permission for ${origin}. Grant it in the extension settings.`);
  }

  return fetchJsonWithTimeout(url.href, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey.trim()}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  }, OPENAI_TIMEOUT_MS);
}

function normalizeAliModel(model) {
  const value = model || 'paraformer-v2';
  if (value !== 'paraformer-v1' && value !== 'paraformer-v2') {
    throw new Error('不支持的 Paraformer 模型');
  }
  return value;
}

function cancelResponseBody(response) {
  try {
    const result = response.body?.cancel?.();
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {}
}

function createAudioTooLargeError() {
  const error = new Error('Audio file exceeds the 200 MB safety limit');
  /** @type {any} */ (error).nonRetryable = true;
  return error;
}

async function downloadBilibiliAudio(audioUrls) {
  const candidates = shared.normalizeBilibiliAudioUrls(audioUrls);
  if (!candidates.length) throw new Error('Unsupported Bilibili audio URL or host');

  const deadline = Date.now() + AUDIO_DOWNLOAD_BUDGET_MS;
  const failures = [];
  for (const audioUrl of candidates) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      failures.push('download budget exhausted');
      break;
    }
    const hostname = new URL(audioUrl).hostname;
    try {
      const response = await fetchWithTimeout(audioUrl, {
        method: 'GET',
        headers: {
          'Range': 'bytes=0-',
          'Accept': '*/*'
        },
        cache: 'no-store'
      }, Math.min(AUDIO_TIMEOUT_MS, remainingMs));
      if (response.status !== 200 && response.status !== 206) {
        cancelResponseBody(response);
        failures.push(`${hostname}: HTTP ${response.status}`);
        continue;
      }
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html') || contentType.includes('application/json')) {
        cancelResponseBody(response);
        failures.push(`${hostname}: unexpected content-type ${contentType}`);
        continue;
      }
      const contentLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(contentLength) && contentLength > MAX_AUDIO_BYTES) {
        cancelResponseBody(response);
        throw createAudioTooLargeError();
      }
      const blob = await response.blob();
      if (blob.size === 0) {
        failures.push(`${hostname}: empty audio response`);
        continue;
      }
      if (blob.size > MAX_AUDIO_BYTES) throw createAudioTooLargeError();
      return blob;
    } catch (error) {
      const err = /** @type {any} */ (error);
      if (err?.nonRetryable) throw error;
      failures.push(`${hostname}: ${err?.message || String(error)}`);
    }
  }

  const summary = [...new Set(failures)].slice(0, 8).join('; ');
  throw new Error(`Bilibili audio download failed after ${candidates.length} mirror(s): ${summary || 'no usable audio URL'}`);
}

async function uploadDashScopeTemp(audioUrls, apiKey, model) {
  const normalizedModel = normalizeAliModel(model);
  const normalizedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!normalizedKey) throw new Error('Missing DashScope API key');
  const candidates = shared.normalizeBilibiliAudioUrls(audioUrls);
  if (!candidates.length) throw new Error('Unsupported Bilibili audio URL or host');

  await ensureBilibiliAudioHeaders();
  const audioBlob = await downloadBilibiliAudio(candidates);

  const policyUrl = `https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model=${encodeURIComponent(normalizedModel)}`;
  const policyResult = await fetchJsonWithTimeout(policyUrl, {
    headers: { Authorization: `Bearer ${normalizedKey}` }
  });
  const policy = policyResult.data;
  if (!isPlainObject(policy) || typeof policy.upload_host !== 'string' || typeof policy.upload_dir !== 'string') {
    throw new Error(policyResult.message || 'Invalid DashScope upload policy');
  }
  const requiredPolicyFields = [
    'oss_access_key_id', 'signature', 'policy', 'x_oss_object_acl', 'x_oss_forbid_overwrite'
  ];
  if (requiredPolicyFields.some(field => typeof policy[field] !== 'string')) {
    throw new Error('Invalid DashScope upload policy');
  }

  const maxBytes = Number(policy.max_file_size_mb) * 1024 * 1024;
  if (Number.isFinite(maxBytes) && maxBytes > 0 && audioBlob.size > maxBytes) {
    throw new Error(`Audio file exceeds DashScope temporary upload limit (${policy.max_file_size_mb} MB)`);
  }

  const uploadHost = new URL(policy.upload_host);
  if (uploadHost.protocol !== 'https:' || uploadHost.username || uploadHost.password ||
      !/^[a-z0-9.-]+\.aliyuncs\.com$/i.test(uploadHost.hostname)) {
    throw new Error('Invalid DashScope upload host');
  }

  const fileName = `${crypto.randomUUID()}.m4a`;
  const key = `${policy.upload_dir}/${fileName}`;
  const form = new FormData();
  form.append('OSSAccessKeyId', policy.oss_access_key_id);
  form.append('Signature', policy.signature);
  form.append('policy', policy.policy);
  form.append('x-oss-object-acl', policy.x_oss_object_acl);
  form.append('x-oss-forbid-overwrite', policy.x_oss_forbid_overwrite);
  form.append('key', key);
  form.append('success_action_status', '200');
  form.append('file', audioBlob, fileName);

  const uploadResponse = await fetchWithTimeout(uploadHost.href, { method: 'POST', body: form }, AUDIO_TIMEOUT_MS);
  if (!uploadResponse.ok) {
    throw new Error(`DashScope temporary upload failed: ${uploadResponse.status}`);
  }

  return `oss://${key}`;
}

async function ensureBilibiliAudioHeaders() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [{
          header: 'Referer',
          operation: 'set',
          value: BILIBILI_AUDIO_REFERER
        }]
      },
      condition: {
        requestDomains: [...shared.BILIBILI_AUDIO_CDN_DOMAINS],
        resourceTypes: ['xmlhttprequest', 'other']
      }
    }]
  });
}

const DEFAULT_CONFIG = {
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
const DEFAULT_BAN_MODELS = ['glm-4-flash'];

function pickConfig(...sources) {
  const config = { ...DEFAULT_CONFIG };
  for (const source of sources) {
    if (!isPlainObject(source)) continue;
    for (const key of Object.keys(DEFAULT_CONFIG)) {
      if (source[key] !== undefined) config[key] = source[key];
    }
  }
  return config;
}

function normalizeBanModels(value) {
  return Array.isArray(value)
    ? value.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()).slice(0, 100)
    : null;
}

async function initConfig() {
  const [localData, syncData] = await Promise.all([
    chrome.storage.local.get(null),
    chrome.storage.sync.get(null)
  ]);

  const hasSyncConfig = isPlainObject(syncData.config) && Object.keys(syncData.config).length > 0;
  const hasSyncTopLevel = Object.keys(DEFAULT_CONFIG).some(key => syncData[key] !== undefined);

  // 同步存储里的 config 是设置与 API Key 的唯一事实来源；仅在首次/升级时从旧布局迁移。
  let config;
  if (hasSyncConfig) {
    config = pickConfig(syncData.config);
  } else if (hasSyncTopLevel) {
    config = pickConfig(syncData);
  } else {
    config = pickConfig(localData.config, localData);
  }

  const legacySyncKeys = [
    ...Object.keys(DEFAULT_CONFIG),
    'settingsMigrated',
    'banModels',
    'prompt',
    'apiHistory'
  ];
  const needsSyncMigration = !hasSyncConfig ||
    syncData.settingsStorageVersion !== 2 ||
    hasSyncTopLevel ||
    legacySyncKeys.some(key => syncData[key] !== undefined);
  if (needsSyncMigration) {
    await chrome.storage.sync.set({ config, settingsStorageVersion: 2 });
    const keysToRemove = legacySyncKeys.filter(key => syncData[key] !== undefined);
    if (keysToRemove.length) await chrome.storage.sync.remove(keysToRemove);
  }

  const banModels = normalizeBanModels(localData.banModels) ||
    normalizeBanModels(syncData.banModels) || [...DEFAULT_BAN_MODELS];
  const prompt = (typeof localData.prompt === 'string' && localData.prompt)
    ? localData.prompt
    : (typeof syncData.prompt === 'string' ? syncData.prompt : '');
  const toSet = {
    banModels,
    apiHistory: shared.normalizeApiHistory(localData.apiHistory ?? syncData.apiHistory)
  };
  if (prompt) toSet.prompt = prompt;
  await chrome.storage.local.set(toSet);

  // 设置/API Key 已迁入 sync.config；清理 v2.3.32 的本地副本与旧版本遗留字段。
  await chrome.storage.local.remove([...Object.keys(DEFAULT_CONFIG), 'config', 'settingsMigrated', 'settingsStorageVersion']);
  await chrome.storage.local.remove(['uid', 'cfApiKey', 'cfApiURL']);
}

async function loadPrompt() {
  const promptURL = chrome.runtime.getURL('prompt.txt');
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetchWithTimeout(promptURL, { cache: 'no-store' }, 10000);
      if (!response.ok) throw new Error(`Failed to load prompt.txt: HTTP ${response.status}`);
      const promptText = await response.text();
      if (!promptText.trim()) throw new Error('prompt.txt is empty');
      await chrome.storage.local.set({ prompt: promptText });
      return;
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  throw lastError;
}

chrome.runtime.onInstalled.addListener(() => {
  initConfig()
    .then(loadPrompt)
    .catch(error => console.warn('Initialization failed:', error));
});

chrome.runtime.onStartup.addListener(() => {
  initConfig().catch(error => console.warn('Configuration migration failed:', error));
});
