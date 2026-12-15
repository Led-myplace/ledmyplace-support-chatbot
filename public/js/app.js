import { validateContact, LIMITS } from "./validate.js";
import { renderMarkdown } from "./markdown.js";

const $ = (id) => document.getElementById(id);
const STORE = "lmp-chat-session"; // sessionStorage: cleared when this tab closes

const state = {
  token: null,
  firstName: "",
  history: [], // [{role, content, time}]
  busy: false,
  turnstileSiteKey: null,
  turnstileWidget: null,
};

// ---------- persistence (this browser tab only) ----------
function save() {
  sessionStorage.setItem(STORE, JSON.stringify({ token: state.token, firstName: state.firstName, history: state.history }));
}
function load() {
  try {
    const s = JSON.parse(sessionStorage.getItem(STORE) || "null");
    if (s?.token) Object.assign(state, { token: s.token, firstName: s.firstName, history: s.history || [] });
  } catch { /* ignore */ }
}

// ---------- UI helpers ----------
const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function addMessage(role, content, time = Date.now(), opts = {}) {
  const wrap = document.createElement("div");
  wrap.className = `msg ${role === "user" ? "user" : "bot"}${opts.error ? " error" : ""}`;
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  if (role === "user") bubble.textContent = content;
  else bubble.innerHTML = renderMarkdown(content);
  const meta = document.createElement("div");
  meta.className = "time";
  meta.textContent = `${role === "user" ? "You" : "Assistant"} · ${fmtTime(time)}`;
  wrap.append(bubble, meta);
  if (opts.retry) {
    const b = document.createElement("button");
    b.className = "retry";
    b.type = "button";
    b.textContent = "Try again";
    b.addEventListener("click", () => { wrap.remove(); opts.retry(); });
    wrap.append(b);
  }
  $("messages").append(wrap);
  scrollDown();
  return bubble;
}
const scrollDown = () => { const m = $("messages"); m.scrollTop = m.scrollHeight; };

function setBusy(on) {
  state.busy = on;
  $("send").disabled = on;
  $("typing").hidden = !on;
  if (on) scrollDown();
}

function showChat(confirmation) {
  $("welcome").hidden = true;
  $("chat").hidden = false;
  $("restart").hidden = false;
  $("confirmation").textContent = confirmation || "";
  $("messages").innerHTML = "";
  if (!state.history.length) {
    const hello = `Thanks, ${state.firstName}! How can I help you today? I can answer questions about LEDMyplace products, shipping, returns and refunds, cancellations, warranty, payment and privacy, using LEDMyplace's published information.`;
    state.history.push({ role: "assistant", content: hello, time: Date.now(), greeting: true });
    save();
  }
  for (const m of state.history) addMessage(m.role, m.content, m.time);
  $("input").focus();
}

function showWelcome() {
  $("chat").hidden = true;
  $("restart").hidden = true;
  $("welcome").hidden = false;
  $("contact-form").reset();
  for (const f of ["name", "email", "phone"]) setFieldError(f, "");
  $("form-error").textContent = "";
  if (window.turnstile && state.turnstileWidget !== null) window.turnstile.reset(state.turnstileWidget);
  $("name").focus();
}

function setFieldError(field, msg) {
  $(`${field}-error`).textContent = msg || "";
  $(field).setAttribute("aria-invalid", msg ? "true" : "false");
}

// ---------- Turnstile (bot protection) ----------
async function initTurnstile() {
  try {
    const cfg = await (await fetch("/api/config")).json();
    state.turnstileSiteKey = cfg.turnstileSiteKey;
  } catch { /* chat still works if Turnstile is not configured */ }
  if (!state.turnstileSiteKey) return;
  await new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = resolve;
    s.onerror = resolve;
    document.head.append(s);
  });
  if (window.turnstile) state.turnstileWidget = window.turnstile.render("#turnstile", { sitekey: state.turnstileSiteKey });
}

