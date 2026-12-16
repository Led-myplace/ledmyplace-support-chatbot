# Deployment guide (beginner friendly)

This puts the chatbot online at a free Cloudflare address such as `https://ledmyplace-support-chatbot.<your-name>.workers.dev`. No coding is needed. Every step happens in a web browser.

**What it costs:** Cloudflare and GitHub are free. The AI model runs on the NVIDIA API Catalog (build.nvidia.com), which offers free API access for development and prototyping, with rate limits. Check NVIDIA's current terms for anything beyond a demo. Claude (Anthropic API, paid) can be switched on instead with one setting (see "Switching to Claude" below).

## 1. NVIDIA API key

1. Sign in at [build.nvidia.com](https://build.nvidia.com).
2. Open any model page (for example **nvidia/nemotron-3-super-120b-a12b**) and click **Get API Key**. Copy the key (it starts with `nvapi-`) into a password manager.
3. Never paste the key into a chat, an email, GitHub, or any file in this project. It goes only into the Cloudflare dashboard (step 5).

## 2. Cloudflare account and deploy token

1. Create a free account at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up).
2. Find your **Account ID**: in the dashboard, open **Workers & Pages**. The Account ID appears in the right-hand panel. Copy it.
3. Create an API token: click your profile icon, then **My Profile → API Tokens → Create Token**. Use the **Edit Cloudflare Workers** template, then **Continue to summary → Create Token**. Copy the token.

## 3. Turnstile bot protection (recommended)

This stops automated scripts from using up your API credit.

1. In the Cloudflare dashboard open **Turnstile → Add widget**.
2. Name it `ledmyplace-chatbot`. For the hostname, add `workers.dev` (or your Worker's full address after the first deploy). Choose the **Managed** mode.
3. Copy the **Site Key** and the **Secret Key**.
4. In GitHub, open `wrangler.jsonc`, replace the test value of `TURNSTILE_SITE_KEY` with your Site Key, and commit. The site key is public, so it is safe in the file.

## 4. GitHub secrets (for automatic deploys)

In the GitHub repository open **Settings → Secrets and variables → Actions → New repository secret** and add:

| Name | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | the token from step 2.3 |
| `CLOUDFLARE_ACCOUNT_ID` | the Account ID from step 2.2 |

Then open **Actions → Test and deploy → Run workflow**. When it turns green, the Worker exists on Cloudflare.

## 5. Worker secrets (the API key never touches GitHub)

In the Cloudflare dashboard open **Workers & Pages → ledmyplace-support-chatbot → Settings → Variables and Secrets → Add**. Choose type **Secret** for each:

| Name | Value |
| --- | --- |
| `NVIDIA_API_KEY` | your `nvapi-` key from step 1 |
| `SESSION_SECRET` | a long random string (for example, 40 random letters and numbers from a password generator) |
| `TURNSTILE_SECRET_KEY` | the Turnstile Secret Key from step 3 (leave out to run without Turnstile) |

Click **Deploy** (or **Save and deploy**) after adding them.

## 6. Check it works

1. Open the Worker's address (shown under **Workers & Pages → ledmyplace-support-chatbot → Domains & Routes**, or in the green Action's log).
2. Fill in the form and ask "What is your return policy?". You should get an answer with a link to the official return page.
3. If you see "The assistant is not configured yet", the `NVIDIA_API_KEY` secret is missing. If you see "temporarily unavailable", the key is wrong or expired. "The assistant is busy" means NVIDIA's rate limit was reached; wait a minute.

## Switching to Claude (optional)

1. Create an Anthropic API key at [platform.claude.com](https://platform.claude.com) (separate from a Claude.ai subscription; prepaid, with a spend limit).
2. Add it as the Worker secret `ANTHROPIC_API_KEY`.
3. In `wrangler.jsonc` change `"LLM_PROVIDER": "nvidia"` to `"LLM_PROVIDER": "anthropic"` and commit. The model is set by `MODEL` (default `claude-opus-5-5`).

To use a different NVIDIA model, change `NVIDIA_MODEL` in `wrangler.jsonc` to any chat model ID listed on build.nvidia.com.

## Refreshing the knowledge base

- **Products:** the **Refresh product catalog and check policies** Action runs every Monday and commits an updated `kb/products.json`, which triggers a new deploy. You can also run it from the Actions tab.
- **Policies:** the same Action warns when an official policy page changes. Re-read the page and update `kb/policies.json` by hand (or ask Claude to). Policies are never updated automatically.

## Running it on your own computer (optional)

Requires [Node.js](https://nodejs.org) 22 or newer.

```
npm install
cp .dev.vars.example .dev.vars    # then put your real NVIDIA key in .dev.vars
npm run build:catalog             # downloads the product catalog
npm test
npm run dev                       # open http://localhost:8787
```

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Action fails at "Deploy" with an authentication error | Re-create the Cloudflare token with the **Edit Cloudflare Workers** template and update the GitHub secret |
| "Your session has expired" right after starting | `SESSION_SECRET` is missing in the Worker's secrets |
| Turnstile box never appears or always fails | Check the hostname list on the Turnstile widget includes your Worker address, and that the site key in `wrangler.jsonc` matches |
| "You're sending messages quickly" | The rate limit is 8 messages per minute per visitor. Change `CHAT_LIMITER` in `wrangler.jsonc` if needed |
| Answers say products aren't found | Run the refresh Action: `kb/products.json` may still be the small test sample |
