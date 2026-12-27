'use strict';

(() => {
const adUtils = globalThis.BilibiliAiSkipUtils;
if (!adUtils) {
    throw new Error('Bilibili AI Skip: ad-utils.js 未加载');
}
const shared = globalThis.BilibiliAiSkipShared;
if (!shared) {
    throw new Error('Bilibili AI Skip: shared-utils.js 未加载');
}

const configKeys = ['autoJump', 'enabled', 'tagFilter', 'apiKey', 'apiURL', 'apiModel', 'audioEnabled', 'autoAudio', 'aliApiKey'];
const DEFAULT_SETTINGS = {
    autoJump: false,
    enabled: true,
    tagFilter: '',
    apiKey: '',
    apiURL: '',
    apiModel: '',
    audioEnabled: true,
    autoAudio: false,
    aliApiKey: '',
    aliApiURL: 'https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription',
    aliTaskURL: 'https://dashscope.aliyuncs.com/api/v1/tasks/'
};
const DEFAULT_BAN_MODELS = ['glm-4-flash'];
const AUDIO_UNLOCK_TIMEOUT_MS = 5 * 60 * 1000;
const AUDIO_CONFIRM_TIMEOUT_MS = 60 * 1000;
const TASK_POLL_TIMEOUT_MS = 15 * 60 * 1000;
const TASK_POLL_INTERVAL_MS = 5000;

let settings = { ...DEFAULT_SETTINGS };
let banModels = [...DEFAULT_BAN_MODELS];
let popups = { audioCheck: null, task: null, ai: null, ads: [], others: [] };
let popupCount = 0;

let activeGeneration = 0;
let currentAbortController = null;
let pollTimer = null;
const activeSkipIntervals = new Set();
let audioCheckCancel = null;
let cancelActiveTimeSelection = null;
let bid = '';
let pid = '';
let keydownBound = false;
let storageListenerBound = false;

function isCurrent(gen) {
    return gen === activeGeneration && settings.enabled;
}

function cancelledError() {
    const error = new Error('任务已取消');
    error.name = 'CancelledError';
    return error;
}

function isEditableTarget(target) {
    if (!target || !(target instanceof HTMLElement)) return false;
    if (target.isContentEditable) return true;
    return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

function getVideoIdentity() {
    let bvid = window.location.pathname.split('/')[2] || '';
    const params = new URLSearchParams(window.location.search);
    let pvid = params.get('p') || '';
    if (bvid === 'watchlater') bvid = params.get('bvid') || '';
    return { bvid, pvid };
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function abortableDelay(ms, gen) {
    await delay(ms);
    return isCurrent(gen);
}

async function waitFor(condition, timeoutMs, gen, intervalMs = 500) {
    const deadline = Date.now() + timeoutMs;
    while (isCurrent(gen)) {
        const value = condition();
        if (value) return value;
        if (Date.now() >= deadline) return null;
        if (!await abortableDelay(intervalMs, gen)) return null;
    }
    return null;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000, parentSignal = null) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let onParentAbort = null;
    if (parentSignal) {
        onParentAbort = () => controller.abort();
        if (parentSignal.aborted) controller.abort();
        else parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } catch (error) {
        if (error?.name === 'AbortError') throw new Error('请求已取消或超时');
        throw error;
    } finally {
        clearTimeout(timer);
        if (parentSignal && onParentAbort) parentSignal.removeEventListener('abort', onParentAbort);
    }
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 15000, parentSignal = null, maxBytes = 5 * 1024 * 1024) {
    const response = await fetchWithTimeout(url, options, timeoutMs, parentSignal);
    const text = await response.text();
    if (text.length > maxBytes) throw new Error('响应内容过大');
    if (!response.ok) throw new Error(`请求失败: HTTP ${response.status}`);
    try {
        return JSON.parse(text);
    } catch {
        throw new Error('响应 JSON 解析失败');
    }
}

function sendRuntimeMessage(message, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(new Error('后台请求超时'));
        }, timeoutMs);
        try {
            chrome.runtime.sendMessage(message, response => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                    return;
                }
                if (!response) {
                    reject(new Error('后台没有响应'));
                    return;
                }
                if (!response.success) {
                    reject(new Error(response.error || '后台请求失败'));
                    return;
                }
                resolve(response.data);
            });
        } catch (error) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(error);
        }
    });
}

function fireAndForgetRuntimeMessage(message) {
    try {
        chrome.runtime.sendMessage(message, () => void chrome.runtime.lastError);
    } catch {
        // The settings page may no longer be available.
    }
}

function closeAllPopupsForGeneration() {
    if (audioCheckCancel) {
        const cancel = audioCheckCancel;
        audioCheckCancel = null;
        cancel();
    }
    if (cancelActiveTimeSelection) {
        const cancel = cancelActiveTimeSelection;
        cancelActiveTimeSelection = null;
        try {
            cancel();
        } catch {
            // ignore stale time-selection state
        }
    }
    const all = new Set([popups.audioCheck, popups.task, popups.ai, ...popups.others, ...popups.ads]);
    for (const popup of all) if (popup) popup.remove();
    popups = { audioCheck: null, task: null, ai: null, ads: [], others: [] };
    popupCount = 0;
    document.getElementById('bilibili-ai-skip-correct')?.remove();
    document.getElementById('bilibili-ai-skip-correction-popup')?.remove();
}

function clearSkipIntervals() {
    for (const id of activeSkipIntervals) clearInterval(id);
    activeSkipIntervals.clear();
}

function beginGeneration() {
    activeGeneration++;
    if (currentAbortController) currentAbortController.abort();
    currentAbortController = new AbortController();
    clearSkipIntervals();
    closeAllPopupsForGeneration();
    return { gen: activeGeneration, signal: currentAbortController.signal };
}

function stopAdSkipping() {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    activeGeneration++;
    if (currentAbortController) currentAbortController.abort();
    currentAbortController = null;
    clearSkipIntervals();
    closeAllPopupsForGeneration();
    bid = '';
    pid = '';
}

function startAdSkipping() {
    if (!settings.enabled) {
        stopAdSkipping();
        return;
    }
    if (pollTimer) return;

    showPopup(`AI skip start.`);
    const poll = () => {
        if (!settings.enabled) return;
        const identity = getVideoIdentity();
        if (!identity.bvid) return;
        if (identity.bvid === bid && identity.pvid === pid) return;
        bid = identity.bvid;
        pid = identity.pvid;
        void activateVideo(identity.bvid, identity.pvid);
    };

    pollTimer = setInterval(poll, 1000);
    poll();
}

function bindGlobalKeydown() {
    if (keydownBound) return;
    keydownBound = true;
    document.addEventListener('keydown', event => {
        if (isEditableTarget(event.target)) return;
        if (event.key.toLowerCase() === 'k') {
            for (const adPopup of popups.ads) {
                if (adPopup && document.body.contains(adPopup)) {
                    const skipButton = adPopup.querySelector('.skip-button');
                    if (skipButton) {
                        skipButton.click();
                        break;
                    }
                }
            }
            return;
        }
        if (popups.audioCheck && document.body.contains(popups.audioCheck)) {
            if (event.key.toLowerCase() === 'y') {
                popups.audioCheck.querySelector('#yes-button')?.click();
            } else if (event.key.toLowerCase() === 'n') {
                popups.audioCheck.querySelector('#no-button')?.click();
            }
        }
    });
}

/** @param {unknown} config */
function applyConfig(config) {
    settings = { ...DEFAULT_SETTINGS };
    if (!config || typeof config !== 'object' || Array.isArray(config)) return;
    const source = /** @type {Record<string, any>} */ (config);
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (source[key] !== undefined) settings[key] = source[key];
    }
}

function bindStorageListener() {
    if (storageListenerBound) return;
    storageListenerBound = true;
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'sync') {
            if (!Object.prototype.hasOwnProperty.call(changes, 'config')) return;
            const nextConfig = changes.config.newValue;
            if (!nextConfig || typeof nextConfig !== 'object' || Array.isArray(nextConfig)) return;
            const wasEnabled = Boolean(settings.enabled);
            applyConfig(nextConfig);
            if (Boolean(settings.enabled) !== wasEnabled) {
                if (settings.enabled) startAdSkipping();
                else stopAdSkipping();
            }
            return;
        }
        if (areaName !== 'local') return;
        if (Object.prototype.hasOwnProperty.call(changes, 'banModels')) {
            const value = changes.banModels.newValue;
            banModels = Array.isArray(value)
                ? value.filter(item => typeof item === 'string' && item.trim())
                : [...DEFAULT_BAN_MODELS];
        }
    });
}

