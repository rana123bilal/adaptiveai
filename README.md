# AdaptiveAI — A Self-Improving AI Assistant

A full-stack portfolio project exploring how validated, private memory can improve an assistant's answers. “Self-improving” means retrieval-augmented memory and reviewed feedback. The project does not retrain model weights.

**Current milestone: Step 3 in progress — local Gemini integration.** The React chat interface supports an explicit mock runtime and a separate local Gemini runtime, with conversation context, cancellation, errors, and retry. The default development command remains a deterministic mock demo. Live generation needs a configured server-only key and an eligible Gemini project. Authentication, persistent history, memory, evaluation, and public application deployment remain planned; no measured improvement is claimed.

## Start locally

Use Node.js 24 and npm. No cloud accounts or API keys are needed for this milestone.

```sh
npm ci
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) and send a message, or choose the **Architecture**, **Memory**, or **Evaluation** starter. The frontend calls the local Worker's `/api/v1/demo/chat` endpoint through Vite's development proxy. The Worker also serves [http://localhost:8787/api/v1/health](http://localhost:8787/api/v1/health).

Conversations exist only in this browser tab's memory and clear on refresh. Mock mode does not contact Gemini. To try the local integration after configuring an ignored backend secret, use `npm run dev:gemini` instead. Its interface identifies Gemini and explains that messages and recent replies are sent to Google. See the [Step 3 walkthrough](docs/step-3.md) for setup, limits, and the remaining public-launch requirements.

```sh
npm run check
npx playwright install chromium
npm run test:e2e
```

`check` runs strict TypeScript checks, Vitest, the frontend build, and a Worker dry-run build. Unit tests cover shared contracts, HTTP/provider boundaries, client transport, and dependency direction. Playwright exercises the real local mock Worker and uses deterministic browser fixtures for Gemini mode, context, and failures. It also covers cancellation, late-response isolation, keyboard focus, safe text rendering, and responsive/reduced-motion behavior on desktop and mobile Chromium. Automated tests never call Google. CI runs these checks on pushes to `main` and pull requests and preserves browser failure diagnostics; deployment automation remains future work.

## Design in one minute

The application has two explicit local paths:

```text
React chat → runtime discovery → typed API client
  ├── npm run dev        → default Worker → deterministic mock provider
  └── npm run dev:gemini → local entry point → Gemini adapter → Google
```

The planned production architecture is:

```text
Browser / React on Cloudflare Pages
  ├── Supabase Auth → session
  └── HTTPS + access token → Cloudflare Worker
        ├── Supabase PostgreSQL + pgvector → own history and approved memories
        └── Gemini API → embeddings and answers
```

The browser owns presentation. The Worker owns secrets, verification, request budgets, and AI orchestration. PostgreSQL owns durable records and permission enforcement. After deployment, these services run independently of a laptop.

The planned learning loop is **feedback → validation → approval → embedding → active memory → retrieval → evaluation**. A factual correction needs evidence and authorized review. A personal preference can be confirmed by its owner. Neither path shares memory between users.

| Layer | Technology |
| --- | --- |
| Frontend | React, TypeScript, Tailwind CSS, Vite |
| API | Cloudflare Workers, TypeScript |
| AI | Gemini API behind a provider adapter |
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

## Repository layout

```text
apps/
  web/src/
    features/chat/      Chat UI, session state, model, and API client
    components/         Reusable icons and decorative orb
  api/src/              Default Worker, separate local entry, HTTP boundaries, providers
packages/shared/src/    Framework-independent API contracts and validation
supabase/
  migrations/           Reserved for reviewed SQL migrations
  tests/                Reserved for database/tenant-isolation tests
tests/e2e/              Playwright tests
tests/architecture.test.ts  Import-boundary guard
docs/                   Architecture and implementation plan
.github/workflows/      CI verification
```

The browser and Worker depend on the shared contract and never on each other's source. The [architecture guide](docs/architecture.md#current-module-boundaries) documents each module's responsibility. The schema is currently a design document; there are no applied migrations. Production authentication, tenant isolation, durable quotas, and persistence are not implemented. The default deployment entry has no dependency on the local Gemini implementation, and its mock endpoint defaults to disabled. The local Gemini route requires a loopback host and browser origin; its in-memory limits cannot protect a public service. Health and runtime availability do not verify provider credentials or quota.

## Free-tier deployment constraints

Gemini checked 2026-11-17; hosting constraints checked 2026-11-16. The selected stable model, `gemini-3.5-flash-lite`, currently lists free-tier input and output, with project-specific quotas. This does not establish a worldwide free public service: Gemini terms require Paid Services for clients serving users in the EEA, Switzerland, or UK. Supabase Free may pause after a week of inactivity. The repository enables no billing and provisions no cloud accounts. Local development still requires the laptop to be running.

Sources: [Gemini model](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite), [Gemini pricing](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite), [rate limits](https://aistudio.google.com/docs/rate-limits), [terms](https://ai.google.dev/gemini-api/terms), and [Supabase pricing](https://supabase.com/pricing). The detailed deployment decisions are in [setup.md](docs/setup.md).

## Immediate next milestone

Complete Step 3 by resolving the provider/account and audience constraints, adding verified identity and durable usage limits, and provisioning Pages/Workers. A configured local adapter is only part of that milestone. No public endpoint should accept live AI requests before ownership, request recovery, and shared budgets are tested.
