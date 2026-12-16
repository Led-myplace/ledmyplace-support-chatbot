// Free, in-Worker retrieval: BM25 keyword search over policy records and products,
// plus exact matching on SKUs and model numbers (customers often type "HB08").
// No vector database or paid service is needed for a catalog of this size.

const STOP = new Set(
  "a an and are as at be by can could do does for from have how i if in is it its me my of on or our please should so that the their them there this to us was we what when where which who why will with would you your hi hello hey thanks thank".split(" ")
);

export function tokenize(text) {
  return (text || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    // Join a number with its unit so "25 ft" doesn't match every "2 ft." product.
    .replace(/(\d+(?:\.\d+)?)\s*-?\s*(?:ft|foot|feet)\b\.?/g, "$1ft")
    .replace(/(\d+(?:\.\d+)?)\s*-?\s*(?:inch|inches|in)\b\.?/g, "$1in")
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !STOP.has(t) && t.length < 40);
}

// Simple suffix stripping so "returns"/"returning" match "return".
const stem = (t) => (t.length > 4 ? t.replace(/(ings|ing|ies|es|s|ed)$/, "") : t);

class BM25 {
  constructor(docs, { k1 = 1.4, b = 0.75 } = {}) {
    this.k1 = k1;
    this.b = b;
    this.docs = docs.map((d) => {
      const tf = new Map();
      for (const t of d.tokens.map(stem)) tf.set(t, (tf.get(t) || 0) + 1);
      return { ...d, tf, len: d.tokens.length };
    });
    this.avg = this.docs.reduce((s, d) => s + d.len, 0) / Math.max(1, this.docs.length);
    this.df = new Map();
    for (const d of this.docs) for (const t of d.tf.keys()) this.df.set(t, (this.df.get(t) || 0) + 1);
  }
  search(query, limit) {
    const q = [...new Set(tokenize(query).map(stem))];
    const N = this.docs.length;
    const scored = [];
    for (const d of this.docs) {
      let s = 0;
      for (const t of q) {
        const f = d.tf.get(t);
        if (!f) continue;
        const idf = Math.log(1 + (N - this.df.get(t) + 0.5) / (this.df.get(t) + 0.5));
        s += idf * ((f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * d.len) / this.avg)));
      }
      if (s > 0) scored.push({ doc: d, score: s });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}

// Tokens that look like model numbers or SKUs: contain both letters and digits, 3+ chars.
const modelTokens = (text) =>
  (text || "")
    .toUpperCase()
    .split(/[^A-Z0-9.-]+/)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((t) => t.length >= 3 && /[A-Z]/.test(t) && /\d/.test(t));

export function createRetriever(policies, catalog) {
  const policyIndex = new BM25(
    policies.records.map((r) => ({
      id: r.id,
      record: r,
      tokens: tokenize([r.policy, r.policy, r.topics.join(" "), r.topics.join(" "), r.content, r.exceptions.join(" ")].join(" ")),
    }))
  );

  const products = catalog.products || [];
  const productIndex = new BM25(
    products.map((p) => ({
      id: p.handle,
      record: p,
      tokens: tokenize(
        [p.title, p.title, p.type, p.brand, p.variants.map((v) => v.sku).join(" "), p.keywords.join(" "), p.description.slice(0, 1200)].join(" ")
      ),
    }))
  );

  // Exact model / SKU lookup table.
  const byModel = new Map();
  for (const p of products) {
    const ids = new Set([
      ...p.variants.flatMap((v) => (v.sku ? [v.sku.toUpperCase(), v.sku.toUpperCase().split(".")[0]] : [])),
      ...modelTokens(p.title),
      ...modelTokens(p.handle.replace(/-/g, " ")),
      ...modelTokens(p.description.slice(0, 300)),
    ]);
    for (const id of ids) {
      if (!byModel.has(id)) byModel.set(id, []);
      byModel.get(id).push(p);
    }
  }

  return {
    policies(query, limit = 4) {
      return policyIndex.search(query, limit).map((h) => h.doc.record);
    },
    products(query, limit = 5) {
      const exact = [];
      for (const t of modelTokens(query)) {
        for (const id of [t, ...[...byModel.keys()].filter((k) => k.startsWith(t + "-") || k.startsWith(t + "."))].slice(0, 20)) {
          for (const p of byModel.get(id) || []) if (!exact.includes(p)) exact.push(p);
        }
      }
      // URL pasted by the customer
      for (const m of (query || "").matchAll(/ledmyplace\.com\/(?:[a-z-]+\/)*products\/([a-z0-9-]+)/gi)) {
        const p = products.find((x) => x.handle === m[1].toLowerCase());
        if (p && !exact.includes(p)) exact.unshift(p);
      }
      // Comparison questions name several products: search each part separately
      // so the first product doesn't crowd out the others.
      let ranked = productIndex.search(query, limit * 2).map((h) => h.doc.record);
      if (/\b(compare|comparison|vs\.?|versus|difference|between)\b/i.test(query || "")) {
        const parts = query
          .replace(/\b(compare|comparison|difference|between)\b/gi, " ")
          .split(/\b(?:vs\.?|versus|with|and|or|to)\b|,/i)
          .filter((x) => tokenize(x).length >= 2);
        if (parts.length > 1) {
          const lists = parts.map((x) => productIndex.search(x, limit).map((h) => h.doc.record));
          const mixed = [];
          for (let i = 0; i < limit; i++) for (const l of lists) if (l[i] && !mixed.includes(l[i])) mixed.push(l[i]);
          ranked = mixed;
        }
      }
      const merged = [...exact.slice(0, limit)];
      for (const p of ranked) if (merged.length < limit && !merged.includes(p)) merged.push(p);
      return merged;
    },
  };
}

export function formatProduct(p, maxDescription = 1500) {
  const lines = [
    `<product handle="${p.handle}">`,
    `Title: ${p.title}`,
    `URL: ${p.url}`,
    `Type: ${p.type ?? "not listed"} | Brand: ${p.brand ?? "not listed"}`,
    `Warranty: ${p.warranty?.years ? `${p.warranty.years} years (from ${p.warranty.source})` : "not listed for this product"}`,
    `Options: ${p.variants.map((v) => `${v.option} (SKU ${v.sku ?? "n/a"}): $${v.price_usd}${v.in_stock ? "" : ", currently out of stock"}`).join("; ")}`,
  ];
  if (p.spec_sheets.length) lines.push(`Spec sheet PDF (not read by the assistant): ${p.spec_sheets.join(" ")}`);
  lines.push(`Description: ${p.description ? p.description.slice(0, maxDescription) : "(no description published)"}`);
  lines.push(`Search keywords (NOT facts, may be outdated): ${p.keywords.slice(0, 15).join(", ")}`);
  lines.push("</product>");
  return lines.join("\n");
}

export function formatPolicy(r, sources) {
  const urls = [r.source, ...(r.also_sources || [])].map((k) => sources[k]).filter(Boolean);
  return [
    `<policy id="${r.id}"${r.conflict_id ? ` conflict="${r.conflict_id}"` : ""}>`,
    `${r.policy}. Region: ${r.region}.`,
    r.content,
    r.conditions.length ? `Conditions: ${r.conditions.join("; ")}` : "",
    r.exceptions.length ? `Exceptions/notes: ${r.exceptions.join("; ")}` : "",
    `Sources: ${urls.join(" ")}`,
    `</policy>`,
  ]
    .filter(Boolean)
    .join("\n");
}
