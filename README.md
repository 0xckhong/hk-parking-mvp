# 香港即時搵位及預測導航 PWA (`hk-parking-mvp`)

零月費（\$0/month）香港自用泊車查詢、未來時段滿座風險預測及高德／Google 雙地圖一鍵導航 PWA。支援部署至 **GitHub Pages** 或 **Vercel**，並可於 iPhone Safari「加入主畫面」全螢幕當原生 App 使用。

---

## 核心功能

### Phase 1：即時搵位、商場優惠與雙地圖導航
- **政府「資料一線通」即時 API**：免 API Key 同步全港近 600 個停車場基本資料、開放時間、限高及私家車即時空位（WGS-84 坐標）。
- **全港 38 大熱門商場補充與優惠庫**：自動補齊未接入政府即時 API 嘅大型商場（如朗豪坊、時代廣場、海港城、又一城、apm、ifc、新城市廣場等），並為所有期數車場映射**時租、夜泊及消費免費泊車優惠**，亦支援手機本機「✏️ 自訂備註」。
- **零成本雙地圖一鍵導航**：
  - **🧭 高德車道導航**（嚴格鎖定 `to={lon},{lat}` 次序及 `coordinate=wgs84&callnative=1`，杜絕火星坐標偏移）
  - **🗺️ Google Maps**（方便睇街景認車場入口及泊車後步行）
- **GPS + 香港地點搜尋 + 常用收藏**：內置 OpenStreetMap Nominatim 香港全境邊界搜尋及 `localStorage` 自訂俗稱別名快捷鍵。

### Phase 2：GitHub Actions 每 30 分鐘自動儲數據與滿座風險預測（預設零資料庫自動運行 + 支援雙軌 Supabase）
- **預設純 GitHub 滾動統計庫（零設定、免 API Key）**：透過 `.github/workflows/collect-vacancy.yml` 每 30 分鐘執行零依賴 Python 腳本 `scripts/collect_vacancy.py`，按香港時區（`Asia/Hong_Kong`）將全港車場「星期幾 × 48 個半小時時段」嘅滾動平均吉位與滿座機率寫入獨立 `parking-stats` 分支（採用單一 Commit 快照及 9 周滾動衰減，全港數據僅佔 ~200KB，永不膨脹 Repo 亦不影響 `main` 分支紀錄）。
- **選配雙軌 Supabase 原始快照庫**：如需同時儲存 60 日逐筆原始時間軸紀錄，可按下方步驟設定 Supabase（SQL 內置 `cleanup_old_vacancy_snapshots(60)` 自動防爆 500MB 上限，並嚴格隔離 `SUPABASE_SERVICE_ROLE_KEY` 與前端唯讀 `SUPABASE_ANON_KEY`）。

### Phase 3：新式路邊咪錶毫米波雷達即時空位 + 香港區可用互動式 AI 泊車顧問 + 卡片內嵌查價
- **全港 18,000+ 新式路邊咪錶即時雷達空位（[`js/meters.js`](./js/meters.js)）**：正式接入運輸署「入錶易」全港錶位空間索引與每分鐘毫米波雷達即時佔用 CSV，自動按「街道＋路段」聚合成咪錶群組卡片（顯示 `吉錶/總錶位`、`$2/15分鐘` 折合 `$8/hr` 及最長泊車時限），支援「全部車位／停車場／路邊咪錶」一鍵篩選，並自動將高德／Google 導航座標鎖定至**離目的地最近嘅空置咪錶柱**！
- **互動式 AI 泊車策略與自然語言問答顧問（[`js/aiAdvisor.js`](./js/aiAdvisor.js) + [`api/analyze.js`](./api/analyze.js)）**：避開香港無法直連 `ai.google.dev` 之限制，支援一鍵車主情境（`綜合首選`、`最平慳錢／咪錶`、`七人車／避開窄場`、`食飯行街泊3粒鐘`）及自由廣東話提問；同時兼容後端 Vercel Serverless（**OpenRouter / DeepSeek / Google Cloud Vertex AI `asia-east2` 香港節點**）、前端本機自選 OpenRouter/DeepSeek 金鑰及零金鑰內置多維度廣東話策略引擎。
- **卡片內一鍵即查時租／優惠（免跳出 App）**：[`js/liveFeeLookup.js`](./js/liveFeeLookup.js) 配合 [`api/parking-fee.js`](./api/parking-fee.js)，喺卡片內即時展開政府詳細屬性及網上最新時租／車主闊窄短評。

