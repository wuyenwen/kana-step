# KanaStep 五十音日常 — 部署與 iPhone / iPad 使用指南

**KanaStep 五十音日常**是一款專為繁體中文零基礎學習者打造的「防挫折 21 天五十音線上作業與 PWA 應用」。
無需安裝伺服器、無需打包工具、無需註冊帳號，打開瀏覽器即可在 **iPhone、iPad、電腦** 上聽發音、練手寫、做互動測驗，並可加入主畫面離線使用。

---

## 核心特色

- **防挫折 21 天微作業計畫**：
  - **Day 1–10**：平假名 46 字（每天僅 3–5 字，零壓力完成）
  - **Day 11–18**：片假名 46 字（結合常見外來語單字記憶）
  - **Day 19**：濁音與半濁音規則教學
  - **Day 20**：拗音規則與易混淆假名特訓
  - **Day 21**：五十音畢業綜合挑戰
- **每日 3 步驟微作業**：聽讀認字 → 描紅手寫 → 互動測驗，全部完成即自動打卡累積連續天數（Streak）。
- **專為 iPhone 與 iPad 優化**：支援 iOS 安全區域、單手底部導覽列、iPad 雙欄寬版佈局與 Apple Pencil 手寫描紅。
- **日語發音與語速切換**：內建日語語音朗讀，支援正常／慢速切換，並針對 iOS Safari 音訊喚醒最佳化。
- **溫和錯題複習池（簡易 SRS）**：答錯不扣分、立即顯示聯想口訣，錯題會自動進入複習池，後續連續答對 2 次才會移出。
- **純靜態離線 PWA ＋ 跨裝置進度碼同步**：透過 Service Worker 離線快取；使用一鍵「同步碼」或 `.json` 備份檔，即可在 iPhone 與 iPad 間輕鬆同步進度。

---

## 一、三種最簡單的免費線上部署方式

本專案為純靜態 HTML5 + ES Modules 網站（所有路徑皆為相對路徑 `./`），**不需 Node build 或任何後端設定**，可直接部署到以下任一免費空間：

### 方式 1：Netlify Drop（最快速，30 秒免帳號或免費帳號拖曳上線）
1. 開啟瀏覽器前往 [Netlify Drop](https://app.netlify.com/drop)。
2. 將整個 `kana-step` 資料夾直接拖曳到網頁中央的虛線框中。
3. 等待數秒上傳完成，Netlify 會自動提供一個 HTTPS 網址（例如 `https://your-site-name.netlify.app`）。
4. 在 Netlify 面板中可自行更改子網域名稱，方便在 iPhone / iPad 輸入開啟。

### 方式 2：GitHub Pages（適合長期維護與版本管理）
1. 在 GitHub 建立一個新的公開 Repository（例如 `kana-step`）。
2. 將本專案目錄內的所有檔案（`index.html`、`manifest.json`、`sw.js`、`css/`、`data/`、`icons/`、`js/`）推送到 `main` 分支根目錄。
3. 進入該 Repository 的 **Settings → Pages**。
4. 在 **Build and deployment → Source** 選擇 **Deploy from a branch**，Branch 選擇 **`main`**、資料夾選擇 **`/ (root)`**，點選 **Save**。
5. 等待 1–2 分鐘後，即可透過 `https://<你的帳號>.github.io/kana-step/` 開啟（已全面相容子路徑部署）。

### 方式 3：Cloudflare Pages（全球 CDN 加速、免費無流量壓力）
1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com/)，左側選單點選 **Workers & Pages → Create → Pages**。
2. 選擇 **Direct Upload（直接上傳）**，輸入專案名稱（如 `kana-step`），上傳整個 `kana-step` 資料夾並點選 **Deploy site**（或連接 GitHub Repository，建置命令留空、輸出目錄設為 `.`）。
3. 完成後即可使用分配的 `https://kana-step.pages.dev` HTTPS 網址。

> **提醒**：iOS Safari 的 PWA「加入主畫面」與離線快取功能需要 **HTTPS** 環境（上述三種平台皆自動免費提供 HTTPS）。

---

## 二、在 iPhone / iPad 上「加入主畫面」（像原生 App 一樣使用）

> 請務必使用 iPhone / iPad 內建的 **Safari 瀏覽器** 開啟你部署好的網址（不要在 LINE 或其他 App 的內建瀏覽器開啟）。

1. 用 **Safari** 開啟 KanaStep 網址。
2. 點選畫面中的 **分享按鈕**（方形附帶向上箭頭的圖示）：
   - **iPhone**：位於螢幕最下方工具列正中央。
   - **iPad**：位於螢幕右上方網址列旁邊。
