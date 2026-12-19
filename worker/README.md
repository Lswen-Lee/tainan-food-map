# AI 美食助理的轉送站（Cloudflare Worker）

網頁不能直接呼叫 AI，所以中間多一個小程式。AI 用的是 Cloudflare 免費提供的 **Gemma 4**（Google 的開源模型），**不需要 API 金鑰，也不用付費**。

```
網頁 ──問題──▶ 這個 Worker ──▶ Cloudflare 上的 AI（Gemma 4）
網頁 ◀─條件／推薦─ Worker ◀──────────┘
```

## 它做什麼

| 網址 | 收到 | 回傳 |
|---|---|---|
| `POST /parse` | 使用者的問題 | 篩選條件（時間、預算、類別…） |
| `POST /pick` | 問題＋程式篩選好的候選店家 | 挑好的店和原因 |

保護措施：只接受自己網站的請求、每個欄位檢查格式和長度、檢查 AI 的回答格式、限制每分鐘的次數（同一個網路 60 次、同一個 Cloudflare 機房的所有人 100 次，一個問題用掉 2 次）。

這些措施擋得住一般的濫用，但擋不住存心攻擊的人：有人故意的話，幾分鐘就能用完當天的額度。用完時不會收費，網站會改用關鍵字找店，到下一個早上 8 點恢復。

要改 AI 的行為，改 `src/prompts.js`，再重新部署。要換模型，改 `wrangler.jsonc` 的 `MODEL`。

## 費用

Cloudflare 免費方案每天有 10,000 單位的 AI 額度。2026-12-19 實測約 240 次呼叫用掉 2,540 單位，推算一天可以問 200–300 題。用完後 AI 會停止、不會收費，網站自動改用關鍵字找店，台灣時間早上 8 點恢復。用量可以在 Cloudflare 後台的 Workers AI 頁面看到。

**不要升級成付費方案（Workers Paid）**，免費方案就夠用。

## 第一次安裝（要自己做的部分）

### 1. 註冊 Cloudflare
1. 到 <https://dash.cloudflare.com/sign-up> 用 Email 註冊，選免費方案。
2. 到信箱收驗證信，按裡面的連結。沒有驗證的話，後面會不能部署。

### 2. 改公開網址的名字
Cloudflare 會用你的 **Email 帳號名**自動取一個 `workers.dev` 名字，它會出現在公開的網址裡。部署前先到後台的 Workers & Pages → Subdomain 旁邊的 Edit，改成不含個人資料的名字。

### 3. 登入
在 `worker` 資料夾開終端機，依序執行：

```powershell
npm install
```

```powershell
npx wrangler login --scopes account:read user:read workers:write workers_scripts:write workers_tail:read
```

瀏覽器會打開，確認是自己的帳號後按 Authorize。上面的指令只要求部署需要的權限，之後看到「missing some expected Oauth scopes」的提醒可以不用管。

### 4. 部署

```powershell
npx wrangler deploy
```

完成後會顯示網址，像 `https://food-map-assistant.○○○.workers.dev`。剛改過名字時，要等幾分鐘才連得上。

### 5. 接到網站
把網址填進 `data/site.js` 的 `ASSISTANT.endpoint`，重新上線網站。

## 測試

```powershell
npm test
```

不會真的呼叫 AI，不會用掉額度。

## 出問題時

| 網站顯示 | 可能原因 |
|---|---|
| 今天的免費 AI 額度用完了 | 等早上 8 點後恢復，這段時間會用關鍵字找店 |
| AI 暫時連不上 | 先看是不是用 `http://localhost:8765` 或正式網址打開的。直接雙擊 `index.html`、`127.0.0.1` 或其他埠號都會被擋（允許的網址寫在 `wrangler.jsonc` 的 `ALLOWED_ORIGINS`） |
| AI 暫時連不上 | 網址填錯、Cloudflare 忙線，或模型已經停用（到 [模型清單](https://developers.cloudflare.com/workers-ai/models/) 確認 `MODEL` 還在） |
| 這個網路一分鐘內問太多次了 | 同一個 Wi-Fi 的人算在一起，等一分鐘就好 |

查看錯誤紀錄：`npx wrangler tail`（按 Ctrl+C 結束）。
