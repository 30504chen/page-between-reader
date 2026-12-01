/* Application shell: library, import pipeline, settings, PWA lifecycle. */

import * as db from './db.js';
import {
  ExtractionCancelledError,
  extractBook,
} from './extract.js';
import {
  convertBlocksToTraditional,
  convertToTraditional,
  detectLanguage,
  segmentBlocks,
} from './segment.js';
import {
  getTranslationProvider,
  setTranslationProvider,
} from './translate.js';
import { Reader } from './reader.js';
import { NotesUI, exportBookNotes } from './notes.js';
import {
  $,
  $$,
  clamp,
  coverTone,
  debounce,
  el,
  fileExtension,
  focusSafely,
  formatBytes,
  formatRelative,
  getInitials,
  hideToast,
  icon,
  sanitizeFilename,
  showToast,
  sleep,
  throttle,
  titleFromFilename,
  uid,
} from './utils.js';

const APP_VERSION = '1.1.1';
const SETTINGS_KEY = 'page-between-reader-settings';

const DEFAULT_SETTINGS = {
  fontSize: 19,
  lineHeight: 1.9,
  theme: 'paper',
  fontFamily: 'serif',
  defaultTranslationMode: 'zh',
};

const LANGUAGE_LABELS = {
  'zh-Hant': '繁體中文',
  'zh-Hans': '簡體中文',
  en: 'English',
  mixed: '中英混合',
  ja: '日文',
  unknown: '未知語言',
};

const FORMAT_LABELS = {
  pdf: 'PDF',
  epub: 'EPUB',
  txt: 'TXT',
  md: 'MD',
};

const STAGE_LABELS = {
  read: '讀取檔案',
  'pdf-open': '開啟 PDF',
  'pdf-pages': '解析 PDF',
  'pdf-done': 'PDF 完成',
  'epub-spine': '解析 EPUB',
  'epub-done': 'EPUB 完成',
  'text-decode': '判斷編碼',
  'text-parse': '整理文字',
  'text-done': '文字完成',
  language: '語言偵測',
  opencc: '繁體轉換',
  segment: '章節拆分',
  save: '寫入書架',
  done: '完成',
};

function readLocalSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

let settings = readLocalSettings();
let books = [];
let reader = null;
let notesUI = null;
let pendingFile = null;
let pendingImport = null;
let importMode = settings.defaultTranslationMode || 'zh';
let processingRunning = false;
let processingCancelled = false;
let deferredInstallPrompt = null;
let bookActionTarget = null;
let confirmState = null;
let overlayReturnFocus = null;
let libraryScrollTop = 0;

const els = {
  libraryScreen: $('#library-screen'),
  libraryMain: $('#library-main'),
  bookList: $('#book-list'),
  bookCount: $('#book-count'),
  emptyState: $('#empty-state'),
  fileInput: $('#file-input'),
  installBtn: $('#install-btn'),
  settingsBtn: $('#settings-btn'),
  importCard: $('#import-card'),
  defaultTranslationMode: $('#default-translation-mode'),

  readerScreen: $('#reader-screen'),

  drawerRoot: $('#drawer-root'),
  fontRoot: $('#font-root'),
  notesRoot: $('#notes-root'),
  importRoot: $('#import-root'),
  settingsRoot: $('#settings-root'),
  bookActionRoot: $('#book-action-root'),
  confirmRoot: $('#confirm-root'),
  processingRoot: $('#processing-root'),

  fontSizeRange: $('#font-size-range'),
  fontSizeOutput: $('#font-size-output'),
  lineHeightRange: $('#line-height-range'),
  lineHeightOutput: $('#line-height-output'),
  themeGrid: $('#theme-grid'),
  fontFamilyControl: $('#font-family-control'),
  fontMinus: $('#font-minus'),
  fontPlus: $('#font-plus'),
  resetReaderSettings: $('#reset-reader-settings'),

  importFileName: $('#import-file-name'),
  importFileMeta: $('#import-file-meta'),
  importBookTitle: $('#import-book-title'),
  importAuthor: $('#import-author'),
  importTranslationMode: $('#import-translation-mode'),
  importStart: $('#import-start'),

  settingsInstall: $('#settings-install'),
  installState: $('#install-state'),
  translationProvider: $('#translation-provider'),
  storageEstimate: $('#storage-estimate'),
  clearTranslationCache: $('#clear-translation-cache'),
  appVersion: $('#app-version'),

  bookActionTitle: $('#book-action-title'),
  bookActionOpen: $('#book-action-open'),
  bookActionExport: $('#book-action-export'),
  bookActionExportTxt: $('#book-action-export-txt'),
  bookActionDelete: $('#book-action-delete'),

  confirmTitle: $('#confirm-title'),
  confirmMessage: $('#confirm-message'),
  confirmCancel: $('#confirm-cancel'),
  confirmOk: $('#confirm-ok'),

  processingTitle: $('#processing-title'),
  processingDetail: $('#processing-detail'),
  processingBar: $('#processing-bar'),
  processingPercent: $('#processing-percent'),
  processingStage: $('#processing-stage'),
  processingCancel: $('#processing-cancel'),
};

