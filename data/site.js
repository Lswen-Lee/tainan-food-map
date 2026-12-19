// 網站設定與受控詞彙表。
// ⚠️ 詞彙表必須和 CLAUDE.md §8 同步，改這裡就要一起改那裡。

window.SITE = {
  title: "巷口食記",
  subtitle: "台南中西區的美食口袋名單：吃過的寫心得，想吃的先記下來",
  area: "台南中西區",
  // 沒有任何店家時，地圖預設顯示的位置與縮放
  center: [22.99300, 120.20200],
  zoom: 15,
  author: "李欣文"
};

window.CATEGORIES = {
  "早餐": "🍳",
  "小吃": "🥟",
  "麵食": "🍜",
  "飯食": "🍚",
  "甜點": "🍧",
  "飲料": "🧋",
  "咖啡": "☕",
  "宵夜": "🌙"
};

window.TAGS = [
  "平價", "學生友善", "排隊名店", "只收現金", "可內用",
  "外帶為主", "素食友善", "深夜營業", "適合聚餐", "一個人也自在"
];

// 吃過＝使用者本人吃過；想吃＝網路查到的口袋名單（見 CLAUDE.md §1）
window.STATUSES = ["吃過", "想吃"];

window.PRICES = {
  "$": "100 元以下",
  "$$": "100–250 元",
  "$$$": "250 元以上"
};

// ---- 一日路線（規則見 CLAUDE.md §8）----
// 「分早中晚吃」時，每個時段幾點到、適合哪些類別。新增類別時要一起放進 fits。
window.MEALS = [
  { name: "早上", time: "08:00", fits: ["早餐"] },
  { name: "中午", time: "12:00", fits: ["小吃", "麵食", "飯食"] },
  { name: "下午", time: "15:00", fits: ["甜點", "飲料", "咖啡"] },
  { name: "傍晚", time: "18:00", fits: ["小吃", "麵食", "飯食"] },
  { name: "晚上", time: "21:00", fits: ["宵夜"] }
];

// detour：實際步行距離約是直線的幾倍（2026-12 用步行導航比對店家之間 504 段路，中位數 1.26）
// metersPerMin：每分鐘走幾公尺，75 等於時速 4.5 公里
window.ROUTE = { max: 5, detour: 1.3, metersPerMin: 75, maxWait: 60 };

// ---- AI 美食助理（規則見 CLAUDE.md §13）----
// endpoint：自己的 Cloudflare Worker 網址，例如 "https://food-map-assistant.○○○.workers.dev"。
// 留空就用關鍵字模式，不會送出任何資料。
window.ASSISTANT = {
  endpoint: "https://food-map-assistant.tainan-food-map.workers.dev",
  examples: ["下午想吃甜的，100 元以內，不想排隊", "想找可以坐的咖啡廳", "想吃鱔魚意麵", "週日的早餐、午餐和甜點"]
};
