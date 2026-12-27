(function (root) {
  'use strict';

  const MAX_ADS = 100;
  const MAX_PRODUCT_NAME_LENGTH = 200;
  const MAX_AD_CONTENT_LENGTH = 4000;
  const MAX_MSG_LENGTH = 500;

  function requireString(value, field, maxLength) {
    if (typeof value !== 'string') {
      throw new Error(`${field} 必须是字符串`);
    }
    const text = value.trim();
    if (!text) throw new Error(`${field} 不能为空`);
    if (text.length > maxLength) throw new Error(`${field} 过长`);
    return text;
  }

  function parseTime(value, field, duration) {
    const isNumeric = typeof value === 'number' ||
      (typeof value === 'string' && value.trim() !== '');
    if (!isNumeric) throw new Error(`${field} 必须是数字`);
    const seconds = Number(value);
    if (!Number.isFinite(seconds)) throw new Error(`${field} 不是有限数字`);
    if (seconds < 0 || seconds > duration) {
      throw new Error(`${field} 超出视频时长范围`);
    }
    return seconds;
  }

  function validateAdsPayload(payload, duration) {
    const videoDuration = Number(duration);
    if (!Number.isFinite(videoDuration) || videoDuration <= 0) {
      throw new Error('视频时长无效');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('广告数据必须是对象');
    }
    if (!Array.isArray(payload.ads)) {
      throw new Error('ads 必须是数组');
    }
    if (payload.ads.length > MAX_ADS) {
      throw new Error(`广告片段数量超过上限 ${MAX_ADS}`);
    }
    if (payload.msg !== undefined && typeof payload.msg !== 'string') {
      throw new Error('msg 必须是字符串');
    }

    const ads = payload.ads.map((ad, index) => {
      if (!ad || typeof ad !== 'object' || Array.isArray(ad)) {
        throw new Error(`ads[${index}] 必须是对象`);
      }
      const startTime = parseTime(ad.start_time, `ads[${index}].start_time`, videoDuration);
      const endTime = parseTime(ad.end_time, `ads[${index}].end_time`, videoDuration);
      if (startTime >= endTime) {
        throw new Error(`ads[${index}] 的开始时间必须早于结束时间`);
      }
      return {
        start_time: startTime,
        end_time: endTime,
        product_name: requireString(ad.product_name, `ads[${index}].product_name`, MAX_PRODUCT_NAME_LENGTH),
        ad_content: requireString(ad.ad_content, `ads[${index}].ad_content`, MAX_AD_CONTENT_LENGTH)
      };
    });

    ads.sort((a, b) => a.start_time - b.start_time);
    for (let i = 1; i < ads.length; i++) {
      if (ads[i].start_time < ads[i - 1].end_time) {
        throw new Error('广告片段存在重叠');
      }
    }

    const msg = payload.msg === undefined
      ? (ads.length > 0 ? '识别到广告' : '未识别到广告')
      : requireString(payload.msg, 'msg', MAX_MSG_LENGTH);

    return { ads, msg };
  }

  function parseAdsResponse(text, duration) {
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('AI 返回内容为空');
    }
    const raw = text.trim();
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = (fence ? fence[1] : raw).trim();
    let parsed;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      throw new Error('AI 返回的 JSON 无法解析');
    }
    return validateAdsPayload(parsed, duration);
  }

  const api = {
    MAX_ADS,
    MAX_PRODUCT_NAME_LENGTH,
    MAX_AD_CONTENT_LENGTH,
    validateAdsPayload,
    parseAdsResponse
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    /** @type {any} */ (root).BilibiliAiSkipUtils = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
