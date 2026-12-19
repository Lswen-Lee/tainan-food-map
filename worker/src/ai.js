// 呼叫 Cloudflare 上的免費 AI（Workers AI）。不需要 API 金鑰，直接用 wrangler.jsonc 綁定的 env.AI。
export class AssistantError extends Error {
  constructor(code, status = 502) { super(code); this.code = code; this.status = status; }
}

export async function askAI(env, { system, user, schema }) {
  if (!env.AI) throw new AssistantError("no_ai", 503);
  let reply;
  try {
    reply = await env.AI.run(env.MODEL, {
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema } },
      chat_template_kwargs: { enable_thinking: false },   // 不先長篇思考，比較快，也省免費額度
      temperature: 0,                                     // 同樣的問題盡量得到同樣的答案
      max_completion_tokens: 1024,
    }, { signal: AbortSignal.timeout(15_000) });          // 網頁 20 秒就不等了，這裡要更早放棄
  } catch (error) {
    throw explain(error);
  }
  const choice = reply?.choices?.[0];
  if (choice?.finish_reason === "length") throw new AssistantError("incomplete");
  const answer = repair(schema, readJson(choice?.message?.content ?? reply?.response));
  if (!fits(schema, answer)) throw new AssistantError("incomplete");
  return answer;
}

// Cloudflare 的錯誤寫在訊息裡，換成網頁看得懂的代碼。
// 代碼表：https://developers.cloudflare.com/workers-ai/platform/errors/
function explain(error) {
  const message = String(error?.message || error);
  if (/daily free allocation|\b(3036|4006)\b/i.test(message)) return new AssistantError("quota", 429);
  if (/capacity|too many requests|\b3040\b/i.test(message)) return new AssistantError("busy", 429);
  if (/Timeout|Abort/.test(error?.name) || /\b(3007|3008)\b/.test(message)) return new AssistantError("timeout", 504);
  console.error("Workers AI", error?.name, message);
  return new AssistantError("api_error");
}

// 模型有時會在 JSON 前後加上說明或 ``` 符號，所以只取最外層的 { … }
function readJson(content) {
  if (content && typeof content === "object") return content;
  const text = String(content ?? "");
  try { return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)); } catch { return null; }
}

// 小的型別錯誤可以安全修正，不用整個作廢：null、「100」、166.67、「週六」。
// 但是不吃的食物、避開的標籤、挑的店少了不能猜，留給 fits 擋下來。
const NEVER_GUESS = ["intent", "avoidKeywords", "avoidTags", "picks"];
function repair(schema, answer) {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return answer;
  const fixed = { ...answer };
  for (const [key, rule] of Object.entries(schema.properties)) {
    const value = fixed[key];
    if ((value === null || value === undefined) && !NEVER_GUESS.includes(key)) fixed[key] = { integer: 0, array: [] }[rule.type] ?? "";
    else if (rule.type === "integer" && (typeof value === "number" || /^\d+(\.\d+)?$/.test(value))) fixed[key] = Math.floor(value);
    else if (key === "day" && typeof value === "string") fixed[key] = value.trim().replace(/^(?:週|周|星期|禮拜)/, "").replace(/^天$/, "日");
  }
  return fixed;
}

// Cloudflare 不保證回答一定符合格式，所以第一層的欄位要自己檢查。
// 陣列裡面的值由網頁的 normalize 和 checkPicks 檢查，不合格的會丟掉。
function fits(schema, answer) {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return false;
  return Object.entries(schema.properties).every(([key, rule]) => {
    const value = answer[key];
    if (rule.type === "array") return Array.isArray(value);
    if (rule.type === "integer") return Number.isInteger(value);
    return typeof value === "string" && (!rule.enum || rule.enum.includes(value));
  });
}