/* --------------------------------------------------------------------------
   Settings
   -------------------------------------------------------------------------- */

const persistSettingsDebounced = debounce(async () => {
  try {
    await db.setSetting('readerSettings', settings);
  } catch {
    // Settings also live in localStorage, so a DB failure is not fatal.
  }
}, 350);

function persistSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Private mode may reject localStorage.
  }
  persistSettingsDebounced();
}

function applySettings({ persist = false } = {}) {
  settings.fontSize = clamp(Number(settings.fontSize) || 19, 15, 32);
  settings.lineHeight = clamp(Number(settings.lineHeight) || 1.9, 1.5, 2.4);
  if (!['paper', 'sepia', 'green', 'night'].includes(settings.theme)) settings.theme = 'paper';
  if (!['serif', 'sans'].includes(settings.fontFamily)) settings.fontFamily = 'serif';
  if (!['zh', 'bilingual', 'original'].includes(settings.defaultTranslationMode)) {
    settings.defaultTranslationMode = 'zh';
  }

  document.body.dataset.theme = settings.theme;
  document.documentElement.style.setProperty('--reader-font-size', `${settings.fontSize}px`);
  document.documentElement.style.setProperty('--reader-line-height', String(settings.lineHeight));
  document.documentElement.style.setProperty(
    '--reader-font',
    settings.fontFamily === 'sans' ? 'var(--font-sans)' : 'var(--font-serif)',
  );
  reader?.setSettings(settings);
  syncSettingsUI();
  if (persist) persistSettings();
}

function updateSettings(patch) {
  settings = { ...settings, ...patch };
  applySettings({ persist: true });
}

