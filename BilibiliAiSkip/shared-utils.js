(function (root) {
  'use strict';

  const MAX_HISTORY_ENTRIES = 20;
  const DASHSCOPE_HOST = 'dashscope.aliyuncs.com';
  const DASHSCOPE_SUBMIT_PATH = '/api/v1/services/audio/asr/transcription';
  const DASHSCOPE_TASKS_PREFIX = '/api/v1/tasks/';
  const MAX_AUDIO_CANDIDATES = 32;
  const BILIBILI_AUDIO_CDN_DOMAINS = Object.freeze([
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

  function parseHttpUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    let url;
    try {
      url = new URL(value.trim());
    } catch {
      return null;
    }
    if (url.username || url.password) return null;
    const isLocalHttp = url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
    if (url.protocol !== 'https:' && !isLocalHttp) return null;
    return url;
  }

  function getApiOrigin(value) {
    const url = parseHttpUrl(value);
    return url ? `${url.protocol}//${url.hostname}/*` : null;
  }

  function getApiHost(value) {
    const url = parseHttpUrl(value);
    return url ? url.host : '';
  }

  function normalizeApiHistory(raw) {
    const source = Array.isArray(raw)
      ? raw
      : (raw && typeof raw === 'object' ? Object.values(raw) : []);
    const entries = [];
    const seen = new Set();

    for (const item of source) {
      if (!item || typeof item !== 'object') continue;
      const url = parseHttpUrl(item.url)?.href;
      if (!url || url.length > 2048) continue;
      if (typeof item.model !== 'string') continue;
      const model = item.model.trim();
      if (!model || model.length > 200) continue;
      const dedupeKey = `${url}\n${model}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      entries.push({ url, model });
    }

    return entries.slice(-MAX_HISTORY_ENTRIES);
  }

  function normalizeDashScopeEndpoint(value, method) {
    if (typeof value !== 'string') throw new Error('DashScope URL 无效');
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error('DashScope URL 无效');
    }
    if (url.protocol !== 'https:') throw new Error('DashScope URL 必须使用 HTTPS');
    if (url.hostname !== DASHSCOPE_HOST) throw new Error('不允许的 DashScope 主机');
    if (url.username || url.password) throw new Error('DashScope URL 不允许包含凭据');
    if (url.port && url.port !== '443') throw new Error('DashScope URL 端口无效');

    const normalizedMethod = String(method || 'POST').toUpperCase();
    const isSubmit = url.pathname === DASHSCOPE_SUBMIT_PATH;
    const taskId = url.pathname.startsWith(DASHSCOPE_TASKS_PREFIX)
      ? url.pathname.slice(DASHSCOPE_TASKS_PREFIX.length)
      : '';
    const isTask = /^[A-Za-z0-9_-]+$/.test(taskId);

    if (isSubmit && normalizedMethod !== 'POST') {
      throw new Error('DashScope 转写任务只允许 POST');
    }
    if (isTask && normalizedMethod !== 'GET') {
      throw new Error('DashScope 任务查询只允许 GET');
    }
    if (!isSubmit && !isTask) {
      throw new Error('不允许的 DashScope 接口路径');
    }
    if (url.search) throw new Error('DashScope URL 不允许携带查询参数');

    return {
      url: `${url.origin}${url.pathname}`,
      method: normalizedMethod,
      isSubmit
    };
  }

  function isBilibiliAudioHost(hostname) {
    if (typeof hostname !== 'string') return false;
    const host = hostname.toLowerCase().replace(/\.$/, '');
    if (!host) return false;
    return BILIBILI_AUDIO_CDN_DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`));
  }

  function normalizeBilibiliAudioUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    let url;
    try {
      url = new URL(value.trim());
    } catch {
      return null;
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
    if (!isBilibiliAudioHost(url.hostname)) return null;
    return url;
  }

  function pushBilibiliAudioUrl(value, urls, seen) {
    if (urls.length >= MAX_AUDIO_CANDIDATES) return;
    const url = normalizeBilibiliAudioUrl(value);
    if (!url || seen.has(url.href)) return;
    seen.add(url.href);
    urls.push(url.href);
  }

  function normalizeBilibiliAudioUrls(values) {
    const raw = typeof values === 'string' ? [values] : (Array.isArray(values) ? values : []);
    /** @type {string[]} */
    const urls = [];
    /** @type {Set<string>} */
    const seen = new Set();
    for (const value of raw) {
      pushBilibiliAudioUrl(value, urls, seen);
      if (urls.length >= MAX_AUDIO_CANDIDATES) break;
    }
    return urls;
  }

  function collectBilibiliAudioUrls(tracks) {
    if (!Array.isArray(tracks)) return [];
    /** @type {string[]} */
    const urls = [];
    /** @type {Set<string>} */
    const seen = new Set();
    for (const track of tracks) {
      if (!track || typeof track !== 'object') continue;
      const record = /** @type {Record<string, any>} */ (track);
      pushBilibiliAudioUrl(record.base_url ?? record.baseUrl, urls, seen);
      const backups = record.backup_url ?? record.backupUrl;
      if (Array.isArray(backups)) {
        for (const backup of backups) pushBilibiliAudioUrl(backup, urls, seen);
      } else {
        pushBilibiliAudioUrl(backups, urls, seen);
      }
      if (urls.length >= MAX_AUDIO_CANDIDATES) break;
    }
    return urls;
  }

  const api = {
    MAX_HISTORY_ENTRIES,
    MAX_AUDIO_CANDIDATES,
    BILIBILI_AUDIO_CDN_DOMAINS,
    parseHttpUrl,
    getApiOrigin,
    getApiHost,
    normalizeApiHistory,
    normalizeDashScopeEndpoint,
    isBilibiliAudioHost,
    normalizeBilibiliAudioUrls,
    collectBilibiliAudioUrls
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    /** @type {any} */ (root).BilibiliAiSkipShared = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
