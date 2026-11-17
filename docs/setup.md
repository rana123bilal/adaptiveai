# Local setup and deployment preparation

Status: Step 3 local integration. Mock chat runs without credentials; the separate local Gemini runtime needs a server-only key. Application hosting and database setup below remain plans. The source repository is published on GitHub; the cloud application has not been provisioned.

## Prerequisites and commands

Use Node.js 24 (`.nvmrc`) and npm. Run commands from the repository root, the directory containing this README and `package-lock.json`. Docker, Supabase CLI, cloud accounts, and secrets are not needed for the mock chat milestone.

```sh
npm ci
npm run dev
```

The web server uses `http://localhost:5173`; the Worker uses port `8787`. Both bind locally. Sending a message calls `/api/v1/demo/chat`, which Vite proxies to the Worker. Use **Stop response** while a request is pending or **Retry response** after cancellation or failure. Simulated failure and delay scenarios are exercised by automated tests rather than exposed as interface controls. Both servers stop with Ctrl+C. `--strictPort` prevents the frontend silently selecting a different port.

Chat text stays in React memory for this session. Reloading starts a clean workspace. Under `npm run dev`, the Worker returns scripted responses and does not store messages or contact an AI provider. This remains separate from the future authenticated conversation API.

For local Gemini development, add `GEMINI_API_KEY` to the ignored `apps/api/.dev.vars` file using your local editor. Keep the key outside every `VITE_*` variable and never paste it into the frontend or commit it. The selected model is `gemini-3.5-flash-lite`; check the project's free-tier access and active quota in AI Studio. Stop the mock servers before starting the same local ports in Gemini mode:

```sh
npm run dev:gemini
```

The browser discovers the runtime at `/api/v1/runtime`; it shows Gemini mode and its Google data-transfer notice only for that runtime. A missing configuration or failed connection disables sending and offers **Retry connection**. Runtime availability means local configuration is present, not that Google accepted the key or has quota. A provider error stays visible and never switches silently to mock mode. See [Step 3](step-3.md) for context limits and error behavior.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start frontend and Worker together. |
| `npm run dev:web` / `npm run dev:api` | Start either process separately. |
| `npm run dev:gemini` | Start web and the loopback-only Gemini Worker; requires an ignored backend key. |
| `npm run dev:api:gemini` | Start only the separate local Gemini Worker. |
| `npm run typecheck` | Check shared types, frontend, API, and test/configuration files. |
| `npm test` | Run Vitest contract, transport, HTTP, and architecture boundary tests. |
| `npm run test:watch` | Watch unit tests during development. |
| `npm run build` | Compile web assets and dry-run bundle the Worker; does not publish. |
| `npm run check` | Typecheck, unit tests, and both builds. |
| `npm run test:e2e` | Start missing local servers and run browser tests. |

Before the first browser run, use `npx playwright install chromium`. On Linux CI, the workflow uses `npx playwright install --with-deps chromium` to install OS dependencies too. Browser tests use a real local Worker for normal chat and demo failure scenarios. `npm run check` alone does not run browser tests.

