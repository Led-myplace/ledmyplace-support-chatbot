// Builds the Claude request: a stable, cached system prompt (instructions +
// all verified policies) and a user turn carrying retrieved data, fenced as
// untrusted, plus the customer's message.

import systemInstructions from "../prompts/system.md";
import { formatPolicy, formatProduct } from "./retrieval.js";

export function buildSystem(policies) {
  const allPolicies = policies.records.map((r) => formatPolicy(r, policies.sources)).join("\n\n");
  const conflicts = policies.conflicts.map((c) => `- ${c.id}: ${c.summary} Rule: ${c.bot_rule}`).join("\n");
  const gaps = policies.gaps.map((g) => `- ${g}`).join("\n");
  const text = `${systemInstructions.trim()}

<company_policies verified_on="${policies.meta.verified_on}" region="${policies.meta.region_scope}">
${allPolicies}

Known contradictions on the official site:
${conflicts}

Topics the official site does not cover (use the fallback message):
${gaps}
</company_policies>`;
  return [{ type: "text", text, cache_control: { type: "ephemeral" } }];
}

const escapeTag = (s) => s.replace(/<\/?(customer_message|retrieved_products|retrieved_policies|customer_context|company_policies)[^>]*>/gi, "");

export function buildUserTurn({ message, firstName, catalogDate, policies, products, sources }) {
  return `<customer_context>
Customer first name: ${escapeTag(firstName || "Customer")}
Product catalog captured on: ${catalogDate}
</customer_context>

<retrieved_policies>
${policies.length ? policies.map((r) => formatPolicy(r, sources)).join("\n\n") : "(none matched)"}
</retrieved_policies>

<retrieved_products>
${products.length ? products.map((p) => formatProduct(p)).join("\n\n") : "(no matching products found)"}
</retrieved_products>

<customer_message>
${escapeTag(message)}
</customer_message>

Reply within about 150 words (a compact table may run longer). For a broad policy question give only the most important points and offer more detail. Cite the source URL.`;
}
