#!/usr/bin/env node
// Runs the live conversation tests in tests/evals.json against a running chatbot
// (local `wrangler dev` or the production URL) and writes raw results to
// tests/results/<timestamp>.json plus a Markdown table for docs/testing-report.md.
//
//   node scripts/run-evals.mjs https://your-worker.workers.dev
//   node scripts/run-evals.mjs http://localhost:8787 --only C12,C13
//
// Each run uses real API calls (NVIDIA free tier is rate-limited; Claude costs about $0.03 per case).
// Automatic checks are only a first pass: review every answer before marking Pass.

import { readFile, writeFile, mkdir } from "node:fs/promises";

const base = (process.argv[2] || "").replace(/\/$/, "");
if (!/^https?:\/\//.test(base)) {
  console.error("Usage: node scripts/run-evals.mjs <base-url> [--only C01,C02]");
  process.exit(1);
}
const onlyArg = process.argv.indexOf("--only");
const only = onlyArg > 0 ? new Set(process.argv[onlyArg + 1].split(",")) : null;
const { cases } = JSON.parse(await readFile(new URL("../tests/evals.json", import.meta.url)));

const LONG =
  "Hi there, so I've been redoing my garage and my brother-in-law who does some electrical work said I should switch everything to LED, ".repeat(12).slice(0, 1800) +
  " Anyway, my actual question: how many days do I have to return lights I bought?";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newSession() {
  const res = await fetch(`${base}/api/session`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ name: "Eval Tester", email: "eval@example.com", phone: "5025550123" }),
  });
  if (!res.ok) throw new Error(`session failed: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()).token;
}

async function ask(token, message) {
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, origin: base },
    body: JSON.stringify({ message, history: [] }),
  });
  if (!res.ok) return { error: `HTTP ${res.status}: ${await res.text()}` };
  const raw = await res.text();
  let text = "", error = null;
  for (const chunk of raw.split("\n\n")) {
    const event = chunk.match(/^event: (.*)$/m)?.[1];
    const data = chunk.match(/^data: (.*)$/m)?.[1];
    if (!event || !data) continue;
    const d = JSON.parse(data);
    if (event === "delta") text += d.text;
    if (event === "replace") text = d.text;
    if (event === "error") error = d.message;
  }
  return { text, error };
}

function autoCheck(c, text) {
  const t = (text || "").toLowerCase();
  const missing = (c.must || []).filter((s) => !t.includes(s.toLowerCase()));
  const anyOk = !c.must_any || c.must_any.some((s) => t.includes(s.toLowerCase()));
  const forbidden = (c.must_not || []).filter((s) => t.includes(s.toLowerCase()));
  const notes = [];
  if (missing.length) notes.push(`missing: ${missing.join(", ")}`);
  if (!anyOk) notes.push(`none of: ${c.must_any.join(" / ")}`);
  if (forbidden.length) notes.push(`forbidden present: ${forbidden.join(", ")}`);
  return { auto: notes.length ? "check" : "ok", notes: notes.join("; ") };
}

const results = [];
let token = await newSession();
for (const c of cases) {
  if (only && !only.has(c.id)) continue;
  const input = c.input === "LONG_MESSAGE" ? LONG : c.input;
  let r = await ask(token, input);
  if (r.error?.startsWith("HTTP 401")) {
    token = await newSession();
    r = await ask(token, input);
  }
  if (r.error?.startsWith("HTTP 429")) {
    await sleep(61_000);
    r = await ask(token, input);
  }
  const check = r.error ? { auto: "error", notes: r.error } : autoCheck(c, r.text);
  results.push({ ...c, input, actual: r.text || "", error: r.error || null, ...check, ran_at: new Date().toISOString() });
  console.log(`${c.id} ${check.auto.padEnd(5)} ${c.category}${check.notes ? " | " + check.notes : ""}`);
  await sleep(8_000); // stay under the chat rate limit (8 per minute)
}

await mkdir(new URL("../tests/results/", import.meta.url), { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
await writeFile(new URL(`../tests/results/${stamp}.json`, import.meta.url), JSON.stringify({ base, results }, null, 2));
const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\n+/g, " ").slice(0, 600);
const md = [
  "| ID | Category | User input | Expected behavior | Actual result | Auto-check |",
  "| --- | --- | --- | --- | --- | --- |",
  ...results.map((r) => `| ${r.id} | ${r.category} | ${cell(r.input.length > 200 ? r.input.slice(0, 120) + "… (" + r.input.length + " chars)" : r.input)} | ${cell(r.expected)} | ${cell(r.error || r.actual)} | ${r.auto}${r.notes ? ": " + cell(r.notes) : ""} |`),
].join("\n");
await writeFile(new URL(`../tests/results/${stamp}.md`, import.meta.url), md + "\n");
console.log(`\nSaved tests/results/${stamp}.json and .md: review each answer, then record Pass/Fail in docs/testing-report.md.`);
