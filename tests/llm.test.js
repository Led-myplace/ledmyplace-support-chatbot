import { test } from "node:test";
import assert from "node:assert/strict";
import { streamReply, providerOf, isConfigured, LlmError, createThinkFilter } from "../src/llm.js";

const sse = (lines) =>
  new ReadableStream({
    start(c) {
      const enc = new TextEncoder();
      // split awkwardly to test buffering across chunks
      const all = lines.map((l) => `data: ${l}\n\n`).join("");
      for (let i = 0; i < all.length; i += 7) c.enqueue(enc.encode(all.slice(i, i + 7)));
      c.close();
    },
  });

const chunk = (content, finish = null) => JSON.stringify({ choices: [{ delta: content == null ? {} : { content }, finish_reason: finish }] });

async function collect(gen) {
  const out = [];
  for await (const e of gen) out.push(e);
  return out;
}

test("provider defaults to nvidia and checks the right key", () => {
  assert.equal(providerOf({}), "nvidia");
  assert.equal(providerOf({ LLM_PROVIDER: "anthropic" }), "anthropic");
  assert.equal(isConfigured({ NVIDIA_API_KEY: "x" }), true);
  assert.equal(isConfigured({ LLM_PROVIDER: "anthropic", NVIDIA_API_KEY: "x" }), false);
});

test("NVIDIA stream: text deltas, finish reason, request shape", async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return new Response(sse([chunk("Hello"), chunk(", Jane"), chunk(null, "length"), "[DONE]"]), { status: 200 });
  };
  const events = await collect(
    streamReply({ env: { NVIDIA_API_KEY: "nvapi-test" }, system: [{ type: "text", text: "SYS" }], messages: [{ role: "user", content: "hi" }], fetchImpl })
  );
  assert.equal(sent.url, "https://integrate.api.nvidia.com/v1/chat/completions");
  assert.equal(sent.init.headers.authorization, "Bearer nvapi-test");
  assert.equal(sent.body.model, "nvidia/nemotron-3-super-120b-a12b");
  assert.equal(sent.body.stream, true);
  assert.deepEqual(sent.body.messages, [{ role: "system", content: "SYS" }, { role: "user", content: "hi" }]);
  assert.equal(events.filter((e) => e.type === "text").map((e) => e.text).join(""), "Hello, Jane");
  assert.equal(events.at(-1).stopReason, "max_tokens");
});

for (const [status, kind] of [[401, "auth"], [403, "auth"], [429, "rate_limit"], [500, "api"]]) {
  test(`NVIDIA HTTP ${status} becomes a ${kind} error without leaking details`, async () => {
    const fetchImpl = async () => new Response("secret detail", { status });
    await assert.rejects(
      collect(streamReply({ env: { NVIDIA_API_KEY: "k" }, system: [{ text: "S" }], messages: [], fetchImpl })),
      (e) => e instanceof LlmError && e.kind === kind && !e.message.includes("secret")
    );
  });
}

test("network failure becomes a connection error", async () => {
  const fetchImpl = async () => { throw new TypeError("fetch failed"); };
  await assert.rejects(
    collect(streamReply({ env: { NVIDIA_API_KEY: "k" }, system: [{ text: "S" }], messages: [], fetchImpl })),
    (e) => e.kind === "connection"
  );
});

test("retired model (410) falls back to the fallback model", async () => {
  const models = [];
  const fetchImpl = async (url, init) => {
    const m = JSON.parse(init.body).model;
    models.push(m);
    return m === "primary/model" ? new Response("gone", { status: 410 }) : new Response(sse([chunk("ok"), "[DONE]"]), { status: 200 });
  };
  const events = await collect(streamReply({ env: { NVIDIA_API_KEY: "k", NVIDIA_MODEL: "primary/model", NVIDIA_FALLBACK_MODEL: "backup/model" }, system: [{ text: "S" }], messages: [], fetchImpl }));
  assert.deepEqual(models, ["primary/model", "backup/model"]);
  assert.equal(events.at(-1).model, "backup/model");
});

test("think filter removes reasoning split across chunks", () => {
  const f = createThinkFilter();
  const out = ["<thi", "nk>secret plan</th", "ink>Hello", " <b>world"].map(f).join("");
  assert.equal(out, "Hello <b>world");
});