function syncSettingsUI() {
  if (els.fontSizeRange) els.fontSizeRange.value = String(settings.fontSize);
  if (els.fontSizeOutput) els.fontSizeOutput.textContent = `${settings.fontSize} px`;
  if (els.lineHeightRange) els.lineHeightRange.value = String(settings.lineHeight);
  if (els.lineHeightOutput) els.lineHeightOutput.textContent = Number(settings.lineHeight).toFixed(1);
  if (els.themeGrid) {
    els.themeGrid.querySelectorAll('[data-theme-value]').forEach((button) => {
      const active = button.dataset.themeValue === settings.theme;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
  }
  if (els.fontFamilyControl) {
    els.fontFamilyControl.querySelectorAll('[data-family]').forEach((button) => {
      const active = button.dataset.family === settings.fontFamily;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
  }
  if (els.defaultTranslationMode) {
    els.defaultTranslationMode.querySelectorAll('[data-value]').forEach((button) => {
      const active = button.dataset.value === settings.defaultTranslationMode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
  }
}

async function hydrateSettings() {
  try {
    const stored = await db.getSetting('readerSettings', null);
    if (stored) {
      settings = { ...settings, ...stored };
      applySettings({ persist: false });
    }
  } catch {
    // Keep the localStorage values.
  }
}

/* --------------------------------------------------------------------------
   Overlays
   -------------------------------------------------------------------------- */

const OVERLAY_ROOTS = {
  font: 'fontRoot',
  notes: 'notesRoot',
  import: 'importRoot',
  settings: 'settingsRoot',
  'book-action': 'bookActionRoot',
  confirm: 'confirmRoot',
};

function openOverlay(name, { focus = true } = {}) {
  const root = els[OVERLAY_ROOTS[name]];
  if (!root) return;
  overlayReturnFocus = document.activeElement;
  root.classList.remove('hidden');
  if (focus) {
    requestAnimationFrame(() => {
      const target = root.querySelector('.sheet-header .icon-btn, .confirm-card .primary-btn, button');
      focusSafely(target);
    });
  }
}

function closeOverlay(name, { restoreFocus = true } = {}) {
  if (name === 'notes') {
    notesUI?.close();
    return;
  }
  if (name === 'drawer') {
    reader?.closeToc();
    return;
  }
  const root = els[OVERLAY_ROOTS[name]];
  if (!root) return;
  root.classList.add('hidden');
  if (name === 'confirm') confirmState = null;
  if (restoreFocus && overlayReturnFocus instanceof HTMLElement) {
    focusSafely(overlayReturnFocus);
  }
  overlayReturnFocus = null;
}

function closeAllOverlays() {
  ['font', 'notes', 'import', 'settings', 'book-action', 'confirm'].forEach((name) => {
    closeOverlay(name, { restoreFocus: false });
  });
}

function openConfirm({
  title,
  message,
  confirmLabel = '確定',
  cancelLabel = '取消',
  danger = false,
  hideCancel = false,
  onConfirm = null,
}) {
  confirmState = { onConfirm };
  els.confirmTitle.textContent = title;
  els.confirmMessage.textContent = message;
  els.confirmOk.textContent = confirmLabel;
  els.confirmCancel.textContent = cancelLabel;
  els.confirmCancel.classList.toggle('hidden', hideCancel);
  els.confirmOk.classList.toggle('danger-btn', danger);
  els.confirmOk.classList.toggle('primary-btn', true);
  els.confirmOk.parentElement.style.gridTemplateColumns = hideCancel ? '1fr' : '1fr 1fr';
  openOverlay('confirm');
}

function openAlert(title, message) {
  openConfirm({
    title,
    message,
    confirmLabel: '知道了',
    hideCancel: true,
  });
}

/* --------------------------------------------------------------------------
   Library
   -------------------------------------------------------------------------- */

async function loadBooks() {
  try {
    books = await db.getBooks();
    renderBooks();
  } catch (error) {
    showToast('讀取書架失敗，請重新整理頁面。');
    console.error(error);
  }
}

function renderBooks() {
  if (!els.bookList) return;
  els.bookList.replaceChildren();
  els.bookCount.textContent = `${books.length} 本`;
  els.emptyState.classList.toggle('hidden', books.length > 0);

  for (const book of books) {
    els.bookList.append(createBookCard(book));
  }
}

function createBookCard(book) {
  const card = el('article', { class: 'book-card', dataset: { bookId: book.id } });
  const main = el('button', { class: 'book-main', type: 'button' });

  const [coverA, coverB] = coverTone(book.id);
  const cover = el('span', { class: 'book-cover', 'aria-hidden': 'true' });
  cover.style.setProperty('--cover-a', coverA);
  cover.style.setProperty('--cover-b', coverB);
  cover.append(el('span', {}, getInitials(book.title)));

  const info = el('div', { class: 'book-info' });
  const title = el('h3', { class: 'book-title' }, book.title || '未命名書籍');
  const author = el('p', { class: 'book-author' }, book.author || '未署名');
  const meta = el('div', { class: 'book-meta' });
  const progress = Math.round(clamp(Number(book.progress) || 0, 0, 1) * 100);
  meta.append(
    el('span', {}, FORMAT_LABELS[book.format] || String(book.format || '').toUpperCase()),
    el('span', { class: 'dot', 'aria-hidden': 'true' }),
    el('span', {}, `${book.partCount || 1} 篇 · ${book.sectionCount || 0} 節`),
    el('span', { class: 'dot', 'aria-hidden': 'true' }),
    el('span', {}, progress >= 100 ? '讀完' : progress > 0 ? `已讀 ${progress}%` : '未開始'),
  );

  const progressTrack = el('div', { class: 'book-progress', 'aria-hidden': 'true' });
  const progressFill = el('span');
  progressFill.style.width = `${progress}%`;
  progressTrack.append(progressFill);
  info.append(title, author, meta, progressTrack);

  main.append(cover, info);
  main.addEventListener('click', () => openBook(book.id));

  const menu = el('button', {
    class: 'book-menu',
    type: 'button',
    'aria-label': `《${book.title}》的更多操作`,
  }, icon('more'));
  menu.addEventListener('click', (event) => {
    event.stopPropagation();
    openBookActions(book);
  });

  card.append(main, menu);

  db.countNotes(book.id)
    .then((count) => {
      if (!count) return;
      meta.append(
        el('span', { class: 'dot', 'aria-hidden': 'true' }),
        el('span', {}, `${count} 則筆記`),
      );
    })
    .catch(() => {});

  return card;
}

async function openBook(bookId) {
  try {
    const book = await db.getBook(bookId);
    const sections = await db.getSections(bookId);
    if (!book || !sections.length) {
      openAlert('無法開啟這本書', '書籍資料不完整，可能已被刪除。');
      await loadBooks();
      return;
    }
    libraryScrollTop = els.libraryMain.scrollTop;
    els.libraryScreen.classList.add('hidden');
    await reader.open(book, sections, { settings });
  } catch (error) {
    console.error(error);
    showLibrary();
    openAlert('開啟失敗', error?.message || '無法讀取書籍資料。');
  }
}

function showLibrary() {
  notesUI?.close();
  reader?.close();
  closeAllOverlays();
  els.readerScreen.classList.add('hidden');
  els.libraryScreen.classList.remove('hidden');
  requestAnimationFrame(() => {
    els.libraryMain.scrollTop = libraryScrollTop;
  });
  loadBooks();
}

function openBookActions(book) {
  bookActionTarget = book;
  els.bookActionTitle.textContent = book.title || '未命名書籍';
  openOverlay('book-action');
}

async function exportNotesForBook(book, format = 'md') {
  try {
    const notes = await db.getNotes(book.id);
    exportBookNotes(book, notes, format);
  } catch {
    showToast('讀取筆記失敗，請再試一次。');
  }
}

/* --------------------------------------------------------------------------
   Import
   -------------------------------------------------------------------------- */

function validateFile(file) {
  const extension = fileExtension(file.name);
  const supported = ['pdf', 'epub', 'txt', 'md', 'markdown'];
  if (!supported.includes(extension)) {
    openAlert('不支援這個格式', '請選擇 PDF、EPUB、TXT 或 Markdown 檔案。');
    return false;
  }
  if (file.size === 0) {
    openAlert('檔案是空的', '請選擇有內容的電子書檔案。');
    return false;
  }
  if (file.size > 320 * 1024 * 1024) {
    openAlert('檔案太大', '目前上限為 320 MB。請先在電腦上壓縮或拆分檔案。');
    return false;
  }
  return true;
}

function handleFile(file) {
  if (!file || !validateFile(file)) return;
  pendingFile = file;
  const autoTitle = titleFromFilename(file.name);
  pendingImport = {
    autoTitle,
    titleEdited: false,
  };
  importMode = settings.defaultTranslationMode || 'zh';

  els.importFileName.textContent = file.name;
  els.importFileMeta.textContent = `${formatBytes(file.size)} · ${fileExtension(file.name).toUpperCase()}`;
  els.importBookTitle.value = autoTitle;
  els.importAuthor.value = '';
  setImportMode(importMode);
  openOverlay('import');
  els.fileInput.value = '';
}

function setImportMode(mode) {
  importMode = ['zh', 'bilingual', 'original'].includes(mode) ? mode : 'zh';
  els.importTranslationMode?.querySelectorAll('[data-value]').forEach((button) => {
    const active = button.dataset.value === importMode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-checked', active ? 'true' : 'false');
  });
}

function handleExtractionProgress(progress) {
  const ratio = progress.total ? progress.current / progress.total : 0;
  let percent = 5;
  let title = '讀取內容';
  switch (progress.stage) {
    case 'read':
      percent = 3;
      title = '讀取檔案';
      break;
    case 'pdf-open':
      percent = 6;
      title = '解析 PDF';
      break;
    case 'pdf-pages':
      percent = 8 + ratio * 52;
      title = '解析 PDF';
      break;
    case 'pdf-done':
      percent = 62;
      title = 'PDF 解析完成';
      break;
    case 'epub-spine':
      percent = 8 + ratio * 52;
      title = '解析 EPUB';
      break;
    case 'epub-done':
      percent = 62;
      title = 'EPUB 解析完成';
      break;
    case 'text-decode':
      percent = 6;
      title = '判斷文字編碼';
      break;
    case 'text-parse':
      percent = 8 + ratio * 52;
      title = '整理文字';
      break;
    case 'text-done':
      percent = 62;
      title = '文字整理完成';
      break;
    default:
      percent = 8;
  }
  updateProcessing(percent, title, progress.detail, progress.stage);
}

function updateProcessing(percent, title, detail, stage) {
  const value = clamp(Math.round(percent), 0, 100);
  els.processingBar.style.width = `${value}%`;
  els.processingPercent.textContent = `${value}%`;
  els.processingTitle.textContent = title || '正在處理…';
  if (detail) els.processingDetail.textContent = detail;
  if (stage) els.processingStage.textContent = STAGE_LABELS[stage] || '處理中';
}

function resetProcessingUI() {
  processingCancelled = false;
  els.processingRoot.classList.remove('hidden');
  els.processingCancel.disabled = false;
  els.processingCancel.textContent = '取消匯入';
  updateProcessing(0, '準備匯入…', '所有處理都在這台手機上完成，檔案不會上傳。', 'read');
}

function hideProcessing() {
  els.processingRoot.classList.add('hidden');
}

async function processImport(file, options) {
  if (processingRunning) return;
  processingRunning = true;
  resetProcessingUI();
  await sleep(40);

  try {
    const extracted = await extractBook(file, {
      onProgress: handleExtractionProgress,
      isCancelled: () => processingCancelled,
    });
    if (processingCancelled) throw new ExtractionCancelledError();

    const sample = extracted.blocks.map((block) => block.text).join('\n').slice(0, 180000);
    updateProcessing(64, '偵測語言', '判斷內容語言與繁簡狀態…', 'language');
    const detected = detectLanguage(sample);
    await sleep(30);

    let finalLanguage = detected.code;
    let converted = false;
    if (detected.code === 'zh-Hans' || (detected.code === 'mixed' && detected.hasSimplified)) {
      updateProcessing(68, '轉換繁體', `偵測為${detected.label}，以 OpenCC 轉成台灣繁體…`, 'opencc');
      await convertBlocksToTraditional(extracted.blocks, {
        isCancelled: () => processingCancelled,
        onProgress: (progress) => {
          const ratio = progress.charsTotal ? progress.charsDone / progress.charsTotal : 0;
          updateProcessing(
            68 + ratio * 14,
            '轉換繁體',
            `OpenCC 台灣用語轉換 ${Math.round(ratio * 100)}%`,
            'opencc',
          );
        },
      });
      converted = true;
      finalLanguage = detected.code === 'mixed' ? 'mixed' : 'zh-Hant';
    }
    if (processingCancelled) throw new ExtractionCancelledError();

    updateProcessing(85, '建立章節', '依篇、章、節拆分，長段落自動分頁…', 'segment');
    const bookId = uid('bk');
    const structure = segmentBlocks(extracted.blocks, { bookId, maxChars: 5200 });

    let title = String(options.title || '').trim();
    if (!title || !options.titleEdited) {
      title = extracted.title || title || titleFromFilename(file.name);
    }
    let author = String(options.author || '').trim() || extracted.author || '';
    title = title.trim() || titleFromFilename(file.name) || '未命名書籍';
    if (converted || finalLanguage === 'zh-Hant' || finalLanguage === 'zh-Hans') {
      title = convertToTraditional(title);
      author = convertToTraditional(author);
    }

    const now = Date.now();
    const book = {
      id: bookId,
      title,
      author,
      format: extracted.format,
      fileName: file.name,
      fileSize: file.size,
      language: finalLanguage,
      languageLabel: LANGUAGE_LABELS[finalLanguage] || detected.label,
      originalLanguage: detected.code,
      hasSimplified: detected.hasSimplified,
      converted: converted ? 'opencc-twp' : 'none',
      translationMode: finalLanguage === 'en' ? importMode : 'none',
      charCount: structure.charCount,
      partCount: structure.partCount,
      sectionCount: structure.sectionCount,
      lastSectionId: structure.sections[0].id,
      lastSectionIdx: 0,
      progress: 0,
      pages: extracted.meta?.pages || 0,
      sourceMeta: extracted.meta || {},
      createdAt: now,
      addedAt: now,
      updatedAt: now,
      lastReadAt: 0,
      version: 1,
    };

    updateProcessing(95, '寫入書架', '儲存書籍、章節與離線資料…', 'save');
    await db.saveBook(book, structure.sections);
    updateProcessing(100, '完成', `《${book.title}》已加入書架。`, 'done');
    await sleep(420);

    hideProcessing();
    pendingFile = null;
    pendingImport = null;
    books = await db.getBooks();
    renderBooks();
    showToast(`已匯入《${book.title}》`);
    await openBook(book.id);
  } catch (error) {
    console.error(error);
    hideProcessing();
    if (processingCancelled || error?.name === 'ExtractionCancelledError' || error?.code === 'cancelled') {
      showToast('已取消匯入。');
    } else {
      openAlert('匯入失敗', error?.message || '處理這個檔案時發生錯誤，請換一個檔案再試。');
    }
  } finally {
    processingRunning = false;
    processingCancelled = false;
    hideProcessing();
    els.processingCancel.disabled = false;
    els.processingCancel.textContent = '取消匯入';
  }
}

/* --------------------------------------------------------------------------
   Settings sheet / install
   -------------------------------------------------------------------------- */

function openFontSheet() {
  syncSettingsUI();
  openOverlay('font');
}

function openSettings() {
  els.translationProvider.value = getTranslationProvider();
  updateInstallUI();
  refreshStorageEstimate();
  openOverlay('settings');
}

async function refreshStorageEstimate() {
  if (!els.storageEstimate) return;
  const estimate = await db.getStorageEstimate();
  if (!estimate) {
    els.storageEstimate.textContent = '此瀏覽器未提供用量資訊';
    return;
  }
  const persisted = await db.requestPersistentStorage();
  els.storageEstimate.textContent = `已用 ${formatBytes(estimate.usage)}${estimate.quota ? ` / ${formatBytes(estimate.quota)}` : ''}${persisted ? ' · 持久儲存' : ''}`;
}

function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
}

function updateInstallUI() {
  const standalone = isStandalone();
  els.installBtn.classList.toggle('hidden', standalone || !deferredInstallPrompt);
  if (standalone) {
    els.installState.textContent = '已安裝，從主畫面啟動';
  } else if (deferredInstallPrompt) {
    els.installState.textContent = '點一下完成安裝';
  } else {
    els.installState.textContent = 'Chrome 選單 → 加到主畫面';
  }
}

async function promptInstall() {
  if (isStandalone()) {
    openAlert('已經安裝', '頁間已安裝在這台手機上，可以從主畫面直接開啟。');
    return;
  }
  if (!deferredInstallPrompt) {
    openAlert(
      '安裝到主畫面',
      '請用 Chrome 開啟本頁，點右上角「⋮」選單，選擇「加到主畫面」或「安裝應用程式」。',
    );
    return;
  }
  const prompt = deferredInstallPrompt;
  deferredInstallPrompt = null;
  try {
    await prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice?.outcome === 'accepted') showToast('已加入主畫面。');
    else showToast('已取消安裝。');
  } catch {
    showToast('無法啟動安裝流程，請使用 Chrome 選單。');
  }
  updateInstallUI();
}

/* --------------------------------------------------------------------------
   Service worker / lifecycle
   -------------------------------------------------------------------------- */

let refreshing = false;

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  try {
    const registration = await navigator.serviceWorker.register('./sw.js', { scope: './' });

    const notifyUpdate = (worker) => {
      showToast('頁間有新版本可用。', {
        duration: 9000,
        actionLabel: '更新',
        onAction: () => {
          refreshing = true;
          worker.postMessage({ type: 'SKIP_WAITING' });
        },
      });
    };

    if (registration.waiting && navigator.serviceWorker.controller) notifyUpdate(registration.waiting);

    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) notifyUpdate(worker);
      });
    });

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) window.location.reload();
    });
  } catch (error) {
    console.warn('Service worker registration failed:', error);
  }
}

