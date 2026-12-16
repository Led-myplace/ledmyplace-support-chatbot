import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const h = await import("../public/js/history.js");
const DAY = 864e5;
beforeEach(() => mem.clear());

test("a chat with only the greeting is not saved", () => {
  assert.equal(h.saveChat("a", [{ role: "assistant", content: "Hi", greeting: true, time: Date.now() }]), false);
  assert.equal(h.listChats().length, 0);
});

test("saved chats keep only questions and answers, newest first", () => {
  const t = Date.now();
  h.saveChat("a", [{ role: "user", content: "Return policy?", time: t - 1000 }, { role: "assistant", content: "30 days", time: t - 900 }]);
  h.saveChat("b", [{ role: "user", content: "HB08 lumens?", time: t }, { role: "assistant", content: "oops", error: true, time: t }]);
  const list = h.listChats();
  assert.deepEqual(list.map((c) => c.id), ["b", "a"]);
  assert.equal(list[0].messages.length, 1);
  assert.equal(list[1].title, "Return policy?");
  assert.ok(!JSON.stringify(list).includes("email"));
});

test("chats older than 30 days are deleted automatically", () => {
  const old = Date.now() - 31 * DAY;
  h.saveChat("old", [{ role: "user", content: "old question", time: old }]);
  h.saveChat("new", [{ role: "user", content: "new question", time: Date.now() }]);
  assert.deepEqual(h.listChats().map((c) => c.id), ["new"]);
  assert.ok(!mem.get("lmp-chat-history-v1").includes("old question"));
});

test("delete one and delete all", () => {
  h.saveChat("a", [{ role: "user", content: "a", time: Date.now() }]);
  h.saveChat("b", [{ role: "user", content: "b", time: Date.now() }]);
  h.deleteChat("a");
  assert.deepEqual(h.listChats().map((c) => c.id), ["b"]);
  h.clearAll();
  assert.equal(h.listChats().length, 0);
});

test("chats are grouped by day with Today and Yesterday labels", () => {
  const now = new Date(2026, 11, 16, 12);
  const groups = h.groupByDay([{ updated: now.getTime() }, { updated: now.getTime() - DAY }, { updated: now.getTime() - 3 * DAY }], now);
  assert.deepEqual(groups.map((g) => g.label).slice(0, 2), ["Today", "Yesterday"]);
  assert.equal(groups.length, 3);
});
