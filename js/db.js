/* IndexedDB persistence: books, sections, notes, translation cache, settings. */

const DB_NAME = 'page-between-reader';
const DB_VERSION = 1;

let dbPromise = null;

function openDatabase() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('此瀏覽器不支援 IndexedDB，無法儲存書籍。'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains('books')) {
        const books = db.createObjectStore('books', { keyPath: 'id' });
        books.createIndex('updatedAt', 'updatedAt');
      }

      if (!db.objectStoreNames.contains('sections')) {
        const sections = db.createObjectStore('sections', { keyPath: 'id' });
        sections.createIndex('bookId', 'bookId');
        sections.createIndex('bookId_idx', ['bookId', 'idx']);
      }

      if (!db.objectStoreNames.contains('notes')) {
        const notes = db.createObjectStore('notes', { keyPath: 'id' });
        notes.createIndex('bookId', 'bookId');
        notes.createIndex('bookId_sectionIdx', ['bookId', 'sectionIdx']);
        notes.createIndex('bookId_updatedAt', ['bookId', 'updatedAt']);
      }

      if (!db.objectStoreNames.contains('translations')) {
        const translations = db.createObjectStore('translations', { keyPath: 'key' });
        translations.createIndex('createdAt', 'createdAt');
      }

      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }

      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('無法開啟本機資料庫。'));
    request.onblocked = () => reject(new Error('資料庫正被其他分頁使用，請關閉其他頁面後重試。'));
  });
  return dbPromise;
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('資料庫交易失敗。'));
    transaction.onabort = () => reject(transaction.error || new Error('資料庫交易已取消。'));
  });
}

function requestAsPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('資料庫請求失敗。'));
  });
}

async function get(storeName, key) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readonly');
  return requestAsPromise(tx.objectStore(storeName).get(key));
}

async function getAll(storeName) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readonly');
  return requestAsPromise(tx.objectStore(storeName).getAll());
}

async function put(storeName, value) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).put(value);
  await transactionDone(tx);
  return value;
}

async function remove(storeName, key) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).delete(key);
  await transactionDone(tx);
}

async function getAllByIndex(storeName, indexName, key) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readonly');
  return requestAsPromise(tx.objectStore(storeName).index(indexName).getAll(key));
}

async function countByIndex(storeName, indexName, key) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readonly');
  return requestAsPromise(tx.objectStore(storeName).index(indexName).count(key));
}

function deleteIndexEntries(store, indexName, key) {
  return new Promise((resolve, reject) => {
    const request = store.index(indexName).openCursor(IDBKeyRange.only(key));
    request.onerror = () => reject(request.error || new Error('刪除資料失敗。'));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve();
        return;
      }
      cursor.delete();
      cursor.continue();
    };
  });
}

/* --------------------------------------------------------------------------
   Books
   -------------------------------------------------------------------------- */

export async function getBooks() {
  const books = await getAll('books');
  return books.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function getBook(bookId) {
  return get('books', bookId);
}

export async function saveBook(book, sections = []) {
  const db = await openDatabase();
  const tx = db.transaction(['books', 'sections'], 'readwrite');
  tx.objectStore('books').put(book);
  const sectionStore = tx.objectStore('sections');
  for (const section of sections) sectionStore.put(section);
  await transactionDone(tx);
  return book;
}

export async function updateBook(bookId, patch) {
  const book = await getBook(bookId);
  if (!book) return null;
  const updated = { ...book, ...patch, updatedAt: Date.now() };
  await put('books', updated);
  return updated;
}

export async function deleteBook(bookId) {
  const db = await openDatabase();
  const tx = db.transaction(['books', 'sections', 'notes'], 'readwrite');
  tx.objectStore('books').delete(bookId);
  await Promise.all([
    deleteIndexEntries(tx.objectStore('sections'), 'bookId', bookId),
    deleteIndexEntries(tx.objectStore('notes'), 'bookId', bookId),
  ]);
  await transactionDone(tx);
}

/* --------------------------------------------------------------------------
   Sections
   -------------------------------------------------------------------------- */

export async function getSections(bookId) {
  const sections = await getAllByIndex('sections', 'bookId', bookId);
  return sections.sort((a, b) => a.idx - b.idx);
}

export function getSection(sectionId) {
  return get('sections', sectionId);
}

export function saveSection(section) {
  return put('sections', section);
}

export async function saveSections(sections) {
  if (!sections.length) return;
  const db = await openDatabase();
  const tx = db.transaction('sections', 'readwrite');
  const store = tx.objectStore('sections');
  for (const section of sections) store.put(section);
  await transactionDone(tx);
}

/* --------------------------------------------------------------------------
   Notes
   -------------------------------------------------------------------------- */

export function noteIdFor(bookId, sectionId) {
  return `${bookId}::${sectionId}`;
}

export async function getNotes(bookId) {
  const notes = await getAllByIndex('notes', 'bookId', bookId);
  return notes.sort((a, b) => {
    const sectionDiff = (a.sectionIdx ?? 0) - (b.sectionIdx ?? 0);
    if (sectionDiff !== 0) return sectionDiff;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
}

export async function getNote(bookId, sectionId) {
  return get('notes', noteIdFor(bookId, sectionId));
}

export function saveNote(note) {
  return put('notes', note);
}

export function deleteNote(noteId) {
  return remove('notes', noteId);
}

export function countNotes(bookId) {
  return countByIndex('notes', 'bookId', bookId);
}

export async function getAllNotesForExport(bookId) {
  return getNotes(bookId);
}

/* --------------------------------------------------------------------------
   Translation cache
   -------------------------------------------------------------------------- */

export function getTranslation(key) {
  return get('translations', key);
}

export async function getTranslations(keys) {
  if (!keys.length) return new Map();
  const db = await openDatabase();
  const tx = db.transaction('translations', 'readonly');
  const store = tx.objectStore('translations');
  const results = await Promise.all(keys.map((key) => requestAsPromise(store.get(key))));
  const map = new Map();
  results.forEach((entry, index) => {
    if (entry?.text) map.set(keys[index], entry);
  });
  return map;
}

export async function saveTranslations(entries) {
  if (!entries.length) return;
  const db = await openDatabase();
  const tx = db.transaction('translations', 'readwrite');
  const store = tx.objectStore('translations');
  for (const entry of entries) store.put(entry);
  await transactionDone(tx);
}

export async function clearTranslations() {
  const db = await openDatabase();
  const tx = db.transaction('translations', 'readwrite');
  tx.objectStore('translations').clear();
  await transactionDone(tx);
}

export function countTranslations() {
  return countByIndex('translations', 'createdAt', IDBKeyRange.lowerBound(0));
}

/* --------------------------------------------------------------------------
   Settings / storage
   -------------------------------------------------------------------------- */

export async function getSetting(key, fallback = null) {
  const entry = await get('settings', key);
  return entry ? entry.value : fallback;
}

export async function setSetting(key, value) {
  return put('settings', { key, value, updatedAt: Date.now() });
}

export async function getStorageEstimate() {
  if (!navigator.storage?.estimate) return null;
  try {
    const estimate = await navigator.storage.estimate();
    return {
      usage: estimate.usage || 0,
      quota: estimate.quota || 0,
      ratio: estimate.quota ? (estimate.usage || 0) / estimate.quota : 0,
    };
  } catch {
    return null;
  }
}

export async function requestPersistentStorage() {
  if (!navigator.storage?.persist) return false;
  try {
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function getMeta(key, fallback = null) {
  const entry = await get('meta', key);
  return entry ? entry.value : fallback;
}

export async function setMeta(key, value) {
  return put('meta', { key, value, updatedAt: Date.now() });
}
