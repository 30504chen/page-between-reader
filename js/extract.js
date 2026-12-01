/* Client-side text extraction for PDF, EPUB and plain text files. */

import {
  countCjk,
  escapeRegExp,
  fileExtension,
  isCjkChar,
  isLatinChar,
  joinSmart,
  normalizeText,
  stripExtension,
  yieldToUI,
} from './utils.js';

export class ExtractionError extends Error {
  constructor(message, code = 'extract') {
    super(message);
    this.name = 'ExtractionError';
    this.code = code;
  }
}

export class ExtractionCancelledError extends Error {
  constructor() {
    super('已取消匯入。');
    this.name = 'ExtractionCancelledError';
    this.code = 'cancelled';
  }
}

function ensureNotCancelled(isCancelled) {
  if (isCancelled?.()) throw new ExtractionCancelledError();
}

function report(onProgress, stage, detail, current = 0, total = 0) {
  onProgress?.({ stage, detail, current, total });
}

/* --------------------------------------------------------------------------
   Public entry
   -------------------------------------------------------------------------- */

export async function extractBook(file, { onProgress, isCancelled } = {}) {
  if (!file) throw new ExtractionError('沒有選擇檔案。', 'missing-file');
  if (file.size === 0) throw new ExtractionError('這個檔案是空的。', 'empty-file');
  if (file.size > 320 * 1024 * 1024) {
    throw new ExtractionError('檔案超過 320 MB，請先在電腦上壓縮或拆分後再匯入。', 'too-large');
  }

  const extension = fileExtension(file.name);
  const mime = String(file.type || '').toLowerCase();
  report(onProgress, 'read', '讀取檔案…', 0, 1);
  await yieldToUI();
  ensureNotCancelled(isCancelled);

  if (extension === 'pdf' || mime === 'application/pdf') {
    return extractPdf(file, { onProgress, isCancelled });
  }
  if (extension === 'epub' || mime === 'application/epub+zip') {
    return extractEpub(file, { onProgress, isCancelled });
  }
  if (['txt', 'md', 'markdown', 'text'].includes(extension) || mime.startsWith('text/')) {
    return extractText(file, { onProgress, isCancelled });
  }

  throw new ExtractionError('目前支援 PDF、EPUB、TXT 與 Markdown 檔案。', 'unsupported');
}

/* --------------------------------------------------------------------------
   PDF
   -------------------------------------------------------------------------- */

let pdfConfigured = false;

function configurePdfJs() {
  const pdfjs = globalThis.pdfjsLib;
  if (!pdfjs) throw new ExtractionError('PDF 解析器尚未載入，請重新整理頁面。', 'pdfjs-missing');
  if (!pdfConfigured) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.js', import.meta.url).href;
    pdfConfigured = true;
  }
  return pdfjs;
}

function groupPdfLines(items, pageHeight) {
  const cleanItems = [];
  for (const item of items) {
    if (!item?.str || !item.str.trim()) continue;
    const transform = item.transform || [1, 0, 0, 1, 0, 0];
    const fontSize = Math.max(1, Math.hypot(transform[2], transform[3]) || item.height || 10);
    cleanItems.push({
      str: item.str,
      x: Number(transform[4]) || 0,
      y: Number(transform[5]) || 0,
      width: Math.max(0, Number(item.width) || 0),
      fontSize,
    });
  }

  cleanItems.sort((a, b) => b.y - a.y || a.x - b.x);

  const rawLines = [];
  let current = null;
  for (const item of cleanItems) {
    const tolerance = current ? Math.max(2.2, Math.max(current.fontSize, item.fontSize) * 0.42) : 0;
    if (!current || Math.abs(current.y - item.y) > tolerance) {
      current = { y: item.y, items: [item], fontSize: item.fontSize };
      rawLines.push(current);
    } else {
      current.items.push(item);
      current.y = (current.y * (current.items.length - 1) + item.y) / current.items.length;
      current.fontSize = Math.max(current.fontSize, item.fontSize);
    }
  }

  const lines = [];
  for (const line of rawLines) {
    line.items.sort((a, b) => a.x - b.x);
    let text = '';
    let previous = null;
    for (const item of line.items) {
      const value = item.str;
      if (!text) {
        text = value;
      } else {
        const gap = item.x - (previous.x + previous.width);
        const lastChar = text.at(-1) || '';
        const firstChar = value[0] || '';
        const shouldSpace = gap > Math.max(1.2, Math.min(previous.fontSize, item.fontSize) * 0.2)
          && !/\s$/.test(text)
          && !/^\s/.test(value)
          && !(isCjkChar(lastChar) && isCjkChar(firstChar))
          && !/^[,.;:!?%)}\]]/.test(firstChar);
        text += shouldSpace ? ` ${value}` : value;
      }
      previous = item;
    }
    text = normalizeText(text.replace(/\s+/g, ' '));
    if (!text) continue;
    const x = Math.min(...line.items.map((item) => item.x));
    const right = Math.max(...line.items.map((item) => item.x + item.width));
    lines.push({
      text,
      x,
      y: line.y,
      width: Math.max(0, right - x),
      fontSize: line.fontSize,
      pageHeight,
    });
  }
  return lines;
}