Dependencies are locked by `package-lock.json`. CI and fresh clones use `npm ci`, not an unbounded package update. Failed CI runs retain Playwright HTML reports, traces, and screenshots as a `browser-failure-diagnostics` artifact for seven days. Reports contain synthetic test messages only. See [Playwright CI diagnostics](https://playwright.dev/docs/ci-intro) and [artifact configuration](https://github.com/actions/upload-artifact). The initial tests do not prove RLS, live Gemini compatibility, or production performance; those belong to their integration milestones.

## Environment ownership

Nothing needs to be copied for mock mode. The checked-in Wrangler configuration sets `DEMO_ENABLED="false"`. `npm run dev:api` passes the explicit local override `--var DEMO_ENABLED:true`, so `npm run dev` and browser tests work without exposing the fixture in a default deployment. The Gemini command explicitly selects `src/local.ts` and enables its local flag; normal builds and deployment use `src/index.ts`, which cannot call Gemini. `.npmrc`, real environment files, private folders, credentials, and local database exports are ignored; environment example files contain placeholders only.

| Variable | Location later | Secret? | Purpose |
| --- | --- | --- | --- |
| `VITE_API_BASE_URL` | `apps/web/.env.local`; Pages build configuration | No | Worker origin without `/api/v1`, e.g. `https://adaptiveai-api.<account>.workers.dev`; blank only for local proxy. |
| `VITE_SUPABASE_URL` | Web build | No | Supabase project URL. |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Web build | No | Browser project identifier; protected by database grants and RLS. |
| `ALLOWED_ORIGINS` | Worker configuration | No | Exact comma-separated origins; no paths, trailing slashes, or broad preview wildcard. |
| `DEMO_ENABLED` | Worker configuration | No | Set to the literal string `true` to enable the mock-only demo route. Missing or other values disable it. Never use this flag to expose a live AI provider. |
| `LOCAL_GEMINI_ENABLED` | Local command override | No | Enables the separate local entry point only; loopback checks still apply. It is not a production enable switch. |
| `SUPABASE_URL` | Worker configuration | No | HTTPS project URL. |
| `SUPABASE_PUBLISHABLE_KEY` | Worker configuration | No | Used with the verified user's JWT for ordinary reads. |
| `GEMINI_CHAT_MODEL` | Worker configuration | No | Local adapter allowlists `gemini-3.5-flash-lite`; inspect project access/quota before use. |
| `GEMINI_EMBEDDING_MODEL` | Worker configuration | No | Proposed text model `gemini-embedding-001`; recheck availability at integration. |
| `GEMINI_API_KEY` | Local `apps/api/.dev.vars`; Worker secret for a future authenticated deployment | Yes | Server-only provider access; absent from runtime responses and web builds. |
| `SUPABASE_SECRET_KEY` | Worker secret; restricted workflows only | Yes | Server-side access bypassing RLS; never a normal user client or browser variable. |

`VITE_*` values are compiled into public JavaScript. Changing them requires rebuilding the frontend. Supabase publishable keys are designed for client exposure; secret/service-role keys are not. New secret keys and legacy `service_role` keys need equivalent care; confirm the project's key format during integration. See [Supabase API keys](https://supabase.com/docs/guides/api/api-keys).

In local development, `.dev.vars` belongs beside `apps/api/wrangler.jsonc`. A future authenticated deployment must use Cloudflare Worker secrets, not a committed file. The local configuration validator checks the flag, allowlisted model, and presence of a nonempty key; it makes no validation request to Google. The default Worker's health remains a mock liveness check even when a key exists locally. Neither health nor runtime discovery proves provider readiness.

## Accounts and cloud resources, introduced when needed

1. **GitHub:** the scaffold is published at [rana123bilal/adaptiveai](https://github.com/rana123bilal/adaptiveai), with the local `origin` remote pointing there. CI runs on pushes to `main` and pull requests. Requiring CI checks through branch protection is a later repository configuration step.
2. **Cloudflare:** create one Pages project and a separate Worker. Free service subdomains avoid buying a domain. No server on the laptop participates in serving production traffic.
3. **Supabase:** create a PostgreSQL project, choose an appropriate region, enable pgvector through a reviewed migration, and configure GitHub OAuth. Add explicit local/production callback URLs. Use a dedicated development project or local Supabase for destructive database tests.
4. **Google AI Studio:** inspect available models, project quotas, regions, and service terms. Create a key and store it as a Worker secret only when enabling the integration.

GitHub OAuth is the initial authentication choice for the portfolio audience. Email/password or magic links can follow when SMTP is configured. Supabase's [default mail service](https://supabase.com/docs/guides/auth/auth-smtp) limits recipients to project-team addresses and is not a public signup mail solution.

## Free-tier feasibility

Hosting constraints checked 2026-11-16; Gemini model, pricing, quota rules, and terms checked 2026-11-17.

| Service | Verified constraint | Design consequence |
| --- | --- | --- |
| Cloudflare Workers Free | 100,000 requests/day and 10 ms CPU per invocation; network waiting is distinct from CPU. | Keep orchestration lightweight; generate embeddings remotely; measure CPU in the deployed runtime. |
| Cloudflare Pages Free | 500 builds/month. | Small static frontend; avoid redundant deployment pipelines. |
| Supabase Free | 500 MB database; inactivity can trigger pausing after a week. | Bound retention and vector storage; document a restore procedure. Free hosting is not an uptime guarantee. |
| Gemini | `gemini-3.5-flash-lite` is stable and currently lists free-tier input/output; request and token quotas depend on the project/model. | Check AI Studio; local safety limits are application choices, not a claim about the account's allowance. Later reserve budget for generation, embeddings, validation, and evaluation. |
| Gemini availability/terms | Paid Services required for clients offered to EEA, Switzerland, or UK users. | A worldwide strictly free Gemini deployment is not the assumed launch configuration. |

Sources: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Pages limits](https://developers.cloudflare.com/pages/platform/limits/), [Supabase pricing](https://supabase.com/pricing), [Gemini model](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite), [Gemini pricing](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite), [Gemini rate limits](https://aistudio.google.com/docs/rate-limits), [Gemini terms](https://ai.google.dev/gemini-api/terms).

Before completing the public portion of Step 3, resolve the intended audience and account eligibility under the provider's terms. The project currently enables no billing or public live endpoint. A clearly labeled scripted public demo remains an option while a zero-cost live launch is unresolved.

Google's unpaid-service data-use terms and regional exceptions also affect what may be sent to the provider. Tenant isolation in our database does not mean prompts stay inside our database. The app must explain that chosen conversation context and memory are sent to the AI provider. Use synthetic, non-sensitive content in the portfolio demo and settle the actual deployed account's data handling before collecting real personal memory.

## Deployment plan for Step 3

Use GitHub Actions as the single deployment authority. Create a Pages **Direct Upload** project, then deploy the successful frontend artifact with Wrangler. This avoids automatic Pages Git builds publishing code before the Actions test job completes. The production job will depend on all checks and use a protected GitHub environment with scoped Cloudflare credentials. Fork PR checks receive no production secrets. See [Pages Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/).

| Deployment | Working directory | Build artifact/configuration |
| --- | --- | --- |
| Pages | Repository root | Build web workspace; upload `apps/web/dist`. Set production Worker URL at build time. |
| Worker | `apps/api` | Wrangler bundles `src/index.ts` using `wrangler.jsonc`; set exact Pages origin and Worker secrets. |
| Database | Versioned SQL migrations | Reviewed, backward-compatible migrations before dependent code. Never reset production to apply a change. |

The Vite proxy exists only in development. Production Pages must call the Worker origin configured in `VITE_API_BASE_URL`; Worker CORS must allow the exact Pages origin. A future same-origin custom-domain route is optional. Configure a Content Security Policy with the actual Supabase/Worker origins before auth launches; the current `_headers` file supplies basic browser headers only.

Deploy the compatible API before a frontend depending on new routes. Smoke-test the live health endpoint, identity rejection, and a small budgeted authenticated request. Keep the previous Worker and frontend versions for rollback; use additive database changes because rolling back code does not undo a migration. No deployment workflow is enabled by the current local integration. Do not deploy the local entry point as a substitute for authenticated production routes.
