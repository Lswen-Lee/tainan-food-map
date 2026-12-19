// 類別、標籤、時段直接用網站的詞彙表（data/site.js），不另外寫一份，才不會對不起來。
// data/site.js 是給瀏覽器用的，會把資料放在 window 上，所以要先執行 window.js。
import "./window.js";
import "../../data/site.js";

const site = globalThis.window;
export const CATEGORIES = Object.keys(site.CATEGORIES);
export const TAGS = site.TAGS;
export const PERIODS = site.MEALS.map((m) => m.name);
export const PRICES = site.PRICES;