function isPageFurniture(text, line, pageHeight) {
  const value = text.trim();
  if (!value || value.length > 120) return false;
  const nearEdge = line.y > pageHeight * 0.92 || line.y < pageHeight * 0.08;
  if (!nearEdge) return false;
  if (/^[\s\-–—·•]*(?:\d{1,4}|[ivxlcdm]{1,8})[\s\-–—·•]*$/i.test(value)) return true;
  if (/^第\s*\d{1,4}\s*頁$/.test(value) || /^page\s*\d{1,4}(\s*of\s*\d{1,4})?$/i.test(value)) return true;
  return false;
}

const NUMBER_WORD = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty';
const PART_RE = new RegExp(`^(?:第\\s*[0-9零〇一二三四五六七八九十百千萬万两兩]+\\s*[篇部卷]|(?:part|book)\\s+(?:\\d+|[ivxlcdm]+|${NUMBER_WORD})\\b|(?:序章|序言|前言|引言|楔子|後記|尾声|尾聲|終章|终章|附錄|附录|目錄|目录|自序|推薦序|推荐序|導讀|导读|致謝|致谢|跋|prologue|epilogue|preface|foreword|introduction|afterword|appendix)(?:$|[\\s：:、.．-]))`, 'i');
const CHAPTER_RE = new RegExp(`^(?:第\\s*[0-9零〇一二三四五六七八九十百千萬万两兩]+\\s*[章回]|(?:chapter)\\s+(?:\\d+|[ivxlcdm]+|${NUMBER_WORD})\\b)`, 'i');
const SECTION_RE = /^(?:第\s*[0-9零〇一二三四五六七八九十百千萬万两兩]+\s*[節节]|(?:section|小節|小节)\s+(?:\d+|[ivxlcdm]+)\b|\d+(?:\.\d+){1,3}[\s、.．:：-]|[（(]?[一二三四五六七八九十]+[）)、.．]\s*\S)/i;

