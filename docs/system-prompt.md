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

- **Why the policies sit in the system prompt:** they are small (about 7,000 tokens), and having all of them present means the model can always notice a related exception or conflict. With Claude, prompt caching makes this cheap; Nemotron's long context holds it easily.
- **Why products are retrieved per message:** the catalog is about 2 MB, too large to send every time. Keyword search with exact SKU and model matching picks the few relevant products (see Retrieval in the README).
- **Why the customer's details stay out:** only the first name reaches the model. Email and phone are validated by the Worker and never sent to the AI provider or logged.
- **Untrusted data is fenced:** retrieved records and the customer's text are wrapped in tags the system prompt declares as data.

## Model settings

| Setting | Value | Reason |
| --- | --- | --- |
The provider is chosen with `LLM_PROVIDER` in `wrangler.jsonc`. The same prompt and knowledge are sent to either provider (`src/llm.js`).

| Setting | NVIDIA (default) | Claude (option) | Reason |
| --- | --- | --- | --- |
| Model | `nvidia/nemotron-3-super-120b-a12b` | `claude-opus-5-5` | Free key available for the demo; Claude for highest rule-following reliability |
| Prompt format | One `system` message (instructions + policies), then chat turns | System blocks with prompt caching | Same content, provider-native format |
| Sampling / reasoning | temperature 0.2, top_p 0.7 | adaptive thinking, effort `low` | Low randomness for factual answers |
| Streaming | on | on | The typing indicator shows text as it arrives |
| Refusal fallback | n/a | server-side `fallbacks: "default"` | Claude retries on a fallback model if a safety classifier declines |
| Output cap | ~150 words in prompt, `max_tokens` 1,200 | ~150 words in prompt, `max_tokens` 4,000 | Concise answers, bounded usage |

## Changing the prompt safely

1. Edit `prompts/system.md`.
2. Run the test suite (`npm test` for unit tests, `npm run eval` for the 30+ live conversation tests).
3. Compare results in `docs/testing-report.md` before deploying.
