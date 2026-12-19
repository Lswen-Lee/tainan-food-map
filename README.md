# 巷口食記 🥢

台南中西區的美食口袋名單地圖，店家來自我 Google 地圖「想去的地點」清單。每家店是一張「手寫菜單紙條」卡片，分成「吃過」（有我的心得）和「想吃」（網路查證，附來源）兩種。
可以依狀態、類別、預算、特色篩選，並在地圖上找到位置；點進去可以看推薦品項、小提醒和資料來源。

- 💬 **AI 美食助理**：打一句話（例如「下午想吃甜的，不想排隊」），AI 看懂條件，程式從查證過的店家裡篩選，再由 AI 說明為什麼推薦
- 🕒 **現在有開**：依營業時間、公休日和最後點餐時間，找出現在（或指定時間）能吃的店
- 🚶 **一日路線**：選 2–5 家，自動排出抵達時有開又順路的走法，也可以分成早中晚來吃

- 🌐 網站：https://lswen-lee.github.io/tainan-food-map/
- 🤖 AI 協作規則：[`CLAUDE.md`](CLAUDE.md)

## 專案結構

| 路徑 | 用途 |
|---|---|
| `CLAUDE.md` | 給 AI 的專案規則（目的、結構、格式、風格、流程、檢核清單） |
| `data/shops.js` | 所有店家資料，**唯一資料來源** |
| `data/site.js` | 網站設定與分類／標籤／價位詞彙表 |
| `index.html` | 首頁：AI 助理＋篩選＋一日路線＋卡片＋地圖，依資料自動產生 |
| `templates/shop-template.html` | 店家詳細頁模板 |
| `shops/<slug>.html` | 各店家詳細頁 |
| `assets/` | 樣式、程式、照片 |
| `worker/` | AI 助理的轉送站，跑在 Cloudflare Workers（安裝步驟見 [`worker/README.md`](worker/README.md)） |
| `log.md` | 變更紀錄 |

## 怎麼新增一家店

對 AI 說一句話就可以，例如：

> 依照 CLAUDE.md 新增一家店：○○麵店，地址……，座標……，推薦牛肉麵 160 元……，我的心得是……

AI 會依 `CLAUDE.md` §4 的流程：檢查缺少的資料 → 寫入 `data/shops.js` → 用模板建立詳細頁 → 跑檢核清單 → 更新 `log.md`。
網站載入時也會自動檢查資料格式，填錯會在頁面頂端出現紅色警告。

## 本機預覽

直接雙擊 `index.html` 就能看。或在專案資料夾執行：

```bash
python -m http.server 8765
```

再打開 <http://localhost:8765>。要在本機測試 AI 助理，一定要用這個網址；直接雙擊開啟時會改用關鍵字找店。

## AI 助理怎麼運作

1. **AI** 把問題轉成條件（時間、預算、類別……）
2. **程式** 依條件和營業時間篩選店家
3. **AI** 從篩選結果挑 1–3 家，寫出原因
4. **程式** 檢查店家真的在名單裡、原因裡的數字查得到、沒有「好吃」這類評價
5. 顯示推薦，可以一鍵排成路線

有沒有開、多少錢由程式判斷，AI 不會自己編店家。沒有接上 AI 時，會改用關鍵字找店。問題會送到 Cloudflare 上的 AI（Gemma 4）處理，網站本身不儲存任何資料。

## 技術

純 HTML／CSS／JavaScript，沒有建置步驟。AI 助理使用 Google 的開源模型 Gemma 4，在 Cloudflare Workers AI 的免費額度內執行。地圖使用 [Leaflet](https://leafletjs.com/) 與 [OpenStreetMap](https://www.openstreetmap.org/)，字體使用 Google Fonts 的霞鶩文楷 TC 與 Noto Sans TC。
