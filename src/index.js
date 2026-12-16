// LEDMyplace support chatbot: Cloudflare Worker entry point.
//   GET  /api/config   -> public settings for the browser (Turnstile site key)
//   POST /api/session  -> validates the mandatory contact form, returns a signed token
//   POST /api/chat     -> answers one customer message (streamed as Server-Sent Events)
// Everything else is served from public/ by the static assets binding.

import policies from "../kb/policies.json";
import catalog from "../kb/products.json";
import { validateContact, validateChat } from "../public/js/validate.js";
import { signSession, verifySession } from "./session.js";
import { createRetriever } from "./retrieval.js";
import { buildSystem, buildUserTurn } from "./prompt.js";
import { streamReply, isConfigured, providerOf, LlmError } from "./llm.js";

const retriever = createRetriever(policies, catalog);
const SYSTEM = buildSystem(policies);
const CATALOG_DATE = (catalog.meta?.generated_at || "").slice(0, 10) || "unknown";
const SUPPORT = "815-697-5223 or info@ledmyplace.com";

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "cache-control": "no-store",
};

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...extra },
  });

async function readJson(request, maxBytes = 64_000) {
  const type = request.headers.get("content-type") || "";
  if (!type.includes("application/json")) return null;
  const text = await request.text();
  if (text.length > maxBytes) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function sameOrigin(request) {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

async function rateLimited(limiter, key) {
  if (!limiter) return false; // binding not available (e.g. some local setups)
  const { success } = await limiter.limit({ key });
  return !success;
}

async function verifyTurnstile(token, ip, env) {
  if (!env.TURNSTILE_SECRET_KEY) return true; // Turnstile not configured: documented as optional
  if (typeof token !== "string" || !token || token.length > 2048) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET_KEY);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
    const data = await res.json();
    return data.success === true;
  } catch {
    return false;
  }
}

async function handleSession(request, env, ip) {
  if (await rateLimited(env.SESSION_LIMITER, ip)) {
    return json({ error: "Too many attempts. Please wait a minute and try again." }, 429);
  }
  const body = await readJson(request, 8_000);
  if (!body) return json({ error: "Invalid request." }, 400);
  const check = validateContact(body);
  if (!check.ok) return json({ error: "Please correct the highlighted fields.", fields: check.errors }, 422);
  if (!(await verifyTurnstile(body.turnstileToken, ip, env))) {
    return json({ error: "We couldn't confirm you're not a bot. Please retry the check and submit again." }, 403);
  }
  if (!env.SESSION_SECRET) return json({ error: "The chat service is not configured yet." }, 503);
  const firstName = check.value.name.split(" ")[0];
  const token = await signSession(firstName, env.SESSION_SECRET);
  // Email and phone are validated but deliberately not stored, logged or forwarded.
  return json({ token, firstName });
}

function friendlyApiError(err) {
  const kind = err instanceof LlmError ? err.kind : "unknown";
  const messages = {
    auth: `The assistant is temporarily unavailable. Please contact LEDMyplace at ${SUPPORT}.`,
    rate_limit: "The assistant is busy right now. Please try again in a minute.",
    timeout: "The assistant took too long to respond. Please try again.",
    connection: "We couldn't reach the assistant just now. Please try again in a moment.",
  };
  return {
    message: messages[kind] || `Something went wrong on our side. Please try again, or contact LEDMyplace at ${SUPPORT}.`,
    log: kind,
    code: err?.status ? `${kind}-${err.status}` : kind,
    detail: err?.detail || null,
  };
}

async function handleChat(request, env, ip, ctx) {
  const auth = request.headers.get("authorization") || "";
  const session = await verifySession(auth.replace(/^Bearer\s+/i, ""), env.SESSION_SECRET || "");
  if (!session) return json({ error: "Your session has expired. Please restart the chat and enter your details.", code: "session" }, 401);
  if (await rateLimited(env.CHAT_LIMITER, ip)) {
    return json({ error: "You're sending messages quickly. Please wait a moment and try again." }, 429);
  }
  const body = await readJson(request);
  if (!body) return json({ error: "Invalid request." }, 400);
  const check = validateChat(body);
  if (!check.ok) return json({ error: check.error }, 422);
  if (!isConfigured(env)) return json({ error: `The assistant is not configured yet. Please contact LEDMyplace at ${SUPPORT}.` }, 503);

  const { message, history } = check.value;
  const lastUser = [...history].reverse().find((t) => t.role === "user")?.content || "";
  const query = `${message}\n${lastUser.slice(0, 300)}`;
  const userTurn = buildUserTurn({
    message,
    firstName: session.fn,
    catalogDate: CATALOG_DATE,
    policies: retriever.policies(query),
    products: retriever.products(query),
    sources: policies.sources,
  });

  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const send = (event, data) => writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));

  const run = async () => {
    let text = "";
    try {
      let final = { stopReason: null, model: null, usage: null };
      for await (const ev of streamReply({ env, system: SYSTEM, messages: [...history, { role: "user", content: userTurn }] })) {
        if (ev.type === "text") {
          text += ev.text;
          await send("delta", { text: ev.text });
        } else if (ev.type === "end") {
          final = ev;
        }
      }
      if (final.stopReason === "refusal") {
        await send("replace", { text: `I'm sorry, I can't help with that request. For anything about LEDMyplace products or orders, please contact ${SUPPORT}.` });
      } else if (!text.trim()) {
        await send("replace", { text: `I'm sorry, I couldn't generate a response just now. Please try again, or contact LEDMyplace at ${SUPPORT}.` });
      } else if (final.stopReason === "max_tokens") {
        await send("delta", { text: "\n\n(Response shortened. Please ask a narrower question for more detail.)" });
      }
      // Log only operational metrics: never customer text or contact details.
      console.log(JSON.stringify({ evt: "chat_ok", provider: providerOf(env), model: final.model, stop: final.stopReason, usage: final.usage }));
      await send("done", {});
    } catch (err) {
      const f = friendlyApiError(err);
      // Upstream error text is logged for the operator (it never contains customer data); only a short code goes to the browser.
      console.log(JSON.stringify({ evt: "chat_error", provider: providerOf(env), kind: f.log, code: f.code, detail: f.detail }));
      await send("error", { message: f.message, code: f.code, partial: Boolean(text) });
    } finally {
      await writer.close();
    }
  };
  ctx.waitUntil(run());

  return new Response(readable, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "x-accel-buffering": "no", ...SECURITY_HEADERS },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    const ip = request.headers.get("cf-connecting-ip") || "local";
    if (url.pathname === "/api/config" && request.method === "GET") {
      return json({ turnstileSiteKey: env.TURNSTILE_SECRET_KEY ? env.TURNSTILE_SITE_KEY : null });
    }
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    if (!sameOrigin(request)) return json({ error: "Forbidden." }, 403);

    try {
      if (url.pathname === "/api/session") return await handleSession(request, env, ip);
      if (url.pathname === "/api/chat") return await handleChat(request, env, ip, ctx);
      return json({ error: "Not found." }, 404);
    } catch (err) {
      console.log(JSON.stringify({ evt: "unhandled", name: err?.name }));
      return json({ error: `Something went wrong. Please try again, or contact LEDMyplace at ${SUPPORT}.` }, 500);
    }
  },
};
