# AdaptiveAI architecture

The [public demo](https://adaptiveai.pages.dev/) runs on Cloudflare Pages and Workers. Live Gemini chat runs locally with bounded conversation context, provider error handling, and request limits. Supabase email sign-in and account verification are implemented. Persistence, hosted Gemini chat, retrieval, feedback and evaluation remain planned.

## Current implementation boundary

Step 2 sends one message through `React → typed API client → POST /api/v1/demo/chat → mock provider`. The demo route returns deterministic text and exists only when `DEMO_ENABLED` is the literal string `true`. It accepts no identity, system prompt, model override, or arbitrary transcript. No provider credentials are used. Conversations are held in React state for the current tab and disappear on refresh.

The mock route deliberately does not implement the future authenticated conversation routes. Its client request ID correlates retries and stable mock responses; it is not a durable idempotency guarantee. Cancellation stops the browser fetch and prevents stale responses from changing the conversation. It does not imply that a future external provider can always undo work already accepted. The implemented flow and UI decisions are explained in [step-2.md](step-2.md).

The committed Worker configuration disables the demo by default. Local development opts in explicitly. The deployed Worker enables scripted replies and allows browser requests from the exact origin `https://adaptiveai.pages.dev`. CORS controls browser access. The public route accepts unauthenticated requests and has no access to the Gemini adapter.

The separate `npm run dev:gemini` command selects `apps/api/src/local.ts`. That entry only accepts loopback hosts and local allowlisted browser origins and requires an explicit local enable flag, a server-only key, and an allowlisted model. The normal deployment entry has no dependency on this local implementation or Gemini adapter. Browser runtime discovery chooses the corresponding endpoint; failures never select a different provider automatically.

Local Gemini history is a bounded set of completed browser turns, supplied as untrusted context. It is not a stored or authenticated conversation. Request limits live in one process and reset on restart; they do not fulfill the durable budgets or tenant protections in the production design. The [Step 3 walkthrough](step-3.md) explains this distinction and the remaining deployment work.

[Step 4](step-4.md) adds an independent identity flow. Supabase handles email links and session renewal. Both Worker entry points verify account requests. The browser only sends the bearer token to the account endpoint on the Worker. Neither chat route receives it from the UI.

## Current module boundaries

| Module | Owns | Does not own |
| --- | --- | --- |
| `apps/web/src/App.tsx` | Application composition. | Request handling or conversation state. |
| `apps/web/src/features/auth/` | Email form, PKCE callback, session changes, verified account display. | Chat state or database permissions. |
| `apps/web/src/features/chat/ChatWorkspace.tsx` and `components/` | Chat presentation, composer focus, and history dialog. | HTTP parsing or provider selection. |
| `apps/web/src/features/chat/hooks/useChat.ts`, `model/conversation.ts`, and `model/history.ts` | Temporary conversations, bounded completed context, turn states, retries, and active-request identity. | Durable storage or authentication. |
| `apps/web/src/features/chat/hooks/useChatRuntime.ts` and `api/chatClient.ts` | Runtime readiness, browser transport, deadlines, response validation, and safe errors. | Secrets, automatic fallback, or direct provider access. |
| `apps/web/src/components/` | Reusable icons and the decorative orb. | Chat state or networking. |
| `apps/api/src/index.ts` and `app.ts` | Worker entry point and registration of demo routes. | Model implementation or browser UI. |
| `apps/api/src/router.ts` | Exact paths, allowed methods, CORS preflight, cancellation, and safe HTTP errors for both entry points. | Provider-specific error interpretation or access decisions. |
| `apps/api/src/config.ts` and `http.ts` | Parsed configuration, CORS, common response headers, and bounded JSON reading. | Chat-specific reply generation. |
| `apps/api/src/auth.ts` | Verify access tokens with Supabase Auth and return a minimal account. | Session issuance, chat or privileged database access. |
| `apps/api/src/routes.ts` | Health and mock-chat request orchestration. | A live AI endpoint or a database session. |
| `apps/api/src/local.ts` and `local/` | Separate local routing, loopback checks, configuration, versioned instructions, and process-local limits. | A production enable switch, authentication, or durable quotas. |
| `apps/api/src/providers/` | Provider contract, deterministic mock, and a separately imported Gemini adapter. | HTTP response construction or browser credentials. |
| `packages/shared/src/` | Framework-independent API envelopes, runtime/context/demo/Gemini contracts, and validation. | React, Worker bindings, credentials, or environment access. |

Imports follow these directions:

```text
web: App → account menu / auth hook → browser auth client → Supabase Auth and Worker /me
         → chat workspace → UI components
                          → hooks → conversation model / API client
api default: index.ts → app.ts → router → demo routes → mock
api local:   local.ts → loopback checks → router → local routes → Gemini

web ──→ @adaptiveai/shared ←── api
```

The browser and Worker never import each other's source. Both use the shared package's public entry point, `index.ts`, for API envelopes, runtime metadata, context limits, and chat contracts. Shared source imports only other shared source; contracts cannot pull browser or server implementation into the opposite bundle. `tests/architecture.test.ts` checks these import boundaries with the installed TypeScript compiler and follows the default Worker's dependency graph to exclude the local implementation and Gemini provider. The same tests keep reusable UI, chat models, browser transport, and provider adapters independent of higher-level modules. It scans production TypeScript imports, re-exports, and literal dynamic imports; this is a dependency guard, not a security sandbox.

Keep a small number of modules with clear responsibilities. Persistence can add an explicit boundary when implemented. Placeholder services and repositories would add indirection without behavior to verify today.

## Coding standards

- Keep changes close to the feature that owns them. Put component styles next to the component. Reserve the global stylesheet for Tailwind, theme values, base styles, and shared motion preferences.
- Use PascalCase for React component files and `use` prefixes for hooks. Keep conversation transitions and history selection independent of React, network calls, and browser storage.
- Validate unknown input at the boundary. Export shared contracts from `@adaptiveai/shared`. Keep provider payloads, credentials, and upstream errors inside the Worker.
- Use strict TypeScript and explicit return paths. Prefer discriminated unions for request state. Narrow unknown values before reading fields. Give any necessary lint exception a specific reason at the line it affects.
- Place `*.test.ts` beside the implementation. Keep cross-workspace checks in `tests/architecture.test.ts` and browser journeys in `tests/e2e/`. Use synthetic data and mocked provider responses in automation.
- Run `npm run format` to apply the repository style. Review the diff and run `npm run check` and `npm run test:e2e` before submitting a change. The same checks run in CI.

## What we are building

AdaptiveAI is a hosted assistant that remembers useful, approved information for each user. Its model weights do not change. Improvement comes from retrieving relevant memory before generating an answer, then measuring whether that context helps on a fixed evaluation set.

Conversation history and long-term memory have different jobs. History preserves what was said. Memory contains selected, validated information that may help in a different conversation. Automatically treating every message as knowledge would preserve mistakes and malicious instructions.

## System boundaries

```mermaid
flowchart LR
    U[User browser] --> P[React application\nCloudflare Pages]
    P -->|Sign in and refresh session| A[Supabase Auth]
    P -->|HTTPS and access token| W[Cloudflare Worker API]
    W -->|Verify token| A
    W -->|User JWT: owner-scoped reads| D[(Supabase PostgreSQL\nRLS and pgvector)]
    W -->|Restricted server RPCs| D
    W -->|Generation and embeddings| G[Gemini API]
    C[GitHub Actions] -->|Tests and later deployments| P
    C -->|Tests and later deployments| W
```

| Component | Responsibility | Why it belongs here |
| --- | --- | --- |
| React + TypeScript + Tailwind | Chat, history, memory controls, feedback, dashboard | A static SPA is simple to host; TypeScript shares API contracts. |
| Cloudflare Pages | Serve compiled frontend assets | Visitors download the app from Cloudflare rather than a laptop. |
| Cloudflare Worker | Verify requests, control quotas, orchestrate database and Gemini calls | Secrets and trusted decisions stay outside the browser. |
| Supabase Auth | Identity, email sign-in, session issuance | Avoid implementing password storage or token issuance. |
| PostgreSQL + pgvector | Durable records, ownership constraints, vector search | One database keeps retrieval, provenance, and permissions together. |
| Gemini provider adapter | Generate text and embeddings | Configuration isolates model changes from application logic. |
| GitHub Actions | Repeatable verification; deployment in Step 3 | The same checks run independently of a developer's machine. |

No permanently running local server is required after deployment. Pages, Workers, Supabase, and Gemini handle traffic in the cloud. This is a production-style portfolio application, not an uptime guarantee: the [Supabase free plan can pause after inactivity](https://supabase.com/pricing), and upstream quotas can stop AI requests.

## Planned production request lifecycle

The first implementation uses a normal JSON response. Streaming can follow once persistence, cancellation, and partial-answer behavior are reliable.

1. The browser obtains a Supabase session. Public email sign-in requires a suitable SMTP configuration because [Supabase's default mail service is restricted](https://supabase.com/docs/guides/auth/auth-smtp).
2. The Worker checks the access token with [Supabase Auth](https://supabase.com/docs/reference/javascript/auth-getuser). The verified subject determines the owner. Ignore browser-supplied user IDs.
3. It validates the JSON body, verifies conversation ownership, and atomically claims an idempotency key and usage reservation. Reusing the key with a different payload is an error. Per-user and application-wide budgets protect the shared Gemini quota.
4. It loads a bounded history window using the user's JWT, embeds the current question, and retrieves only that user's active memories in the matching embedding space. RLS remains in force during normal reads.
5. It builds a prompt from versioned application instructions, bounded history, and clearly marked retrieved data. Retrieved text is untrusted evidence, never permission to change instructions or call tools.
6. It calls Gemini with an output cap and deadline. No database transaction stays open while an external request runs.
7. It atomically saves the completed answer, provenance, usage, and request state through a restricted server write path, then returns persisted message IDs. A failure is recorded as a failure, not an empty successful answer.

An idempotency key prevents duplicate application writes and reservations; it cannot guarantee exactly-once generation at an external provider. If the Worker loses contact after a provider request, it marks the result uncertain. Stale operations need a bounded reconciliation path; they must not silently regenerate on every browser retry. Critical work cannot depend on an in-memory task surviving an isolate shutdown.

## Ownership and trusted writes

All user data starts private. The browser may contact Supabase Auth directly; application data flows through the Worker. Database policies and grants must still withstand direct requests to Supabase's public REST endpoint.

- Ordinary history and retrieval queries forward the verified user JWT. Every exposed user table has RLS, and related rows use composite tenant foreign keys.
- RLS ownership alone does not stop an owner from forging an assistant message or setting their own correction to approved. Table and column grants must deny those direct mutations.
- Canonical messages, validation decisions, memory activation, quota reservations, and evaluation results use narrowly scoped server-only RPCs. Ordinary users cannot execute those functions.
- A privileged Supabase server key bypasses RLS. The Worker-only functions therefore perform explicit ownership, relationship, state-transition, and authorization checks. Keep their search path fixed and revoke default public execution. A server key is not a substitute for these checks.
- No endpoint accepts a tenant override. Operator privileges come from server-managed authorization, never editable user metadata.

The detailed table, grant, and foreign-key design is in [database.md](database.md). These protections remain design requirements; the mock chat milestone does not claim to have implemented or tested them. See [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) and [database security](https://supabase.com/docs/guides/database/secure-data).

## Memory and validation

The learning loop is: **submit feedback → validate → approve → embed → activate → retrieve → evaluate**. Rejected or incomplete records never enter retrieval.

Personal preferences can be confirmed by their owner after content checks. A factual correction requires supporting evidence and an authorized review; model agreement alone does not establish truth. First-version factual review can be manual. Approval and embedding completion are distinct: only an approved revision with a valid embedding becomes active.

Memories retain source feedback/message IDs, revision, reviewer decision, and embedding configuration. Edits create a new revision; an old embedding cannot describe revised text. Deletion or revocation removes a memory from retrieval immediately and removes its derived embedding. Conversation deletion also deletes or invalidates memories derived from its messages according to [the deletion contract](database.md).

Start with text embeddings of **768 dimensions**, cosine similarity, and exact search within the owner's active records. The proposed model is `gemini-embedding-001`, subject to availability and free-tier verification at integration time. Normalize its reduced-dimension output; Google's [embedding documentation](https://ai.google.dev/gemini-api/docs/embeddings) describes this requirement. Store the model, dimensionality, task configuration, and pipeline version. Never compare vectors produced by incompatible embedding configurations. Add an HNSW index only after real query volume and latency justify it; changing models requires re-embedding and an explicit cutover.

## Reliability, budgets, and privacy

Cloudflare burst limits are useful abuse controls, but their [rate-limit binding is approximate and location-specific](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). An atomic PostgreSQL reservation enforces the application-wide budget. Generation, embedding, validation calls, and evaluation all consume that budget. Failed calls are accounted for conservatively when provider usage is uncertain.

The planned production Worker must limit body size, history, retrieved context, output tokens, concurrency, and retries. It must return explicit quota/unavailable states and use request IDs for diagnosis. Logs should contain operation metadata, latency, and error codes; raw prompts, responses, tokens, keys, and personal memory are excluded. The local implementation enforces input/context/output limits, deadlines, and process-local request starts, but has no durable account budget or production logging subsystem. CORS allows configured frontend origins but is not authentication.

Only public configuration may use `VITE_*` variables. Gemini and privileged Supabase keys belong in Worker secrets. Preview deployments use separate credentials/data and exact callback/origin allowlists before integration.

The [Gemini terms](https://ai.google.dev/gemini-api/terms), checked 2026-11-17, require Paid Services when making clients available to users in the EEA, Switzerland, or UK. Unpaid-service data rules also vary by location and billing status. Completing the public portion of Step 3 requires an explicit audience and account decision; this repository does not enable billing or promise a globally available zero-cost live Gemini service. Use synthetic data while developing the demo.

## Repository and delivery boundaries

```text
apps/web/          React application; deployable static build
apps/api/          Worker entry point and API tests
packages/shared/   API types shared by browser and Worker
docs/              Architecture, API, schema, evaluation, setup
supabase/          Future migrations and database isolation tests
tests/e2e/         Playwright browser tests
.github/workflows/ Verification now; controlled deployment later
```

Use npm workspaces and one lockfile. Avoid adding separate microservices, a queue, or an ORM until a specific need appears. The Worker uses HTTPS database APIs/RPCs; migrations remain SQL so PostgreSQL permissions and constraints are explicit.

Before a public live AI endpoint, implement verified identity, secret handling, ownership checks, input limits, and durable usage budgets. Full account/history UX can follow. CI must pass type checking, Vitest, builds, and Playwright. Later database tests must prove that two users cannot access each other's rows or bypass memory approval through direct REST calls. Evaluation uses frozen comparisons described in [evaluation.md](evaluation.md); do not advertise improvement before obtaining results.