---

## 3 分鐘啟用 Phase 2（Supabase + GitHub Actions）步驟

### 步驟 1：建立 Supabase 資料表與 RLS 策略
1. 前往 [Supabase](https://supabase.com/) 建立免費專案（建議地區揀 Singapore 或 Northeast Asia）。
2. 打開左側 **SQL Editor** → **New query**，將 [`supabase/schema.sql`](./supabase/schema.sql) 全文貼上並按 **Run**。
3. 到 **Project Settings → API** 記低：
   - `Project URL`
   - `anon` (`public`) key —— **前端唯讀用**
   - `service_role` (`secret`) key —— **後端 GitHub Actions 專用（切勿公開）**

### 步驟 2：設定 GitHub Actions Secrets 啟動每 30 分鐘自動抓取
1. 將此專案 Push 上你嘅 GitHub Repository。
2. 進入 GitHub Repo → **Settings → Secrets and variables → Actions → New repository secret**，新增兩個 Secrets：
   - `SUPABASE_URL`：填入你嘅 Supabase `Project URL`
   - `SUPABASE_SERVICE_ROLE_KEY`：填入後端專用 `service_role` key
3. 進入 GitHub Repo 頂部 **Actions** 分頁 → 點選 **Collect HK Parking Vacancy Snapshots** → 按 **Run workflow** 手動測試跑第一次，確認綠燈寫入成功！

### 步驟 3：連接前端唯讀預測查詢
你有兩種方式連接前端（二選一即可）：
- **方式 A（寫入設定檔部署）**：打開 [`js/config.js`](./js/config.js)，喺 `SUPABASE_PUBLIC_CONFIG` 填入 `url` 同唯讀 `anonKey`。
- **方式 B（免改 Code 手機直連）**：打開網頁／iPhone 主畫面 App，點選「預計到達時段」旁嘅 **⚙️** 按鈕，貼入 `Project URL` 同唯讀 `SUPABASE_ANON_KEY` 即可即時查詢。

---

## 車機級一鍵換 Skin 系統（內置 4 款主題 + 2 步自訂擴充）

頂部右上角設有 **一鍵秒轉按钮 (`↻`)** 及 **4 款主題面板切換掣**，切換後即時生效並自動記憶於 `localStorage`：
1. **GT Cockpit (`cockpit`)**：跑車夜視儀錶艙（純黑碳纖斜紋、激光橙光條、`Chakra Petch` 儀錶字體、10 格轉數錶車位刻度）。
2. **HK Roadsign (`roadsign`)**：香港高架綠路牌 × 車場入口 LED 燈箱（運輸署交通綠 `#00663d` 白粗框目的地路牌、`Oswald` 路牌字體、內凹發光電子車位牌）。
3. **Liquid Glass (`liquid`)**：新一代 CarPlay 空間液態磨砂玻璃（深海極光網格底層、26px 超大圓角高折射毛玻璃、流體膠囊車位條）。
4. **Dot-Matrix (`industrial`)**：Nothing OS / Teenage Engineering 機械點陣工業風（18px 點陣底紙、`JetBrains Mono` 全等寬字體、`4px` 硬朗切角與 `#FF3B00` 工業橙實體立體按鍵）。

### 如何自己新增第 5 款 Skin（只需 2 步）
1. 打開 [`js/skins.js`](./js/skins.js)，喺 `SKINS_REGISTRY` 陣列加入新主題物件（設定 `id`、`name`、`subtitle`、`codeTag`、`themeColor`、`gaugeStyle` 及預覽色）。
2. 打開 [`css/skins.css`](./css/skins.css)，複製任一 `[data-skin="xxx"]` 區塊改為 `[data-skin="你嘅id"]`，調整 `--skin-*` 變數（背景、圓角、主色、字體、陰影），新 Skin 就會自動出現喺頂部換 Skin 面板及 `↻` 循環入面。

---

## 本地預覽

```bash
python3 -m http.server 8123 --bind 127.0.0.1
```
然後用瀏覽器打開 `http://127.0.0.1:8123/`。
