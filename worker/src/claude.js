// 呼叫 Claude API。金鑰從 Cloudflare 的加密設定讀取，不會出現在網頁上。
import Anthropic from "@anthropic-ai/sdk";
import { jsonSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/json-schema";

export class AssistantError extends Error {
  constructor(code, status = 502) { super(code); this.code = code; this.status = status; }
}

export async function askClaude(env, { system, user, schema }) {
  if (!env.ANTHROPIC_API_KEY) throw new AssistantError("no_key", 503);
  // 不自動重試：Claude 忙線時可能要求等 30 秒以上，網頁 20 秒就不等了，不如馬上改用關鍵字
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 0, timeout: 15_000 });
  let message;
  try {
    message = await client.messages.parse({
      model: env.MODEL || "claude-haiku-5-5",
      max_tokens: 2048,                       // 包含思考的部分，留一些空間
      system,
      messages: [{ role: "user", content: user }],
      output_config: { effort: "low", format: jsonSchemaOutputFormat(schema) },
    });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) throw new AssistantError("bad_key", 503);
    if (error instanceof Anthropic.RateLimitError) throw new AssistantError("busy", 429);
    if (error instanceof Anthropic.APIConnectionError) throw new AssistantError("unreachable");
    if (error instanceof Anthropic.APIError) {
      console.error("Claude API", error.status, error.message);
      throw new AssistantError("api_error");
    }
    // 回答寫到一半被截斷、或拒答時附了一句話，都不是合格的 JSON
    if (error instanceof Anthropic.AnthropicError) throw new AssistantError("incomplete");
    throw error;
  }
  if (message.stop_reason === "refusal") throw new AssistantError("refused", 422);
  if (message.stop_reason !== "end_turn" || !message.parsed_output) throw new AssistantError("incomplete");
  return message.parsed_output;
}