function headingLevelFor(text, fontSize, medianFontSize) {
  const value = text.trim();
  if (CHAPTER_RE.test(value) || SECTION_RE.test(value)) return 2;
  if (PART_RE.test(value)) return 1;
  if (fontSize > medianFontSize * 1.65) return 1;
  if (fontSize > medianFontSize * 1.18) return 2;
  return 0;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

async function extractPdf(file, { onProgress, isCancelled }) {
  const pdfjs = configurePdfJs();
  const buffer = await file.arrayBuffer();
  ensureNotCancelled(isCancelled);

  let pdf = null;
  try {
    report(onProgress, 'pdf-open', '開啟 PDF 並讀取頁面…', 0, 1);
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      cMapUrl: new URL('../vendor/cmaps/', import.meta.url).href,
      cMapPacked: true,
      standardFontDataUrl: new URL('../vendor/standard_fonts/', import.meta.url).href,
      useSystemFonts: true,
      isEvalSupported: false,
    });
    pdf = await loadingTask.promise;
    const total = pdf.numPages;

    let metadata = {};
    try {
      const raw = await pdf.getMetadata();
      metadata = {
        title: normalizeText(raw?.info?.Title || ''),
        author: normalizeText(raw?.info?.Author || ''),
      };
    } catch {
      metadata = {};
    }

    const pages = [];
    const edgeTexts = new Map();

    for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
      ensureNotCancelled(isCancelled);
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const lines = groupPdfLines(content.items, viewport.height);

      const kept = [];
      for (const line of lines) {
        if (isPageFurniture(line.text, line, viewport.height)) continue;
        kept.push(line);
        const nearEdge = line.y > viewport.height * 0.9 || line.y < viewport.height * 0.1;
        if (nearEdge && line.text.length < 100) {
          const key = line.text.trim();
          edgeTexts.set(key, (edgeTexts.get(key) || 0) + 1);
        }
      }

      pages.push({ number: pageNumber, lines: kept, height: viewport.height });
      page.cleanup();
      report(
        onProgress,
        'pdf-pages',
        `解析 PDF 第 ${pageNumber} / ${total} 頁`,
        pageNumber,
        total,
      );
      if (pageNumber % 2 === 0) await yieldToUI();
    }

    const repeatedFurniture = new Set();
    const threshold = Math.max(3, Math.ceil(total * 0.32));
    for (const [text, count] of edgeTexts) {
      if (count >= threshold) repeatedFurniture.add(text);
    }

    for (const page of pages) {
      page.lines = page.lines.filter((line) => !repeatedFurniture.has(line.text.trim()));
    }

    const allLines = pages.flatMap((page) => page.lines);
    if (!allLines.length) {
      throw new ExtractionError(
        '這個 PDF 沒有可提取的文字，可能是掃描檔。頁間目前不做 OCR，請先在其他工具轉成文字 PDF。',
        'pdf-no-text',
      );
    }

    const medianSize = median(allLines.map((line) => line.fontSize).filter(Boolean)) || 10;
    const blocks = [];
    let paragraph = '';
    let previousLine = null;
    let previousPage = 0;

    const flushParagraph = () => {
      const text = normalizeText(paragraph);
      if (text) blocks.push({ type: 'paragraph', text });
      paragraph = '';
    };

    for (const page of pages) {
      for (const line of page.lines) {
        const level = headingLevelFor(line.text, line.fontSize, medianSize);
        const isShortHeading = line.text.length <= 110;
        if (level > 0 && isShortHeading) {
          flushParagraph();
          const last = blocks.at(-1);
          if (!last || last.type !== 'heading' || last.text !== line.text) {
            blocks.push({ type: 'heading', level: Math.min(2, level), text: line.text });
          }
          previousLine = line;
          previousPage = page.number;
          continue;
        }

        if (!paragraph) {
          paragraph = line.text;
        } else {
          const gap = previousLine ? previousLine.y - line.y : 0;
          const lineHeight = Math.max(previousLine?.fontSize || 10, line.fontSize) || 10;
          const pageChanged = previousPage !== page.number;
          if (pageChanged || gap > lineHeight * 1.78) {
            flushParagraph();
            paragraph = line.text;
          } else {
            const lastChar = paragraph.at(-1) || '';
             const firstChar = line.text[0] || '';
             const previousHasPunctuation = /[，。！？；：,.!?;]$/.test(paragraph.trimEnd());
             const needsSpace = !previousHasPunctuation
               && isCjkChar(lastChar)
               && isCjkChar(firstChar);
             paragraph = needsSpace
               ? `${paragraph} ${line.text}`
               : joinSmart(paragraph, line.text);
          }
        }
        previousLine = line;
        previousPage = page.number;
      }
      flushParagraph();
      previousLine = null;
    }

    flushParagraph();
    if (!blocks.length) {
      throw new ExtractionError('PDF 中找不到可閱讀的文字。', 'pdf-empty');
    }

    report(onProgress, 'pdf-done', `已解析 ${total} 頁 PDF`, total, total);
    return {
      format: 'pdf',
      title: metadata.title || stripExtension(file.name),
      author: metadata.author || '',
      blocks,
      meta: { pages: total },
    };
  } finally {
    try {
      await pdf?.destroy();
    } catch {
      // Ignore cleanup errors.
    }
  }
}

/* --------------------------------------------------------------------------
   EPUB
   -------------------------------------------------------------------------- */

function parseMarkup(text, mime = 'application/xml') {
  const parser = new DOMParser();
  let doc = parser.parseFromString(text, mime);
  if (doc.querySelector('parsererror')) {
    doc = parser.parseFromString(text, 'text/html');
  }
  return doc;
}

function elements(root, localName) {
  if (!root) return [];
  return Array.from(root.getElementsByTagNameNS('*', localName));
}

function firstElement(root, localName) {
  return elements(root, localName)[0] || null;
}

function elementText(root, localName) {
  const node = firstElement(root, localName);
  return normalizeText(node?.textContent || '');
}

