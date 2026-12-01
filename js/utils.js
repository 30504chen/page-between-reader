/* Small, dependency-free helpers shared by the app modules. */

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'html') {
      node.innerHTML = value;
    } else if (key === 'text') {
      node.textContent = value;
    } else if (key === 'value') {
      node.value = value;
    } else if (value === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(value));
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function icon(name, className = 'icon') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

export function escapeHTML(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function uid(prefix = 'id') {
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${random}`;
}

export function debounce(fn, wait = 300) {
  let timer = 0;
  let lastArgs = null;
  const wrapped = (...args) => {
    lastArgs = args;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = 0;
      fn(...lastArgs);
    }, wait);
  };
  wrapped.flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
      if (lastArgs) fn(...lastArgs);
    }
  };
  wrapped.cancel = () => {
    clearTimeout(timer);
    timer = 0;
    lastArgs = null;
  };
  return wrapped;
}

export function throttle(fn, wait = 100) {
  let last = 0;
  let timer = 0;
  return (...args) => {
    const now = Date.now();
    const remaining = wait - (now - last);
    if (remaining <= 0) {
      clearTimeout(timer);
      timer = 0;
      last = now;
      fn(...args);
    } else if (!timer) {
      timer = setTimeout(() => {
        timer = 0;
        last = Date.now();
        fn(...args);
      }, remaining);
    }
  };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function yieldToUI() {
  if (globalThis.scheduler?.yield) {
    try {
      await globalThis.scheduler.yield();
      return;
    } catch {
      // fall through
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

export function normalizeText(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\u00ad/g, '')
    // Some PDF fonts expose Kangxi radicals / compatibility ideographs
    // (for example ⾴ instead of 頁). NFKC maps them back to normal CJK.
    .replace(/[\u2e80-\u2eff\u2f00-\u2fdf\uf900-\ufaff\u2f800-\u2fa1f]/g, (char) => char.normalize('NFKC'))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function isCjkChar(char) {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(char);
}

export function isLatinChar(char) {
  return /[A-Za-z\u00c0-\u024f]/.test(char);
}

export function countCjk(value) {
  const matches = String(value).match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g);
  return matches ? matches.length : 0;
}

export function countLatin(value) {
  const matches = String(value).match(/[A-Za-z\u00c0-\u024f]/g);
  return matches ? matches.length : 0;
}

export function countChars(value) {
  return String(value ?? '').replace(/\s+/g, '').length;
}

export function joinSmart(left, right, { englishSpace = true } = {}) {
  const a = String(left ?? '').trimEnd();
  const b = String(right ?? '').trimStart();
  if (!a) return b;
  if (!b) return a;
  const leftChar = a.at(-1);
  const rightChar = b[0];
  if (leftChar === '-' && /[a-z]/.test(rightChar)) {
    return `${a.slice(0, -1)}${b}`;
  }
  if (isCjkChar(leftChar) || isCjkChar(rightChar)) {
    return `${a}${b}`;
  }
  if (!englishSpace) return `${a}${b}`;
  if (/[\s([{“‘"']/.test(leftChar) || /[\s)\]},.;:!?%’”"']/.test(rightChar)) {
    return `${a}${b}`;
  }
  return `${a} ${b}`;
}

export function truncate(value, max = 80) {
  const text = String(value ?? '').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

export function stripExtension(name) {
  return String(name ?? '').replace(/\.[^.]+$/, '');
}

export function titleFromFilename(name) {
  return stripExtension(name)
    .replace(/[_]+/g, ' ')
    .replace(/\s*[\[(（【](?:z-lib|libgen|pdf|epub|scan|ocr|v?\d+(?:\.\d+)*)[\])）】]\s*/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function fileExtension(name) {
  return String(name ?? '').split('.').pop()?.toLowerCase() || '';
}

export function sanitizeFilename(name, fallback = '頁間筆記') {
  const clean = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  return clean || fallback;
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(value < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(value / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDate(timestamp, options = {}) {
  if (!timestamp) return '—';
  try {
    return new Intl.DateTimeFormat('zh-TW', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      ...options,
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleDateString();
  }
}

export function formatTime(timestamp) {
  if (!timestamp) return '';
  try {
    return new Intl.DateTimeFormat('zh-TW', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleTimeString();
  }
}

export function formatRelative(timestamp) {
  if (!timestamp) return '—';
  const diff = Date.now() - Number(timestamp);
  if (diff < 60_000) return '剛剛';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分鐘前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小時前`;
  if (diff < 172_800_000) return '昨天';
  if (diff < 604_800_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return formatDate(timestamp, { year: undefined });
}

export function getInitials(title) {
  const clean = String(title ?? '').replace(/\s+/g, '');
  return clean.slice(0, 2) || '書';
}

const COVER_TONES = [
  ['#3f6f5a', '#274b3c'],
  ['#8b5a44', '#5f3b2c'],
  ['#4b5f7a', '#303e52'],
  ['#7a6a3f', '#514629'],
  ['#6f4f72', '#49314b'],
  ['#3f6c72', '#294a4f'],
];

export function coverTone(seed) {
  let hash = 0;
  const text = String(seed ?? '');
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  }
  return COVER_TONES[hash % COVER_TONES.length];
}

export function sanitizeHTMLText(value) {
  return String(value ?? '').replace(/\u0000/g, '');
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* --------------------------------------------------------------------------
   Hashing / downloading / toast
   -------------------------------------------------------------------------- */

export async function sha256Hex(value) {
  const data = new TextEncoder().encode(String(value));
  if (globalThis.crypto?.subtle) {
    try {
      const digest = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    } catch {
      // Fall through to the fast non-cryptographic fallback.
    }
  }
  let hashA = 0x811c9dc5;
  let hashB = 0x9e3779b9;
  for (let index = 0; index < data.length; index += 1) {
    hashA ^= data[index];
    hashA = Math.imul(hashA, 0x01000193) >>> 0;
    hashB ^= data[index] + index;
    hashB = Math.imul(hashB, 0x85ebca6b) >>> 0;
  }
  return `${hashA.toString(16).padStart(8, '0')}${hashB.toString(16).padStart(8, '0')}`;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

let toastTimer = 0;

export function hideToast() {
  const toast = document.getElementById('toast');
  if (!toast || toast.classList.contains('hidden')) return;
  clearTimeout(toastTimer);
  toast.classList.add('is-leaving');
  setTimeout(() => {
    toast.classList.add('hidden');
    toast.classList.remove('is-leaving');
    toast.replaceChildren();
  }, 180);
}

export function showToast(message, { duration = 3400, actionLabel = '', onAction = null } = {}) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  clearTimeout(toastTimer);
  toast.classList.remove('hidden', 'is-leaving');
  toast.replaceChildren();
  toast.append(el('span', { class: 'toast-message' }, message));
  if (actionLabel) {
    const action = el('button', { class: 'toast-action', type: 'button' }, actionLabel);
    action.addEventListener('click', () => {
      hideToast();
      onAction?.();
    });
    toast.append(action);
  }
  toastTimer = setTimeout(hideToast, Math.max(1600, duration));
}

export function setPressed(button, active) {
  if (!button) return;
  button.classList.toggle('is-active', Boolean(active));
  button.setAttribute('aria-pressed', active ? 'true' : 'false');
}

export function focusSafely(element) {
  if (!element) return;
  try {
    element.focus({ preventScroll: true });
  } catch {
    element.focus();
  }
}