// ---------- contact form ----------
$("contact-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("form-error").textContent = "";
  const data = { name: $("name").value, email: $("email").value, phone: $("phone").value };
  const check = validateContact(data);
  for (const f of ["name", "email", "phone"]) setFieldError(f, check.ok ? "" : check.errors[f]);
  if (!check.ok) { $(Object.keys(check.errors)[0]).focus(); return; }

  let turnstileToken = "";
  if (state.turnstileSiteKey) {
    turnstileToken = window.turnstile?.getResponse(state.turnstileWidget) || "";
    if (!turnstileToken) { $("form-error").textContent = "Please complete the verification check above."; return; }
  }

  $("start").disabled = true;
  $("start").textContent = "Starting…";
  try {
    const res = await fetch("/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...check.value, turnstileToken }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (body.fields) for (const [f, msg] of Object.entries(body.fields)) setFieldError(f, msg);
      $("form-error").textContent = body.error || "Something went wrong. Please try again.";
      if (window.turnstile && state.turnstileWidget !== null) window.turnstile.reset(state.turnstileWidget);
      return;
    }
    Object.assign(state, { token: body.token, firstName: body.firstName, history: [] });
    save();
    showChat(`Thank you, ${body.firstName}. Your details were received and the chat is ready.`);
  } catch {
    $("form-error").textContent = "We couldn't reach the chat service. Please check your connection and try again.";
  } finally {
    $("start").disabled = false;
    $("start").textContent = "Start Chat";
  }
});

// ---------- chat ----------
async function sendMessage(text) {
  if (state.busy) return;
  const time = Date.now();
  state.history.push({ role: "user", content: text, time });
  save();
  addMessage("user", text, time);
  await ask(text);
}

async function ask(text) {
  setBusy(true);
  const history = state.history
    .filter((m) => !m.greeting && !m.error)
    .slice(0, -1)
    .slice(-LIMITS.historyTurns * 2)
    .map(({ role, content }) => ({ role, content }));
  let bubble = null, answer = "";
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ message: text, history }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (res.status === 401) {
        addMessage("assistant", body.error || "Your session expired. Please restart the chat.", Date.now(), { error: true });
        return;
      }
      throw new Error(body.error || "Something went wrong. Please try again.");
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "", failed = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const event = chunk.match(/^event: (.*)$/m)?.[1];
        const data = JSON.parse(chunk.match(/^data: (.*)$/m)?.[1] || "{}");
        if (event === "delta" || event === "replace") {
          answer = event === "replace" ? data.text : answer + data.text;
          if (!bubble) { $("typing").hidden = true; bubble = addMessage("assistant", "", Date.now()); }
          bubble.innerHTML = renderMarkdown(answer);
          scrollDown();
        } else if (event === "error") {
          failed = data.message;
        }
      }
    }
    if (failed) throw new Error(failed);
    if (!answer.trim()) throw new Error("I didn't receive a response. Please try again.");
    state.history.push({ role: "assistant", content: answer, time: Date.now() });
    save();
  } catch (err) {
    if (bubble) bubble.parentElement.remove();
    addMessage("assistant", err.message || "Something went wrong. Please try again.", Date.now(), {
      error: true,
      retry: () => ask(text),
    });
  } finally {
    setBusy(false);
  }
}

$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("input").value.trim();
  if (!text) return;
  if (text.length > LIMITS.messageMax) return;
  $("input").value = "";
  $("count").textContent = "0";
  autosize();
  sendMessage(text);
});
const autosize = () => { const t = $("input"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 160) + "px"; };
$("input").addEventListener("input", () => { $("count").textContent = $("input").value.length; autosize(); });
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("chat-form").requestSubmit(); }
});

$("restart").addEventListener("click", () => {
  if (state.busy) return;
  if (!confirm("Restart the conversation? Your chat history and details will be cleared from this tab.")) return;
  sessionStorage.removeItem(STORE);
  Object.assign(state, { token: null, firstName: "", history: [] });
  showWelcome();
});

// ---------- start ----------
load();
initTurnstile();
if (state.token) showChat(""); else $("name").focus();
