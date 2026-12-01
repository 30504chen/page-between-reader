/* Reading view: section rendering, TOC drawer, translation state, navigation. */

import { getNotes, saveSection, updateBook } from './db.js';
import { isSectionTranslated, translateSection } from './translate.js';
import {
  $,
  clamp,
  el,
  focusSafely,
  icon,
  showToast,
  truncate,
} from './utils.js';

const LANGUAGE_LABELS = {
  'zh-Hant': '繁體中文',
  'zh-Hans': '簡體中文',
  en: 'English',
  mixed: '中英混合',
  ja: '日文',
  unknown: '未知語言',
};

export class Reader {
  constructor({
    onExit,
    onRequestFont,
    onOpenNotes,
    onBookUpdated,
    onTocOpen,
  } = {}) {
    this.onExit = onExit;
    this.onRequestFont = onRequestFont;
    this.onOpenNotes = onOpenNotes;
    this.onBookUpdated = onBookUpdated;
    this.onTocOpen = onTocOpen;

    this.book = null;
    this.sections = [];
    this.currentIndex = 0;
    this.notesBySection = new Map();
    this.settings = {
      fontSize: 19,
      lineHeight: 1.9,
      theme: 'paper',
      fontFamily: 'serif',
    };
    this.collapsedParts = new Set();
    this.translationController = null;
    this.translationBanner = null;
    this.autoTriedFor = '';
    this.isOpen = false;
    this.lastFocus = null;
    this._lastSavedIndex = -1;
    this._tocInitialized = false;

    this.screen = $('#reader-screen');
    this.scroll = $('#reader-scroll');
    this.article = $('#reader-article');
    this.bookTitle = $('#reader-book-title');
    this.sectionLabel = $('#reader-section-label');
    this.percent = $('#reader-percent');
    this.progressBar = $('#reader-progress-bar');
    this.dockPrev = $('#dock-prev');
    this.dockNext = $('#dock-next');
    this.notesDot = $('#notes-dot');
    this.drawerRoot = $('#drawer-root');
    this.drawerTitle = $('#drawer-title');
    this.drawerProgress = $('#drawer-progress');
    this.drawerNoteCount = $('#drawer-note-count');
    this.tocList = $('#toc-list');
    this.dock = this.screen.querySelector('.reader-dock');

    this._bindEvents();
  }

  _bindEvents() {
    $('#reader-back')?.addEventListener('click', () => this.onExit?.());
    this.screen.querySelector('[data-action="toc"]')?.addEventListener('click', () => this.openToc());
    this.dockPrev?.addEventListener('click', () => this.goPrevious());
    this.dockNext?.addEventListener('click', () => this.goNext());
    this.screen.querySelector('[data-action="font"]')?.addEventListener('click', () => this.onRequestFont?.());
    $('#dock-notes')?.addEventListener('click', () => this.openNotes());

    this.drawerRoot?.addEventListener('click', (event) => {
      if (event.target.closest('[data-close="drawer"]')) this.closeToc();
    });

    document.addEventListener('keydown', (event) => this._handleKeydown(event));

    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartedAt = 0;
    this.scroll?.addEventListener('touchstart', (event) => {
      if (event.touches.length !== 1) return;
      touchStartX = event.touches[0].clientX;
      touchStartY = event.touches[0].clientY;
      touchStartedAt = Date.now();
    }, { passive: true });
    this.scroll?.addEventListener('touchend', (event) => {
      if (!this.isOpen || this._hasOpenOverlay()) return;
      if (event.changedTouches.length !== 1) return;
      const dx = event.changedTouches[0].clientX - touchStartX;
      const dy = event.changedTouches[0].clientY - touchStartY;
      const elapsed = Date.now() - touchStartedAt;
      if (elapsed > 900) return;
      if (Math.abs(dx) < 62 || Math.abs(dx) < Math.abs(dy) * 1.45) return;
      if (dx < 0) this.goNext();
      else this.goPrevious();
    }, { passive: true });
  }

