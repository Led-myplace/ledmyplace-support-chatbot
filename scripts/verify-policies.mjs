#!/usr/bin/env node
// Detects changes to LEDMyplace's official policy pages.
// It NEVER edits kb/policies.json. It only reports which pages changed so a
// person can re-read them and update the verified records by hand.
//
// Usage:
//   node scripts/verify-policies.mjs            # compare with kb/policy-snapshots.json
//   node scripts/verify-policies.mjs --update   # save current page text as the new baseline
// Exit code 2 = at least one page changed or failed to load.

import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { htmlToText } from "./build-catalog.mjs";

const POLICIES = "kb/policies.json";
const SNAPSHOTS = "kb/policy-snapshots.json";
const update = process.argv.includes("--update");

// Pages whose wording the policy records depend on.
const WATCHED = ["home", "about", "contact", "shipping", "returns", "refund_policy_shopify", "warranty", "privacy", "terms", "faq"];

function mainText(html) {
  const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? html;
  return htmlToText(main.replace(/<(header|footer|nav|noscript)[\s\S]*?<\/\1>/gi, ""));
}

const { sources } = JSON.parse(await readFile(POLICIES, "utf8"));
let old = {};
try {
  old = JSON.parse(await readFile(SNAPSHOTS, "utf8"));
} catch {
  if (!update) console.log("No baseline yet. Run with --update after verifying kb/policies.json.");
}

const now = {};
const changed = [];
for (const key of WATCHED) {
  const url = sources[key];
  try {
    const res = await fetch(url, { headers: { "user-agent": "ledmyplace-chatbot-policy-check (portfolio demo)" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = mainText(await res.text());
    const sha256 = createHash("sha256").update(text).digest("hex");
    now[key] = { url, sha256, chars: text.length, checked_at: new Date().toISOString() };
    if (old[key] && old[key].sha256 !== sha256) changed.push(`${key}: ${url} (text changed)`);
  } catch (e) {
    changed.push(`${key}: ${url} (failed to load: ${e.message})`);
  }
}

if (update) {
  await writeFile(SNAPSHOTS, JSON.stringify(now, null, 2) + "\n");
  console.log(`Baseline saved for ${Object.keys(now).length} pages.`);
} else if (changed.length) {
  console.log("Pages to re-verify by hand before updating kb/policies.json:\n- " + changed.join("\n- "));
  process.exit(2);
} else {
  console.log("No policy page changes detected.");
}
