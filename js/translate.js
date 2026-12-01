/* English → Traditional Chinese translation with chunking and IndexedDB caching. */

import { getTranslations, saveTranslations } from './db.js';
import { convertToTraditional } from './segment.js';
import { sha256Hex, sleep } from './utils.js';

const PROVIDER_KEY = 'page-between-translate-provider';
const MAX_CHUNK_CHARS = 420;
const CONCURRENCY = 2;
const REQUEST_GAP_MS = 140;

export class TranslationError extends Error {
  constructor(message, code = 'translate') {
    super(message);
    this.name = 'TranslationError';
    this.code = code;
  }
}

let activeProvider = localStorage.getItem(PROVIDER_KEY) || 'mymemory';
if (!['mymemory', 'google'].includes(activeProvider)) activeProvider = 'mymemory';

export function getTranslationProvider() {
  return activeProvider;
}

export function setTranslationProvider(provider) {
  activeProvider = provider === 'google' ? 'google' : 'mymemory';
  try {
    localStorage.setItem(PROVIDER_KEY, activeProvider);
  } catch {
    // Local storage may be unavailable in private mode.
  }
  return activeProvider;
}

function decodeEntities(value) {
  const text = String(value ?? '');
  if (!text.includes('&')) return text;
  try {
    const doc = new DOMParser().parseFromString(text, 'text/html');
    return doc.documentElement.textContent || text;
  } catch {
    return text;
  }
}

function splitText(text) {
  const value = String(text ?? '').trim();
  if (!value) return [];
  if (value.length <= MAX_CHUNK_CHARS) return [value];

  let sentences = [];
  if (globalThis.Intl?.Segmenter) {
    try {
      const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
      sentences = Array.from(segmenter.segment(value), (entry) => entry.segment);
    } catch {
      sentences = [];
    }
  }
  if (!sentences.length) {
    sentences = value.match(/[^.!?;\n]+[.!?;]?/g) || [value];
  }

  const chunks = [];
  let current = '';
  const flush = () => {
    const clean = current.trim();
    if (clean) chunks.push(clean);
    current = '';
  };

  for (const sentence of sentences) {
    if (sentence.length > MAX_CHUNK_CHARS) {
      flush();
      let rest = sentence;
      while (rest.length > MAX_CHUNK_CHARS) {
        let cut = rest.lastIndexOf(' ', MAX_CHUNK_CHARS);
        if (cut < MAX_CHUNK_CHARS * 0.55) cut = MAX_CHUNK_CHARS;
        const piece = rest.slice(0, cut).trim();
        if (piece) chunks.push(piece);
        rest = rest.slice(cut).trimStart();
      }
      current = rest;
      continue;
    }
    if (current && current.length + sentence.length > MAX_CHUNK_CHARS) flush();
    current += sentence;
  }
  flush();
  return chunks.length ? chunks : [value];
}

