// Past conversations, saved only in this browser (localStorage).
// Nothing here is sent to the server. Chats older than RETENTION_DAYS are deleted automatically.

const KEY = "lmp-chat-history-v1";
export const RETENTION_DAYS = 30;
const MAX_CHATS = 50;
const MAX_MESSAGES = 200;
const DAY = 24 * 60 * 60 * 1000;

function read() {
  try {
    const data = JSON.parse(localStorage.getItem(KEY) || "null");
    return Array.isArray(data?.chats) ? data.chats : [];
  } catch {
    return [];
  }
}

function write(chats) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ version: 1, chats }));
    return true;
  } catch {
    // Storage full or blocked (private mode): drop the oldest half and try once more.
    try {
      localStorage.setItem(KEY, JSON.stringify({ version: 1, chats: chats.slice(0, Math.ceil(chats.length / 2)) }));
      return true;
    } catch {
      return false;
    }
  }
}

/** Removes expired chats and returns the rest, newest first. */
export function listChats(now = Date.now()) {
  const all = read();
  const kept = all.filter((c) => now - (c.updated || 0) < RETENTION_DAYS * DAY).sort((a, b) => b.updated - a.updated);
  if (kept.length !== all.length) write(kept);
  return kept;
}

export function getChat(id) {
  return read().find((c) => c.id === id) || null;
}

/** Saves a conversation. Only user and assistant messages are kept, never contact details. */
export function saveChat(id, messages) {
  const clean = messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && !m.greeting && !m.error && typeof m.content === "string")
    .slice(-MAX_MESSAGES)
    .map(({ role, content, time }) => ({ role, content, time }));
  if (!clean.some((m) => m.role === "user")) return false;
  const chats = listChats().filter((c) => c.id !== id);
  const existing = getChat(id);
  chats.unshift({
    id,
    started: existing?.started || clean[0].time || Date.now(),
    updated: clean[clean.length - 1].time || Date.now(),
    title: (clean.find((m) => m.role === "user").content || "").replace(/\s+/g, " ").slice(0, 120),
    messages: clean,
  });
  return write(chats.slice(0, MAX_CHATS));
}

export function deleteChat(id) {
  write(read().filter((c) => c.id !== id));
}

export function clearAll() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

export const newChatId = () =>
  (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Groups chats under "Today", "Yesterday" or a date label. */
export function groupByDay(chats, now = new Date()) {
  const start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = start(now);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const groups = [];
  for (const c of chats) {
    const day = start(new Date(c.updated));
    const label =
      day === today ? "Today" :
      day === yesterday ? "Yesterday" :
      new Date(c.updated).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    let g = groups.find((x) => x.label === label);
    if (!g) groups.push((g = { label, chats: [] }));
    g.chats.push(c);
  }
  return groups;
}
