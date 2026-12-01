# 頁間 · 離線閱讀 PWA

一個以手機單手閱讀為核心的離線書庫。PDF、EPUB、TXT 都在瀏覽器本機解析；簡體中文自動轉繁體（台灣用語），英文書可即時分段翻譯成繁體中文，並支援章節抽屜、字體調整、每本書的閱讀筆記與離線開啟。

- 版本：`1.1.0`
- 目標裝置：Samsung Galaxy A34（6.6 吋、20:9、360 CSS px 寬）
- 技術：原生 HTML / CSS / ES Modules、IndexedDB、Service Worker
- 建置：不需要建置步驟，直接靜態部署
- 隱私：書籍與筆記只存在瀏覽器本機；只有英文翻譯會把該段文字送到翻譯服務

---

## 1. 功能總覽

### 匯入與解析

- 支援 `.pdf`、`.epub`、`.txt`、`.md`
- PDF.js 逐頁萃取文字，顯示頁數與進度
- EPUB 使用 JSZip 解開，讀取 OPF spine 與 nav/TOC，依章節順序萃取
- TXT 自動判斷 UTF-8 / UTF-16 / Big5 等編碼
- 匯入時可選擇英文書處理方式：純繁中、英中對照、保留原文
- 匯入後自動建立書籍、篇 / 章 / 節階層

### 中文轉換

- 自動偵測簡體 / 繁體 / 英文
- 簡體中文以 OpenCC `cn → twp` 轉成繁體並套用台灣用語
- 針對 OpenCC 少數「發 / 髮」誤判加入常見詞修正（例如 `髮黴 → 發黴`）
- PDF 常見的 Kangxi 部首 / 相容漢字（例如 `⾴`）以 NFKC 正規化回一般漢字

### 章節階層

- 篇 / 部 / 卷 / Part / Book → 篇
- 章 / 回 / Chapter → 章節
- 節 / 小節 / 1.1 / 1.2.3 → 子節
- 沒有篇級標題時，仍會建立隱含的「正文」篇
- 子節在目錄中會縮排，閱讀頁的眉標會顯示所屬章名
- 單一節過長時，會以約 5,200 字為目標自動切成多個閱讀頁

### 英文翻譯

- 只翻譯目前開啟的節，採 lazy translation
- 每段最多 420 字，concurrency 2，請求間隔 140ms
- 翻譯結果以 SHA-256 key 快取在 IndexedDB
- 主要服務：MyMemory
- 備援服務：Google `translate_a/single`
- 可在設定中切換主要服務
- 純繁中：只顯示譯文
- 英中對照：原文與譯文段落對照
- 保留原文：不連網、不翻譯

### 閱讀介面

- 底部五指區：目錄 / 上一節 / Aa 字體 / 下一節 / 筆記
- 左側目錄抽屜，支援篇摺疊、目前章節標示、筆記標記
- 字體大小 15–32px、行距 1.5–2.4
- 四種主題：紙張、暖褐、護眼、夜讀
- 字體家族：宋體 / 黑體
- 設定存 localStorage，重開 App 仍保留
- 閱讀進度、目前章節存 IndexedDB
- 安全區域（瀏海 / 手勢列）與 360px 寬度已調整

### 筆記

- 每本書、每一節獨立筆記
- 輸入後自動儲存到 IndexedDB
- 筆記列表可跳回該節、刪除單則筆記
- 匯出整本書筆記：
  - Markdown（`.md`）
  - 純文字（`.txt`）
- 檔名會使用書名，並清除不合法字元

### PWA / 離線

- `manifest.json`：standalone、portrait、192/512/maskable 圖示
- Service Worker：
  - App shell precache
  - 導覽請求 network-first，失敗或 5xx 時回退快取
  - 同源靜態資源 stale-while-revalidate
  - 版本更新後自動清舊快取
- 已載入的書籍、章節、筆記、翻譯快取都可離線讀取
- 可從 Chrome「加到主畫面」啟動

---

## 2. 架構

```text
index.html
  ├─ css/app.css                 手機版型、主題、抽屜、底部 sheet
  ├─ js/app.js                   啟動、書架、匯入流程、設定、PWA 生命週期
  ├─ js/db.js                    IndexedDB schema 與 CRUD
  ├─ js/utils.js                 DOM / 編碼 / 雜湊 / 格式化 / 下載
  ├─ js/extract.js               PDF / EPUB / TXT 文字萃取
  ├─ js/segment.js               語言偵測、OpenCC、章節切分
  ├─ js/translate.js             分段翻譯、快取、服務切換與備援
  ├─ js/reader.js                閱讀頁、目錄抽屜、翻譯顯示、導覽
  ├─ js/notes.js                 筆記自動儲存、列表、匯出
  ├─ sw.js                       Service Worker
  ├─ manifest.json               PWA manifest
  ├─ vendor/                     PDF.js、JSZip、OpenCC-js（本地 vendored）
  ├─ icons/                      PWA / Apple / favicon 圖示
  └─ samples/                    測試用 TXT / EPUB / PDF 與產生腳本
```