/* --------------------------------------------------------------------------
   Bind UI
   -------------------------------------------------------------------------- */

function bindUI() {
  // Import triggers and drag/drop.
  $$('.import-trigger').forEach((button) => {
    button.addEventListener('click', () => els.fileInput.click());
  });
  els.fileInput.addEventListener('change', () => {
    const file = els.fileInput.files?.[0];
    if (file) handleFile(file);
  });
  els.importCard.addEventListener('dragover', (event) => {
    event.preventDefault();
    els.importCard.classList.add('is-dragover');
  });
  els.importCard.addEventListener('dragleave', (event) => {
    if (!els.importCard.contains(event.relatedTarget)) els.importCard.classList.remove('is-dragover');
  });
  els.importCard.addEventListener('drop', (event) => {
    event.preventDefault();
    els.importCard.classList.remove('is-dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) handleFile(file);
  });

  els.importBookTitle.addEventListener('input', () => {
    if (pendingImport) pendingImport.titleEdited = els.importBookTitle.value.trim() !== pendingImport.autoTitle;
  });
  els.importTranslationMode.addEventListener('click', (event) => {
    const button = event.target.closest('[data-value]');
    if (button) setImportMode(button.dataset.value);
  });
  els.importStart.addEventListener('click', async () => {
    if (!pendingFile || !pendingImport) return;
    const file = pendingFile;
    const options = {
      title: els.importBookTitle.value.trim(),
      author: els.importAuthor.value.trim(),
      titleEdited: pendingImport.titleEdited,
    };
    closeOverlay('import', { restoreFocus: false });
    await processImport(file, options);
  });

  els.defaultTranslationMode.addEventListener('click', (event) => {
    const button = event.target.closest('[data-value]');
    if (!button) return;
    updateSettings({ defaultTranslationMode: button.dataset.value });
  });

  // Reader/library navigation.
  els.libraryMain.addEventListener('scroll', throttle(() => {
    libraryScrollTop = els.libraryMain.scrollTop;
  }, 150), { passive: true });

  // Font sheet.
  els.fontSizeRange.addEventListener('input', () => {
    updateSettings({ fontSize: Number(els.fontSizeRange.value) });
  });
  els.fontMinus.addEventListener('click', () => {
    updateSettings({ fontSize: clamp(settings.fontSize - 1, 15, 32) });
  });
  els.fontPlus.addEventListener('click', () => {
    updateSettings({ fontSize: clamp(settings.fontSize + 1, 15, 32) });
  });
  els.lineHeightRange.addEventListener('input', () => {
    updateSettings({ lineHeight: Number(els.lineHeightRange.value) });
  });
  els.themeGrid.addEventListener('click', (event) => {
    const button = event.target.closest('[data-theme-value]');
    if (button) updateSettings({ theme: button.dataset.themeValue });
  });
  els.fontFamilyControl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-family]');
    if (button) updateSettings({ fontFamily: button.dataset.family });
  });
  els.resetReaderSettings.addEventListener('click', () => {
    updateSettings({
      fontSize: DEFAULT_SETTINGS.fontSize,
      lineHeight: DEFAULT_SETTINGS.lineHeight,
      theme: DEFAULT_SETTINGS.theme,
      fontFamily: DEFAULT_SETTINGS.fontFamily,
    });
    showToast('已恢復預設閱讀設定。');
  });

  // Settings sheet.
  els.settingsBtn.addEventListener('click', openSettings);
  els.installBtn.addEventListener('click', promptInstall);
  els.settingsInstall.addEventListener('click', promptInstall);
  els.translationProvider.addEventListener('change', () => {
    setTranslationProvider(els.translationProvider.value);
    showToast(els.translationProvider.value === 'google' ? '已改用 Google 翻譯備援。' : '已改用 MyMemory 翻譯。');
  });
  els.clearTranslationCache.addEventListener('click', () => {
    closeOverlay('settings', { restoreFocus: false });
    openConfirm({
      title: '清除翻譯快取？',
      message: '已翻譯的段落快取會移除，下次閱讀時可能需要重新連網翻譯。書籍與筆記不會受影響。',
      confirmLabel: '清除',
      danger: true,
      onConfirm: async () => {
        try {
          await db.clearTranslations();
          showToast('翻譯快取已清除。');
          refreshStorageEstimate();
        } catch {
          showToast('清除失敗，請再試一次。');
        }
      },
    });
  });

  // Book action sheet.
  els.bookActionOpen.addEventListener('click', () => {
    const book = bookActionTarget;
    closeOverlay('book-action', { restoreFocus: false });
    if (book) openBook(book.id);
  });
  els.bookActionExport.addEventListener('click', () => {
    const book = bookActionTarget;
    closeOverlay('book-action', { restoreFocus: false });
    if (book) exportNotesForBook(book, 'md');
  });
  els.bookActionExportTxt.addEventListener('click', () => {
    const book = bookActionTarget;
    closeOverlay('book-action', { restoreFocus: false });
    if (book) exportNotesForBook(book, 'txt');
  });
  els.bookActionDelete.addEventListener('click', () => {
    const book = bookActionTarget;
    closeOverlay('book-action', { restoreFocus: false });
    if (!book) return;
    openConfirm({
      title: `刪除《${book.title}》？`,
      message: '書籍、章節與這本書的所有筆記都會從本機移除，無法復原。',
      confirmLabel: '刪除',
      danger: true,
      onConfirm: async () => {
        try {
          await db.deleteBook(book.id);
          books = books.filter((item) => item.id !== book.id);
          renderBooks();
          showToast('已刪除書籍與筆記。');
        } catch {
          showToast('刪除失敗，請再試一次。');
        }
      },
    });
  });

  // Confirm dialog.
  els.confirmCancel.addEventListener('click', () => closeOverlay('confirm'));
  els.confirmOk.addEventListener('click', async () => {
    const callback = confirmState?.onConfirm;
    closeOverlay('confirm', { restoreFocus: false });
    if (callback) {
      try {
        await callback();
      } catch (error) {
        console.error(error);
        showToast('操作失敗，請再試一次。');
      }
    }
  });

  // Generic close buttons and scrims (drawer is handled by Reader).
  Object.entries(OVERLAY_ROOTS).forEach(([name, key]) => {
    const root = els[key];
    if (!root) return;
    root.addEventListener('click', (event) => {
      const close = event.target.closest('[data-close]');
      if (!close) return;
      closeOverlay(name);
    });
  });

  // Import progress cancel.
  els.processingCancel.addEventListener('click', () => {
    if (!processingRunning) return;
    processingCancelled = true;
    els.processingCancel.disabled = true;
    els.processingCancel.textContent = '正在取消…';
    els.processingDetail.textContent = '會在目前頁面處理完後停止，請稍候。';
  });

  // Global keyboard.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const open = document.querySelector('.overlay:not(.hidden)');
    if (!open) return;
    if (open.id === 'drawer-root') return; // Reader owns this one.
    if (open.id === 'notes-root') notesUI.close();
    else if (open.id === 'confirm-root') closeOverlay('confirm');
    else closeOverlay(open.dataset.overlay);
  });

  // PWA install lifecycle.
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    updateInstallUI();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    updateInstallUI();
    showToast('頁間已安裝到主畫面。');
  });
  window.matchMedia?.('(display-mode: standalone)').addEventListener?.('change', updateInstallUI);

  window.addEventListener('online', () => showToast('已恢復連線。'));
  window.addEventListener('offline', () => showToast('目前離線；已載入的書與筆記仍可閱讀。'));

  window.addEventListener('pagehide', () => {
    persistSettingsDebounced.flush();
  });
}

/* --------------------------------------------------------------------------
   Boot
   -------------------------------------------------------------------------- */

async function boot() {
  els.appVersion.textContent = `v${APP_VERSION}`;
  applySettings();

  reader = new Reader({
    onExit: () => showLibrary(),
    onRequestFont: () => openFontSheet(),
    onOpenNotes: (context) => notesUI.open(context),
    onBookUpdated: (updated) => {
      const index = books.findIndex((book) => book.id === updated.id);
      if (index >= 0) books[index] = { ...books[index], ...updated };
    },
  });

  notesUI = new NotesUI({
    onChanged: (notes) => reader.refreshNotes(notes),
    onJump: (sectionIndex) => {
      closeAllOverlays();
      reader.goTo(sectionIndex);
    },
    onConfirm: (options) => openConfirm(options),
  });

  bindUI();
  updateInstallUI();
  await hydrateSettings();
  await loadBooks();
  registerServiceWorker();
  db.requestPersistentStorage().catch(() => {});
  refreshStorageEstimate();
}

boot().catch((error) => {
  console.error(error);
  showToast('頁間啟動失敗，請重新整理頁面。', { duration: 8000 });
});
