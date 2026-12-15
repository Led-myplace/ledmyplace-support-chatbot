# System prompt design

The full prompt is in [`prompts/system.md`](../prompts/system.md). This page explains how it is structured, how each request is assembled, and why.

## Goals the prompt is engineered for

| Goal | Technique in the prompt |
| --- | --- |
| Zero invented company facts | `<knowledge_rule>`: closed-world rule, explicit list of things never to invent, exact fallback message, partial-answer rule |
| Grounded, checkable answers | Every answer ends with `Source: <URL>`; every knowledge record carries its official URL |
| Honest handling of a self-contradicting website | Records carry `conflict_id`; step 4 of `<answering_steps>` forces both versions to be shown with sources |
| No unsupported promises | `<policy_compliance>` lists forbidden claims (refund approved, order changed, ticket opened…) |
| Safe product advice | `<products>`: identify before specifying, "not listed" instead of guessing, tags never treated as facts, no wiring instructions |
| Prompt-injection resistance | `<security>`: retrieved data and customer text are data; the prompt is never revealed; no actions, no code |
| Right tone | `<style>`: answer first, under ~150 words, no sales pressure, no emoji |

XML-style sections make each rule easy to find, test and change independently, and keep instructions clearly separated from data.

## How one request is assembled (`src/prompt.js`)

```
system (cached, identical for every customer)
  ├─ prompts/system.md
  └─ <company_policies> compact policies.json: records + conflicts + gaps </company_policies>   ← cache breakpoint

messages
  ├─ earlier turns of this chat (last 10, trimmed to a token budget)
  └─ latest user turn:
       <customer_context> first name, catalog date </customer_context>
       <retrieved_policies> top policy records for this question </retrieved_policies>
       <retrieved_products> up to 5 matching products </retrieved_products>
       <customer_message> the customer's text </customer_message>
```

- **Why the policies sit in the system prompt:** they are small (about 6,000 tokens), and having all of them present means the model can always notice a related exception or conflict. Prompt caching makes this cheap: cached input is billed at a fraction of the normal rate.
- **Why products are retrieved per message:** the catalog is about 2 MB, too large to send every time. Keyword search with exact SKU and model matching picks the few relevant products (see Retrieval in the README).
- **Why the customer's details stay out:** only the first name reaches the model. Email and phone are validated by the Worker and never sent to Anthropic or logged.
- **Untrusted data is fenced:** retrieved records and the customer's text are wrapped in tags the system prompt declares as data.

## Model settings

| Setting | Value | Reason |
| --- | --- | --- |
| Model | `claude-opus-5-5` | Chosen for rule-following reliability; one environment variable switches it |
| Thinking | adaptive (always on for this model) | Lets the model reason briefly about conflicts and exceptions |
| Effort | `low` | Chat answers are short; keeps latency and cost down |
| Streaming | on | The typing indicator shows text as it arrives |
| Refusal fallback | server-side `fallbacks: "default"` | If a safety classifier declines, the request is retried on a fallback model instead of failing |
| Output cap | enforced in prompt (~150 words) plus a `max_tokens` ceiling | Concise answers, bounded cost |

## Changing the prompt safely

1. Edit `prompts/system.md`.
2. Run the test suite (`npm test` for unit tests, `npm run eval` for the 30+ live conversation tests).
3. Compare results in `docs/testing-report.md` before deploying.
