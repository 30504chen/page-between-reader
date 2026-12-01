/* Per-book scratch notes with debounced IndexedDB autosave and Markdown export. */

import {
  deleteNote,
  getNotes,
  noteIdFor,
  saveNote,
} from './db.js';
import {
  $,
  countChars,
  debounce,
  downloadBlob,
  el,
  formatDate,
  formatRelative,
  formatTime,
  icon,
  sanitizeFilename,
  showToast,
  truncate,
} from './utils.js';

function displaySectionTitle(book, section) {
  if (!section) return '—';
  if (book?.language === 'en' && book.translationMode !== 'original' && section.titleTranslated) {
    return section.titleTranslated;
  }
  return section.title;
}

export function buildNotesMarkdown(book, notes) {
  const sorted = [...(notes || [])].sort((a, b) => (a.sectionIdx ?? 0) - (b.sectionIdx ?? 0));
  const lines = [`# 《${book.title}》閱讀筆記`, ''];
  if (book.author) lines.push(`作者：${book.author}`, '');
  lines.push(
    `匯出時間：${formatDate(Date.now(), { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`,
    `筆記數量：${sorted.length} 則`,
    '',
    '---',
    '',
  );

  for (const note of sorted) {
    lines.push(`## ${note.sectionTitle || '未命名章節'}`);
    lines.push('');
    lines.push(`_更新：${formatDate(note.updatedAt, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}_`);
    lines.push('');
    lines.push(String(note.body || '').trim());
    lines.push('');
    lines.push('---');
    lines.push('');
  }

  return `${lines.join('\n').trim()}\n`;
}

export function buildNotesText(book, notes) {
  const sorted = [...(notes || [])].sort((a, b) => (a.sectionIdx ?? 0) - (b.sectionIdx ?? 0));
  const lines = [`《${book.title}》閱讀筆記`, ''];
  if (book.author) lines.push(`作者：${book.author}`, '');
  lines.push(
    `匯出時間：${formatDate(Date.now(), { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`,
    `筆記數量：${sorted.length} 則`,
    '',
    '----------------------------------------',
    '',
  );

  for (const note of sorted) {
    lines.push(`【${note.sectionTitle || '未命名章節'}】`);
    lines.push(`更新：${formatDate(note.updatedAt, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`);
    lines.push('');
    lines.push(String(note.body || '').trim());
    lines.push('');
    lines.push('----------------------------------------');
    lines.push('');
  }

  return `${lines.join('\n').trim()}\n`;
}

export function exportBookNotes(book, notes, format = 'md') {
  if (!notes?.length) {
    showToast('這本書還沒有筆記可以匯出。');
    return false;
  }
  const plainText = format === 'txt';
  const content = `\ufeff${plainText ? buildNotesText(book, notes) : buildNotesMarkdown(book, notes)}`;
  const extension = plainText ? 'txt' : 'md';
  const mime = plainText ? 'text/plain;charset=utf-8' : 'text/markdown;charset=utf-8';
  const filename = `${sanitizeFilename(`${book.title}-閱讀筆記`, '頁間筆記')}.${extension}`;
  downloadBlob(new Blob([content], { type: mime }), filename);
  showToast(plainText ? '筆記已匯出為純文字。' : '筆記已匯出為 Markdown。');
  return true;
}

export class NotesUI {
  constructor({ onChanged, onJump, onConfirm } = {}) {
    this.onChanged = onChanged;
    this.onJump = onJump;
    this.onConfirm = onConfirm;

    this.root = $('#notes-root');
    this.input = $('#note-input');
    this.status = $('#note-save-status');
    this.charCount = $('#note-char-count');
    this.sectionTitle = $('#note-section-title');
    this.list = $('#notes-list');
    this.count = $('#notes-count');
    this.exportButton = $('#export-notes');
    this.exportTextButton = $('#export-notes-txt');

    this.book = null;
    this.section = null;
    this.sections = [];
    this.notes = [];
    this.isOpen = false;
    this.saving = false;
    this.pendingBody = null;
    this.lastSavedAt = 0;

    this.debouncedSave = debounce(() => this._saveNow(), 650);

    this._bindEvents();
  }

