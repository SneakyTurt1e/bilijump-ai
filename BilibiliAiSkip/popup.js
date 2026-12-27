document.addEventListener('DOMContentLoaded', () => {
    const shared = globalThis.BilibiliAiSkipShared;
    const keys = ['autoJump', 'enabled', 'tagFilter', 'apiKey', 'apiURL', 'apiModel', 'audioEnabled', 'autoAudio', 'aliApiKey'];
    const configKeys = [...keys, 'aliApiURL', 'aliTaskURL'];
    /** @param {string} id @returns {HTMLInputElement} */
    const inputById = id => /** @type {HTMLInputElement} */ (document.getElementById(id));
    const apiURLInput = inputById('apiURL');
    const apiURLDrop = document.getElementById('apiURLDropdown');
    const apiKeyInput = inputById('apiKey');
    const apiKeyDrop = document.getElementById('apiKeyDropdown');
    const apiAccessStatus = document.getElementById('apiAccessStatus');
    const status = document.getElementById('status');
    let historyEntries = [];
    let statusTimer = null;

    const storageGet = (area, query) => new Promise((resolve, reject) => {
        chrome.storage[area].get(query, result => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
                return;
            }
            resolve(result || {});
        });
    });

    const storageSet = (area, value) => new Promise((resolve, reject) => {
        chrome.storage[area].set(value, () => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
                return;
            }
            resolve();
        });
    });

    const showStatus = (message, isError = false) => {
        status.textContent = message;
        status.classList.toggle('error', isError);
        status.classList.add('show');
        if (statusTimer) clearTimeout(statusTimer);
        statusTimer = setTimeout(() => {
            status.classList.remove('show', 'error');
            status.textContent = '';
        }, isError ? 4000 : 1000);
    };

    const readSettings = () => Object.fromEntries(keys.map(key => {
        const element = inputById(key);
        return [key, element.type === 'checkbox' ? element.checked : element.value.trim()];
    }));

    let saveQueued = false;
    let saveChain = Promise.resolve();

    const persistSettings = async settings => {
        const [localStored, syncStored] = await Promise.all([
            storageGet('local', ['apiHistory']),
            storageGet('sync', ['config'])
        ]);
        const history = shared.normalizeApiHistory(localStored.apiHistory);
        const updatedHistory = shared.normalizeApiHistory([
            ...history,
            {url: settings.apiURL, model: settings.apiModel}
        ]);
        const storedConfig = syncStored.config && typeof syncStored.config === 'object' && !Array.isArray(syncStored.config)
            ? syncStored.config
            : {};
        // 只保留已知设置键，避免把旧版本或异常数据中的无关字段写回 sync。
        const previousConfig = Object.fromEntries(
            configKeys.filter(key => storedConfig[key] !== undefined).map(key => [key, storedConfig[key]])
        );
        // 设置与 API Key 保存在浏览器同步存储；接口历史仍只写本机。
        await storageSet('sync', {config: {...previousConfig, ...settings}});
        await storageSet('local', {apiHistory: updatedHistory});
        historyEntries = updatedHistory;
        try {
            chrome.action.setIcon(
                {path: settings.enabled ? 'icons/icon48_red_3.png' : 'icons/icon48_blue.png'},
                () => void chrome.runtime.lastError
            );
        } catch {
            // Icon updates are best-effort and must not lose saved settings.
        }
    };

    const markDirty = () => {
        saveQueued = true;
    };

    const flushSave = () => {
        if (!saveQueued) return saveChain;
        saveQueued = false;
        saveChain = saveChain.then(async () => {
            await persistSettings(readSettings());
            showStatus('Saved');
        }).catch(error => {
            saveQueued = true;
            showStatus(`保存失败: ${error.message}`, true);
        });
        return saveChain;
    };

    const queueAndFlush = () => {
        saveQueued = true;
        void flushSave();
    };

    const updateApiAccessStatus = () => {
        const origin = shared.getApiOrigin(apiURLInput.value);
        if (!origin) {
            apiAccessStatus.textContent = '请输入有效的 HTTPS API URL，或本机 HTTP 地址';
            return;
        }

        chrome.permissions.contains({origins: [origin]}, granted => {
            if (chrome.runtime.lastError) {
                apiAccessStatus.textContent = `权限状态读取失败: ${chrome.runtime.lastError.message}`;
                return;
            }
            if (origin === shared.getApiOrigin(apiURLInput.value)) {
                apiAccessStatus.textContent = granted ? `已授权 ${origin}` : `尚未授权 ${origin}`;
            }
        });
    };

    const renderHistory = () => {
        apiKeyDrop.replaceChildren();
        const entries = historyEntries.slice().reverse();
        if (!entries.length) {
            apiKeyDrop.style.display = 'none';
            return;
        }

        entries.forEach(entry => {
            const row = document.createElement('div');
            row.className = 'dropdown-option';
            row.style.cssText = 'display: flex; align-items: center; padding: 5px 10px; gap: 10px;';

            const host = document.createElement('span');
            host.style.cssText = 'flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500;';
            host.textContent = shared.getApiHost(entry.url);

            const model = document.createElement('small');
            model.style.cssText = 'color: #aaa; font-family: monospace; white-space: nowrap; flex-shrink: 0;';
            model.textContent = entry.model;

            const deleteButton = document.createElement('span');
            deleteButton.className = 'delete-btn';
            deleteButton.style.cssText = 'color: #999; cursor: pointer; font-size: 18px; line-height: 1; flex-shrink: 0;';
            deleteButton.title = '删除';
            deleteButton.textContent = '×';

            row.append(host, model, deleteButton);
            row.addEventListener('click', async event => {
                event.stopPropagation();
                if (event.target === deleteButton) {
                    historyEntries = historyEntries.filter(item =>
                        !(item.url === entry.url && item.model === entry.model));
                    try {
                        await storageSet('local', {apiHistory: historyEntries});
                    } catch (error) {
                        showStatus(`删除失败: ${error.message}`, true);
                        return;
                    }
                    renderHistory();
                    return;
                }

                apiURLInput.value = entry.url;
                inputById('apiModel').value = entry.model;
                apiKeyInput.value = '';
                apiKeyDrop.style.display = 'none';
                updateApiAccessStatus();
                queueAndFlush();
                showStatus('已填入历史地址，请重新输入 API Key');
            });
            apiKeyDrop.appendChild(row);
        });
        apiKeyDrop.style.display = 'block';
    };

    const init = async () => {
        try {
            const [synced, localData] = await Promise.all([
                storageGet('sync', ['config']),
                storageGet('local', ['config', 'apiHistory', ...keys])
            ]);
            const syncConfig = synced.config && typeof synced.config === 'object' && !Array.isArray(synced.config) &&
                Object.keys(synced.config).length > 0
                ? synced.config
                : null;
            const localConfig = localData.config && typeof localData.config === 'object' && !Array.isArray(localData.config)
                ? localData.config
                : {};
            // 后台迁移完成前，回退读取 v2.3.32 留在 local 的设置，避免升级后短暂显示空值。
            const source = syncConfig || localConfig;
            keys.forEach(key => {
                const element = inputById(key);
                const legacyLocalValue = syncConfig ? undefined : localData[key];
                const value = source[key] ?? legacyLocalValue ?? (element.type === 'checkbox' ? false : '');
                if (element.type === 'checkbox') {
                    element.checked = Boolean(value);
                } else {
                    element.value = value === undefined || value === null ? '' : String(value);
                }
                // 文本输入只标记脏状态，失焦/变更或关闭弹窗时再写一次 sync，避免输入过程频繁触发同步写入配额。
                element.addEventListener('input', markDirty);
                element.addEventListener('change', queueAndFlush);
            });
            const rawHistory = localData.apiHistory;
            historyEntries = shared.normalizeApiHistory(rawHistory);
            if (rawHistory !== undefined && !Array.isArray(rawHistory)) {
                try {
                    await storageSet('local', {apiHistory: historyEntries});
                } catch {
                    // A later save retries writing the sanitized history.
                }
            }
            updateApiAccessStatus();
        } catch (error) {
            showStatus(`读取设置失败: ${error.message}`, true);
        }
    };

    document.getElementById('grantApiAccess').addEventListener('click', () => {
        const origin = shared.getApiOrigin(apiURLInput.value);
        if (!origin) {
            apiAccessStatus.textContent = '请输入有效的 HTTPS API URL，或本机 HTTP 地址';
            return;
        }

        chrome.permissions.request({origins: [origin]}, granted => {
            if (origin !== shared.getApiOrigin(apiURLInput.value)) return;
            if (chrome.runtime.lastError) {
                apiAccessStatus.textContent = `授权失败: ${chrome.runtime.lastError.message}`;
            } else if (granted) {
                apiAccessStatus.textContent = `已授权 ${origin}，正在刷新视频页面`;
                chrome.runtime.sendMessage({action: 'reloadApiSourceTab', origin}, () => void chrome.runtime.lastError);
            } else {
                apiAccessStatus.textContent = `未授予 ${origin}`;
            }
        });
    });

    apiURLInput.addEventListener('click', event => {
        apiURLDrop.style.display = 'block';
        apiKeyDrop.style.display = 'none';
        event.stopPropagation();
    });
    apiURLInput.addEventListener('input', updateApiAccessStatus);

    apiURLDrop.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target || target.closest('a')) return;
        const option = target.closest('.dropdown-option');
        if (!option) return;

        apiURLInput.value = /** @type {HTMLElement} */ (option).dataset.value || '';
        apiKeyInput.value = '';
        inputById('apiModel').value = '';

        apiURLDrop.style.display = 'none';
        updateApiAccessStatus();
        queueAndFlush();
    });

    apiKeyInput.addEventListener('click', async event => {
        event.stopPropagation();
        apiURLDrop.style.display = 'none';
        try {
            const stored = await storageGet('local', ['apiHistory']);
            historyEntries = shared.normalizeApiHistory(stored.apiHistory);
            renderHistory();
        } catch (error) {
            showStatus(`读取历史失败: ${error.message}`, true);
        }
    });

    document.addEventListener('click', event => {
        const target = event.target instanceof Node ? event.target : null;
        if (!target) return;
        if (!apiURLInput.contains(target) && !apiURLDrop.contains(target)) apiURLDrop.style.display = 'none';
        if (!apiKeyInput.contains(target) && !apiKeyDrop.contains(target)) apiKeyDrop.style.display = 'none';
    });

    window.addEventListener('pagehide', () => void flushSave());
    window.addEventListener('beforeunload', () => void flushSave());
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') void flushSave();
    });

    void init();
});