(async function initContent() {
    try {
        const [synced, local] = await Promise.all([
            chrome.storage.sync.get('config'),
            chrome.storage.local.get([...configKeys, 'config', 'banModels'])
        ]);
        const syncedConfig = synced.config && typeof synced.config === 'object' && !Array.isArray(synced.config) &&
            Object.keys(synced.config).length > 0
            ? synced.config
            : null;
        if (syncedConfig) {
            applyConfig(syncedConfig);
        } else {
            // 后台迁移完成前，回退读取 v2.3.32 留在 local 的设置。
            const localConfig = local.config && typeof local.config === 'object' && !Array.isArray(local.config)
                ? local.config
                : {};
            applyConfig(localConfig);
            for (const key of configKeys) {
                if (local[key] !== undefined) settings[key] = local[key];
            }
        }
        banModels = Array.isArray(local.banModels)
            ? local.banModels.filter(item => typeof item === 'string' && item.trim())
            : [...DEFAULT_BAN_MODELS];
        bindStorageListener();
        bindGlobalKeydown();
        startAdSkipping();
    } catch (error) {
        console.error('Bilibili AI Skip init failed:', error);
    }
})();

async function activateVideo(bvid, pvid) {
    const { gen, signal } = beginGeneration();
    try {
        const tagFilter = settings.tagFilter || '';
        const filterTags = tagFilter.split(',').map(tag => tag.trim().toLowerCase()).filter(tag => tag !== '');
        if (filterTags.length > 0) {
            const tagElements = document.querySelectorAll('.tag-panel .tag .ordinary-tag a');
            const author = document.querySelector('meta[name="author"]')?.getAttribute('content');
            const tags = Array.from(tagElements).map(element => (element.textContent || '').toLowerCase());
            if (author) tags.push(author.toLowerCase());
            if (filterTags.some(tag => tags.some(pageTag => pageTag.includes(tag)))) {
                popups.others.push(showPopup(`过滤列表，跳过`));
                return;
            }
        }

        const video = await waitFor(() => {
            const element = document.querySelector('video');
            return element && Number.isFinite(element.duration) && element.duration > 0 ? element : null;
        }, 20000, gen);
        if (!video || !isCurrent(gen)) return;

        const duration = video.duration;
        popups.others.push(showPopup(`视频长度：${Math.ceil(duration)}s`));
        if (duration < 120) {
            styleLog(duration);
            popups.others.push(showPopup('短视频，无需分析广告'));
            return;
        }

        let adsData = await adRecognition(bvid, pvid, gen, signal, duration);
        for (let i = 1; i < 3 && adsData === null && isCurrent(gen); i++) {
            styleLog(adsData);
            popups.others.push(showPopup('Re-fetch AD data.'));
            adsData = await adRecognition(bvid, pvid, gen, signal, duration);
        }
        if (!isCurrent(gen)) return;

        styleLog(`广告数据: ` + JSON.stringify(adsData));
        if (!adsData) return;

        const currentProgress = await waitFor(() => {
            const elements = document.querySelectorAll('.bpx-player-progress-schedule-current');
            return elements.length > 0 ? elements : null;
        }, 5000, gen);
        if (currentProgress && isCurrent(gen)) {
            for (const element of currentProgress) {
                element.style.backgroundColor = '#13c58ae6';
                element.style.zIndex = '99';
            }
        }

        if (!adsData.ads.length) {
            popups.others.push(showPopup(adsData.msg || '无有效数据'));
            return;
        }

        let progress = await waitFor(() => {
            const elements = document.getElementsByClassName('bpx-player-progress-schedule');
            return elements.length > 0 ? elements : null;
        }, 5000, gen);
        if (!progress || !isCurrent(gen)) return;

        const segmentProgress = document.getElementsByClassName('bpx-player-progress-schedule-segment');
        const playerProgress = document.getElementsByClassName('bpx-player-progress');
        const shadowProgress = document.getElementsByClassName('bpx-player-shadow-progress-schedule-wrap');

        for (let i = 0; i < adsData.ads.length; i++) {
            if (!isCurrent(gen)) break;
            const ad = adsData.ads[i];
            const TARGET_TIME = Number(ad.start_time);
            const SKIP_TO_TIME = Number(ad.end_time);
            const productName = ad.product_name;
            const adContent = ad.ad_content;

            popups.others.push(showPopup(`广告时间：${getTime(TARGET_TIME)} --> ${getTime(SKIP_TO_TIME)}`));
            popups.others.push(showPopup(`产品名称：${productName}`));
            addAdProgressMarker(TARGET_TIME, SKIP_TO_TIME, duration, segmentProgress, playerProgress, shadowProgress, progress);

            const skipInterval = setInterval(() => {
                if (!isCurrent(gen)) {
                    clearInterval(skipInterval);
                    activeSkipIntervals.delete(skipInterval);
                    return;
                }
                skipVideoAD(gen, i, TARGET_TIME, SKIP_TO_TIME, productName, adContent, skipInterval);
            }, 1000);
            activeSkipIntervals.add(skipInterval);
        }
    } catch (error) {
        if (error?.name === 'CancelledError' || !isCurrent(gen)) return;
        showPopup('Error: ' + (error?.message || String(error)));
    }
}

function addAdProgressMarker(targetTime, skipToTime, duration, segmentProgress, playerProgress, shadowProgress, progress) {
    const makeMarker = () => {
        const marker = document.createElement('div');
        marker.className = 'bpx-player-progress-schedule-current';
        marker.style.transform = `translate(${(targetTime / duration) * 100}%, 0%) scaleX(${(skipToTime - targetTime) / duration})`;
        marker.style.backgroundColor = '#df9938';
        marker.style.zIndex = 'auto';
        return marker;
    };

    if (segmentProgress.length > 0) {
        const marker = makeMarker();
        playerProgress?.[0]?.appendChild(marker);
        shadowProgress?.[0]?.appendChild(makeMarker());
    } else {
        for (let p = 0; p < progress.length; p++) progress[p].appendChild(makeMarker());
    }
}

function createAdPopup(productName, adContent, secondsLeft, onSkip, onClose) {
    const popup = document.createElement('div');
    popup.style.position = 'absolute';
    popup.style.bottom = '90px';
    popup.style.right = '30px';
    popup.style.width = '300px';
    popup.style.padding = '15px';
    popup.style.background = 'linear-gradient(135deg, rgba(0, 0, 0, 0.3), rgba(50, 50, 50, 0.5))';
    popup.style.color = '#fff';
    popup.style.borderRadius = '8px';
    popup.style.boxShadow = '0 4px 10px rgba(0, 0, 0, 0.3)';
    popup.style.zIndex = '50';
    popup.style.fontFamily = 'Arial, sans-serif';
    popup.style.lineHeight = '1.5';
    popup.style.overflow = 'hidden';
    popup.style.transition = 'background 0.3s ease';

    const layout = document.createElement('div');
    layout.style.cssText = 'display: flex; align-items: flex-start; height: 100%;';

    const bar = document.createElement('div');
    bar.style.cssText = 'width: 2px; height: 100%; background-color: #ff0000; margin-right: 10px; flex-shrink: 0;';

    const content = document.createElement('div');
    content.style.cssText = 'flex: 1; display: flex; flex-direction: column; justify-content: space-between;';

    const title = document.createElement('div');
    title.style.cssText = 'font-weight: bold; font-size: 16px;';
    title.textContent = `广告 · ${productName}`;
    const hint = document.createElement('span');
    hint.style.cssText = 'font-size: 11px; color: #cccccc; font-weight: normal; margin-left: 8px;';
    hint.textContent = '(按 k 跳过)';
    title.appendChild(hint);

    const body = document.createElement('div');
    body.style.cssText = 'height: 60px; display: flex; align-items: center; flex: 1;';

    const buttonWrap = document.createElement('div');
    buttonWrap.style.cssText = 'width: 40px; height: 40px; background-color: rgba(255, 255, 255, 0.2); border-radius: 50%; display: flex; align-items: center; justify-content: center; margin-right: 10px; flex-shrink: 0;';

    const skipButton = document.createElement('button');
    skipButton.className = 'skip-button';
    skipButton.title = '按k或点击倒计时跳过';
    skipButton.style.cssText = 'color: #fff; font-size: 14px; font-weight: bold; background: linear-gradient(135deg, #48D1CC, #48D1CC); border: none; border-radius: 50%; width: 100%; height: 100%; cursor: pointer; transition: all 0.3s ease;';
    skipButton.textContent = String(Math.ceil(secondsLeft));
    skipButton.addEventListener('click', onSkip);
    buttonWrap.appendChild(skipButton);

    const adText = document.createElement('div');
    adText.style.cssText = 'overflow: hidden; flex: 1;';
    const adTextInner = document.createElement('div');
    adTextInner.style.cssText = 'word-wrap: break-word;';
    adTextInner.textContent = adContent;
    adText.appendChild(adTextInner);

    body.append(buttonWrap, adText);
    content.append(title, body);

    const closeButton = document.createElement('span');
    closeButton.textContent = '×';
    closeButton.style.cssText = 'position: absolute; top: 10px; right: 15px; cursor: pointer; font-size: 18px; color: #fff;';
    closeButton.addEventListener('click', onClose);

    layout.append(bar, content);
    popup.append(layout, closeButton);
    popup.addEventListener('mouseenter', () => {
        popup.style.background = 'linear-gradient(135deg, rgba(0, 0, 0, 0.8), rgba(50, 50, 50, 1))';
    });
    popup.addEventListener('mouseleave', () => {
        popup.style.background = 'linear-gradient(135deg, rgba(0, 0, 0, 0.3), rgba(50, 50, 50, 0.5))';
    });
    return { popup, skipButton };
}

