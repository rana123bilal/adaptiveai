# AdaptiveAI — A Self-Improving AI Assistant

A full-stack portfolio project exploring how validated, private memory can improve an assistant's answers. “Self-improving” means retrieval-augmented memory and reviewed feedback. The project does not retrain model weights.

**[Open the public demo](https://adaptiveai.pages.dev/)** · [Check API health](https://adaptiveai-api.rana123bilal.workers.dev/api/v1/health)

**Try it without signing in.** Ask “How would you design a rate limiter?” in **Live AI**. Follow up with “What changes if I have three servers?” to see how the conversation carries over. Refresh to clear the chat. The visitor trial uses Cloudflare Workers AI, with up to five sends per IP address each UTC day and a shared daily budget. Switch to **Demo** for scripted examples at any time.

**Owner chat** uses Gemini in eligible regions and Cloudflare Workers AI elsewhere. The app identifies the provider and asks for consent before sending a saved conversation. The [hosted chat guide](docs/hosted-chat.md) explains the limits, privacy and deployment. Cross-chat memory and evaluation remain planned.

**Email sign-in** is reserved for the project owner. Supabase sends a one-time email link. The hosted Worker checks the verified account ID, and public registration is closed. See [email setup](docs/step-4.md).

**Private conversation history** saves completed exchanges for signed-in accounts in Supabase PostgreSQL. Reopen, rename or delete chats from the sidebar. Set up [the migration and Worker key](docs/history.md) before using saved chats.

## Start locally

Use Node.js 24 and npm. The scripted demo runs without cloud accounts or API keys.

```sh
npm ci
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) and send a message, or choose the **Architecture**, **Memory**, or **Evaluation** starter. The frontend calls the local Worker's `/api/v1/demo/chat` endpoint through Vite's development proxy. The Worker also serves [http://localhost:8787/api/v1/health](http://localhost:8787/api/v1/health).

Guest conversations stay in this tab and clear on refresh. Mock mode does not contact Gemini. To try the local integration after configuring an ignored backend secret, use `npm run dev:gemini` instead. Its interface identifies Gemini and explains that messages and recent replies are sent to Google. See the [Step 3 walkthrough](docs/step-3.md) for setup, limits, and the remaining public-launch requirements.

```sh
npm run check
npx playwright install chromium
npm run test:e2e
```

`check` runs Biome, strict TypeScript checks, Vitest, the frontend build, and a Worker dry-run build. Playwright starts isolated mock servers for desktop and mobile Chromium. Tests cover API contracts, conversation context, failure recovery, cancellation, keyboard focus, safe text rendering, and reduced motion. Auth tests simulate link delivery, session restoration, account verification and cross-tab sign-in. Automated tests never call Google or send email. CI runs on pushes to `main` and pull requests and preserves browser failure diagnostics. See [coding standards](docs/architecture.md#coding-standards) and [release instructions](docs/setup.md#publishing-hosted-chat).

## Design in one minute

The application has two explicit local paths:

```text
React chat → runtime discovery → typed API client
  ├── npm run dev        → default Worker → deterministic mock provider
  └── npm run dev:gemini → local entry point → Gemini adapter → Google
```

The production deployment runs independently of the developer’s laptop.

```text
Browser / React on Cloudflare Pages
  ├── Supabase Auth → owner session
  └── HTTPS → Cloudflare Worker
        ├── Visitor trial → temporary context → Workers AI
        ├── Scripted demo → deterministic examples
        ├── Verified owner → saved history → Gemini or Workers AI
        └── Supabase PostgreSQL → atomic quotas and private history
```

The browser owns presentation. The Worker owns secrets, verification, request budgets, and AI orchestration. PostgreSQL owns durable records and permission enforcement. After deployment, these services run independently of a laptop.

The planned learning loop is **feedback → validation → approval → embedding → active memory → retrieval → evaluation**. A factual correction needs evidence and authorized review. A personal preference can be confirmed by its owner. Neither path shares memory between users.

| Layer | Technology |
| --- | --- |
| Frontend | React, TypeScript, Tailwind CSS, Vite |
| API | Cloudflare Workers, TypeScript |
| AI | Gemini API and Cloudflare Workers AI behind provider adapters |
| Identity and data | Supabase Auth, PostgreSQL, pgvector |
| Hosting | Cloudflare Pages + separate Worker |
| Verification and delivery | Vitest, Playwright, GitHub Actions |

## Read the engineering plan

1. [Architecture and decisions](docs/architecture.md) — responsibilities, request flow, trust boundaries.
2. [API contracts](docs/api.md) — routes, errors, pagination, retries, idempotency.
3. [Database design](docs/database.md) — tables, ownership, permission matrix, validation states.
4. [Setup and deployment preparation](docs/setup.md) — local commands, environments, account setup.
5. [Evaluation design](docs/evaluation.md) — baseline comparison, metrics, held-out cases.
6. [Milestones](docs/roadmap.md) — what to build next and how to know it works.
7. [Step 2 walkthrough](docs/step-2.md) — trace a message, understand request states, and inspect error-recovery tests.
8. [Step 3 local integration](docs/step-3.md) — server-only credentials, transient context, provider limits, and deployment boundaries.
9. [Step 4 email sign-in](docs/step-4.md) — one-time links, session verification, sign-out and email delivery.
10. [Step 4 conversation history](docs/history.md) — storage, pagination, retries and owner isolation.

## Repository layout

```text
apps/web/src/
  components/            Shared visuals and WebGL rendering
  features/auth/         Email link flow, session lifecycle and account menu
  features/chat/
    ChatWorkspace.tsx    Composes the chat screen
    components/          Chat controls, transcript, drawer and their styles
    hooks/               React state, cancellation and connection lifecycle
    model/               Conversation transitions and context selection
    api/                 Typed transport and response validation
apps/api/src/
  index.ts, app.ts       Scripted development Worker
  hosted.ts, hosted/     Public trial, owner access, provider routing and quotas
  auth.ts                Bearer verification and account response
  conversations.ts       Owner-scoped operations and server-selected context
  supabase.ts            Bounded Supabase Auth and PostgREST requests
  http.ts, router.ts     HTTP parsing, CORS, dispatch and errors
  local.ts, local/       Loopback-only Gemini entry, instructions and limits
  providers/             Mock, Gemini and Workers AI adapters
packages/shared/src/     API contracts and runtime validation
supabase/                SQL migration and disposable database test fixtures
tests/                   Architecture, database, integration and browser tests
docs/                    Architecture, setup and implementation plans
scripts/                 Local history setup and Cloudflare release checks
.github/workflows/       CI verification and manual demo release
```

The browser and Worker depend only on the shared contract. [Architecture](docs/architecture.md#current-module-boundaries) describes the module boundaries. Database tests run in disposable PostgreSQL instances. The hosted Worker has its own entry point and never exposes the local development route. Health and runtime availability describe configuration. Live inference still depends on provider availability and quota.

## Free-tier deployment constraints

Gemini checked 2026-11-17; hosting constraints checked 2026-11-16. The selected stable model, `gemini-3.5-flash-lite`, currently lists free-tier input and output, with project-specific quotas. This does not establish a worldwide free public service: Gemini terms require Paid Services for clients serving users in the EEA, Switzerland, or UK. Supabase Free may pause after a week of inactivity. The repository enables no billing and provisions no cloud accounts. Local development still requires the laptop to be running.

Sources: [Gemini model](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite), [Gemini pricing](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite), [rate limits](https://aistudio.google.com/docs/rate-limits), [terms](https://ai.google.dev/gemini-api/terms), and [Supabase pricing](https://supabase.com/pricing). The detailed deployment decisions are in [setup.md](docs/setup.md).

## Immediate next milestone

Add opt-in memory and validated feedback for verified accounts. Keep visitor conversations temporary.
