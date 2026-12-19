# AI 美食助理的轉送站（Cloudflare Worker）

網頁是公開的，API 金鑰放在網頁裡會被別人拿走，所以中間多一個小程式：

```
網頁 ──問題──▶ 這個 Worker（保管金鑰）──▶ Claude API
網頁 ◀─條件／推薦─ Worker ◀──────────────── Claude
```

## 它做什麼

| 網址 | 收到 | 回傳 |
|---|---|---|
| `POST /parse` | 使用者的問題 | 篩選條件（時間、預算、類別…） |
| `POST /pick` | 問題＋程式篩選好的候選店家 | 挑好的店和原因 |

保護措施：只接受自己網站的請求、每個欄位檢查格式和長度、限制每分鐘的次數（同一個網路 60 次、全部的人加起來 100 次，一個問題用掉 2 次）、金鑰只存在 Cloudflare 的加密設定。

這些措施擋得住一般的濫用，但擋不住存心攻擊的人。真正的保險是**只買少量點數、不要開自動加值**：最多只會用完買的點數，網站會自動改用關鍵字模式。

要改 AI 的行為，改 `src/prompts.js`，再重新部署。

## 第一次安裝（約 15 分鐘，要自己做的部分）

### 1. 取得 Claude API 金鑰
1. 到 <https://platform.claude.com/> 註冊或登入 Claude Console（跟 claude.ai 是分開的帳號）。
2. 到 Billing 頁買點數，先買最低金額就很夠用。如果看到「自動加值」的選項，**保持關閉**，這樣最多只會花掉買的點數。
3. 到 <https://platform.claude.com/keys/api-keys> 按 **Create key**，名稱填 `food-map`，其他用預設值。
4. 金鑰只會顯示一次，先留著這個分頁，等一下第 3 步會用到。

> 金鑰等於密碼：不要貼到聊天室、不要寫進任何檔案、不要截圖放進報告。

### 2. 部署到 Cloudflare
1. 到 <https://dash.cloudflare.com/sign-up> 註冊免費帳號。
2. 在 `worker` 資料夾開終端機，依序執行：

```powershell
npm install
```

```powershell
npx wrangler login
```

瀏覽器會打開，按允許。接著：

```powershell
npx wrangler deploy
```

第一次會問要用什麼 `workers.dev` 子網域，取一個英文名字就好。完成後會顯示網址，像 `https://food-map-assistant.○○○.workers.dev`。

### 3. 存入金鑰

```powershell
npx wrangler secret put ANTHROPIC_API_KEY
```

出現提示後貼上金鑰，按 Enter（畫面上不會顯示完整內容，這是正常的）。

### 4. 接到網站
把第 2 步的網址填進 `data/site.js` 的 `ASSISTANT.endpoint`，重新上線網站。

## 測試

```powershell
npm test
```

不會真的呼叫 Claude，不用花錢。

## 出問題時

| 網站顯示 | 可能原因 |
|---|---|
| AI 暫時連不上 | 先看是不是用 `http://localhost:8765` 或正式網址打開的。直接雙擊 `index.html`、`127.0.0.1` 或其他埠號都會被擋（允許的網址寫在 `wrangler.jsonc` 的 `ALLOWED_ORIGINS`） |
| AI 暫時連不上 | 金鑰沒設定或打錯（重做第 3 步）、點數用完、網址填錯 |
| 這個網路一分鐘內問太多次了 | 同一個 Wi-Fi 的人算在一起，等一分鐘就好 |

查看錯誤紀錄：`npx wrangler tail`（按 Ctrl+C 結束）。

這台電腦在 `worker` 資料夾執行 `npx wrangler dev` 時，如果出現 `internal error`，是資料夾路徑太長造成的，加上 `--persist-to C:\tmp\worker-state` 就好，不影響正式上線。
