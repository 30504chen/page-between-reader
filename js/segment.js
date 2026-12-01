/* Language detection, OpenCC conversion, and hierarchical chapter segmentation. */

import { countChars, countCjk, countLatin, normalizeText, yieldToUI } from './utils.js';

const NUMBER_WORD = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty';
const PART_RE = new RegExp(`^(?:第\\s*[0-9零〇一二三四五六七八九十百千萬万两兩]+\\s*[篇部卷]|(?:part|book)\\s+(?:\\d+|[ivxlcdm]+|${NUMBER_WORD})\\b|(?:序章|序言|前言|引言|楔子|後記|尾声|尾聲|終章|终章|附錄|附录|目錄|目录|自序|推薦序|推荐序|導讀|导读|致謝|致谢|跋|prologue|epilogue|preface|foreword|introduction|afterword|appendix)(?:$|[\\s：:、.．-]))`, 'i');
const CHAPTER_RE = new RegExp(`^(?:第\\s*[0-9零〇一二三四五六七八九十百千萬万两兩]+\\s*[章回]|(?:chapter)\\s+(?:\\d+|[ivxlcdm]+|${NUMBER_WORD})\\b)`, 'i');
const SECTION_RE = /^(?:第\s*[0-9零〇一二三四五六七八九十百千萬万两兩]+\s*[節节]|(?:section|小節|小节)\s+(?:\d+|[ivxlcdm]+)\b|\d+(?:\.\d+){1,3}[\s、.．:：-]|[（(]?[一二三四五六七八九十]+[）)、.．]\s*\S)/i;

let twConverter = null;
let twpConverter = null;

// OpenCC handles 发/髮 contextually, but a few common words still come out
// with the hair radical. These are unambiguous verb/adjective uses of 發.
const TW_CORRECTIONS = [
  ['髮黴', '發黴'],
  ['髮酵', '發酵'],
  ['髮電', '發電'],
  ['髮現', '發現'],
  ['髮展', '發展'],
  ['髮生', '發生'],
  ['髮布', '發布'],
  ['髮音', '發音'],
  ['髮明', '發明'],
  ['髮行', '發行'],
  ['髮表', '發表'],
  ['髮射', '發射'],
  ['髮送', '發送'],
  ['髮揮', '發揮'],
  ['髮財', '發財'],
  ['髮育', '發育'],
  ['髮病', '發病'],
  ['髮抖', '發抖'],
  ['髮熱', '發熱'],
  ['髮芽', '發芽'],
  ['髮愁', '發愁'],
  ['髮呆', '發呆'],
  ['髮愣', '發愣'],
  ['髮起', '發起'],
  ['髮源', '發源'],
  ['髮祥地', '發祥地'],
  ['髮跡', '發跡'],
  ['髮奮', '發奮'],
  ['髮憤', '發憤'],
  ['髮怔', '發怔'],
  ['髮懵', '發懵'],
  ['髮脾氣', '發脾氣'],
  ['髮火', '發火'],
  ['髮怒', '發怒'],
  ['髮狠', '發狠'],
  ['髮力', '發力'],
  ['髮功', '發功'],
  ['髮人深省', '發人深省'],
  ['髮聵', '發聵'],
  ['髮聾', '發聾'],
  ['髮蒙', '發蒙'],
  ['髮眩', '發眩'],
  ['髮慌', '發慌'],
  ['髮潮', '發潮'],
  ['髮餿', '發餿'],
];

function applyTaiwanCorrections(text) {
  let value = String(text ?? '');
  for (const [wrong, right] of TW_CORRECTIONS) {
    if (value.includes(wrong)) value = value.replaceAll(wrong, right);
  }
  return value;
}

function getConverter(kind = 'twp') {
  if (!globalThis.OpenCC) {
    throw new Error('繁體轉換器尚未載入，請重新整理頁面。');
  }
  if (kind === 'tw') {
    if (!twConverter) twConverter = globalThis.OpenCC.Converter({ from: 'cn', to: 'tw' });
    return twConverter;
  }
  if (!twpConverter) twpConverter = globalThis.OpenCC.Converter({ from: 'cn', to: 'twp' });
  return twpConverter;
}

export function convertToTraditional(text) {
  const value = String(text ?? '');
  if (!value) return '';
  return applyTaiwanCorrections(getConverter('twp')(value));
}

function simplifiedRatio(text) {
  const unique = [...new Set(String(text).match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || [])]
    .slice(0, 3500);
  if (!unique.length) return { ratio: 0, changed: 0, total: 0 };
  const converter = getConverter('tw');
  let changed = 0;
  for (const char of unique) {
    if (converter(char) !== char) changed += 1;
  }
  return { ratio: changed / unique.length, changed, total: unique.length };
}