### 匯入資料流

```text
使用者選檔
  → extract.js：依副檔名解析
      PDF  → PDF.js getTextContent（逐頁進度）
      EPUB → JSZip → container.xml → OPF → spine → XHTML
      TXT  → ArrayBuffer → 編碼偵測 → 文字
  → normalizeText：換行、空白、Kangxi / 相容漢字正規化
  → detectLanguage：zh-Hans / zh-Hant / en
  → segment.js
      簡體 → OpenCC cn→twp → 常見詞修正
      標題偵測 → 篇 / 章 / 子節
      過長段落 → 目標 5,200 字切節
  → db.js：寫入 books / sections
  → 開啟閱讀器；英文書自動翻譯第一節
```

### IndexedDB

資料庫：`page-between-reader`，版本 `1`。

| Store | 內容 | Key |
| --- | --- | --- |
| `books` | 書名、作者、格式、語言、篇數、節數、進度、翻譯模式 | `id` |
| `sections` | 篇名、章名、節名、blocks、字數、翻譯狀態 | `id`（`${bookId}:s${idx}`） |
| `notes` | 書名、節名、節索引、筆記內容、時間 | `id`（`${bookId}::${sectionId}`） |
| `translations` | 原文、譯文、provider、target、時間 | SHA-256 key |
| `settings` | 預留的設定備份 | key |
| `meta` | 版本與其他中繼資料 | key |

localStorage：

- `page-between-reader-settings`：字體、行距、主題、字體家族、預設翻譯模式
- `page-between-translate-provider`：`mymemory` / `google`

### 翻譯資料流

```text
開啟英文節
  → isSectionTranslated？是 → 直接顯示
  → splitText：以句子為單位，每段 ≤ 420 字
  → SHA-256 key：v1|en|zh-TW|原文
  → getTranslations：先讀快取
  → 缺少的段落才呼叫 provider
      MyMemory 失敗 → 自動試 Google
      Google 失敗 → 保留原文，顯示可重試訊息
  → 成功的段落立即 saveTranslations（即使後面失敗也保留）
  → OpenCC 轉繁體（含台灣用詞）
  → 寫回 section.titleTranslated / block.translation
```

### 章節切分規則

- `第X篇 / 第X部 / 第X卷 / Part One / Book One` → 篇
- `第X章 / 第X回 / Chapter 1` → 章節
- `第X節 / 小節 / 1.1 / 1.2.3` → 子節
- `序章 / 前言 / 楔子 / 後記 / Prologue / Epilogue` → 篇級標題
- 檔案開頭的 `《書名》`，或「短標題 + 空行 + 章節標題」會自動當成書名，不重複放進正文

---

## 3. 本機執行

需要一個靜態 HTTP 伺服器（不能直接用 `file://` 開啟，Service Worker 與 ES Modules 會失效）。

### 最簡單

```powershell
cd book-reader-pwa
python -m http.server 8765 --bind 127.0.0.1
```

打開 `http://127.0.0.1:8765/`。

### 開發時建議停用快取

Service Worker 會快取 JS/CSS。開發時若看到舊版畫面：

1. Chrome DevTools → Application → Service Workers → Unregister
2. Application → Storage → Clear site data
3. 重新整理

或使用附帶的 no-cache 開發伺服器（檔案在暫存區，不屬於專案）：

```powershell
python C:\Users\e2253\AppData\Local\Temp\opencode\no_cache_server.py "C:\path\to\book-reader-pwa" 8767
```

### 測試檔

`samples/` 內含：

- `sample-zh-hans.txt`：簡體中文，測試 OpenCC 與篇 / 章 / 節
- `sample-zh-hant.txt`：繁體中文
- `sample-en.txt`：英文，測試純繁中 / 對照 / 原文
- `sample.epub`：EPUB 3，含章與小節
- `sample-pdf.pdf`：由 Chrome 列印產生的中文 PDF
- `sample-pdf.html`：PDF 來源
- `viewport-test.html`：360 / 412px iframe 版型檢查
- `make_epub.py`：重新產生 EPUB 範例

---

## 4. 部署

這是純靜態網站，沒有後端、沒有建置步驟。將整個專案根目錄上傳即可。

目前部署位置：