function skipVideoAD(gen, index, TARGET_TIME, SKIP_TO_TIME, productName, adContent, skipInterval) {
    const clearAd = () => {
        clearInterval(skipInterval);
        activeSkipIntervals.delete(skipInterval);
        if (popups.ads[index]) {
            popups.ads[index].remove();
            popups.ads[index] = undefined;
        }
    };
    if (!isCurrent(gen)) {
        clearAd();
        return;
    }

    const video = document.querySelector('video');
    if (!video) return;
    const currentTime = video.currentTime;

    if (currentTime >= SKIP_TO_TIME) {
        clearAd();
        return;
    }

    if (currentTime > TARGET_TIME && currentTime < SKIP_TO_TIME) {
        if (settings.autoJump) {
            video.currentTime = SKIP_TO_TIME;
            popups.others.push(showPopup('广告已跳过.'));
            clearAd();
            return;
        }
        if (popups.ads[index] && document.body.contains(popups.ads[index])) {
            const countdown = popups.ads[index].querySelector('.skip-button');
            if (countdown) countdown.textContent = String(Math.ceil(SKIP_TO_TIME - currentTime));
            return;
        }

        const playerContainer = /** @type {HTMLElement | null} */ (document.querySelector('.bpx-player-container'));
        if (!playerContainer) {
            styleLog('Player container not found.');
            return;
        }
        playerContainer.style.position = 'relative';

        let popup;
        const onSkip = () => {
            if (!isCurrent(gen)) return;
            if (popup) popup.remove();
            popups.ads[index] = undefined;
            video.currentTime = SKIP_TO_TIME;
            popups.others.push(showPopup('广告已跳过.'));
            clearInterval(skipInterval);
            activeSkipIntervals.delete(skipInterval);
        };
        const onClose = () => {
            if (popup) popup.remove();
            popups.ads[index] = undefined;
            clearInterval(skipInterval);
            activeSkipIntervals.delete(skipInterval);
        };
        const created = createAdPopup(productName, adContent, SKIP_TO_TIME - currentTime, onSkip, onClose);
        popup = created.popup;
        playerContainer.appendChild(popup);
        popups.ads[index] = popup;
    } else if (popups.ads[index]) {
        popups.ads[index].remove();
        popups.ads[index] = undefined;
    }
}

async function getLocalAdCache(cid) {
    const stored = await chrome.storage.local.get('adCache');
    return stored?.adCache?.[cid] || null;
}

async function saveLocalAdCache(cid, data, model) {
    const stored = await chrome.storage.local.get('adCache');
    const adCache = stored?.adCache || {};
    adCache[cid] = { data, model: model || '', updatedAt: Date.now() };
    await chrome.storage.local.set({ adCache });
}

async function adRecognition(bvid, pvid, gen, signal, duration) {
    try {
        if (!isCurrent(gen)) return null;
        let resultS = /** @type {Record<string, any>} */ (await chrome.storage.local.get('subtitle'));

        const viewResponse = await fetchWithTimeout(
            `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
            { credentials: 'include' }, 15000, signal
        );
        if (!viewResponse.ok) throw new Error(`获取视频信息失败: HTTP ${viewResponse.status}`);
        const videoData = await viewResponse.json();
        if (videoData.code !== 0 || !videoData.data) throw new Error(videoData.message || '获取视频信息失败');
        const videoInfo = videoData.data;
        const aid = videoInfo.aid;
        const pageNumber = pvid && Number.isInteger(Number(pvid)) ? Number(pvid) - 1 : 0;
        const cid = videoInfo.pages?.[pageNumber]?.cid || videoInfo.cid;
        const title = videoInfo.title || '';
        if (!aid || !cid) throw new Error('获取视频信息失败');
        if (!isCurrent(gen)) return null;

        styleLog(`PID: ${pvid}`);
        const localCached = await getLocalAdCache(cid);
        if (localCached) {
            try {
                const cached = adUtils.validateAdsPayload(localCached.data, duration);
                if (!isCurrent(gen)) return null;
                popups.others.push(showPopup(`使用本地缓存, 模型: ${localCached.model || '未知'}.`));
                correctButton(cid, cached, bvid, pvid);
                return cached;
            } catch (error) {
                styleLog('忽略无效的本地缓存: ' + error.message);
            }
        }

        for (const key of ['apiKey', 'apiURL', 'apiModel']) {
            if (!settings[key]) {
                popups.others.push(showPopup(`Please set ${key} in extension settings`));
                return { ads: [], msg: `Please set ${key}` };
            }
        }
        if (banModels.includes(settings.apiModel)) {
            showPopup(`禁用 ${settings.apiModel} 模型，效果太差`);
            return { ads: [], msg: '请使用其他模型' };
        }

        const playerResponse = await fetchWithTimeout(
            `https://api.bilibili.com/x/player/wbi/v2?aid=${encodeURIComponent(aid)}&cid=${encodeURIComponent(cid)}`,
            { credentials: 'include' }, 15000, signal
        );
        if (!playerResponse.ok) throw new Error(`获取播放器信息失败: HTTP ${playerResponse.status}`);
        const playerData = await playerResponse.json();
        if (playerData.code !== 0) throw new Error(playerData.message || '获取播放器信息失败');
        const subtitleUrl = playerData.data?.subtitle?.subtitles?.[0]?.subtitle_url;

        let subtitle = '';
        if (subtitleUrl) {
            popups.others.push(showPopup('使用字幕分析.'));
            const resolvedSubtitleUrl = subtitleUrl.startsWith('//') ? `https:${subtitleUrl}` : subtitleUrl;
            const subtitleResponse = await fetchWithTimeout(resolvedSubtitleUrl, {}, 15000, signal);
            if (!subtitleResponse.ok) throw new Error(`下载字幕失败: HTTP ${subtitleResponse.status}`);
            const subtitleData = await subtitleResponse.json();
            if (!Array.isArray(subtitleData.body)) throw new Error('字幕数据格式无效');
            subtitle = subtitleData.body.map(item => `${item.from} --> ${item.to}\n${item.content}\n`).join('');
        } else if (settings.audioEnabled) {
            if (resultS?.subtitle && Object.prototype.hasOwnProperty.call(resultS.subtitle, cid)) {
                subtitle = resultS.subtitle[cid];
                popups.others.push(showPopup('使用音频缓存.'));
            } else {
                if (!settings.aliApiKey) {
                    showPopup('Please set aliApiKey in extension settings');
                    return { ads: [], msg: 'Please set aliApiKey' };
                }
                const aliModel = 'paraformer-v2';
                if (settings.autoAudio) {
                    popups.others.push(showPopup('播放到 00:45 后解锁音频分析.'));
                    const unlockDeadline = Date.now() + AUDIO_UNLOCK_TIMEOUT_MS;
                    let unlocked = false;
                    while (isCurrent(gen)) {
                        const video = document.querySelector('video');
                        if (video && (video.ended || video.currentTime >= 45)) {
                            unlocked = true;
                            break;
                        }
                        if (Date.now() >= unlockDeadline) break;
                        if (!await abortableDelay(1000, gen)) break;
                    }
                    if (!isCurrent(gen)) return { ads: [], msg: '上下文已切换.' };
                    if (!unlocked) return { ads: [], msg: '等待播放到 45 秒超时，已停止音频分析.' };
                } else if (!await checkPopup(gen)) {
                    if (!isCurrent(gen)) return { ads: [], msg: '上下文已切换.' };
                    return { ads: [], msg: '未确认音频分析，已结束.' };
                }
                if (!isCurrent(gen)) return null;

                popups.others.push(showPopup('使用音频分析.'));
                const playResponse = await fetchWithTimeout(
                    `https://api.bilibili.com/x/player/wbi/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&qn=0&fnver=0&fnval=80&fourk=1`,
                    { credentials: 'include' }, 15000, signal
                );
                if (!playResponse.ok) throw new Error(`获取音频地址失败: HTTP ${playResponse.status}`);
                const playData = await playResponse.json();
                if (playData.code !== 0) throw new Error(playData.message || '获取音频地址失败');
                const audioUrls = shared.collectBilibiliAudioUrls(playData?.data?.dash?.audio);
                if (!audioUrls.length) return { ads: [], msg: '获取不到音频文件.' };

                popups.others.push(showPopup('提交音频文件.'));
                styleLog(`audioCandidates: ${audioUrls.length}, primaryHost: ${new URL(audioUrls[0]).hostname}`);
                const ossAudioUrl = await uploadAudioToDashScope(audioUrls, aliModel);
                if (!isCurrent(gen)) return null;
                const taskId = await submitTranscriptionTask(ossAudioUrl, aliModel);
                if (!isCurrent(gen)) return null;
                styleLog('Task submitted successfully, Task ID: ' + taskId);

                popups.others.push(showPopup('等待音频分析结果.'));
                const results = await waitForTaskCompletion(taskId, aliModel, gen);
                if (!isCurrent(gen)) return null;
                if (!Array.isArray(results)) throw new Error('音频解析结果格式无效');
                for (const result of results) {
                    if (result.subtask_status === 'SUCCEEDED') {
                        if (!result.transcription_url) throw new Error('缺少转写结果地址');
                        const transcription = await fetchTranscription(result.transcription_url, signal);
                        subtitle = generateSubtitle(transcription);
                        resultS = /** @type {Record<string, any>} */ (await chrome.storage.local.get('subtitle'));
                        const updatedSubtitles = { ...(resultS.subtitle || {}), [cid]: subtitle };
                        await chrome.storage.local.set({ subtitle: updatedSubtitles });
                    } else {
                        styleLog(`Subtask failed for file ${result.file_url}, status: ${result.subtask_status}`);
                        if (result.code === 'SUCCESS_WITH_NO_VALID_FRAGMENT') {
                            return { ads: [], msg: '音频无有效片段.' };
                        }
                        return { ads: [], msg: `音频解析失败：${result.message || result.subtask_status}` };
                    }
                }
            }
        }

        if (!isCurrent(gen)) return null;
        if (!subtitle) return { ads: [], msg: '无解析内容.' };

        const fullSubtitle = `标题: ${title}\n\n内容:\n\n${subtitle}`;
        popups.ai = showPopup('AI 分析中...', 1);
        popups.others.push(popups.ai);

        let resultAD = null;
        for (let i = 0; i < 3; i++) {
            if (!isCurrent(gen)) return null;
            const data = await callOpenAI(fullSubtitle, gen);
            if (!isCurrent(gen)) return null;
            if (!data) {
                showPopup('AI 解析失败.');
                showPopup('Re-fetch AI.');
                continue;
            }
            const aiResponse = data?.choices?.[0]?.message?.content;
            if (typeof aiResponse !== 'string' || !aiResponse.trim()) {
                showPopup('AI 解析失败.');
                showPopup('Re-fetch AI.');
                continue;
            }
            try {
                resultAD = adUtils.parseAdsResponse(aiResponse, duration);
                break;
            } catch (error) {
                styleLog(`CID: ${cid}, error: ${error.message}, resp: ${aiResponse}`);
                showPopup('AI 分析失败: ' + error.message);
                showPopup('Re-fetch AI.');
            }
        }
        closePopup(popups.ai);

        if (!resultAD) return { ads: [], msg: '对象结构解析失败.' };

        styleLog(`CID: ${cid}, data: ${JSON.stringify(resultAD)}`);
        try {
            await saveLocalAdCache(cid, resultAD, settings.apiModel);
        } catch (error) {
            styleLog('Failed to save local result: ' + error.message);
        }
        if (!isCurrent(gen)) return null;
        correctButton(cid, resultAD, bvid, pvid);
        return resultAD;
    } catch (error) {
        if (error?.name === 'CancelledError' || !isCurrent(gen)) return null;
        showPopup('Error: ' + (error?.message || String(error)));
        if (popups.audioCheck) closePopup(popups.audioCheck);
        if (popups.task) closePopup(popups.task);
        if (popups.ai) closePopup(popups.ai);
        return null;
    }
}

