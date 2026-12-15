#!/usr/bin/env node
// Builds kb/products.json from LEDMyplace's public Shopify product feed.
//
// Usage:
//   node scripts/build-catalog.mjs                       # fetch live feed from ledmyplace.com
//   node scripts/build-catalog.mjs --input feed.json     # use a saved feed (offline / tests)
//   node scripts/build-catalog.mjs --out kb/products.json
//
// Rules (see docs/knowledge-base.md):
// - Product facts come ONLY from the title, description and variant data.
// - Tags are used as search keywords only. Many tags are stale or internal
//   (e.g. a tag says 5600 lumens while the description says 7,510), so the
//   chatbot is never shown tags as facts. Internal merchandising tags are dropped.
// - Warranty: taken from the description if it states one; otherwise from a
//   single unambiguous "N Years" tag (marked source "tag"); otherwise null.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const FEED = "https://www.ledmyplace.com/products.json";
const SITE = "https://www.ledmyplace.com";

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const inputPath = arg("--input");
const outPath = arg("--out") ?? "kb/products.json";

const INTERNAL_TAG = /^(spo-|intelis|price-change|new products$|best seller$|bulk case pack$)/i;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html) {
  if (!html) return "";
  let s = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<\/(p|li|tr|h[1-6]|div|ul|ol|table)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s)
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\| *\n/g, "\n")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
  return s;
}

export function extractPdfs(html) {
  const out = new Set();
  for (const m of (html || "").matchAll(/href="([^"]+?\.pdf[^"]*)"/gi)) out.add(decodeEntities(m[1]));
  return [...out];
}

export function extractWarranty(description, tags) {
  const d = description.match(/(\d+)\s*-?\s*years?\s+(?:limited\s+)?warranty/i);
  if (d) return { years: Number(d[1]), source: "description" };
  const years = new Set();
  for (const t of tags) {
    const m = t.match(/(?:^|[^0-9])([1-9])\s*-?\s*years?\b/i);
    if (m) years.add(Number(m[1]));
  }
  if (years.size === 1) return { years: [...years][0], source: "tag" };
  if (years.size > 1) return { years: null, source: "conflicting tags", candidates: [...years].sort() };
  return null;
}

export function normalise(p) {
  const description = htmlToText(p.body_html);
  const keywords = (p.tags || []).filter((t) => !INTERNAL_TAG.test(t.trim()));
  return {
    id: p.id,
    handle: p.handle,
    title: p.title.trim(),
    url: `${SITE}/products/${p.handle}`,
    type: p.product_type || null,
    brand: p.vendor || null,
    warranty: extractWarranty(description, p.tags || []),
    variants: (p.variants || []).map((v) => ({
      option: v.title,
      sku: v.sku || null,
      price_usd: v.price,
      compare_at_usd: v.compare_at_price || null,
      in_stock: Boolean(v.available),
    })),
    spec_sheets: extractPdfs(p.body_html),
    description,
    keywords,
  };
}

async function fetchFeed() {
  const all = [];
  for (let page = 1; page <= 50; page++) {
    const res = await fetch(`${FEED}?limit=250&page=${page}`, {
      headers: { "user-agent": "ledmyplace-chatbot-catalog-builder (portfolio demo)" },
    });
    if (!res.ok) throw new Error(`Feed page ${page} returned HTTP ${res.status}`);
    const { products } = await res.json();
    if (!products?.length) break;
    all.push(...products);
  }
  return all;
}

async function main() {
  const raw = inputPath ? JSON.parse(await readFile(inputPath, "utf8")).products : await fetchFeed();
  if (!raw?.length) throw new Error("No products found; refusing to write an empty catalog.");
  const products = raw.map(normalise);
  const stats = {
    products: products.length,
    with_description: products.filter((p) => p.description).length,
    with_spec_sheet: products.filter((p) => p.spec_sheets.length).length,
    warranty_from_description: products.filter((p) => p.warranty?.source === "description").length,
    warranty_from_tag: products.filter((p) => p.warranty?.source === "tag").length,
    warranty_unclear_or_missing: products.filter((p) => !p.warranty || p.warranty.years == null).length,
  };
  const doc = {
    meta: {
      source: inputPath ? `file:${inputPath}` : FEED,
      generated_at: new Date().toISOString(),
      region: "US website (prices in USD)",
      note: "Facts come from title, description and variants only. 'keywords' are search aids, not facts. Prices change: always link the live product page.",
      stats,
    },
    products,
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(doc));
  console.log(`Wrote ${outPath}`, stats);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
