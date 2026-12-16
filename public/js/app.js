import { validateContact, LIMITS } from "./validate.js";
import { renderMarkdown } from "./markdown.js";
import { listChats, getChat, saveChat, deleteChat, clearAll, newChatId, groupByDay } from "./history.js";

const $ = (id) => document.getElementById(id);
const STORE = "lmp-chat-session"; // sessionStorage: cleared when this tab closes

const state = {
  token: null,
  firstName: "",
  history: [], // [{role, content, time}]
  chatId: null, // id of this conversation in "My chats"
  busy: false,
  turnstileSiteKey: null,
  turnstileWidget: null,
};

// ---------- persistence (this browser tab only) ----------
function save() {
  sessionStorage.setItem(STORE, JSON.stringify({ token: state.token, firstName: state.firstName, history: state.history, chatId: state.chatId }));
  if (state.chatId) saveChat(state.chatId, state.history);
}
function load() {
  try {
    const s = JSON.parse(sessionStorage.getItem(STORE) || "null");
    if (s?.token) Object.assign(state, { token: s.token, firstName: s.firstName, history: s.history || [], chatId: s.chatId || null });
  } catch { /* ignore */ }
}

// ---------- UI helpers ----------
const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const fmtDateTime = (t) => new Date(t).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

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
  (opts.into || $("messages")).append(wrap);
  if (!opts.into) scrollDown();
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
  $("history").hidden = true;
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
  $("history").hidden = true;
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
    Object.assign(state, { token: body.token, firstName: body.firstName, history: [], chatId: null });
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
  if (!state.chatId) state.chatId = newChatId();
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
  if (!confirm("Start a new chat? This conversation stays in My chats on this device, and you'll enter your details again.")) return;
  sessionStorage.removeItem(STORE);
  Object.assign(state, { token: null, firstName: "", history: [], chatId: null });
  showWelcome();
});

// ---------- My chats (history saved in this browser) ----------
let returnTo = "welcome";
let openId = null;

function showHistory() {
  if (state.busy) return;
  if ($("history").hidden) returnTo = $("chat").hidden ? "welcome" : "chat";
  $("welcome").hidden = true;
  $("chat").hidden = true;
  $("history").hidden = false;
  $("history-detail").hidden = true;
  $("history-list-view").hidden = false;
  renderHistoryList();
  $("history-back").focus();
}

function leaveHistory() {
  $("history").hidden = true;
  if (returnTo === "chat" && state.token) { $("chat").hidden = false; $("input").focus(); }
  else showWelcome();
}

function renderHistoryList() {
  const all = listChats();
  const q = $("history-search").value.trim().toLowerCase();
  const chats = q ? all.filter((c) => c.messages.some((m) => m.content.toLowerCase().includes(q))) : all;
  const list = $("history-list");
  list.innerHTML = "";
  $("history-empty").hidden = chats.length > 0;
  $("history-empty").textContent = all.length && q ? "No chats match your search." : "No saved chats yet. Your conversations will appear here, listed by date.";
  $("history-clear").hidden = all.length === 0;
  for (const g of groupByDay(chats)) {
    const sec = document.createElement("section");
    sec.className = "history-group";
    const h = document.createElement("h2");
    h.textContent = g.label;
    sec.append(h);
    for (const c of g.chats) {
      const item = document.createElement("div");
      item.className = "history-item";
      const open = document.createElement("button");
      open.type = "button";
      open.className = "history-open";
      const title = document.createElement("div");
      title.className = "history-title";
      title.textContent = c.title || "Conversation";
      const meta = document.createElement("div");
      meta.className = "history-meta";
      const n = c.messages.filter((m) => m.role === "user").length;
      meta.textContent = `${fmtTime(c.updated)} · ${n} question${n === 1 ? "" : "s"}${c.id === state.chatId ? " · current chat" : ""}`;
      open.append(title, meta);
      open.addEventListener("click", () => openDetail(c.id));
      const del = document.createElement("button");
      del.type = "button";
      del.className = "history-del";
      del.textContent = "Delete";
      del.setAttribute("aria-label", `Delete chat: ${c.title}`);
      del.addEventListener("click", () => removeChat(c.id));
      item.append(open, del);
      sec.append(item);
    }
    list.append(sec);
  }
}

function openDetail(id) {
  const c = getChat(id);
  if (!c) return renderHistoryList();
  openId = id;
  $("history-list-view").hidden = true;
  $("history-detail").hidden = false;
  $("detail-title").textContent = c.title || "Conversation";
  $("detail-date").textContent = `Started ${fmtDateTime(c.started)} · last message ${fmtDateTime(c.updated)}`;
  const box = $("detail-messages");
  box.innerHTML = "";
  for (const m of c.messages) addMessage(m.role, m.content, m.time, { into: box });
  box.scrollTop = 0;
  const canContinue = Boolean(state.token);
  $("detail-continue").hidden = !canContinue;
  $("detail-hint").textContent = canContinue ? "" : "To continue this chat, go back and start a chat with your details first.";
  $("detail-back").focus();
}

function removeChat(id) {
  if (!confirm("Delete this chat from this device? This can't be undone.")) return;
  deleteChat(id);
  if (id === state.chatId) state.chatId = null;
  save();
  showHistory();
}

$("history-btn").addEventListener("click", showHistory);
$("history-back").addEventListener("click", leaveHistory);
$("history-search").addEventListener("input", renderHistoryList);
$("detail-back").addEventListener("click", showHistory);
$("detail-delete").addEventListener("click", () => openId && removeChat(openId));
$("history-clear").addEventListener("click", () => {
  if (!confirm("Delete all saved chats from this device? This can't be undone.")) return;
  clearAll();
  state.chatId = null;
  save();
  renderHistoryList();
});
$("detail-continue").addEventListener("click", () => {
  const c = getChat(openId);
  if (!c || !state.token) return;
  state.chatId = c.id;
  state.history = c.messages.map((m) => ({ ...m }));
  save();
  showChat(`Continuing your chat from ${fmtDateTime(c.started)}.`);
});

// ---------- start ----------
load();
initTurnstile();
if (state.token) showChat(""); else $("name").focus();
