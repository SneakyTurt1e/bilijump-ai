export {};

declare global {
  interface AdSegment {
    start_time: number;
    end_time: number;
    product_name: string;
    ad_content: string;
  }

  interface AdsPayload {
    ads: AdSegment[];
    msg: string;
  }

  interface BilibiliAiSkipUtilsApi {
    MAX_ADS: number;
    MAX_PRODUCT_NAME_LENGTH: number;
    MAX_AD_CONTENT_LENGTH: number;
    validateAdsPayload(payload: unknown, duration: number): AdsPayload;
    parseAdsResponse(text: string, duration: number): AdsPayload;
  }

  interface ApiHistoryEntry {
    url: string;
    model: string;
  }

  interface BilibiliAiSkipSharedApi {
    MAX_HISTORY_ENTRIES: number;
    MAX_AUDIO_CANDIDATES: number;
    BILIBILI_AUDIO_CDN_DOMAINS: readonly string[];
    parseHttpUrl(value: unknown): URL | null;
    getApiOrigin(value: unknown): string | null;
    getApiHost(value: unknown): string;
    normalizeApiHistory(raw: unknown): ApiHistoryEntry[];
    normalizeDashScopeEndpoint(value: unknown, method: unknown): {
      url: string;
      method: string;
      isSubmit: boolean;
    };
    isBilibiliAudioHost(hostname: unknown): boolean;
    normalizeBilibiliAudioUrls(values: unknown): string[];
    collectBilibiliAudioUrls(tracks: unknown): string[];
  }

  // Loaded as browser globals by content scripts and the popup.
  var BilibiliAiSkipUtils: BilibiliAiSkipUtilsApi;
  var BilibiliAiSkipShared: BilibiliAiSkipSharedApi;
  function importScripts(...urls: string[]): void;
}
