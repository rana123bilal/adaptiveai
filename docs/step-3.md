# Step 3 — Local Gemini chat and a public demo

The [public demo](https://adaptiveai.pages.dev/) serves scripted answers from Cloudflare while the local Worker can generate live Gemini responses. Both use the same chat interface. The server selects the mode. Email authentication follows in [Step 4](step-4.md). Durable history, long-term memory and evaluation remain planned.

The default `npm run dev` command still starts the deterministic mock. `npm run dev:gemini` selects a separate loopback-only Worker entry point. Normal builds and deployment continue to use the default entry, whose dependency graph excludes the local handler and Gemini implementation. A browser cannot select a live provider by changing a request field.

## Why two entry points

The local adapter needs a provider key, but the project does not yet have verified user identity, durable request budgets, or an authenticated conversation database. Publishing an unauthenticated live model proxy would expose the shared account quota. Separating the entry points lets us learn and test provider integration while keeping that unfinished production path absent from the deployed bundle.

```text
npm run dev
  React → GET /runtime → mock → POST /demo/chat → scripted response

npm run dev:gemini
  React → GET /runtime → gemini → POST /local/chat
                                      ↓
                      loopback checks + validation + local limits
                                      ↓
                             Gemini adapter → Google
```

The runtime response contains only mode, availability, and model. Availability means local configuration passes validation; it does not make a test call to Google. Invalid discovery or missing configuration disables sending and offers **Retry connection**. Provider failures remain failures; there is no automatic switch to mock output.

## Configure local access

1. Check the project's access and active quotas in Google AI Studio. The selected stable model is `gemini-3.5-flash-lite`, whose standard input/output currently have a free tier. Limits are project-specific, not a universal request allowance. Sources checked 2026-11-17: [model](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite), [pricing](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite), and [quota rules](https://aistudio.google.com/docs/rate-limits).
2. Add `GEMINI_API_KEY` to the ignored `apps/api/.dev.vars` file with your local editor. The template `apps/api/.dev.vars.example` documents the variable without a real key. Keep credentials out of source, frontend environment variables, screenshots, and chat messages.
3. Stop any running mock development servers, then run `npm run dev:gemini` from the repository root. Open `http://localhost:5173`.
4. Verify the Gemini footer and the notice that messages and recent replies are sent to Google. In a fresh chat, try “My example project is named Cedar. Reply with only the project name.” Then ask “What project name did I give you? Reply with that name in uppercase.” The expected replies are `Cedar` and `CEDAR`. Each message uses a real provider request. This checks both delivery and recent context. Refreshing clears the conversation.

The command enables the local flag explicitly and binds the Worker to loopback. Do not deploy `src/local.ts`, expose the development server through a public tunnel, or treat these local controls as user authentication. No command in this setup enables billing or provisions cloud resources.

## Follow one message

| File | Responsibility |
| --- | --- |
| `apps/web/src/features/chat/hooks/useChatRuntime.ts` | Fetch and validate runtime readiness; cancel stale discovery requests and support reconnect. |
| `apps/web/src/features/chat/model/history.ts` | Select bounded completed pairs before the target turn. |
| `apps/web/src/features/chat/hooks/useChat.ts` | Session state, explicit retry/cancellation, and stale-response protection. |
| `apps/web/src/features/chat/api/chatClient.ts` | Choose the advertised endpoint and validate its response; no provider fallback. |
| `packages/shared/src/chat.ts` / `gemini-chat.ts` | Common context limits and the strict local request/response contract. |
| `apps/api/src/local.ts` / `local/app.ts` | Local entry point, host and origin checks, and route registration. |
| `apps/api/src/router.ts` | Shared dispatch, preflight, method checks, and safe HTTP failures. |
| `apps/api/src/local/config.ts` / `limits.ts` | Local configuration and process-local request accounting. |
| `apps/api/src/local/instructions.ts` | Versioned, server-owned project instructions; not accepted from the browser. |
| `apps/api/src/local/routes.ts` | Validate the request, acquire/release a local slot, and return a typed response. |
| `apps/api/src/providers/gemini.ts` | Fixed Google endpoint, server-owned instruction, provider deadline, and bounded response parsing. |

The browser submits the current message and selected history. The Worker validates that input, acquires a request slot, and passes it to the provider. The adapter maps assistant history to Gemini's model role and sends the current message as a user role. The key travels only from the Worker to Google's fixed endpoint in an authentication header. The browser receives the assistant text and a finish reason, not credentials or raw provider errors.

The adapter sets `redirect: 'manual'` and rejects redirect responses so a second server never receives the key. With this project's [Workers compatibility date](https://developers.cloudflare.com/workers/runtime-apis/request/), `redirect: 'error'` fails before sending any request. A Node test with a mocked fetch can miss this difference. The live two-message check above exercises the Worker runtime.

The provider caps output at 1,024 tokens and enforces a 20-second deadline. Its parser accepts one response candidate. The browser allows 30 seconds for the full local chat request and labels answers cut short by the token limit. Blocked, empty, malformed, and oversized responses produce explicit errors. The application does not request tools, search, embeddings, or model training.

## Temporary context is not stored memory

For a follow-up message, the frontend can include at most six completed user/assistant pairs, totaling at most 24,000 UTF-16 code units. The current message has a separate 4,000-unit limit. The server revalidates those limits and caps the wire body independently. See the exact [API limits](api.md#implemented-local-gemini-exchange).

The selection belongs to one conversation and stops before the requested turn. Failed, cancelled, pending, and later turns are excluded. This matters when retrying an earlier failed turn: a later answer must not become part of that earlier request's context. New chats start with an empty context window.

All conversation data still lives in React state and clears on refresh. The Worker does not store it, but Gemini mode sends the current message and selected context to Google. Browser-supplied history remains untrusted input and could be edited by its sender; it is not a canonical assistant record, a verified fact, or approved long-term memory. The authenticated production design will load owned history from PostgreSQL instead.

## Limits, cancellation, and retry

The local Worker allows one active generation, six request starts per rolling minute, and thirty per rolling hour. These deliberately small limits reset when the process restarts and do not coordinate across processes. They reduce accidental local bursts; they cannot enforce a hosted application's shared account budget or guarantee free usage under every account configuration.

Once an accepted generation starts, its allowance stays consumed even if the request fails or is cancelled. An abort can stop local work while Google has already accepted a request. The browser's existing active-request identity guard still prevents a late result from appearing in a different conversation.

Neither the provider nor the client automatically retries generation. A deliberate retry reuses the turn's client request ID but performs another provider request; the result may differ. That ID is correlation only. Durable idempotency and reconciliation of uncertain provider outcomes remain requirements for public deployment.

## How verification stays deterministic

Run `npm run check` and `npm run test:e2e`. No automated test requires a real key or calls Google:

- Provider tests replace `fetch` and cover successful parsing, HTTP failures, blocked/empty results, limits, and cancellation/deadlines.
- Contract and local-handler tests verify input boundaries, runtime configuration, loopback restrictions, and local limits.
- Playwright starts a separate Vite server and mock Worker on loopback ports 5193 and 8793. It ignores local configuration and refuses to reuse running servers. Gemini-mode tests supply synthetic responses to verify disclosure, context selection, retries, output-limit notices, and reconnect behavior.
- The architecture test follows the default Worker's imports and rejects dependency on the local entry, local implementation directory, or Gemini provider.

Passing these tests validates the application's behavior around a provider; it does not prove live account access, real-model answer quality, tenant isolation, or measured improvement.

## Public release checks

The [dashboard deployment](setup.md#publishing-the-scripted-demo) serves the frontend on Pages and the default API on Workers. The first release passed these checks in Chrome.

- The public health endpoint reported `ok` and runtime discovery reported `mock` with `available: true`.
- A request to the local Gemini route on the public Worker returned `NOT_FOUND`.
- **Memory** returned a scripted reply. Refreshing cleared the conversation.
- **Architecture** returned a scripted reply in a fresh Incognito window without a Cloudflare login.

## What remains for public Gemini chat

Hosted Gemini chat still needs verified identity, ownership checks, durable idempotency, shared budgets, and Supabase configuration.

Google requires Paid Services for Gemini API clients made available to users in the EEA, Switzerland, or UK. Resolve the intended audience and account eligibility before exposing a live endpoint. [Gemini terms](https://ai.google.dev/gemini-api/terms).
