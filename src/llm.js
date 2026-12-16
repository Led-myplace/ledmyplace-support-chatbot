// AI provider adapters. Both expose the same interface:
//   streamReply({ env, system, messages }) -> async generator of
//     { type: "text", text } | { type: "end", stopReason, model, usage }
// and throw LlmError with a `kind` the Worker turns into a friendly message.
//
// Provider is chosen with the LLM_PROVIDER variable in wrangler.jsonc:
//   "nvidia"    -> NVIDIA API Catalog (OpenAI-compatible), key in secret NVIDIA_API_KEY
//   "anthropic" -> Claude via the Anthropic API, key in secret ANTHROPIC_API_KEY

import Anthropic from "@anthropic-ai/sdk";

export class LlmError extends Error {
  constructor(kind, message, status = null, detail = null) {
    super(message);
    this.kind = kind; // "auth" | "rate_limit" | "timeout" | "connection" | "api" | "config"
    this.status = status; // upstream HTTP status, for operational logs
    this.detail = detail; // short upstream error text, for operational logs only
  }
}

export function providerOf(env) {
  return (env.LLM_PROVIDER || "nvidia").toLowerCase() === "anthropic" ? "anthropic" : "nvidia";
}

export function isConfigured(env) {
  return providerOf(env) === "anthropic" ? Boolean(env.ANTHROPIC_API_KEY) : Boolean(env.NVIDIA_API_KEY);
}

export function streamReply(args) {
  return providerOf(args.env) === "anthropic" ? streamAnthropic(args) : streamNvidia(args);
}

// ---------------- NVIDIA (OpenAI-compatible chat completions) ----------------

const NVIDIA_URL = "https://integrate.api.nvidia.com/v1/chat/completions";

export async function* parseOpenAiStream(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      let chunk;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      yield chunk;
    }
  }
}

async function* streamNvidia({ env, system, messages, fetchImpl = fetch }) {
  const model = env.NVIDIA_MODEL || "meta/llama-3.3-70b-instruct";
  const systemText = system.map((b) => b.text).join("\n\n");
  let res;
  try {
    res = await fetchImpl(env.NVIDIA_BASE_URL ? `${env.NVIDIA_BASE_URL.replace(/\/$/, "")}/chat/completions` : NVIDIA_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.NVIDIA_API_KEY}`,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: systemText }, ...messages],
        temperature: 0.2,
        top_p: 0.7,
        max_tokens: 1200,
        stream: true,
      }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (err) {
    throw new LlmError(err?.name === "TimeoutError" ? "timeout" : "connection", "NVIDIA request failed");
  }
  if (!res.ok) {
    const kind = res.status === 401 || res.status === 403 ? "auth" : res.status === 429 ? "rate_limit" : "api";
    const detail = (await res.text().catch(() => "")).replace(/nvapi-[\w-]+/g, "[key]").slice(0, 300);
    throw new LlmError(kind, `NVIDIA HTTP ${res.status}`, res.status, detail);
  }
  let stopReason = null, usage = null;
  try {
    for await (const chunk of parseOpenAiStream(res.body)) {
      const choice = chunk.choices?.[0];
      const text = choice?.delta?.content;
      if (text) yield { type: "text", text };
      if (choice?.finish_reason) stopReason = choice.finish_reason === "length" ? "max_tokens" : choice.finish_reason;
      if (chunk.usage) usage = chunk.usage;
    }
  } catch (err) {
    throw new LlmError(err?.name === "TimeoutError" ? "timeout" : "connection", "NVIDIA stream interrupted");
  }
  yield { type: "end", stopReason, model, usage };
}

// ---------------- Anthropic (Claude) ----------------

async function* streamAnthropic({ env, system, messages }) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL || undefined, maxRetries: 1, timeout: 60_000 });
  try {
    const stream = client.beta.messages.stream({
      model: env.MODEL || "claude-opus-5-5",
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
      system,
      messages,
    });
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") yield { type: "text", text: event.delta.text };
    }
    const final = await stream.finalMessage();
    yield { type: "end", stopReason: final.stop_reason, model: final.model, usage: final.usage };
  } catch (err) {
    if (err instanceof LlmError) throw err;
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) throw new LlmError("auth", "Anthropic auth");
    if (err instanceof Anthropic.RateLimitError) throw new LlmError("rate_limit", "Anthropic rate limit");
    if (err instanceof Anthropic.APIConnectionTimeoutError) throw new LlmError("timeout", "Anthropic timeout");
    if (err instanceof Anthropic.APIConnectionError) throw new LlmError("connection", "Anthropic connection");
    if (err instanceof Anthropic.APIError) throw new LlmError("api", `Anthropic HTTP ${err.status}`);
    throw new LlmError("api", "Unknown error");
  }
}