async function getReRecognitionSubtitle(aid, cid, title, signal = null) {
    const playerData = await fetchJsonWithTimeout(
        `https://api.bilibili.com/x/player/wbi/v2?aid=${encodeURIComponent(aid)}&cid=${encodeURIComponent(cid)}`,
        { credentials: 'include' }, 15000, signal
    );
    if (playerData.code !== 0) throw new Error(playerData.message || '获取视频字幕失败');
    const subtitleUrl = playerData.data?.subtitle?.subtitles?.[0]?.subtitle_url;
    if (subtitleUrl) {
        const resolvedUrl = subtitleUrl.startsWith('//') ? `https:${subtitleUrl}` : subtitleUrl;
        const subtitleData = await fetchJsonWithTimeout(resolvedUrl, {}, 15000, signal);
        const subtitle = (Array.isArray(subtitleData.body) ? subtitleData.body : [])
            .map(item => `${item.from} --> ${item.to}\n${item.content}\n`)
            .join('');
        if (subtitle) {
            showPopup('使用视频字幕重新分析.');
            return `标题: ${title}\n\n内容:\n\n${subtitle}`;
        }
    }

    const localResult = await chrome.storage.local.get('subtitle');
    const localSubtitle = localResult?.subtitle?.[cid];
    if (localSubtitle) {
        showPopup('使用本地音频缓存重新分析.');
        return `标题: ${title}\n\n内容:\n\n${localSubtitle}`;
    }
    throw new Error('未找到视频字幕或本地音频缓存');
}

async function callOpenAI(subtitle, gen = null) {
    const storageData = await chrome.storage.local.get('prompt');
    if (!storageData.prompt) {
        showPopup('prompt.txt 未加载，请重新加载扩展');
        return null;
    }
    const requestData = {
        model: settings.apiModel,
        max_tokens: 8192,
        messages: [
            { role: 'system', content: storageData.prompt },
            { role: 'user', content: subtitle }
        ]
    };

    let data;
    try {
        data = await sendRuntimeMessage({ action: 'fetchOpenAI', body: requestData }, 150000);
    } catch (error) {
        const errorMessage = error?.message || 'Unknown error';
        if (errorMessage.startsWith('Missing API access permission for ')) {
            const origin = errorMessage.match(/^Missing API access permission for (.+?)\. Grant it/)?.[1];
            showPopup(origin ? `请为 API 地址 ${origin} 进行授权。` : '请为 API 地址进行授权。');
            fireAndForgetRuntimeMessage({ action: 'openApiSettings', ...(origin ? { origin } : {}) });
        } else {
            showPopup('API request failed: ' + errorMessage);
        }
        return null;
    }
    if (gen !== null && !isCurrent(gen)) return null;
    if (data?.error?.message) {
        showPopup('API error: ' + data.error.message);
        return null;
    }
    return data;
}

function closePopup(popup) {
    if (!popup) return;
    const counted = popup.dataset?.aiSkipCounted === '1';
    popup.remove();
    if (counted) {
        popupCount = Math.max(0, popupCount - 1);
        adjustPopupPositions();
    }
    for (const key in popups) {
        if (key === 'ads') continue;
        if (popups[key] === popup) popups[key] = null;
    }
    popups.ads = popups.ads.map(item => (item === popup ? undefined : item));
}

function checkPopup(gen) {
    return new Promise(resolve => {
        let settled = false;
        let timer = null;
        const popup = document.createElement('div');
        popup.innerHTML = `
            <div style="display: flex; flex-direction: column; align-items: center; height: 100%;">
                <div style="font-weight: bold; font-size: 16px; margin-bottom: 10px;">没有可识别字幕</div>
                <div style="font-size: 14px; margin-bottom: 15px;">是否启用音频分析? 音频分析大约需要一分钟。</div>
                <div style="display: flex; gap: 10px;">
                    <button id="yes-button" style="padding: 5px 15px; background: #1a73e8; color: #fff; border: none; border-radius: 4px; cursor: pointer;">是(y)</button>
                    <button id="no-button" style="padding: 5px 15px; background: #ccc; color: #333; border: none; border-radius: 4px; cursor: pointer;">否(n)</button>
                </div>
            </div>
        `;
        popup.style.position = 'absolute';
        popup.style.bottom = '90px';
        popup.style.right = '30px';
        popup.style.width = '300px';
        popup.style.padding = '15px';
        popup.style.background = 'linear-gradient(135deg, rgba(0, 0, 0, 0.3), rgba(50, 50, 50, 0.5))';
        popup.style.color = '#fff';
        popup.style.borderRadius = '8px';
        popup.style.boxShadow = '0 4px 10px rgba(0, 0, 0, 0.3)';
        popup.style.zIndex = '1000';
        popup.style.fontFamily = 'Arial, sans-serif';
        popup.style.lineHeight = '1.5';
        popup.addEventListener('mouseenter', () => {
            popup.style.background = 'linear-gradient(135deg, rgba(0, 0, 0, 0.5), rgba(50, 50, 50, 0.7))';
        });
        popup.addEventListener('mouseleave', () => {
            popup.style.background = 'linear-gradient(135deg, rgba(0, 0, 0, 0.3), rgba(50, 50, 50, 0.5))';
        });

        const finish = value => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            if (audioCheckCancel === cancel) audioCheckCancel = null;
            popup.remove();
            if (popups.audioCheck === popup) popups.audioCheck = null;
            resolve(Boolean(value) && isCurrent(gen));
        };
        const cancel = () => finish(false);

        const playerContainer = document.querySelector('.bpx-player-container');
        if (!playerContainer) {
            console.info('Player container not found.');
            resolve(false);
            return;
        }
        playerContainer.appendChild(popup);
        popups.audioCheck = popup;
        audioCheckCancel = cancel;
        popup.querySelector('#yes-button').addEventListener('click', () => finish(true));
        popup.querySelector('#no-button').addEventListener('click', () => finish(false));
        timer = setTimeout(cancel, AUDIO_CONFIRM_TIMEOUT_MS);
    });
}