function joinTranslations(chunks) {
  return chunks
    .map((chunk) => String(chunk.translation || '').trim())
    .filter(Boolean)
    .join('')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

let lastRequestAt = 0;

async function waitForRequestGap(signal) {
  const remaining = REQUEST_GAP_MS - (Date.now() - lastRequestAt);
  if (remaining > 0) await sleep(remaining);
  if (signal?.aborted) throw new DOMException('翻譯已取消。', 'AbortError');
  lastRequestAt = Date.now();
}

async function fetchWithRetry(url, signal) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (signal?.aborted) throw new DOMException('翻譯已取消。', 'AbortError');
    try {
      await waitForRequestGap(signal);
      const response = await fetch(url, {
        method: 'GET',
        signal,
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (response.status === 429) {
        throw new TranslationError('翻譯服務暫時達到流量上限，請稍後再試。', 'rate-limit');
      }
      if (!response.ok) {
        throw new TranslationError(`翻譯服務回應 ${response.status}。`, 'http');
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (error?.name === 'AbortError') throw error;
      if (error instanceof TranslationError && error.code === 'rate-limit') throw error;
      if (attempt === 0) await sleep(700);
    }
  }
  throw lastError || new TranslationError('翻譯服務暫時無法連線。', 'network');
}

async function requestMyMemory(text, signal) {
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en%7Czh-TW`;
  const data = await fetchWithRetry(url, signal);
  if (data?.quotaFinished) {
    throw new TranslationError('MyMemory 今日額度已用完，可改用 Google 備援或稍後再試。', 'quota');
  }
  const details = String(data?.responseDetails || '');
  const translated = String(data?.responseData?.translatedText || '');
  if (!translated || /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(`${details} ${translated}`)) {
    throw new TranslationError(details || 'MyMemory 沒有回傳翻譯結果。', 'empty');
  }
  return decodeEntities(translated);
}

async function requestGoogle(text, signal) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-TW&dt=t&q=${encodeURIComponent(text)}`;
  const data = await fetchWithRetry(url, signal);
  const translated = Array.isArray(data?.[0])
    ? data[0].map((part) => part?.[0] || '').join('')
    : '';
  if (!translated) throw new TranslationError('Google 翻譯沒有回傳結果。', 'empty');
  return translated;
}

async function requestProvider(provider, text, signal) {
  return provider === 'google' ? requestGoogle(text, signal) : requestMyMemory(text, signal);
}

async function translateChunk(text, signal) {
  const primary = activeProvider;
  try {
    return await requestProvider(primary, text, signal);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    if (primary === 'mymemory' && !signal?.aborted) {
      try {
        return await requestProvider('google', text, signal);
      } catch (fallbackError) {
        if (fallbackError?.name === 'AbortError') throw fallbackError;
        throw new TranslationError(
          '翻譯服務暫時無法使用。已保留原文，稍後可再試；成功過的段落會留在快取。',
          'unavailable',
        );
      }
    }
    throw error;
  }
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, run);
  await Promise.all(runners);
  return results;
}

function makeChunk(text) {
  return { text, key: '', translation: '' };
}

export function isSectionTranslated(section) {
  if (!section) return false;
  if (section.translationStatus === 'done') return true;
  if (!section.blocks?.length) return true;
  return Boolean(section.titleTranslated)
    && section.blocks.every((block) => !block.text || Boolean(block.translation));
}

export async function translateSection(section, book, { onProgress, signal } = {}) {
  if (!section || !book) throw new TranslationError('缺少章節資料。', 'missing');
  if (book.language !== 'en' || book.translationMode === 'original') return section;
  if (isSectionTranslated(section)) return section;
  if (navigator.onLine === false) {
    throw new TranslationError('目前離線，無法翻譯新的段落；已快取的內容仍可閱讀。', 'offline');
  }

  const blockChunks = section.blocks.map((block) => splitText(block.text).map(makeChunk));
  const titleChunks = splitText(section.title).map(makeChunk);
  const allChunks = [...titleChunks, ...blockChunks.flat()];
  if (!allChunks.length) return section;

  const uniqueTexts = new Map();
  for (const chunk of allChunks) {
    if (!uniqueTexts.has(chunk.text)) uniqueTexts.set(chunk.text, chunk);
  }

  await Promise.all(
    [...uniqueTexts.values()].map(async (chunk) => {
      chunk.key = await sha256Hex(`v1|en|zh-TW|${chunk.text}`);
    }),
  );

  const keys = [...new Set([...uniqueTexts.values()].map((chunk) => chunk.key))];
  const cached = await getTranslations(keys);
  for (const chunk of uniqueTexts.values()) {
    const entry = cached.get(chunk.key);
    if (entry?.text) chunk.translation = entry.text;
  }

  const missingMap = new Map();
  for (const chunk of uniqueTexts.values()) {
    if (!chunk.translation) missingMap.set(chunk.key, chunk);
  }
  const missing = [...missingMap.values()];
  const totalChars = uniqueTexts.size
    ? [...uniqueTexts.values()].reduce((sum, chunk) => sum + chunk.text.length, 0)
    : 1;
  let doneChars = [...uniqueTexts.values()]
    .filter((chunk) => chunk.translation)
    .reduce((sum, chunk) => sum + chunk.text.length, 0);

  const emitProgress = () => {
    onProgress?.({
      doneChars,
      totalChars,
      percent: Math.min(100, Math.round((doneChars / totalChars) * 100)),
      cachedChunks: [...uniqueTexts.values()].filter((chunk) => chunk.translation).length,
      totalChunks: uniqueTexts.size,
    });
  };
  emitProgress();

  if (missing.length) {
    const provider = activeProvider;
    const entries = [];
    try {
      await mapLimit(missing, CONCURRENCY, async (chunk) => {
        if (signal?.aborted) throw new DOMException('翻譯已取消。', 'AbortError');
        let translated = await translateChunk(chunk.text, signal);
        try {
          translated = convertToTraditional(translated);
        } catch {
          // OpenCC is optional here; keep the provider output if conversion fails.
        }
        translated = translated.trim();
        chunk.translation = translated;
        entries.push({
          key: chunk.key,
          text: translated,
          sourceText: chunk.text,
          provider,
          target: 'zh-TW',
          createdAt: Date.now(),
        });
        doneChars += chunk.text.length;
        emitProgress();
      });
    } finally {
      // Persist whatever succeeded, even if a later chunk failed or the reader
      // navigated away. A retry then only requests the missing chunks.
      await saveTranslations(entries).catch(() => {});
    }
  }

  for (const chunk of uniqueTexts.values()) {
    for (const target of allChunks) {
      if (!target.translation && target.text === chunk.text) target.translation = chunk.translation;
    }
  }

  const translatedBlocks = section.blocks.map((block, index) => {
    const translated = joinTranslations(blockChunks[index]);
    return translated ? { ...block, translation: translated } : { ...block };
  });
  const translatedTitle = joinTranslations(titleChunks) || section.title;

  return {
    ...section,
    titleTranslated: translatedTitle,
    blocks: translatedBlocks,
    translationStatus: 'done',
    translationProvider: activeProvider,
    translatedAt: Date.now(),
  };
}