  _handleKeydown(event) {
    if (!this.isOpen) return;
    const target = event.target;
    if (target instanceof HTMLElement && (
      target.matches('input, textarea, select, [contenteditable="true"]')
      || target.closest('[contenteditable="true"]')
    )) return;
    if (this._hasOpenOverlay()) {
      if (event.key === 'Escape' && !this.drawerRoot.classList.contains('hidden')) {
        event.preventDefault();
        this.closeToc();
      }
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      event.preventDefault();
      this.goPrevious();
    } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      event.preventDefault();
      this.goNext();
    } else if (event.key === 'Escape') {
      this.onExit?.();
    }
  }

  _hasOpenOverlay() {
    return Boolean(document.querySelector('.overlay:not(.hidden)'));
  }

  async open(book, sections, { settings } = {}) {
    this.book = book;
    this.sections = sections;
    this.isOpen = true;
    this._lastSavedIndex = -1;
    this._tocInitialized = false;
    this.collapsedParts = new Set();
    this.autoTriedFor = '';

    if (settings) this.setSettings(settings);

    const lastId = book.lastSectionId;
    const found = sections.findIndex((section) => section.id === lastId);
    this.currentIndex = found >= 0 ? found : clamp(book.lastSectionIdx ?? 0, 0, Math.max(0, sections.length - 1));

    try {
      const notes = await getNotes(book.id);
      this.notesBySection = new Map(notes.map((note) => [note.sectionId, note]));
    } catch {
      this.notesBySection = new Map();
    }

    this.bookTitle.textContent = book.title;
    this.renderToc();
    this.renderSection({ preserveScroll: false });
    this.screen.classList.remove('hidden');
  }

  close() {
    this.isOpen = false;
    this.translationController?.abort();
    this.translationController = null;
    this.closeToc();
    this.screen.classList.add('hidden');
  }

  setSettings(settings) {
    this.settings = { ...this.settings, ...settings };
    document.documentElement.style.setProperty('--reader-font-size', `${this.settings.fontSize}px`);
    document.documentElement.style.setProperty('--reader-line-height', String(this.settings.lineHeight));
    document.documentElement.style.setProperty(
      '--reader-font',
      this.settings.fontFamily === 'sans'
        ? 'var(--font-sans)'
        : 'var(--font-serif)',
    );
    document.body.dataset.theme = this.settings.theme || 'paper';
  }

  getSettings() {
    return { ...this.settings };
  }

  getCurrentSection() {
    return this.sections[this.currentIndex] || null;
  }

  getContext() {
    return {
      book: this.book,
      section: this.getCurrentSection(),
      sections: this.sections,
    };
  }

  async refreshNotes(notes) {
    this.notesBySection = new Map((notes || []).map((note) => [note.sectionId, note]));
    this.updateNoteIndicators();
    this.updateNotePreview();
    this.renderToc();
  }

  updateNoteIndicators() {
    const section = this.getCurrentSection();
    const note = section ? this.notesBySection.get(section.id) : null;
    this.notesDot?.classList.toggle('hidden', !note?.body?.trim());
    this.drawerNoteCount.textContent = `${this.notesBySection.size} 則筆記`;
  }

  updateNotePreview() {
    const slot = this.article.querySelector('.note-slot');
    if (!slot) return;
    slot.replaceChildren();
    const section = this.getCurrentSection();
    const note = section ? this.notesBySection.get(section.id) : null;
    if (!note?.body?.trim()) return;

    const card = el('div', { class: 'note-preview' });
    const head = el('div', { class: 'note-preview-head' }, icon('note'), '本節筆記');
    const body = el('p', {}, truncate(note.body, 240));
    const button = el('button', { type: 'button' }, '編輯本節筆記');
    button.addEventListener('click', () => this.openNotes());
    card.append(head, body, button);
    slot.append(card);
  }

  openNotes() {
    const context = this.getContext();
    if (!context.section) return;
    this.onOpenNotes?.(context);
  }

  async goTo(index, { fromToc = false, preserveScroll = false } = {}) {
    const next = clamp(Number(index), 0, this.sections.length - 1);
    if (fromToc) this.closeToc();
    if (next === this.currentIndex && !preserveScroll) return;
    this.translationController?.abort();
    this.translationController = null;
    this.autoTriedFor = '';
    this.currentIndex = next;
    this.renderSection({ preserveScroll });
    try {
      navigator.vibrate?.(7);
    } catch {
      // Vibration is a nice-to-have.
    }
  }

  goPrevious() {
    if (this.currentIndex <= 0) return;
    this.goTo(this.currentIndex - 1);
  }

  goNext() {
    if (this.currentIndex >= this.sections.length - 1) return;
    this.goTo(this.currentIndex + 1);
  }

  _displayTitle(section) {
    if (!section) return '';
    if (this.book?.language === 'en'
      && this.book.translationMode !== 'original'
      && section.titleTranslated) {
      return section.titleTranslated;
    }
    return section.title;
  }

  renderSection({ preserveScroll = false } = {}) {
    const section = this.getCurrentSection();
    if (!section) return;
    const previousScroll = preserveScroll ? this.scroll.scrollTop : 0;
    this.translationController?.abort();
    this.translationController = null;
    this.translationBanner = null;

    const total = this.sections.length;
    const index = this.currentIndex;
    const percent = Math.round(((index + 1) / total) * 100);
    this.sectionLabel.textContent = `第 ${index + 1} / ${total} 節`;
    this.percent.textContent = `${percent}%`;
    this.progressBar.style.width = `${percent}%`;
    this.dockPrev.disabled = index <= 0;
    this.dockNext.disabled = index >= total - 1;

    this.article.replaceChildren();
    const showingChinese = this.book?.language !== 'en'
      || this.book?.translationMode === 'bilingual'
      || Boolean(section.titleTranslated)
      || isSectionTranslated(section);
    this.article.lang = showingChinese ? 'zh-Hant' : 'en';

    const eyebrowText = section.isSubsection && section.chapterTitle
      ? section.chapterTitle
      : (section.partTitle || '正文');
    const eyebrow = el(
      'div',
      { class: 'reader-eyebrow' },
      eyebrowText,
      el('span', { class: 'sr-only' }, ` · 第 ${index + 1} 節`),
    );

    const title = el('h1', { class: 'reader-title' }, this._displayTitle(section));
    if (this.book?.language === 'en'
      && this.book.translationMode === 'bilingual'
      && section.titleTranslated
      && section.titleTranslated !== section.title) {
      title.append(el('span', { class: 'reader-title-original', lang: 'en' }, section.title));
    }

    const metaParts = [
      `${section.charCount?.toLocaleString('zh-TW') || 0} 字`,
      LANGUAGE_LABELS[this.book?.language] || '文字',
    ];
    if (this.book?.language === 'en') {
      metaParts.push(
        this.book.translationMode === 'bilingual'
          ? '英中對照'
          : this.book.translationMode === 'original'
            ? '原文'
            : '繁體翻譯',
      );
    }
    const meta = el('div', { class: 'reader-meta' });
    metaParts.forEach((part, partIndex) => {
      if (partIndex) meta.append(el('span', { class: 'dot', 'aria-hidden': 'true' }));
      meta.append(el('span', {}, part));
    });

    this.article.append(eyebrow, title, meta);

    const needsTranslation = this.book?.language === 'en'
      && this.book.translationMode !== 'original'
      && !isSectionTranslated(section);
    if (needsTranslation) {
      this.translationBanner = this._createTranslationBanner();
      this.article.append(this.translationBanner);
    }

    const prose = el('div', { class: 'prose' });
    for (const block of section.blocks || []) {
      prose.append(this._renderBlock(block));
    }
    this.article.append(prose);

    const noteSlot = el('div', { class: 'note-slot' });
    this.article.append(noteSlot);
    this.updateNotePreview();

    const endNav = el('div', { class: 'end-nav' });
    const prevButton = el('button', {
      type: 'button',
      disabled: index <= 0,
    });
    if (index > 0) {
      prevButton.append(icon('chevron-left'));
      const copy = el('span');
      copy.append('上一節', el('small', {}, truncate(this._displayTitle(this.sections[index - 1]), 16)));
      prevButton.append(copy);
      prevButton.addEventListener('click', () => this.goPrevious());
    } else {
      prevButton.append('已是第一節');
    }

    const nextButton = el('button', {
      type: 'button',
      class: 'next',
      disabled: index >= total - 1,
    });
    if (index < total - 1) {
      const copy = el('span');
      copy.append('下一節', el('small', {}, truncate(this._displayTitle(this.sections[index + 1]), 16)));
      nextButton.append(copy, icon('chevron-right'));
      nextButton.addEventListener('click', () => this.goNext());
    } else {
      nextButton.append('全書完');
    }
    endNav.append(prevButton, nextButton);
    this.article.append(endNav);

    this.scroll.scrollTop = preserveScroll ? previousScroll : 0;
    this.updateNoteIndicators();
    this._markCurrentToc();

    if (this._lastSavedIndex !== index) {
      this._lastSavedIndex = index;
      this._saveProgress(section, index);
    }

    if (needsTranslation) {
      if (this.autoTriedFor === section.id) {
        this._showTranslationError('翻譯暫時沒有完成。你可以按「重試」再試一次。');
      } else {
        this.autoTriedFor = section.id;
        if (navigator.onLine === false) {
          this._showTranslationError('目前離線，先顯示原文。連線後可再翻譯本節。', { offline: true });
        } else {
          this._startTranslation();
        }
      }
    }
  }

  _renderBlock(block) {
    const mode = this.book?.translationMode || 'original';
    const bilingual = this.book?.language === 'en' && mode === 'bilingual';
    const hasTranslation = Boolean(block.translation);
    const text = mode !== 'bilingual' && hasTranslation ? block.translation : block.text;
    const type = block.type || 'paragraph';

    if (bilingual) {
      const pair = el('div', { class: `bilingual-pair${type === 'heading' ? ' heading-pair' : ''}` });
      const original = el('div', { class: 'bilingual-original', lang: 'en' });
      original.append(el('span', { class: 'en-label', 'aria-hidden': 'true' }, 'EN'));
      original.append(textOrBlock(block.text, type));
      pair.append(original);
      if (hasTranslation) {
        const translated = el(type === 'heading' ? 'div' : 'p', { class: 'bilingual-translation' });
        translated.textContent = block.translation;
        pair.append(translated);
      }
      return pair;
    }

    return renderBlockElement(block, text, type);
  }

  _createTranslationBanner() {
    const banner = el('div', { class: 'reader-translation-banner' });
    const top = el('div', { class: 'banner-top' });
    top.append(icon('translate'), el('span', { class: 'banner-label' }, '正在翻譯本節…'), el('span', { class: 'spacer' }));
    const detail = el('p', { class: 'banner-detail' }, '分段處理中，已翻譯的段落會自動快取。');
    const track = el('div', { class: 'progress-track' }, el('span'));
    banner.append(top, detail, track);
    return banner;
  }

  _setBannerProgress(progress) {
    if (!this.translationBanner) return;
    const bar = this.translationBanner.querySelector('.progress-track span');
    const label = this.translationBanner.querySelector('.banner-label');
    const detail = this.translationBanner.querySelector('.banner-detail');
    if (bar) bar.style.width = `${progress.percent || 0}%`;
    if (label) label.textContent = `正在翻譯本節 ${progress.percent || 0}%`;
    if (detail) {
      detail.textContent = progress.cachedChunks
        ? `已快取 ${progress.cachedChunks} / ${progress.totalChunks} 段，重複內容不會再請求。`
        : '分段處理中，已翻譯的段落會自動快取。';
    }
  }

  _showTranslationError(message, { offline = false } = {}) {
    if (!this.translationBanner) return;
    this.translationBanner.classList.add('is-error');
    const label = this.translationBanner.querySelector('.banner-label');
    const detail = this.translationBanner.querySelector('.banner-detail');
    const track = this.translationBanner.querySelector('.progress-track');
    if (label) label.textContent = offline ? '離線中，顯示原文' : '本節尚未完成翻譯';
    if (detail) detail.textContent = message;
    track?.remove();
    const top = this.translationBanner.querySelector('.banner-top');
    const oldButton = top?.querySelector('button');
    oldButton?.remove();
    const retry = el('button', { type: 'button' }, '重試');
    retry.addEventListener('click', () => {
      this.autoTriedFor = '';
      this.renderSection({ preserveScroll: true });
    });
    top?.append(retry);
  }

  async _startTranslation() {
    const section = this.getCurrentSection();
    if (!section || this.translationController) return;
    if (isSectionTranslated(section)) return;

    const controller = new AbortController();
    this.translationController = controller;
    if (this.translationBanner) {
      this.translationBanner.classList.remove('is-error');
      const label = this.translationBanner.querySelector('.banner-label');
      if (label) label.textContent = '正在翻譯本節…';
    }

    try {
      const updated = await translateSection(section, this.book, {
        signal: controller.signal,
        onProgress: (progress) => this._setBannerProgress(progress),
      });
      if (controller.signal.aborted) return;
      if (!updated || updated === section) return;
      this.sections[this.currentIndex] = updated;
      await saveSection(updated);
      this.renderToc();
      this.renderSection({ preserveScroll: true });
    } catch (error) {
      if (error?.name === 'AbortError') return;
      this._showTranslationError(error?.message || '翻譯暫時無法完成，請稍後再試。');
    } finally {
      if (this.translationController === controller) this.translationController = null;
    }
  }

  _saveProgress(section, index) {
    if (!this.book) return;
    const patch = {
      lastSectionId: section.id,
      lastSectionIdx: index,
      progress: (index + 1) / Math.max(1, this.sections.length),
      lastReadAt: Date.now(),
    };
    this.book = { ...this.book, ...patch };
    updateBook(this.book.id, patch)
      .then((updated) => {
        if (updated) {
          this.book = { ...this.book, ...updated };
          this.onBookUpdated?.(updated);
        }
      })
      .catch(() => {
        // Progress is best-effort; reading must never be blocked by a write error.
      });
  }

  openToc() {
    if (!this.isOpen) return;
    this.lastFocus = document.activeElement;
    this.renderToc();
    this.drawerTitle.textContent = this.book?.title || '章節';
    this.drawerProgress.textContent = `第 ${this.currentIndex + 1} / ${this.sections.length} 節`;
    this.drawerNoteCount.textContent = `${this.notesBySection.size} 則筆記`;
    this.drawerRoot.classList.remove('hidden');
    this.onTocOpen?.();
    requestAnimationFrame(() => {
      const current = this.tocList.querySelector('.toc-section.is-current');
      current?.scrollIntoView({ block: 'center' });
      focusSafely(this.drawerRoot.querySelector('[data-close="drawer"]'));
    });
  }

  closeToc() {
    if (!this.drawerRoot || this.drawerRoot.classList.contains('hidden')) return;
    this.drawerRoot.classList.add('hidden');
    focusSafely(this.lastFocus);
    this.lastFocus = null;
  }

  renderToc() {
    if (!this.tocList) return;
    const section = this.getCurrentSection();
    if (!this._tocInitialized) {
      const currentPart = section?.partIndex ?? 0;
      this.collapsedParts = new Set(
        [...new Set(this.sections.map((item) => item.partIndex))]
          .filter((partIndex) => partIndex !== currentPart),
      );
      this._tocInitialized = true;
    }

    this.tocList.replaceChildren();
    let currentPartIndex = null;
    let partWrapper = null;
    let sectionList = null;

    for (const item of this.sections) {
      if (item.partIndex !== currentPartIndex) {
        currentPartIndex = item.partIndex;
        const collapsed = this.collapsedParts.has(item.partIndex);
        partWrapper = el('div', {
          class: `toc-part${collapsed ? ' is-collapsed' : ''}`,
          dataset: { partIndex: String(item.partIndex) },
        });

        const toggle = el('button', { class: 'toc-part-toggle', type: 'button' });
        toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        toggle.append(
          icon('chevron-down'),
          el('span', { class: 'toc-part-title' }, item.partTitle || '正文'),
          el('span', { class: 'toc-part-count' }, ''),
        );
        toggle.addEventListener('click', () => {
          const isCollapsed = partWrapper.classList.toggle('is-collapsed');
          toggle.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
          if (isCollapsed) this.collapsedParts.add(item.partIndex);
          else this.collapsedParts.delete(item.partIndex);
        });

        sectionList = el('div', { class: 'toc-sections' });
        partWrapper.append(toggle, sectionList);
        this.tocList.append(partWrapper);
      }

      const note = this.notesBySection.get(item.id);
      const sectionClass = item.isSubsection ? ' is-subsection' : ' is-chapter';
      const button = el('button', {
        class: `toc-section${sectionClass}${item.idx === this.currentIndex ? ' is-current' : ''}`,
        type: 'button',
        dataset: { sectionIndex: String(item.idx) },
        'aria-current': item.idx === this.currentIndex ? 'true' : 'false',
      });
      button.append(el('span', { class: 'toc-section-title' }, this._displayTitle(item)));
      if (note?.body?.trim()) button.append(el('span', { class: 'toc-note-dot', 'aria-label': '有筆記' }));
      button.addEventListener('click', () => this.goTo(item.idx, { fromToc: true }));
      sectionList.append(button);

      if (partWrapper) {
        const count = partWrapper.querySelector('.toc-part-count');
        if (count) count.textContent = String(Number(count.textContent || 0) + 1);
      }
    }

    this._markCurrentToc();
  }

  _markCurrentToc() {
    if (!this.tocList) return;
    this.tocList.querySelectorAll('.toc-section').forEach((button) => {
      const isCurrent = Number(button.dataset.sectionIndex) === this.currentIndex;
      button.classList.toggle('is-current', isCurrent);
      button.setAttribute('aria-current', isCurrent ? 'true' : 'false');
    });
    const section = this.getCurrentSection();
    if (section) {
      const part = this.tocList.querySelector(`.toc-part[data-part-index="${section.partIndex}"]`);
      if (part?.classList.contains('is-collapsed')) {
        part.classList.remove('is-collapsed');
        part.querySelector('.toc-part-toggle')?.setAttribute('aria-expanded', 'true');
        this.collapsedParts.delete(section.partIndex);
      }
    }
  }
}

function textOrBlock(text, type) {
  if (type === 'heading') return el('strong', {}, text);
  return document.createTextNode(text);
}

function renderBlockElement(block, text, type) {
  if (type === 'heading') {
    const level = block.level === 1 ? 'h3' : 'h4';
    return el(level, {}, text);
  }
  if (type === 'quote') {
    return el('blockquote', {}, el('p', {}, text));
  }
  if (type === 'list') {
    return el('p', { class: 'list-item' }, text);
  }
  return el('p', {}, text);
}