3. 向上滑動選單，點選 **「加入主畫面」（Add to Home Screen）**。
4. 確認名稱（預設為 **KanaStep**）與圖示無誤後，點選右上角 **「加入」（Add）**。
5. 回到主畫面點擊 **KanaStep** 圖示，即可全螢幕啟動並離線練習！

### iPad 手寫與發音小技巧
- **Apple Pencil / 手指描紅**：手寫畫布已鎖定防誤捲動，直接書寫即可，不會造成整個頁面跟著滑動。
- **如果點擊發音沒有聲音**：
  1. 請確認 iPhone 側邊的**靜音開關**沒有開啟（或調高媒體音量）。
  2. 建議至 iOS **設定 → 輔助使用 → 語音內容 → 聲音 → 日文**，下載任一高品質日文語音（例如 *Kyoko* 或 *O-Ren*），發音會更自然清晰。

---

## 三、iPhone 與 iPad 跨裝置同步學習進度

由於本應用完全在你的裝置本機運作、不收集任何個資或雲端帳號，當你在 iPhone 寫完今日作業，想把進度帶到 iPad（或換新手機備份）時，請依以下步驟操作：

### 方法 A：使用「同步碼」快速同步（推薦）
1. 在**來源裝置**（例如 iPhone）點選畫面右上角的 **設定／同步按鈕（齒輪圖示）**。
2. 點選 **「📋 一鍵複製同步碼」**（系統會將你的每日完成進度、連續天數、假名掌握度與錯題池編碼為一串 `KANASTEP1:...` 同步碼並複製到剪貼簿）。
3. 透過 **iCloud 通用剪貼簿（Handoff）**、AirDrop、備忘錄或訊息將同步碼貼到**目標裝置**（例如 iPad）。
4. 在目標裝置開啟 KanaStep → 點選右上角齒輪圖示 → 將同步碼貼入「貼上同步碼或匯入備份檔」輸入框 → 點選 **「✨ 貼上同步碼還原」**，即可完整接續學習。

### 方法 B：匯出／匯入 `.json` 備份檔
1. 在設定／同步視窗點選 **「⬇️ 下載 .json 備份」**，可存入 iCloud Drive 的「檔案」App。
2. 在另一台裝置點選 **「📂 匯入 .json 檔」** 並選擇該 `.json` 檔案即可還原。
3. 若想從 Day 1 重新開始，視窗最下方亦提供需點擊兩次確認的 **「重置所有學習紀錄」** 功能，避免誤觸清除。

---

## 四、本機開發與自動化驗證

若想在電腦本機預覽或修改內容：

```bash
# 1. 進入專案目錄
cd kana-step

# 2. 啟動任一本地靜態伺服器（擇一）
python -m http.server 8080
# 或
npx serve -l 8080 .

# 3. 開啟瀏覽器造訪 http://localhost:8080
```

執行自動化資料與 PWA 結構檢查：

```bash
node tests/verify-data.mjs
```

---

## 專案目錄結構

```text
kana-step/
├── index.html               # PWA 入口頁面（含 iOS Safari meta tags）
├── manifest.json            # Web App Manifest
├── sw.js                    # Service Worker 離線快取
├── README.md                # 部署與使用指南（本檔案）
├── css/
│   ├── tokens.css           # 日系和紙配色與設計變數
│   └── styles.css           # iPhone / iPad 響應式樣式與動畫
├── data/
│   ├── kana-data.json       # 208 字完整資料（46平+46片+50濁/半濁+66拗音）與記憶口訣
│   ├── curriculum-plan.json # 21 天防挫折每日課程與 1/3/7 天間隔複習計畫
│   └── confusables.json     # 16 組易混淆假名對比特訓題庫
├── icons/
│   ├── icon.svg             # 向量原始圖示
│   ├── icon-192.png         # PWA 圖示 (192x192)
│   ├── icon-512.png         # PWA 圖示 (512x512)
│   └── apple-touch-icon.png # iOS 主畫面圖示 (180x180)
├── js/
│   ├── app.js               # 主程式狀態管理與分頁渲染
│   ├── audio.js             # iOS Safari 相容日語發音引擎
│   ├── canvas.js            # 高 DPI / Apple Pencil 手寫描紅畫布
│   ├── quiz.js              # 四種互動測驗與錯題池（簡易 SRS）
│   └── storage.js           # LocalStorage 持久化與同步碼匯出/匯入
└── tests/
    └── verify-data.mjs      # 自動化資料與結構完整性驗證腳本
```