export function detectLanguage(input) {
  const text = String(input ?? '').slice(0, 180000);
  const cjk = countCjk(text);
  const latin = countLatin(text);
  const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
  const hangul = (text.match(/[\uac00-\ud7af]/g) || []).length;
  const total = cjk + latin + kana + hangul;

  if (!total) {
    return { code: 'unknown', label: '未知語言', cjk, latin, simplifiedRatio: 0, hasSimplified: false };
  }

  if (kana > Math.max(20, cjk * 0.12)) {
    return { code: 'ja', label: '日文', cjk, latin, simplifiedRatio: 0, hasSimplified: false };
  }

  const detection = cjk >= 20 ? simplifiedRatio(text) : { ratio: 0, changed: 0, total: 0 };
  const hasSimplified = detection.ratio > 0.055 && detection.changed >= 2;

  if (cjk >= 24 && cjk >= latin * 0.75) {
    if (hasSimplified) {
      return {
        code: 'zh-Hans',
        label: '簡體中文',
        cjk,
        latin,
        simplifiedRatio: detection.ratio,
        hasSimplified,
      };
    }
    return {
      code: 'zh-Hant',
      label: '繁體中文',
      cjk,
      latin,
      simplifiedRatio: detection.ratio,
      hasSimplified,
    };
  }

  if (latin >= 40 && latin > cjk * 1.35) {
    return {
      code: 'en',
      label: 'English',
      cjk,
      latin,
      simplifiedRatio: detection.ratio,
      hasSimplified,
    };
  }

  if (cjk >= 12 && latin >= 12) {
    return {
      code: 'mixed',
      label: '中英混合',
      cjk,
      latin,
      simplifiedRatio: detection.ratio,
      hasSimplified,
    };
  }

  return {
    code: latin >= cjk ? 'en' : 'unknown',
    label: latin >= cjk ? 'English' : '未知語言',
    cjk,
    latin,
    simplifiedRatio: detection.ratio,
    hasSimplified,
  };
}

export async function convertBlocksToTraditional(blocks, { onProgress, isCancelled } = {}) {
  const converter = getConverter('twp');
  const totalChars = blocks.reduce((sum, block) => sum + (block.text?.length || 0), 0);
  let doneChars = 0;

  for (let index = 0; index < blocks.length; index += 1) {
    if (isCancelled?.()) throw new Error('已取消匯入。');
    const block = blocks[index];
    if (block.text) {
      const converted = applyTaiwanCorrections(converter(block.text));
      doneChars += block.text.length;
      block.text = converted;
    }
    if (index % 20 === 0) {
      onProgress?.({
        done: index + 1,
        total: blocks.length,
        charsDone: doneChars,
        charsTotal: totalChars,
      });
      await yieldToUI();
    }
  }
  onProgress?.({ done: blocks.length, total: blocks.length, charsDone: totalChars, charsTotal: totalChars });
  return blocks;
}

function headingLevel(block) {
  const text = normalizeText(block.text);
  if (!text) return 0;
  if (CHAPTER_RE.test(text) || SECTION_RE.test(text)) return 2;
  if (PART_RE.test(text)) return 1;
  if (block.level === 1) return 1;
  return 2;
}

function tidyHeading(value) {
  return normalizeText(value)
    .replace(/^(第\s*[0-9零〇一二三四五六七八九十百千萬万两兩]+\s*[篇部卷章回節节])(?=\S)/, '$1 ')
    .replace(/^(\d+(?:\.\d+){1,3})(?=[^\s、.．:：-])/, '$1 ');
}

function newPart(title, explicit) {
  return {
    title: tidyHeading(title) || '正文',
    explicit: Boolean(explicit),
    sections: [],
  };
}

function newSection(title, explicit) {
  return {
    title: tidyHeading(title) || '正文',
    explicit: Boolean(explicit),
    blocks: [],
  };
}

function splitLongText(text, maxChars) {
  const value = String(text ?? '');
  if (value.length <= maxChars) return [value];

  let segments = [];
  if (globalThis.Intl?.Segmenter) {
    try {
      const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
      segments = Array.from(segmenter.segment(value), (entry) => entry.segment);
    } catch {
      segments = [];
    }
  }
  if (!segments.length) {
    segments = value.match(/[^。！？!?；;.\n]+[。！？!?；;.]?/g) || [value];
  }

  const chunks = [];
  let current = '';
  const flush = () => {
    const clean = current.trim();
    if (clean) chunks.push(clean);
    current = '';
  };

  for (const segment of segments) {
    if (segment.length > maxChars) {
      flush();
      let rest = segment;
      while (rest.length > maxChars) {
        let cut = rest.lastIndexOf(' ', maxChars);
        if (cut < maxChars * 0.55) cut = maxChars;
        const piece = rest.slice(0, cut).trim();
        if (piece) chunks.push(piece);
        rest = rest.slice(cut).trimStart();
      }
      current = rest;
      continue;
    }
    if (current && current.length + segment.length > maxChars) flush();
    current += segment;
  }
  flush();
  return chunks.length ? chunks : [value];
}