function showPopup(msg, persist) {
    styleLog(msg);
    const popup = document.createElement('div');
    popup.innerText = msg;
    popup.style.position = 'absolute';
    popup.style.bottom = `${80 + popupCount * 60}px`;
    popup.style.right = '10px';
    popup.style.padding = '10px';
    popup.style.background = 'linear-gradient(135deg, rgba(0, 0, 0, 0.3), rgba(50, 50, 50, 0.5))';
    popup.style.color = '#fff';
    popup.style.borderRadius = '5px';
    popup.style.zIndex = '1000';
    popup.classList.add('popup');
    popup.dataset.aiSkipCounted = '1';

    const playerContainer = document.querySelector('.bpx-player-container');
    if (playerContainer) {
        playerContainer.appendChild(popup);
        popupCount++;
        adjustPopupPositions();
        if (!persist) {
            setTimeout(() => closePopup(popup), 7000);
        }
    } else {
        popup.dataset.aiSkipCounted = '';
        console.info('Player container not found.');
    }
    return popup;
}

function getVideoElement() {
    return document.querySelector('video');
}

function secondsToTime(seconds, forceHours = false) {
    if (seconds === null || seconds === undefined || isNaN(seconds)) return '--:--';
    seconds = Math.floor(seconds);
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    if (hrs > 0 || forceHours) {
        return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

let isSettingTime = false;
let targetSegmentElement = null;
let progressClickListener = null;
let activeTimeSettingButton = null;

function showCorrectionPopup(cid, currentAdsData) {
    const existingPopup = document.getElementById('bilibili-ai-skip-correction-popup');
    if (existingPopup) {
        cancelActiveTimeSelection?.();
        closePopup(existingPopup);
        return;
    }

    const cancelTimeSelectionMode = () => {
        if (!isSettingTime) return;
        const progressBar = /** @type {HTMLElement | null} */ (document.querySelector('.bpx-player-progress-wrap'));
        const timeSelectionStatus = document.getElementById('time-selection-status');

        if (progressBar && progressClickListener) {
            progressBar.removeEventListener('click', progressClickListener);
            progressBar.style.cursor = '';
            styleLog('Bilibili AI Skip: Removed progress bar click listener.');
        }
        if (activeTimeSettingButton) {
            const isStartButton = activeTimeSettingButton.classList.contains('set-start-time');
            activeTimeSettingButton.textContent = isStartButton ? 'Set Start' : 'Set End';
            styleLog(`Bilibili AI Skip: Reset button text for ${isStartButton ? 'start' : 'end'} time.`);
        }
        if (timeSelectionStatus) {
            timeSelectionStatus.textContent = '';
            timeSelectionStatus.style.display = 'none';
            styleLog('Bilibili AI Skip: Cleared and hid time selection status.');
        }

        isSettingTime = false;
        targetSegmentElement = null;
        progressClickListener = null;
        activeTimeSettingButton = null;
        if (cancelActiveTimeSelection === cancelTimeSelectionMode) cancelActiveTimeSelection = null;
        styleLog('Bilibili AI Skip: Time selection mode cancelled.');
    };
    cancelActiveTimeSelection = cancelTimeSelectionMode;

    const popup = document.createElement('div');
    popup.id = 'bilibili-ai-skip-correction-popup';
    popup.innerHTML = `
        <div style="display: flex; flex-direction: column; height: 100%;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
                <span style="font-weight: bold; font-size: 18px;">人工纠错</span>
                <button id="close-correction-popup" style="background: none; border: none; color: #fff; font-size: 24px; cursor: pointer; line-height: 1;">×</button>
            </div>
            <div id="time-selection-status" style="min-height: 20px; text-align: center; color: #ffeb3b; margin-bottom: 10px; font-size: 13px; display: none;"></div>
            <div id="ad-segments-container" style="min-height: 100px; max-height: 350px; overflow-y: auto; margin-bottom: 15px; border: 1px solid rgba(255, 255, 255, 0.2); border-radius: 8px; padding: 10px;">
                <div id="ad-segments"></div>
                <div id="empty-state" style="text-align: center; color: #ccc; padding: 20px; display: none;">当前未识别到广告片段。<br>您可以手动添加。</div>
            </div>
            <div style="display: flex; gap: 10px; justify-content: space-between; margin-top: 5px;">
                <button id="ai-re-recog" style="flex-basis: 25%; padding: 8px; background: #a19cef; color: #fff; border: none; border-radius: 6px; cursor: pointer; font-size: 14px;">AI重新识别</button>
                <button id="add-segment" style="flex-basis: 25%; padding: 8px; background: #4caf50; color: #fff; border: none; border-radius: 6px; cursor: pointer; font-size: 14px;">增加片段</button>
                <button id="confirm-no-ads" style="flex-basis: 25%; padding: 8px; background: #ff9800; color: #fff; border: none; border-radius: 6px; cursor: pointer; font-size: 14px;">无广告</button>
                <button id="submit-button" style="flex-basis: 25%; padding: 8px; background: #1a73e8; color: #fff; border: none; border-radius: 6px; cursor: pointer; font-size: 14px;">提交</button>
            </div>
        </div>
    `;
    popup.style.position = 'absolute';
    popup.style.bottom = '120px';
    popup.style.right = '30px';
    popup.style.width = '420px';
    popup.style.padding = '20px';
    popup.style.background = 'linear-gradient(135deg, rgba(0, 0, 0, 0.6), rgba(50, 50, 50, 0.8))';
    popup.style.color = '#fff';
    popup.style.borderRadius = '12px';
    popup.style.boxShadow = '0 6px 12px rgba(0, 0, 0, 0.4)';
    popup.style.zIndex = '50';
    popup.style.fontFamily = '"Arial", sans-serif';
    popup.style.lineHeight = '1.6';
    popup.style.backdropFilter = 'blur(8px)';

    const playerContainer = document.querySelector('.bpx-player-container');
    if (!playerContainer) {
        showPopup('错误：无法找到播放器容器');
        return;
    }
    playerContainer.appendChild(popup);
    if (popups?.others) popups.others.push(popup);

    const adSegmentsContainer = /** @type {HTMLElement} */ (popup.querySelector('#ad-segments'));
    const emptyStateDiv = /** @type {HTMLElement} */ (popup.querySelector('#empty-state'));
    const timeSelectionStatus = /** @type {HTMLElement} */ (popup.querySelector('#time-selection-status'));

    const enterTimeSelectionMode = (segmentElement, timeType, buttonElement) => {
        if (isSettingTime && activeTimeSettingButton === buttonElement) {
            cancelTimeSelectionMode();
            return;
        }
        if (isSettingTime) cancelTimeSelectionMode();

        const video = getVideoElement();
        const progressBar = /** @type {HTMLElement | null} */ (document.querySelector('.bpx-player-progress-wrap'));
        if (!video || !progressBar) {
            showPopup('错误：无法找到视频或进度条');
            return;
        }

        isSettingTime = true;
        targetSegmentElement = segmentElement;
        activeTimeSettingButton = buttonElement;
        buttonElement.textContent = 'Setting...';
        timeSelectionStatus.textContent = `请点击播放器进度条以设置${timeType === 'start' ? '开始' : '结束'}时间`;
        timeSelectionStatus.style.display = 'block';
        progressBar.style.cursor = 'crosshair';
        progressClickListener = event => {
            const rect = progressBar.getBoundingClientRect();
            const offsetX = event.clientX - rect.left;
            const barWidth = progressBar.offsetWidth;
            const duration = video.duration;
            if (!isNaN(duration) && duration > 0 && barWidth > 0) {
                const clickedTime = Math.max(0, Math.min(duration, (offsetX / barWidth) * duration));
                const timeDisplaySpan = segmentElement.querySelector(timeType === 'start' ? '.start-time-display' : '.end-time-display');
                if (timeDisplaySpan) {
                    timeDisplaySpan.textContent = secondsToTime(clickedTime);
                    segmentElement.setAttribute(`data-${timeType}-seconds`, clickedTime.toFixed(3));
                    if (timeType === 'start') segmentElement.dataset.sortTime = clickedTime.toFixed(3);
                }
                video.currentTime = clickedTime;
                cancelTimeSelectionMode();
            } else {
                showPopup('无法获取时间，请确保视频已加载');
            }
        };
        progressBar.addEventListener('click', progressClickListener);
    };

    function addAdSegment(ad = { start_time: null, end_time: null, product_name: '', ad_content: '' }) {
        const segment = document.createElement('div');
        segment.className = 'ad-segment';
        segment.style.cssText = 'margin-bottom: 15px; padding: 15px; background: rgba(255, 255, 255, 0.1); border-radius: 8px; border: 1px solid rgba(255, 255, 255, 0.2); position: relative;';

        const startTimeSeconds = (ad.start_time !== null && ad.start_time !== undefined && !isNaN(parseFloat(ad.start_time))) ? parseFloat(ad.start_time) : null;
        const endTimeSeconds = (ad.end_time !== null && ad.end_time !== undefined && !isNaN(parseFloat(ad.end_time))) ? parseFloat(ad.end_time) : null;
        segment.setAttribute('data-start-seconds', startTimeSeconds !== null ? startTimeSeconds.toFixed(3) : '');
        segment.setAttribute('data-end-seconds', endTimeSeconds !== null ? endTimeSeconds.toFixed(3) : '');
        segment.dataset.sortTime = startTimeSeconds !== null ? startTimeSeconds.toFixed(3) : 'Infinity';

        segment.innerHTML = `
            <button class="remove-segment" style="position: absolute; top: 8px; right: 8px; padding: 2px 6px; background: #f44336; color: #fff; border: none; border-radius: 4px; cursor: pointer; font-size: 12px; line-height: 1;">删除</button>
            <div style="display: flex; gap: 10px; margin-bottom: 10px; align-items: center;">
                <div style="flex: 1; text-align: center;">
                    <label style="font-size: 13px; display: block; margin-bottom: 5px;">开始时间</label>
                    <span class="start-time-display" style="font-size: 16px; font-weight: bold; color: #a0ffa0; display: block; margin-bottom: 5px; border: 2px solid transparent; padding: 2px 4px; border-radius: 3px;"></span>
                    <button class="set-start-time" style="padding: 4px 8px; background: #03a9f4; color: white; border: none; border-radius: 4px; cursor: pointer; font-size: 12px;">Set Start</button>
                </div>
                <div style="width: 20px; text-align: center; font-size: 16px;">→</div>
                <div style="flex: 1; text-align: center;">
                    <label style="font-size: 13px; display: block; margin-bottom: 5px;">结束时间</label>
                    <span class="end-time-display" style="font-size: 16px; font-weight: bold; color: #ffa0a0; display: block; margin-bottom: 5px; border: 2px solid transparent; padding: 2px 4px; border-radius: 3px;"></span>
                    <button class="set-end-time" style="padding: 4px 8px; background: #f44336; color: white; border: none; border-radius: 4px; cursor: pointer; font-size: 12px;">Set End</button>
                </div>
            </div>
            <div class="mini-progress" style="height: 6px; background: rgba(255,255,255,0.3); border-radius: 3px; margin-bottom: 10px; position: relative; overflow: hidden;">
                <div class="mini-progress-indicator" style="position: absolute; height: 100%; background: #ffeb3b; left: 0%; width: 0%;"></div>
            </div>
            <label style="margin-bottom: 5px; font-size: 13px; display: block;">产品名称:</label>
            <input type="text" class="product-name" maxlength="${adUtils.MAX_PRODUCT_NAME_LENGTH}" style="width: 100%; margin-bottom: 10px; padding: 8px; color: #000; background: #fff; border: 1px solid #ccc; border-radius: 4px; font-size: 13px; box-sizing: border-box;">
            <label style="margin-bottom: 5px; font-size: 13px; display: block;">广告内容:</label>
            <textarea class="ad-content-textarea" maxlength="${adUtils.MAX_AD_CONTENT_LENGTH}" style="width: 100%; height: 60px; padding: 8px; color: #000; background: #fff; border: 1px solid #ccc; border-radius: 4px; font-size: 13px; box-sizing: border-box; resize: vertical;"></textarea>
        `;
        const startDisplay = /** @type {HTMLElement} */ (segment.querySelector('.start-time-display'));
        const endDisplay = /** @type {HTMLElement} */ (segment.querySelector('.end-time-display'));
        const productNameInput = /** @type {HTMLInputElement} */ (segment.querySelector('.product-name'));
        const adContentTextarea = /** @type {HTMLTextAreaElement} */ (segment.querySelector('.ad-content-textarea'));
        startDisplay.textContent = secondsToTime(startTimeSeconds);
        endDisplay.textContent = secondsToTime(endTimeSeconds);
        productNameInput.value = typeof ad.product_name === 'string' ? ad.product_name : '';
        adContentTextarea.value = typeof ad.ad_content === 'string' ? ad.ad_content : '';

        const updateMiniProgress = () => {
            const video = getVideoElement();
            if (!video || !video.duration || isNaN(video.duration) || video.duration <= 0) return;
            const duration = video.duration;
            const startAttr = segment.getAttribute('data-start-seconds');
            const endAttr = segment.getAttribute('data-end-seconds');
            const indicator = /** @type {HTMLElement | null} */ (segment.querySelector('.mini-progress-indicator'));
            if (!indicator) return;
            const start = (startAttr && !isNaN(parseFloat(startAttr))) ? parseFloat(startAttr) : null;
            const end = (endAttr && !isNaN(parseFloat(endAttr))) ? parseFloat(endAttr) : null;
            if (start !== null && end !== null && end > start) {
                const leftPercent = (start / duration) * 100;
                const widthPercent = ((end - start) / duration) * 100;
                indicator.style.left = `${Math.max(0, leftPercent)}%`;
                indicator.style.width = `${Math.max(0, Math.min(100 - leftPercent, widthPercent))}%`;
            } else {
                indicator.style.left = '0%';
                indicator.style.width = '0%';
            }
        };

        updateMiniProgress();
        const observer = new MutationObserver(mutations => {
            if (mutations.some(m => m.attributeName === 'data-start-seconds' || m.attributeName === 'data-end-seconds')) {
                updateMiniProgress();
            }
        });
        observer.observe(segment, { attributes: true, attributeFilter: ['data-start-seconds', 'data-end-seconds'] });
        const videoElem = getVideoElement();
        if (videoElem) {
            if (videoElem.readyState >= 1) updateMiniProgress();
            else videoElem.addEventListener('loadedmetadata', updateMiniProgress, { once: true });
        }

        const sortSegmentsVisually = () => {
            const segments = Array.from(adSegmentsContainer.children).filter(el => el.classList.contains('ad-segment'));
            segments.sort((a, b) => {
                const timeA = parseFloat(/** @type {HTMLElement} */ (a).dataset.sortTime || 'Infinity');
                const timeB = parseFloat(/** @type {HTMLElement} */ (b).dataset.sortTime || 'Infinity');
                return timeA - timeB;
            });
            segments.forEach(seg => adSegmentsContainer.appendChild(seg));
        };

        adSegmentsContainer.appendChild(segment);
        sortSegmentsVisually();

        segment.querySelector('.remove-segment').addEventListener('click', () => {
            if (targetSegmentElement === segment) cancelTimeSelectionMode();
            segment.remove();
            observer.disconnect();
            const currentVideo = getVideoElement();
            if (currentVideo) currentVideo.removeEventListener('loadedmetadata', updateMiniProgress);
            checkEmptyState();
        });
        segment.querySelector('.set-start-time').addEventListener('click', event => {
            enterTimeSelectionMode(segment, 'start', event.currentTarget);
        });
        segment.querySelector('.set-end-time').addEventListener('click', event => {
            enterTimeSelectionMode(segment, 'end', event.currentTarget);
        });
        checkEmptyState();
    }

    function checkEmptyState() {
        const segmentCount = adSegmentsContainer.children.length;
        emptyStateDiv.style.display = segmentCount === 0 ? 'block' : 'none';
    }

    const initialAds = (currentAdsData && Array.isArray(currentAdsData.ads) ? currentAdsData.ads : [])
        .map(ad => ({
            start_time: !isNaN(parseFloat(ad.start_time)) ? parseFloat(ad.start_time) : null,
            end_time: !isNaN(parseFloat(ad.end_time)) ? parseFloat(ad.end_time) : null,
            product_name: typeof ad.product_name === 'string' ? ad.product_name : '',
            ad_content: typeof ad.ad_content === 'string' ? ad.ad_content : ''
        }));
    initialAds.forEach(ad => addAdSegment(ad));
    checkEmptyState();

    popup.querySelector('#add-segment').addEventListener('click', () => addAdSegment());
    popup.querySelector('#close-correction-popup').addEventListener('click', () => {
        cancelTimeSelectionMode();
        closePopup(popup);
    });

    async function submitCorrection(adsData, message, model, allowUnchanged = false) {
        cancelTimeSelectionMode();
        const video = getVideoElement();
        const duration = video ? video.duration : NaN;
        let validated;
        try {
            validated = adUtils.validateAdsPayload(adsData, duration);
        } catch (error) {
            showPopup('提交失败：' + error.message);
            return;
        }
        if (!allowUnchanged && JSON.stringify(validated) === JSON.stringify(currentAdsData)) {
            const submitButton = /** @type {HTMLButtonElement | null} */ (popup.querySelector('#submit-button'));
            if (submitButton) {
                submitButton.disabled = false;
                submitButton.textContent = '提交';
            }
            showPopup('数据无变化');
            return;
        }
        try {
            await saveLocalAdCache(cid, validated, model);
            showPopup(message);
            styleLog('Bilibili AI Skip: Local correction saved.');
            closePopup(popup);
            showPopup('页面将在3秒后刷新...');
            setTimeout(() => location.reload(), 3000);
        } catch (error) {
            showPopup('提交失败：' + error.message);
            console.info('Bilibili AI Skip: Submission failed:', error);
        }
    }

    popup.querySelector('#ai-re-recog').addEventListener('click', async () => {
        if (!window.confirm('您确定使用 AI 重新识别广告吗？这将覆盖之前的记录。')) {
            showPopup('取消提交');
            return;
        }
        const contextGen = activeGeneration;
        const contextBid = bid;
        const contextPid = pid;
        const isSameContext = () => contextGen === activeGeneration && contextBid === bid && contextPid === pid;
        let analysisPopup = null;
        try {
            for (const key of ['apiKey', 'apiURL', 'apiModel']) {
                if (!settings[key]) {
                    popups.others.push(showPopup(`Please set ${key} in extension settings`));
                    return;
                }
            }
            if (banModels.includes(settings.apiModel)) {
                showPopup(`禁用 ${settings.apiModel} 模型，效果太差`);
                return;
            }

            const identity = getVideoIdentity();
            const viewData = await fetchJsonWithTimeout(
                `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(identity.bvid)}`,
                { credentials: 'include' }, 15000, currentAbortController?.signal
            );
            if (viewData.code !== 0 || !viewData.data) throw new Error(viewData.message || '获取视频信息失败');
            const aid = viewData.data.aid;
            const pageNumber = identity.pvid && Number.isInteger(Number(identity.pvid)) ? Number(identity.pvid) - 1 : 0;
            const cidForVideo = viewData.data.pages?.[pageNumber]?.cid || viewData.data.cid;
            const title = viewData.data.title || document.title;
            if (!aid || !cidForVideo) throw new Error('获取视频信息失败');
            if (!isSameContext()) return;

            popups.others.push(showPopup('重新获取视频字幕/音频缓存...'));
            const subtitle = await getReRecognitionSubtitle(aid, cidForVideo, title, currentAbortController?.signal);
            if (!isSameContext()) return;

            const currentVideo = getVideoElement();
            const duration = currentVideo ? currentVideo.duration : NaN;
            analysisPopup = showPopup(`使用 ${settings.apiModel} 重新分析中...`, 1);
            popups.ai = analysisPopup;
            popups.others.push(analysisPopup);

            let aiResponse = null;
            for (let i = 0; i < 3; i++) {
                if (!isSameContext()) return;
                const data = await callOpenAI(subtitle, null);
                if (!isSameContext()) return;
                aiResponse = data?.choices?.[0]?.message?.content;
                if (typeof aiResponse === 'string' && aiResponse.trim()) break;
                showPopup('Re-fetch AI.');
            }
            if (!aiResponse) {
                showPopup('AI 解析失败.');
                return;
            }
            const resultAD = adUtils.parseAdsResponse(aiResponse, duration);
            if (!isSameContext()) return;
            await submitCorrection(resultAD, '重新识别已完成.', settings.apiModel, true);
        } catch (error) {
            if (isSameContext()) showPopup('重新识别失败: ' + (error?.message || String(error)));
            styleLog('AI re-recognition error: ' + (error?.message || String(error)));
        } finally {
            if (analysisPopup) closePopup(analysisPopup);
        }
    });

    popup.querySelector('#confirm-no-ads').addEventListener('click', () => {
        if (window.confirm('您确定这个视频没有广告内容吗？这将覆盖之前的记录。')) {
            submitCorrection({ ads: [], msg: '未识别到广告' }, '已提交', 'artificial');
        } else {
            showPopup('取消提交');
        }
    });

    popup.querySelector('#submit-button').addEventListener('click', async () => {
        cancelTimeSelectionMode();
        const video = getVideoElement();
        const duration = video ? video.duration : NaN;
        if (!Number.isFinite(duration) || duration <= 0) {
            showPopup('提交失败：视频时长无效');
            return;
        }
        const segments = Array.from(adSegmentsContainer.querySelectorAll('.ad-segment'));
        const entries = [];
        let validationError = null;
        /** @type {HTMLElement | null} */
        let firstErrorElement = null;

        const fail = (message, element) => {
            validationError = message;
            if (element && !firstErrorElement) firstErrorElement = element;
            if (element?.style) element.style.borderColor = 'red';
            if (element?.closest) {
                const errorSegment = element.closest('.ad-segment');
                if (errorSegment) {
                    errorSegment.style.transition = 'outline 0.1s ease-in-out';
                    errorSegment.style.outline = '2px solid red';
                    setTimeout(() => { errorSegment.style.outline = 'none'; }, 2000);
                }
            }
        };

        if (segments.length > adUtils.MAX_ADS) {
            fail(`片段数量超过上限 ${adUtils.MAX_ADS}`);
        }

        for (const segment of segments) {
            if (validationError) break;
            const startTimeStr = segment.getAttribute('data-start-seconds');
            const endTimeStr = segment.getAttribute('data-end-seconds');
            const productNameInput = /** @type {HTMLInputElement} */ (segment.querySelector('.product-name'));
            const adContentTextarea = /** @type {HTMLTextAreaElement} */ (segment.querySelector('.ad-content-textarea'));
            const startTimeDisplay = /** @type {HTMLElement} */ (segment.querySelector('.start-time-display'));
            const endTimeDisplay = /** @type {HTMLElement} */ (segment.querySelector('.end-time-display'));

            startTimeDisplay.style.borderColor = 'transparent';
            endTimeDisplay.style.borderColor = 'transparent';
            productNameInput.style.borderColor = '';
            adContentTextarea.style.borderColor = '';

            const startTime = (startTimeStr && !isNaN(parseFloat(startTimeStr))) ? parseFloat(startTimeStr) : null;
            const endTime = (endTimeStr && !isNaN(parseFloat(endTimeStr))) ? parseFloat(endTimeStr) : null;
            const productName = productNameInput.value.trim();
            const adContent = adContentTextarea.value.trim();

            if (startTime === null) { fail('存在未设置的开始时间', startTimeDisplay); break; }
            if (endTime === null) { fail('存在未设置的结束时间', endTimeDisplay); break; }
            if (startTime < 0 || endTime > duration + 0.05) { fail('时间超出视频时长范围', startTimeDisplay); break; }
            if (startTime >= endTime) { fail('开始时间必须早于结束时间', startTimeDisplay); endTimeDisplay.style.borderColor = 'red'; break; }
            if (!productName) { fail('产品名称不能为空', productNameInput); break; }
            if (productName.length > adUtils.MAX_PRODUCT_NAME_LENGTH) { fail('产品名称过长', productNameInput); break; }
            if (!adContent) { fail('广告内容不能为空', adContentTextarea); break; }
            if (adContent.length > adUtils.MAX_AD_CONTENT_LENGTH) { fail('广告内容过长', adContentTextarea); break; }
            entries.push({ startTime, endTime, productName, adContent, segment });
        }

        if (!validationError) {
            entries.sort((a, b) => a.startTime - b.startTime);
            for (let i = 1; i < entries.length; i++) {
                if (entries[i].startTime < entries[i - 1].endTime) {
                    fail('片段重叠：开始时间早于上一个片段的结束时间', entries[i].segment.querySelector('.start-time-display'));
                    /** @type {HTMLElement} */ (entries[i - 1].segment.querySelector('.end-time-display')).style.borderColor = 'orange';
                    break;
                }
            }
        }

        if (validationError) {
            showPopup('提交失败：' + validationError);
            styleLog('Bilibili AI Skip: Validation failed - ' + validationError);
            const errorElement = /** @type {HTMLElement | null} */ (/** @type {unknown} */ (firstErrorElement));
            if (errorElement && typeof errorElement.focus === 'function') errorElement.focus();
            return;
        }

        const ads = entries.map(entry => ({
            start_time: entry.startTime.toFixed(2),
            end_time: entry.endTime.toFixed(2),
            product_name: entry.productName,
            ad_content: entry.adContent
        }));
        const mergedAds = [];
        let currentAd = null;
        const mergeThreshold = 1.0;
        for (const ad of ads) {
            const adStart = parseFloat(ad.start_time);
            const adEnd = parseFloat(ad.end_time);
            if (!currentAd) {
                currentAd = { ...ad, start_time: adStart, end_time: adEnd };
            } else if (adStart <= currentAd.end_time + mergeThreshold) {
                currentAd.end_time = Math.max(currentAd.end_time, adEnd);
                currentAd.product_name = `${currentAd.product_name} | ${ad.product_name}`;
                currentAd.ad_content = `${currentAd.ad_content}\n---\n${ad.ad_content}`;
            } else {
                mergedAds.push({
                    ...currentAd,
                    start_time: currentAd.start_time.toFixed(2),
                    end_time: currentAd.end_time.toFixed(2)
                });
                currentAd = { ...ad, start_time: adStart, end_time: adEnd };
            }
        }
        if (currentAd) {
            mergedAds.push({
                ...currentAd,
                start_time: currentAd.start_time.toFixed(2),
                end_time: currentAd.end_time.toFixed(2)
            });
        }

        let correctedAdsData;
        try {
            correctedAdsData = adUtils.validateAdsPayload({
                ads: mergedAds,
                msg: mergedAds.length > 0 ? '识别到广告' : '未识别到广告'
            }, duration);
        } catch (error) {
            showPopup('提交失败：' + error.message);
            return;
        }

        const submitButton = /** @type {HTMLButtonElement | null} */ (popup.querySelector('#submit-button'));
        if (submitButton) submitButton.disabled = true;
        if (submitButton) submitButton.textContent = '提交中...';
        try {
            if (window.confirm('确定提交？这将覆盖之前的记录。')) {
                await submitCorrection(correctedAdsData, '纠错提交成功！', 'artificial');
            } else {
                showPopup('取消提交');
                if (submitButton) submitButton.disabled = false;
                if (submitButton) submitButton.textContent = '提交';
            }
        } catch (error) {
            if (submitButton) submitButton.disabled = false;
            if (submitButton) submitButton.textContent = '提交';
        }
    });
}

const adjustPopupPositions = () => {
    /** @type {NodeListOf<HTMLElement>} */
    const popupElements = document.querySelectorAll('.popup');
    popupElements.forEach((el, i, arr) => {
        el.style.bottom = `${100 + (arr.length - i - 1) * (el.offsetHeight + 10)}px`;
    });
};

const getTime = seconds => {
    if (!Number.isFinite(seconds) || seconds < 0) return '00:00:00';
    const pad = n => n.toString().padStart(2, '0');
    return [
        Math.floor(seconds / 3600),
        Math.floor(seconds % 3600 / 60),
        Math.floor(seconds % 60)
    ].map(pad).join(':');
};

async function submitTranscriptionTask(audioURL, model) {
    const requestBody = {
        model,
        input: { file_urls: [audioURL] },
        parameters: { channel_id: [0] }
    };
    if (model === 'paraformer-v2') {
        requestBody.parameters.language_hints = ['zh', 'en', 'ja', 'yue', 'ko', 'de', 'fr', 'ru'];
    }
    const data = await sendRuntimeMessage({
        action: 'fetchDashScope',
        url: settings.aliApiURL,
        method: 'POST',
        apiKey: settings.aliApiKey,
        ossResourceResolve: audioURL.startsWith('oss://'),
        body: requestBody
    }, 60000);
    const taskId = data?.output?.task_id;
    if (typeof taskId !== 'string' || !taskId) throw new Error('提交音频任务失败：缺少任务 ID');
    return taskId;
}

async function uploadAudioToDashScope(audioURLs, model) {
    const data = await sendRuntimeMessage({
        action: 'uploadDashScopeTemp',
        audioUrls: audioURLs,
        apiKey: settings.aliApiKey,
        model
    }, 360000);
    if (typeof data !== 'string' || !data.startsWith('oss://')) throw new Error('DashScope 临时上传返回无效地址');
    return data;
}

async function waitForTaskCompletion(taskId, model, gen) {
    const deadline = Date.now() + TASK_POLL_TIMEOUT_MS;
    while (isCurrent(gen)) {
        if (Date.now() >= deadline) throw new Error('音频解析等待超时');
        const response = await sendRuntimeMessage({
            action: 'fetchDashScope',
            url: `${settings.aliTaskURL}${encodeURIComponent(taskId)}`,
            method: 'GET',
            apiKey: settings.aliApiKey
        }, 30000);
        if (!isCurrent(gen)) throw cancelledError();
        const taskOutput = response?.output;
        const status = taskOutput?.task_status;
        styleLog('Task status: ' + status);

        switch (status) {
            case 'SUCCEEDED': {
                showPopup('音频解析成功.');
                closePopup(popups.task);
                if (!Array.isArray(taskOutput.results)) throw new Error('音频解析结果格式无效');
                return taskOutput.results;
            }
            case 'FAILED': {
                showPopup('音频解析失败.');
                closePopup(popups.task);
                const reason = response?.error?.message || taskOutput?.message || 'Unknown error';
                throw new Error(`Task failed: ${reason}`);
            }
            case 'RUNNING':
            case 'PENDING':
                if (!popups.task) {
                    popups.task = showPopup('音频解析中...', 1);
                    popups.others.push(popups.task);
                }
                if (!await abortableDelay(TASK_POLL_INTERVAL_MS, gen)) throw cancelledError();
                break;
            default:
                showPopup('音频解析遇到未知错误.');
                throw new Error(`Unknown task status: ${status || 'missing'}`);
        }
    }
    throw cancelledError();
}

async function fetchTranscription(transcriptionURL, signal = null) {
    let url;
    try {
        url = new URL(transcriptionURL);
    } catch {
        throw new Error('转写结果地址无效');
    }
    if (url.protocol !== 'https:') throw new Error('转写结果地址必须使用 HTTPS');
    const response = await fetchWithTimeout(url.href, {}, 15000, signal);
    if (!response.ok) throw new Error(`Failed to fetch transcription: ${response.status}`);
    const text = await response.text();
    if (text.length > 20 * 1024 * 1024) throw new Error('转写结果过大');
    return text;
}

function generateSubtitle(transcription) {
    let parsed;
    try {
        parsed = JSON.parse(transcription);
    } catch {
        throw new Error('转写结果 JSON 解析失败');
    }
    const sentences = parsed?.transcripts?.[0]?.sentences;
    if (!Array.isArray(sentences)) throw new Error('转写结果格式无效');
    let subtitle = '';
    for (const sentence of sentences) {
        const from = Number(sentence.begin_time) / 1000;
        const to = Number(sentence.end_time) / 1000;
        if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error('转写时间格式无效');
        subtitle += `${from.toFixed(2)} --> ${to.toFixed(2)}\n${String(sentence.text ?? '')}\n`;
    }
    return subtitle;
}

function correctButton(cid, data, bidValue, pidValue) {
    const identity = getVideoIdentity();
    if (bidValue !== identity.bvid || pidValue !== identity.pvid) return;
    if (!data || !Array.isArray(data.ads)) return;

    document.getElementById('bilibili-ai-skip-correct')?.remove();
    const adLength = data.ads.length;
    const adTime = data.ads.reduce((sum, ad) => sum + (Number(ad.end_time) - Number(ad.start_time)), 0);
    const iconUse = Math.max(adLength < 3 ? adLength : 3, adTime === 0 ? 0 : adTime <= 45 ? 1 : adTime <= 90 ? 2 : 3);

    const playerRight = document.querySelector('.bpx-player-control-bottom-right');
    if (!playerRight) return;
    const correct = document.createElement('div');
    correct.id = 'bilibili-ai-skip-correct';
    correct.style.width = 'auto';
    correct.style.height = '22px';
    correct.style.marginRight = '20px';

    const inner = document.createElement('div');
    inner.className = 'bpx-player-ctrl-quality-result';
    const img = document.createElement('img');
    img.src = chrome.runtime.getURL(`icons/icon48_red_${iconUse}.png`);
    img.alt = 'icon';
    img.style.width = '22px';
    img.style.height = '22px';
    img.style.bottom = `${6 - iconUse}px`;
    const label = document.createElement('span');
    label.style.color = 'hsla(0,0%,100%,.8)';
    label.textContent = '纠错  ';
    inner.append(img, label);
    correct.appendChild(inner);
    correct.addEventListener('click', () => showCorrectionPopup(cid, data));
    playerRight.prepend(correct);
}

function styleLog(msg) {
    console.info('%c Bilibili AI Skip %c ' + msg + ' ', 'padding: 2px 6px; border-radius: 3px 0 0 3px; color: #fff; background: #a19cef; font-weight: bold;', 'padding: 2px 6px; border-radius: 0 3px 3px 0; color: #fff; background: #FF6699; font-weight: bold;');
}

})();
