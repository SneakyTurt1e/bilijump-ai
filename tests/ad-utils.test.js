'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const adUtils = require('../BilibiliAiSkip/ad-utils.js');

const validAd = {
  start_time: 10,
  end_time: 20,
  product_name: '示例品牌',
  ad_content: '示例广告内容'
};

test('validateAdsPayload 保留合法数据并规范化文本与排序', () => {
  const result = adUtils.validateAdsPayload({
    msg: ' 识别到广告 ',
    ads: [
      { ...validAd, start_time: 30, end_time: 40 },
      { ...validAd, product_name: '  示例品牌  ', ad_content: '  示例广告内容  ' }
    ]
  }, 100);
  assert.equal(result.msg, '识别到广告');
  assert.deepEqual(result.ads[0], validAd);
  assert.equal(result.ads[1].start_time, 30);
});

test('validateAdsPayload 在 msg 省略时生成默认文案', () => {
  assert.equal(adUtils.validateAdsPayload({ ads: [] }, 100).msg, '未识别到广告');
  assert.equal(adUtils.validateAdsPayload({ ads: [validAd] }, 100).msg, '识别到广告');
});

test('validateAdsPayload 接受相邻片段和视频边界时间', () => {
  const result = adUtils.validateAdsPayload({
    ads: [
      { ...validAd, start_time: 0, end_time: 10 },
      { ...validAd, start_time: '10', end_time: '100.0' }
    ],
    msg: 'ok'
  }, 100);
  assert.equal(result.ads.length, 2);
  assert.equal(result.ads[1].end_time, 100);
});

test('validateAdsPayload 拒绝无效时长、结构、时间和文本', () => {
  assert.throws(() => adUtils.validateAdsPayload({ ads: [] }, 0), /视频时长无效/);
  assert.throws(() => adUtils.validateAdsPayload(null, 100), /必须是对象/);
  assert.throws(() => adUtils.validateAdsPayload({ ads: {} }, 100), /ads 必须是数组/);
  assert.throws(() => adUtils.validateAdsPayload({ ads: [null] }, 100), /必须是对象/);
  assert.throws(() => adUtils.validateAdsPayload({ ads: [{ ...validAd, start_time: '' }] }, 100), /必须是数字/);
  assert.throws(() => adUtils.validateAdsPayload({ ads: [{ ...validAd, start_time: 'abc' }] }, 100), /有限数字/);
  assert.throws(() => adUtils.validateAdsPayload({ ads: [{ ...validAd, start_time: -1 }] }, 100), /超出视频时长范围/);
  assert.throws(() => adUtils.validateAdsPayload({ ads: [{ ...validAd, end_time: 101 }] }, 100), /超出视频时长范围/);
  assert.throws(() => adUtils.validateAdsPayload({ ads: [{ ...validAd, start_time: 20, end_time: 20 }] }, 100), /开始时间必须早于结束时间/);
  assert.throws(() => adUtils.validateAdsPayload({ ads: [{ ...validAd, product_name: '   ' }] }, 100), /不能为空/);
  assert.throws(() => adUtils.validateAdsPayload({ ads: [{ ...validAd, ad_content: undefined }] }, 100), /必须是字符串/);
  assert.throws(() => adUtils.validateAdsPayload({ ads: [], msg: 123 }, 100), /msg 必须是字符串/);
  assert.throws(() => adUtils.validateAdsPayload({ ads: [], msg: '   ' }, 100), /不能为空/);
});

test('validateAdsPayload 拒绝重叠片段并限制数量和文本长度', () => {
  assert.throws(() => adUtils.validateAdsPayload({
    ads: [validAd, { ...validAd, start_time: 15, end_time: 25 }]
  }, 100), /存在重叠/);

  const ads = Array.from({ length: 101 }, (_, index) => ({
    ...validAd,
    start_time: index * 20,
    end_time: index * 20 + 10
  }));
  assert.throws(() => adUtils.validateAdsPayload({ ads }, 3000), /超过上限 100/);

  assert.throws(() => adUtils.validateAdsPayload({
    ads: [{ ...validAd, product_name: 'x'.repeat(adUtils.MAX_PRODUCT_NAME_LENGTH + 1) }]
  }, 100), /过长/);
  assert.throws(() => adUtils.validateAdsPayload({
    ads: [{ ...validAd, ad_content: 'x'.repeat(adUtils.MAX_AD_CONTENT_LENGTH + 1) }]
  }, 100), /过长/);
});

test('parseAdsResponse 解析纯 JSON 与代码块 JSON', () => {
  assert.deepEqual(
    adUtils.parseAdsResponse('{"ads":[],"msg":"没有广告"}', 100),
    { ads: [], msg: '没有广告' }
  );
  const fenced = '```json\n' + JSON.stringify({ ads: [validAd] }) + '\n```';
  assert.equal(adUtils.parseAdsResponse(fenced, 100).ads.length, 1);
});

test('parseAdsResponse 拒绝空内容、非法 JSON 与不合法数据', () => {
  assert.throws(() => adUtils.parseAdsResponse('  ', 100), /为空/);
  assert.throws(() => adUtils.parseAdsResponse('not json', 100), /无法解析/);
  assert.throws(() => adUtils.parseAdsResponse('{"ads":"nope"}', 100), /ads 必须是数组/);
});