function splitSectionBlocks(blocks, maxChars) {
  const chunks = [];
  let current = [];
  let currentChars = 0;

  const flush = () => {
    if (current.length) chunks.push(current);
    current = [];
    currentChars = 0;
  };

  for (const block of blocks) {
    const text = String(block.text ?? '');
    if (!text) continue;

    if (text.length > maxChars) {
      flush();
      for (const piece of splitLongText(text, maxChars)) {
        current.push({ ...block, text: piece });
        currentChars += piece.length;
        if (currentChars >= maxChars * 0.9) flush();
      }
      continue;
    }

    if (currentChars > 0 && currentChars + text.length > maxChars) flush();
    current.push(block);
    currentChars += text.length;
    if (currentChars >= maxChars) flush();
  }
  flush();
  return chunks.length ? chunks : [blocks];
}

export function segmentBlocks(blocks, { bookId, maxChars = 5200 } = {}) {
  if (!Array.isArray(blocks) || !blocks.length) {
    throw new Error('沒有可建立章節的內容。');
  }
  if (!bookId) throw new Error('缺少書籍識別碼。');

  const parts = [];
  let currentPart = null;
  let currentSection = null;
  let currentChapterTitle = '';

  const ensurePart = () => {
    if (!currentPart) {
      currentPart = newPart('正文', false);
      parts.push(currentPart);
    }
    return currentPart;
  };

  const ensureSection = () => {
    const part = ensurePart();
    if (!currentSection) {
      currentSection = newSection('正文', false);
      part.sections.push(currentSection);
    }
    return currentSection;
  };

  for (const block of blocks) {
    const text = normalizeText(block.text);
    if (!text) continue;
    const normalized = { ...block, text };

    if (normalized.type === 'heading') {
      const level = headingLevel(normalized);
      if (level === 1) {
        currentPart = newPart(normalized.text, true);
        parts.push(currentPart);
        currentSection = null;
        currentChapterTitle = '';
      } else {
        const part = ensurePart();
        if (CHAPTER_RE.test(normalized.text)) {
          currentSection = newSection(normalized.text, true);
          currentChapterTitle = currentSection.title;
          currentSection.chapterTitle = currentSection.title;
          currentSection.isSubsection = false;
        } else {
          currentSection = newSection(normalized.text, true);
          currentSection.chapterTitle = currentChapterTitle;
          currentSection.isSubsection = Boolean(currentChapterTitle);
        }
        part.sections.push(currentSection);
      }
      continue;
    }

    ensureSection().blocks.push(normalized);
  }

  const finalSections = [];
  const partMeta = [];
  let globalIndex = 0;

  for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
    const part = parts[partIndex];
    const splitSections = [];

    for (const section of part.sections) {
      if (!section.blocks.length) continue;
      const chunks = splitSectionBlocks(section.blocks, maxChars);
      if (!chunks.length) continue;

      chunks.forEach((chunk, chunkIndex) => {
        let title = section.title;
        if (chunks.length > 1) {
          if (section.explicit) {
            title = `${section.title}（${chunkIndex + 1}）`;
          } else if (part.title && part.title !== '正文') {
            title = `${part.title} · ${chunkIndex + 1}`;
          } else {
            title = `第 ${chunkIndex + 1} 節`;
          }
        } else if (!section.explicit && part.title && part.title !== '正文') {
          title = '正文';
        }
        splitSections.push({
          title,
          explicit: section.explicit,
          chapterTitle: section.chapterTitle || '',
          isSubsection: Boolean(section.isSubsection),
          blocks: chunk,
        });
      });
    }

    if (!splitSections.length) continue;

    const sectionStart = globalIndex;
    for (const section of splitSections) {
      const charCount = section.blocks.reduce((sum, block) => sum + (block.text?.length || 0), 0);
      finalSections.push({
        id: `${bookId}:s${globalIndex}`,
        bookId,
        idx: globalIndex,
        partIndex,
        partTitle: part.title,
        chapterTitle: section.chapterTitle || '',
        isSubsection: Boolean(section.isSubsection),
        title: section.title,
        blocks: section.blocks,
        charCount,
        createdAt: Date.now(),
        translationStatus: 'none',
      });
      globalIndex += 1;
    }

    partMeta.push({
      index: partIndex,
      title: part.title,
      sectionStart,
      sectionCount: splitSections.length,
    });
  }

  if (!finalSections.length) {
    throw new Error('這本書沒有可閱讀的段落。');
  }

  const charCount = finalSections.reduce((sum, section) => sum + section.charCount, 0);
  return {
    sections: finalSections,
    parts: partMeta,
    charCount,
    partCount: partMeta.length,
    sectionCount: finalSections.length,
  };
}

export function countBookChars(sections) {
  return sections.reduce((sum, section) => sum + (section.charCount || countChars(section.blocks?.map((block) => block.text).join('') || '')), 0);
}

export function isPartHeading(text) {
  return PART_RE.test(String(text ?? '').trim());
}

export function isSectionHeading(text) {
  const value = String(text ?? '').trim();
  return CHAPTER_RE.test(value) || SECTION_RE.test(value);
}
