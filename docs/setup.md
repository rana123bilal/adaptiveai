# Local setup and deployment preparation

The [public scripted demo](https://adaptiveai.pages.dev/) runs on Cloudflare. Local mock chat runs without credentials. Local Gemini chat needs a server-only key. The repository does not provision cloud accounts or a database.

## Prerequisites and commands

Use Node.js 24 (`.nvmrc`) and npm. Run commands from the repository root, the directory containing this README and `package-lock.json`. Docker, Supabase CLI, cloud accounts, and secrets are not needed for the mock chat milestone.

```sh
npm ci
npm run dev
```

The web server uses `http://localhost:5173`; the Worker uses port `8787`. Both bind locally. Sending a message calls `/api/v1/demo/chat`, which Vite proxies to the Worker. Use **Stop response** while a request is pending or **Retry response** after cancellation or failure. Simulated failure and delay scenarios are exercised by automated tests rather than exposed as interface controls. Both servers stop with Ctrl+C. `--strictPort` prevents the frontend silently selecting a different port.

Guest chat text stays in React memory for this session. Reloading starts a clean workspace. Under `npm run dev`, the Worker returns scripted responses and does not store messages or contact an AI provider. Signed-in users use the separate [persistent history API](history.md).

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
| `npm run history:setup` | Prepare the private Worker write key and ignored SQL installer for a new project. |
| `npm run format` | Apply Biome formatting, import organization, and safe fixes. Review the diff before committing. |
| `npm run lint` | Check formatting, imports, and lint rules without changing files. Warnings fail CI. |
| `npm run typecheck` | Check shared types, frontend, API, test files, release scripts and tooling. |
| `npm test` | Run Vitest contract, transport, HTTP, and architecture boundary tests. |
| `npm run test:watch` | Watch unit tests during development. |
| `npm run build` | Compile web assets and dry-run bundle the Worker; does not publish. |
| `npm run check` | Lint, typecheck, unit and architecture tests, then both builds. |
| `npm run test:e2e` | Start isolated test servers and run browser tests. |

Before the first browser run, use `npx playwright install chromium`. On Linux CI, the workflow uses `npx playwright install --with-deps chromium` to install OS dependencies too. Playwright starts Vite on `127.0.0.1:5193` and the mock Worker on `127.0.0.1:8793`. Both ports must be free. You can leave local Gemini chat running during these tests. Run browser tests separately from `npm run check`.

Dependencies are locked by `package-lock.json`. CI and fresh clones use `npm ci`, not an unbounded package update. Failed CI runs retain Playwright HTML reports, traces, and screenshots as a `browser-failure-diagnostics` artifact for seven days. Reports contain synthetic test messages only. See [Playwright CI diagnostics](https://playwright.dev/docs/ci-intro) and [artifact configuration](https://github.com/actions/upload-artifact). The initial tests do not prove RLS, live Gemini compatibility, or production performance; those belong to their integration milestones.

## Optional email sign-in

Follow the [Step 4 guide](step-4.md) to enable email links, configure the three exact return addresses and test a session. The frontend and Worker use the same project and publishable key. Guest chat works without them. Before using signed-in chat, follow the [history setup](history.md) and run `npm run history:setup`.

## Environment ownership

Nothing needs to be copied for mock mode. The checked-in Wrangler configuration sets `DEMO_ENABLED="false"`. `npm run dev:api` passes the explicit local override `--var DEMO_ENABLED:true`, so `npm run dev` and browser tests work without exposing the fixture in a default deployment. The Gemini command explicitly selects `src/local.ts` and enables its local flag; normal builds and deployment use `src/index.ts`, which cannot call Gemini. `.npmrc`, real environment files, private folders, credentials, and local database exports are ignored; environment example files contain placeholders only.

| Variable | Location | Secret? | Purpose |
| --- | --- | --- | --- |
| `VITE_API_BASE_URL` | `apps/web/.env.local`; Pages build configuration | No | Worker origin without `/api/v1`, e.g. `https://adaptiveai-api.<account>.workers.dev`; blank only for local proxy. |
| `VITE_SUPABASE_URL` | Web build | No | Supabase project URL. |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Web build | No | Browser project identifier; protected by database grants and RLS. |
| `ALLOWED_ORIGINS` | Worker configuration | No | Exact comma-separated origins; no paths, trailing slashes, or broad preview wildcard. |
| `DEMO_ENABLED` | Worker configuration | No | Set to the literal string `true` to enable the mock-only demo route. Missing or other values disable it. Never use this flag to expose a live AI provider. |
| `LOCAL_GEMINI_ENABLED` | Local command override | No | Enables the separate local entry point only; loopback checks still apply. It is not a production enable switch. |
| `SUPABASE_URL` | Worker configuration | No | HTTPS project URL. |
| `SUPABASE_PUBLISHABLE_KEY` | Worker configuration | No | Identifies the project on the Worker’s user verification request. |
| `GEMINI_CHAT_MODEL` | Worker configuration | No | Local adapter allowlists `gemini-3.5-flash-lite`; inspect project access/quota before use. |
| `GEMINI_EMBEDDING_MODEL` | Worker configuration | No | Proposed text model `gemini-embedding-001`; recheck availability at integration. |
| `HISTORY_WRITE_KEY` | Local Worker vars or Cloudflare Worker secret | Yes | Restrict generation and commits to the configured Worker. Only its digest goes in SQL. |
| `GEMINI_API_KEY` | Local `apps/api/.dev.vars`; Worker secret for a future authenticated deployment | Yes | Server-only provider access; absent from runtime responses and web builds. |
| `SUPABASE_SECRET_KEY` | Worker secret; restricted workflows only | Yes | Server-side access bypassing RLS; never a normal user client or browser variable. |

`VITE_*` values are compiled into public JavaScript. Changing them requires rebuilding the frontend. Supabase publishable keys are designed for client exposure; secret/service-role keys are not. New secret keys and legacy `service_role` keys need equivalent care; confirm the project's key format during integration. See [Supabase API keys](https://supabase.com/docs/guides/api/api-keys).

In local development, `.dev.vars` belongs beside `apps/api/wrangler.jsonc`. Git ignores it. Vite restricts file serving to the web workspace and shared sources, keeping the Worker directory outside the frontend file boundary. The browser test checks this restriction using the blank template. Use Cloudflare Worker secrets for a future authenticated deployment.

The local configuration validator checks the flag, allowlisted model, and presence of a nonempty key. It sends no validation request to Google. Health and runtime discovery only check application state. Verify provider access with a short, synthetic conversation.

## Accounts and cloud resources, introduced when needed

1. **GitHub:** the scaffold is published at [rana123bilal/adaptiveai](https://github.com/rana123bilal/adaptiveai), with the local `origin` remote pointing there. CI runs on pushes to `main` and pull requests. Requiring CI checks through branch protection is a later repository configuration step.
2. **Cloudflare:** create one Pages project and a separate Worker. Free service subdomains avoid buying a domain. No server on the laptop participates in serving production traffic.
3. **Supabase:** create a project, choose an appropriate region and configure email sign-in. Add explicit local and production callback URLs. Enable pgvector later through a reviewed migration. Use a dedicated development project or local Supabase for destructive database tests.
4. **Google AI Studio:** inspect available models, project quotas, regions, and service terms. Create a key and store it as a Worker secret only when enabling the integration.

AdaptiveAI uses passwordless email links. Configure custom SMTP before inviting public signups. Supabase's [default mail service](https://supabase.com/docs/guides/auth/auth-smtp) limits recipients to project-team addresses and is not a public signup mail solution.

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

Before enabling public Gemini chat, resolve the intended audience and account eligibility under the provider's terms. The current public deployment serves labeled scripted replies and has no Gemini credentials.

Google's unpaid-service data-use terms and regional exceptions also affect what may be sent to the provider. Tenant isolation in our database does not mean prompts stay inside our database. The app must explain that chosen conversation context and memory are sent to the AI provider. Use synthetic, non-sensitive content in the portfolio demo and settle the actual deployed account's data handling before collecting real personal memory.

## Publishing the scripted demo

The first release used the Cloudflare dashboard. The guest demo works without credentials. Email sign-in requires public Supabase configuration on both deployments. Apply the [history migration](history.md) and provision `HISTORY_WRITE_KEY` as a Worker secret before publishing the account workspace through either release path. Use only the compiled public files for each service.

### Dashboard release

1. Run `npm run check` and `npm run test:e2e` from the repository root.
2. Set the Worker text variables `DEMO_ENABLED=true` and `ALLOWED_ORIGINS=https://adaptiveai.pages.dev` on `adaptiveai-api`. For account verification, also set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` and confirm their `VITE_` counterparts are in the web build environment. In its code editor, deploy the contents of `apps/api/dist/index.js` from the default Worker build. Exclude source maps, the local entry, and all configuration files.
3. Check that the [public runtime](https://adaptiveai-api.rana123bilal.workers.dev/api/v1/runtime) reports `mock` and `available: true`. Build the web workspace for the public Worker with the command below.

```sh
VITE_API_BASE_URL=https://adaptiveai-api.rana123bilal.workers.dev npm run build --workspace @adaptiveai/web
```

4. Upload only `apps/web/dist` to the `adaptiveai` Pages project. Verify the [production URL](https://adaptiveai.pages.dev/) in a signed-out window. The chat should show **Demo replies** and the **Architecture** starter should return a scripted response. For an auth release, verify `/api/v1/me` returns 401 without a session and check the [email round trip](step-4.md#verify-the-boundary).

### Optional GitHub Actions release

The [CI workflow](../.github/workflows/ci.yml) runs two independent jobs for pull requests and pushes to `main`. The `lint` job checks formatting, imports and Biome rules. The `verify` job checks types, runs unit and architecture tests, builds the frontend and Worker, and runs Playwright. A lint failure leaves the build running so reviewers can see both results.

Publishing requires both jobs to pass, a configured production environment, and an explicit manual run on `main`. Reuse the existing Cloudflare resources for this deployment. For a separate instance, substitute your own project and origins.

1. Choose a Cloudflare account with a [workers.dev subdomain](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/). Reserve the name `adaptiveai-api` for this project. A deployment updates any existing Worker with that name.
2. Create a [Pages Direct Upload project](https://developers.cloudflare.com/pages/get-started/direct-upload/) with production branch `main`. Copy its actual production origin, including any suffix Cloudflare assigns.
3. Configure the GitHub `production` environment, restrict deployments to `main`, and set the variables and secrets below. Limit both API tokens to the chosen Cloudflare account. See [Workers CI](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) and [Pages CI](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/).

| Environment setting | Kind | Value |
| --- | --- | --- |
| `PAGES_PROJECT` | Variable | Direct Upload project name |
| `PAGES_ORIGIN` | Variable | Exact `https://<assigned-site>.pages.dev` origin without a trailing slash |
| `WORKER_ORIGIN` | Variable | `https://adaptiveai-api.<account-subdomain>.workers.dev` |
| `SUPABASE_URL` | Variable | Hosted project origin for the Worker and browser |
| `SUPABASE_PUBLISHABLE_KEY` | Variable | Public key beginning with `sb_publishable_` |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | Account ID shared by both deployments |
| `CLOUDFLARE_WORKERS_API_TOKEN` | Secret | Account-level Workers Scripts Edit |
| `CLOUDFLARE_PAGES_API_TOKEN` | Secret | Account-level Cloudflare Pages Edit |

In **Actions → CI → Run workflow**, select `main` and enable **Publish the scripted demo to Cloudflare after verification**. The job checks both deployment targets against Cloudflare before publishing. The web build embeds the Worker origin and the public Supabase settings. Its production content security policy limits connections to these origins and the app itself. Wrangler deploys the default `src/index.ts` with demo mode enabled and CORS restricted to the configured Pages origin.

The [deployment checks](../scripts/check-demo.ts) verify the runtime, signed-out access to `/me`, CORS, a scripted response and the absence of the local Gemini route before uploading `apps/web/dist`. They then check that Pages serves the expected build, API address and public Supabase configuration. Open the production URL and try a starter to confirm the full browser flow. If a release fails after either upload, check which version is live and restore the previous working deployment for each affected service.

## Future hosted Gemini chat

Use an authenticated Worker route and Worker secrets. Keep `src/local.ts` on loopback. Apply reviewed, backward-compatible database migrations before publishing dependent code. Verify unauthorized requests fail and test a small authenticated request against the shared budget.