function resolveZipPath(basePath, href) {
  if (!href) return '';
  const cleanHref = href.split('#')[0];
  if (!cleanHref) return '';
  const baseDir = basePath.includes('/') ? basePath.slice(0, basePath.lastIndexOf('/') + 1) : '';
  try {
    const url = new URL(cleanHref, `https://epub.local/${baseDir}`);
    return decodeURIComponent(url.pathname.replace(/^\//, ''));
  } catch {
    return cleanHref.replace(/^\.?\//, '');
  }
}

function getZipFile(zip, path) {
  if (!path) return null;
  let file = zip.file(path);
  if (file) return file;
  try {
    file = zip.file(decodeURIComponent(path));
    if (file) return file;
  } catch {
    // Try the encoded path below.
  }
  const matches = zip.file(new RegExp(`^${escapeRegExp(path)}$`, 'i'));
  return Array.isArray(matches) ? matches[0] || null : matches || null;
}

async function readZipText(zip, path) {
  const file = getZipFile(zip, path);
  if (!file) return '';
  return file.async('string');
}

function parseNavTitles(navDoc, navPath) {
  const map = new Map();
  if (!navDoc) return map;
  const navs = Array.from(navDoc.querySelectorAll('nav'));
  const tocNav = navs.find((nav) => /(^|\s)toc(\s|$)/i.test(nav.getAttribute('epub:type') || nav.getAttribute('type') || ''))
    || navs[0];
  const root = tocNav || navDoc;
  for (const anchor of Array.from(root.querySelectorAll('a[href]'))) {
    const title = normalizeText(anchor.textContent);
    const href = anchor.getAttribute('href') || '';
    if (!title || !href) continue;
    const path = resolveZipPath(navPath, href);
    if (path && !map.has(path)) map.set(path, title);
  }
  return map;
}

function parseNcxTitles(ncxDoc, ncxPath) {
  const map = new Map();
  if (!ncxDoc) return map;
  for (const navPoint of elements(ncxDoc, 'navPoint')) {
    const label = firstElement(navPoint, 'navLabel');
    const content = firstElement(navPoint, 'content');
    const title = elementText(label, 'text');
    const src = content?.getAttribute('src') || '';
    if (!title || !src) continue;
    const path = resolveZipPath(ncxPath, src);
    if (path && !map.has(path)) map.set(path, title);
  }
  return map;
}

function htmlToBlocks(doc) {
  const body = doc.body || doc.documentElement;
  if (!body) return [];
  for (const node of Array.from(body.querySelectorAll('script,style,noscript,svg,audio,video,form,iframe'))) {
    node.remove();
  }

  const selector = 'h1,h2,h3,h4,h5,h6,p,blockquote,li,pre,figcaption';
  const candidates = Array.from(body.querySelectorAll(selector));
  const selected = new Set(candidates);
  const blocks = [];

  const push = (type, text, level = 0) => {
    const value = normalizeText(text);
    if (!value) return;
    if (value.length > 16000) {
      const parts = value.match(/[\s\S]{1,8000}(?:[。！？.!?；;]|$)/g) || [value];
      for (const part of parts) {
        const piece = normalizeText(part);
        if (piece) blocks.push({ type, text: piece, ...(level ? { level } : {}) });
      }
      return;
    }
    const previous = blocks.at(-1);
    if (previous && previous.type === type && previous.text === value && previous.level === level) return;
    blocks.push({ type, text: value, ...(level ? { level } : {}) });
  };

  for (const node of candidates) {
    // A list item with paragraphs is represented by its paragraphs; this avoids
    // emitting both <li>text<p>text</p></li> and the nested paragraph twice.
    if (node.tagName === 'LI' && node.querySelector('p,blockquote')) continue;

    const parentBlock = node.parentElement?.closest(selector);
    if (parentBlock && selected.has(parentBlock)) {
      // Paragraphs inside a list item are useful, but nested list items and
      // blockquotes inside paragraphs are already included in their parent.
      if (parentBlock.tagName === 'LI' && node.tagName !== 'LI') {
        // Allow the child paragraph/heading through.
      } else {
        continue;
      }
    }

    const tag = node.tagName.toLowerCase();
    const text = node.textContent || '';
    if (!normalizeText(text)) continue;

    if (/^h[1-6]$/.test(tag)) {
      push('heading', text, Math.min(2, Number(tag[1])));
    } else if (tag === 'blockquote') {
      push('quote', text);
    } else if (tag === 'li') {
      push('list', text);
    } else if (tag === 'pre') {
      push('quote', text);
    } else {
      push('paragraph', text);
    }
  }

  if (!blocks.length) {
    const fallback = normalizeText(body.innerText || body.textContent || '');
    if (fallback) {
      for (const part of fallback.split(/\n{2,}/)) {
        const value = normalizeText(part);
        if (value) blocks.push({ type: 'paragraph', text: value });
      }
    }
  }

  return blocks;
}

async function extractEpub(file, { onProgress, isCancelled }) {
  if (!globalThis.JSZip) throw new ExtractionError('EPUB 解析器尚未載入，請重新整理頁面。', 'jszip-missing');
  const buffer = await file.arrayBuffer();
  ensureNotCancelled(isCancelled);

  let zip;
  try {
    zip = await globalThis.JSZip.loadAsync(buffer);
  } catch {
    throw new ExtractionError('無法開啟這個 EPUB，檔案可能已損壞。', 'epub-broken');
  }

  const containerText = await readZipText(zip, 'META-INF/container.xml');
  let opfPath = '';
  if (containerText) {
    const containerDoc = parseMarkup(containerText);
    opfPath = firstElement(containerDoc, 'rootfile')?.getAttribute('full-path') || '';
  }
  if (!opfPath) {
    const opfFiles = zip.file(/\.opf$/i);
    if (opfFiles.length) opfPath = opfFiles[0].name;
  }
  if (!opfPath) throw new ExtractionError('EPUB 缺少 OPF 書本資訊，無法解析。', 'epub-no-opf');

  const opfText = await readZipText(zip, opfPath);
  if (!opfText) throw new ExtractionError('EPUB 的書本資訊是空的。', 'epub-empty-opf');
  const opf = parseMarkup(opfText);
  const metadataNode = firstElement(opf, 'metadata');
  const title = elementText(metadataNode || opf, 'title');
  const author = elementText(metadataNode || opf, 'creator');

  const manifest = new Map();
  for (const item of elements(opf, 'item')) {
    const id = item.getAttribute('id');
    if (!id) continue;
    manifest.set(id, {
      id,
      href: item.getAttribute('href') || '',
      mediaType: item.getAttribute('media-type') || '',
      properties: item.getAttribute('properties') || '',
    });
  }

  const spineNode = firstElement(opf, 'spine');
  const spineItems = elements(spineNode, 'itemref');
  const navItem = Array.from(manifest.values()).find((item) => item.properties.split(/\s+/).includes('nav'));
  let navTitles = new Map();
  if (navItem) {
    const navPath = resolveZipPath(opfPath, navItem.href);
    const navText = await readZipText(zip, navPath);
    if (navText) navTitles = parseNavTitles(parseMarkup(navText), navPath);
  }
  if (!navTitles.size && spineNode?.getAttribute('toc')) {
    const ncxItem = manifest.get(spineNode.getAttribute('toc'));
    if (ncxItem) {
      const ncxPath = resolveZipPath(opfPath, ncxItem.href);
      const ncxText = await readZipText(zip, ncxPath);
      if (ncxText) navTitles = parseNcxTitles(parseMarkup(ncxText), ncxPath);
    }
  }

  const readableItems = spineItems
    .map((itemref) => {
      const item = manifest.get(itemref.getAttribute('idref'));
      if (!item) return null;
      if (item.properties.split(/\s+/).includes('nav')) return null;
      if (!/xhtml|html|xml/i.test(item.mediaType) && !/\.x?html?$/i.test(item.href)) return null;
      return item;
    })
    .filter(Boolean);

  if (!readableItems.length) {
    throw new ExtractionError('EPUB 中找不到可閱讀的章節。', 'epub-no-spine');
  }

  const allBlocks = [];
  const total = readableItems.length;
  for (let index = 0; index < total; index += 1) {
    ensureNotCancelled(isCancelled);
    const item = readableItems[index];
    const path = resolveZipPath(opfPath, item.href);
    const html = await readZipText(zip, path);
    if (!html) continue;

    const doc = parseMarkup(html, /xml/i.test(item.mediaType) ? 'application/xml' : 'text/html');
    const blocks = htmlToBlocks(doc);
    const tocTitle = navTitles.get(path) || normalizeText(doc.querySelector('title')?.textContent || '');
    const hasHeading = blocks.some((block) => block.type === 'heading');
    if (!hasHeading && tocTitle && blocks.length) {
      blocks.unshift({ type: 'heading', level: 1, text: tocTitle });
    }
    for (const block of blocks) {
      const previous = allBlocks.at(-1);
      if (previous && previous.type === block.type && previous.text === block.text && previous.level === block.level) {
        continue;
      }
      allBlocks.push(block);
    }

    report(
      onProgress,
      'epub-spine',
      `解析 EPUB 章節 ${index + 1} / ${total}`,
      index + 1,
      total,
    );
    if (index % 2 === 1) await yieldToUI();
  }

  if (!allBlocks.length) {
    throw new ExtractionError('這個 EPUB 沒有可提取的文字，可能有 DRM 或只含圖片。', 'epub-no-text');
  }

  report(onProgress, 'epub-done', `已解析 ${total} 個章節`, total, total);
  return {
    format: 'epub',
    title: title || stripExtension(file.name),
    author: author || '',
    blocks: allBlocks,
    meta: { spineCount: total },
  };
}

/* --------------------------------------------------------------------------
   Plain text / Markdown
   -------------------------------------------------------------------------- */

const COMMON_CHARS = '的一是不了人我在有他這中大來上國個到說們為子和你地出道也時年得就那要下以生會自著去之過家學對可她裡後小麼心多天而能好都然沒日於起還發成事只作當想看文無開手十用主行方又如前所本見經頭面公同三已老從動兩長知民樣現分將外但身些與高意進把法此實回二理美點月明其種聲全工己話兒者向情部正名定女問力機給等幾很業最間新什打便位因重被走電四第門相次東政海口使教西再平真聽世氣信北少關並內加化由卻代軍產入先山五太水萬市眼體別處總才場師書比住員九笑性通目華報立馬命張活難神數件安表原車白應路期叫死常提感金何更反合放做系計或司利受光王果親界及今京務制解各任至清物台象記邊共風戰干接它許八特覺望直服毛林題建南度統色字請交愛讓認算論百吃義科怎元社術結六功指思非流每青管夫連遠資隊跟帶花快條院變聯言權往展該領傳近留紅治決周保達辦運武半候七必城父強步完革深區即求品士轉量空甚眾技輕程告江語英基派滿式李息寫呢識極令黃德收臉錢黨倒未持取設始版雙歷越史商千片容研像找友孩站廣改議形委早房音火際則首單據導影失拿網香似斯專石若兵弟誰校讀志飛觀爭究包組造落視濟喜離雖坐集編寶談府拉黑且隨格盡劍講布殺微怕母調局根曾準';

function scoreDecodedText(text) {
  if (!text) return -Infinity;
  let score = 0;
  let common = 0;
  for (const char of text.slice(0, 40000)) {
    if (COMMON_CHARS.includes(char)) common += 1;
    if (char === '\ufffd') score -= 20;
    if (char.charCodeAt(0) < 32 && !'\n\r\t'.includes(char)) score -= 8;
    if (/[\u4e00-\u9fff]/.test(char)) score += 0.4;
  }
  return score + common * 1.8 + countCjk(text) * 0.05;
}

function tryDecode(bytes, encoding, fatal = true) {
  try {
    return new TextDecoder(encoding, { fatal }).decode(bytes);
  } catch {
    return null;
  }
}

function decodeTextBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  if (!bytes.length) return '';

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }

  const nulCount = bytes.slice(0, 20000).reduce((sum, byte) => sum + (byte === 0 ? 1 : 0), 0);
  if (nulCount > 200) {
    const utf16 = tryDecode(bytes, 'utf-16le', false);
    if (utf16 && scoreDecodedText(utf16) > 0) return utf16;
    throw new ExtractionError('這個檔案看起來不是純文字檔。', 'binary');
  }

  const utf8 = tryDecode(bytes, 'utf-8', true);
  if (utf8 != null) return utf8;

  const candidates = [];
  for (const encoding of ['big5', 'gb18030', 'utf-8']) {
    const text = tryDecode(bytes, encoding, false);
    if (text != null) candidates.push({ text, score: scoreDecodedText(text), encoding });
  }
  if (!candidates.length) {
    throw new ExtractionError('無法判斷文字檔編碼，請先轉存為 UTF-8。', 'encoding');
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].text;
}

function flushTextParagraph(blocks, lines) {
  if (!lines.length) return;
  let paragraph = '';
  for (const line of lines) {
    paragraph = paragraph ? joinSmart(paragraph, line) : line;
  }
  const text = normalizeText(paragraph);
  if (text) blocks.push({ type: 'paragraph', text });
  lines.length = 0;
}

function isHeadingLine(value) {
  return value.length <= 110 && (
    PART_RE.test(value)
    || CHAPTER_RE.test(value)
    || SECTION_RE.test(value)
    || /^#{1,6}\s+/.test(value)
  );
}

function detectLeadingTitle(lines) {
  const index = lines.findIndex((line) => line.trim());
  if (index < 0) return { index: -1, title: '' };
  const first = lines[index].trim();
  if (isHeadingLine(first)) return { index: -1, title: '' };

  const bracketed = /^[《〈](.{1,78})[》〉]$/.exec(first);
  if (bracketed) {
    const hasHeading = lines.slice(index + 1).some((line) => isHeadingLine(line.trim()));
    return hasHeading
      ? { index, title: normalizeText(bracketed[1]) }
      : { index: -1, title: '' };
  }

  const nextIndex = lines.findIndex((line, lineIndex) => lineIndex > index && line.trim());
  if (nextIndex < 0) return { index: -1, title: '' };
  const next = lines[nextIndex].trim();
  if (!isHeadingLine(next)) return { index: -1, title: '' };

  const blankBetween = lines.slice(index + 1, nextIndex).some((line) => !line.trim());
  const cjk = countCjk(first);
  const words = (first.match(/[A-Za-z0-9][A-Za-z0-9'’-]*/g) || []).length;
  const short = (cjk > 0 && cjk <= 24) || (cjk === 0 && words > 0 && words <= 8);
  const noSentenceEnd = !/[。！？.!?；;：:，,]$/.test(first);
  if (blankBetween && short && noSentenceEnd) {
    return { index, title: first };
  }
  return { index: -1, title: '' };
}

async function extractText(file, { onProgress, isCancelled }) {
  const buffer = await file.arrayBuffer();
  ensureNotCancelled(isCancelled);
  report(onProgress, 'text-decode', '判斷文字編碼…', 0, 1);
  await yieldToUI();

  const text = normalizeText(decodeTextBuffer(buffer));
  if (!text) throw new ExtractionError('這個文字檔是空的。', 'empty-text');

  const lines = text.split('\n');
  const blocks = [];
  let paragraphLines = [];
  const total = lines.length;
  const leadingTitle = detectLeadingTitle(lines);
  const startIndex = leadingTitle.index >= 0 ? leadingTitle.index + 1 : 0;

  for (let index = startIndex; index < total; index += 1) {
    if (index % 4000 === 0) {
      ensureNotCancelled(isCancelled);
      report(
        onProgress,
        'text-parse',
        `整理文字 ${Math.min(index + 1, total)} / ${total} 行`,
        index,
        total,
      );
      if (index) await yieldToUI();
    }

    const rawLine = lines[index];
    const line = rawLine.trim();
    if (!line) {
      flushTextParagraph(blocks, paragraphLines);
      continue;
    }

    const markdown = /^(#{1,6})\s+(.+)$/.exec(line);
    if (markdown) {
      flushTextParagraph(blocks, paragraphLines);
      blocks.push({
        type: 'heading',
        level: markdown[1].length === 1 ? 1 : 2,
        text: normalizeText(markdown[2]),
      });
      continue;
    }

    if (isHeadingLine(line) && !/^#{1,6}\s+/.test(line)) {
      flushTextParagraph(blocks, paragraphLines);
      blocks.push({
        type: 'heading',
        level: PART_RE.test(line) && !CHAPTER_RE.test(line) && !SECTION_RE.test(line) ? 1 : 2,
        text: line,
      });
      continue;
    }

    if (/^[•·▪◦]\s+/.test(line)) {
      flushTextParagraph(blocks, paragraphLines);
      blocks.push({ type: 'list', text: normalizeText(line.replace(/^[•·▪◦]\s+/, '')) });
      continue;
    }

    paragraphLines.push(line);
  }

  flushTextParagraph(blocks, paragraphLines);
  if (!blocks.length) throw new ExtractionError('文字檔中沒有可閱讀的內容。', 'text-empty');

  report(onProgress, 'text-done', '文字整理完成', total, total);
  return {
    format: fileExtension(file.name) === 'md' ? 'md' : 'txt',
    title: leadingTitle.title || stripExtension(file.name),
    author: '',
    blocks,
    meta: { lines: total },
  };
}