- 網站：<https://30504chen.github.io/page-between-reader/>
- 原始碼：<https://github.com/30504chen/page-between-reader>

### GitHub Pages

```powershell
git init
git add .
git commit -m "Page Between reader PWA"
git branch -M main
git remote add origin https://github.com/<你的帳號>/<repo>.git
git push -u origin main
```

到 GitHub → Settings → Pages：

- Source：Deploy from a branch
- Branch：`main` / `/ (root)`
- 若放在 repo 子路徑，`manifest.json` 與 `sw.js` 都使用相對路徑，可直接運作

### Netlify / Vercel / Cloudflare Pages

- Build command：留空
- Output directory：專案根目錄
- 不需要環境變數

### 部署注意事項

1. **必須 HTTPS**（localhost 除外），否則 Service Worker 不會啟用。
2. 若使用 CDN，請不要長期快取 `sw.js`；建議 `Cache-Control: no-cache`。
3. 每次修改 JS / CSS / HTML 後，請同步更新 `sw.js` 的 `CACHE_VERSION`，例如：
   ```js
   const CACHE_VERSION = 'page-between-v1.1.3';
   ```
   並更新 `js/app.js` 的 `APP_VERSION` 與畫面版本字串。
4. `vendor/` 必須一起部署，否則 PDF / EPUB / OpenCC 會失效。
5. `samples/` 與 `make-icons.ps1` 不是執行必需品，可選擇不部署。

---

## 5. Samsung Galaxy A34 使用方式

1. 用 Chrome 開啟部署後的網址。
2. 點右上角選單 → **加到主畫面** / **安裝應用程式**。
3. 從主畫面啟動，會以 standalone 模式開啟。
4. 單手操作區：
   - 底部五個按鈕都在拇指可及範圍
   - 目錄從左側滑出
   - 字體、筆記、匯入、設定都是底部 sheet
5. 首次匯入 PDF / EPUB 時需要網路載入解析器與 cmap；之後閱讀已載入的書不需要網路。
6. 英文書第一次開啟某一節時需要網路翻譯；翻譯過的段落會快取，之後可離線讀。

---

## 6. 已知限制

- **掃描版 PDF**：只做文字層萃取，不包含 OCR；純圖片 PDF 會沒有內容。
- **DRM EPUB**：不支援加密 / DRM 的 EPUB。
- **PDF 版面**：文字順序與空白取決於 PDF 字型與產生方式；少數檔案可能出現斷行或空白異常。
- **OpenCC**：少數破音字 / 詞語仍可能誤轉；已針對常見「發 / 髮」加入修正，但無法保證 100%。
- **翻譯服務**：
  - MyMemory 有每日額度；額度用完可切到 Google 或稍後再試。
  - Google 端點非正式 API，可能隨時變動。
  - 翻譯品質與專有名詞一致性取決於服務。
- **儲存空間**：IndexedDB 受瀏覽器配額限制；大量 PDF / 翻譯快取可能觸發清理。設定頁會顯示目前用量。
- **跨裝置**：資料不會同步；換手機或清除網站資料後需重新匯入。
- **字體**：使用系統字體（Noto / 苹方 / 微軟正黑 / 新細明體等），不內嵌字型檔。

---

## 7. 驗證清單

已完成的手動測試：

- [x] TXT 簡體匯入、OpenCC 轉繁、篇 / 章 / 節
- [x] EPUB 匯入、spine 順序、章節與小節階層
- [x] PDF 匯入、逐頁進度、Kangxi 部首正規化
- [x] 英文純繁中翻譯（MyMemory）
- [x] 英文純繁中翻譯（Google）
- [x] 英中對照
- [x] 保留原文
- [x] 翻譯快取重用（重訪不新增請求）
- [x] 筆記自動儲存、跳轉、刪除
- [x] 筆記 Markdown / 純文字匯出
- [x] 字體大小、行距、主題、字體家族持久化
- [x] 書籍刪除連帶清除章節 / 筆記 / 翻譯
- [x] 360px / 412px 寬度無水平溢出
- [x] 底部按鈕 ≥ 44px 觸控高度
- [x] Service Worker 離線啟動與離線閱讀
- [x] Lighthouse：Accessibility 100、Best Practices 100、SEO 100
- [x] manifest、圖示、standalone 啟動設定

---

## 8. 授權與第三方

- PDF.js：Apache-2.0
- JSZip：MIT / GPLv3（依 JSZip 授權）
- OpenCC-js：Apache-2.0
- 本專案程式碼可依你的需求自行修改與部署

翻譯文字會傳送到 MyMemory 或 Google；書檔本身不會上傳。
