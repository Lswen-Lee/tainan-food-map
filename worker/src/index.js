// 巷口食記 AI 助理的轉送站。
// POST /parse  { question }                      → 把問題轉成篩選條件
// POST /pick   { question, when, groups }        → 從候選店家挑店並寫原因
// 網頁送來的東西都不能相信，所以每個欄位都檢查格式和長度。
import { askClaude, AssistantError } from "./claude.js";
import { PARSE_SCHEMA, PARSE_SYSTEM, parseUser, PICK_SCHEMA, PICK_SYSTEM, pickUser } from "./prompts.js";
import { CATEGORIES, TAGS, PERIODS, PRICES } from "./vocab.js";

const MAX_BODY = 24_000;      // 位元組
const MAX_QUESTION = 300;     // 字，包含「條件已改成…」的說明
const MAX_SHOPS = 30;         // 所有組加起來的候選店家數，要跟 assistant.js 的 MAX_SEND 一樣

const bad = (code) => new AssistantError(code, 400);
// 標籤符號拿掉，避免使用者輸入的文字假裝成我們的標籤
const clean = (text) => text.replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();

function text(value, max, code) {
  if (typeof value !== "string") throw bad(code);
  const out = clean(value);
  if (!out || out.length > max) throw bad(code);
  return out;
}

const oneOf = (value, allowed, code) => { if (!allowed.includes(value)) throw bad(code); return value; };
const array = (value, max, code) => { if (!Array.isArray(value) || value.length > max) throw bad(code); return value; };

function readShop(s) {
  if (!s || typeof s !== "object") throw bad("bad_shop");
  if (typeof s.slug !== "string" || !/^[a-z0-9-]{1,60}$/.test(s.slug)) throw bad("bad_shop");
  return {
    slug: s.slug,
    name: text(s.name, 40, "bad_shop"),
    category: oneOf(s.category, CATEGORIES, "bad_shop"),
    price: oneOf(s.price, Object.keys(PRICES), "bad_shop"),
    tags: array(s.tags, 3, "bad_shop").map((t) => oneOf(t, TAGS, "bad_shop")),
    must: array(s.must, 3, "bad_shop").map((m) => text(m, 60, "bad_shop")),
    intro: text(s.intro, 80, "bad_shop"),
    open: text(s.open, 80, "bad_shop"),
    ...(s.confirm ? { confirm: text(s.confirm, 80, "bad_shop") } : {}),
  };
}

export function readPick(body) {
  const groups = array(body.groups, PERIODS.length, "bad_groups").map((g) => ({
    name: oneOf(g?.name, ["推薦", ...PERIODS], "bad_groups"),
    count: oneOf(g?.count, [1, 2, 3], "bad_groups"),
    shops: array(g?.shops, MAX_SHOPS, "bad_groups").map(readShop),
  }));
  const total = groups.reduce((n, g) => n + g.shops.length, 0);
  if (!total || total > MAX_SHOPS) throw bad("bad_groups");
  return { question: text(body.question, MAX_QUESTION, "bad_question"), when: text(body.when, 80, "bad_when"), groups };
}

async function readBody(request) {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY) throw new AssistantError("too_large", 413);
  let body;
  try { body = JSON.parse(raw); } catch { throw bad("bad_json"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("bad_json");
  return body;
}

// 用哪個「網路」來算次數。IPv6 一個家庭就有一整段位址，所以只看前半段，換位址也躲不掉
export function networkOf(ip) {
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [], right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":");
}

async function checkLimit(limiter, key) {
  if (limiter && !(await limiter.limit({ key })).success) throw new AssistantError("too_many", 429);
}

// ask 可以換成假的，測試時才不用真的呼叫 API
export function createWorker(ask = askClaude) {
  return {
    async fetch(request, env) {
      const origin = request.headers.get("Origin") || "";
      const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean).includes(origin);
      const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Vary: "Origin" };
      if (allowed) headers["Access-Control-Allow-Origin"] = origin;
      const reply = (status, body) => new Response(JSON.stringify(body), { status, headers });

      if (!allowed) return reply(403, { error: "origin" });
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: {
          ...headers, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400",
        } });
      }
      if (request.method !== "POST") return reply(405, { error: "method" });

      try {
        const path = new URL(request.url).pathname;
        if (path !== "/parse" && path !== "/pick") return reply(404, { error: "not_found" });
        if (Number(request.headers.get("Content-Length")) > MAX_BODY) throw new AssistantError("too_large", 413);
        // 先看這個網路，再看全站：被擋下來的人才不會用掉大家的次數
        await checkLimit(env.LIMITER, networkOf(request.headers.get("CF-Connecting-IP")));
        await checkLimit(env.LIMITER_ALL, "all");
        const body = await readBody(request);
        if (path === "/parse") {
          const question = text(body.question, MAX_QUESTION, "bad_question");
          return reply(200, await ask(env, { system: PARSE_SYSTEM, user: parseUser(question), schema: PARSE_SCHEMA }));
        }
        const pick = readPick(body);
        return reply(200, await ask(env, { system: PICK_SYSTEM, user: pickUser(pick), schema: PICK_SCHEMA }));
      } catch (error) {
        if (error instanceof AssistantError) return reply(error.status, { error: error.code });
        console.error("未預期的錯誤", error?.stack || error);
        return reply(500, { error: "internal" });
      }
    },
  };
}

export default createWorker();