  _bindEvents() {
    this.input?.addEventListener('input', () => {
      this._resizeInput();
      this._updateCharCount();
      this._setStatus('正在儲存…', 'saving');
      this.pendingBody = this.input.value;
      this.debouncedSave();
    });

    this.input?.addEventListener('blur', () => {
      if (this.pendingBody != null) this.debouncedSave.flush();
    });

    this.exportButton?.addEventListener('click', async () => {
      this.debouncedSave.cancel();
      await this._saveNow();
      exportBookNotes(this.book, this.notes, 'md');
    });

    this.exportTextButton?.addEventListener('click', async () => {
      this.debouncedSave.cancel();
      await this._saveNow();
      exportBookNotes(this.book, this.notes, 'txt');
    });

    this.root?.addEventListener('click', (event) => {
      if (event.target.closest('[data-close="notes"]')) this.close();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.isOpen) {
        this.debouncedSave.flush();
      }
    });
  }

  _resizeInput() {
    if (!this.input) return;
    this.input.style.height = 'auto';
    const next = Math.min(Math.max(126, this.input.scrollHeight + 2), Math.round(window.innerHeight * 0.32));
    this.input.style.height = `${next}px`;
  }

  _updateCharCount() {
    const length = this.input?.value.length || 0;
    if (this.charCount) this.charCount.textContent = `${length} 字`;
  }

  _setStatus(text, state = '') {
    if (!this.status) return;
    this.status.textContent = text;
    this.status.classList.toggle('is-saving', state === 'saving');
    this.status.classList.toggle('is-saved', state === 'saved');
    this.status.classList.toggle('is-error', state === 'error');
  }

  async open({ book, section, sections }) {
    this.book = book;
    this.section = section;
    this.sections = sections || [];
    this.isOpen = true;
    this.pendingBody = null;

    try {
      this.notes = await getNotes(book.id);
    } catch {
      this.notes = [];
    }

    const current = this.notes.find((note) => note.sectionId === section.id);
    this.input.value = current?.body || '';
    this._updateCharCount();
    this._resizeInput();
    this.sectionTitle.textContent = displaySectionTitle(book, section);
    this._setStatus(current ? `上次儲存 ${formatTime(current.updatedAt)}` : '自動儲存於本機', current ? 'saved' : '');
    this.renderList();
    this.root.classList.remove('hidden');
    requestAnimationFrame(() => {
      this.input.focus({ preventScroll: true });
      this.input.setSelectionRange(this.input.value.length, this.input.value.length);
    });
  }

  close() {
    if (!this.isOpen) return;
    this.debouncedSave.flush();
    this.isOpen = false;
    this.root.classList.add('hidden');
    this.input.blur();
  }

  async _saveNow() {
    if (!this.book || !this.section || this.saving) return;
    const body = String(this.input?.value || '').trim();
    this.pendingBody = null;
    const existing = this.notes.find((note) => note.sectionId === this.section.id);
    const id = noteIdFor(this.book.id, this.section.id);

    if (!body) {
      if (existing) {
        try {
          await deleteNote(id);
          this.notes = this.notes.filter((note) => note.id !== id);
          this.renderList();
          this._setStatus('已清除本節筆記', 'saved');
          this.onChanged?.(this.notes);
        } catch {
          this._setStatus('清除失敗，請再試一次', 'error');
        }
      } else {
        this._setStatus('自動儲存於本機');
      }
      return;
    }

    this.saving = true;
    const now = Date.now();
    const note = {
      id,
      bookId: this.book.id,
      bookTitle: this.book.title,
      sectionId: this.section.id,
      sectionIdx: this.section.idx,
      sectionTitle: displaySectionTitle(this.book, this.section),
      body,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    try {
      await saveNote(note);
      const index = this.notes.findIndex((item) => item.id === id);
      if (index >= 0) this.notes[index] = note;
      else this.notes.push(note);
      this.notes.sort((a, b) => (a.sectionIdx ?? 0) - (b.sectionIdx ?? 0));
      this.lastSavedAt = now;
      this._setStatus(`已儲存 · ${formatTime(now)}`, 'saved');
      this.renderList();
      this.onChanged?.(this.notes);
    } catch {
      this._setStatus('儲存失敗，請確認瀏覽器儲存空間', 'error');
    } finally {
      this.saving = false;
      if (this.pendingBody != null && this.pendingBody !== body) this.debouncedSave();
    }
  }

  renderList() {
    if (!this.list) return;
    this.list.replaceChildren();
    this.count.textContent = `${this.notes.length} 則`;

    if (!this.notes.length) {
      this.list.append(el('p', { class: 'notes-empty' }, '還沒有筆記。從目前章節寫下第一句話吧。'));
      return;
    }

    const currentId = this.section ? noteIdFor(this.book.id, this.section.id) : '';
    for (const note of this.notes) {
      const item = el('div', { class: `note-item${note.id === currentId ? ' is-current' : ''}` });
      const main = el('button', { class: 'note-item-main', type: 'button' });
      main.append(
        el('span', { class: 'note-item-title' }, note.sectionTitle || '未命名章節'),
        el('span', { class: 'note-item-body' }, truncate(note.body, 100)),
        el('span', { class: 'note-item-time' }, `${formatRelative(note.updatedAt)} · ${countChars(note.body)} 字`),
      );
      main.addEventListener('click', () => {
        this.debouncedSave.flush();
        this.close();
        this.onJump?.(note.sectionIdx);
      });

      const remove = el('button', {
        class: 'note-item-delete',
        type: 'button',
        'aria-label': `刪除「${note.sectionTitle || '這則筆記'}」`,
      }, icon('trash'));
      remove.addEventListener('click', () => {
        this.onConfirm?.({
          title: '刪除這則筆記？',
          message: `「${note.sectionTitle || '未命名章節'}」的筆記會從本機移除。`,
          confirmLabel: '刪除',
          danger: true,
          onConfirm: () => this._deleteNote(note),
        });
      });

      item.append(main, remove);
      this.list.append(item);
    }
  }

  async _deleteNote(note) {
    try {
      await deleteNote(note.id);
      this.notes = this.notes.filter((item) => item.id !== note.id);
      if (this.section && note.sectionId === this.section.id) {
        this.input.value = '';
        this._updateCharCount();
        this._resizeInput();
        this._setStatus('筆記已刪除', 'saved');
      }
      this.renderList();
      this.onChanged?.(this.notes);
      showToast('筆記已刪除。');
    } catch {
      showToast('刪除失敗，請再試一次。');
    }
  }
}
