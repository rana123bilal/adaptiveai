# AdaptiveAI API design

The [public Worker](https://adaptiveai-api.rana123bilal.workers.dev/api/v1/runtime) serves a live visitor trial, a scripted demo and private owner chat. Separate development entries support local Gemini and scripted chat. Memory, feedback and evaluation remain planned.

Base path: `/api/v1`. JSON requests and responses use UTF-8. Auth is managed by the Supabase SDK rather than a duplicate `/login` API.

## Implemented endpoints

| Method | Path | Access | Result |
| --- | --- | --- | --- |
| GET, HEAD | `/health` | Public | Worker liveness; no Gemini or database call. |
| GET, HEAD | `/runtime` | Default Worker; loopback only in local entry | Explicit mode, local availability, and model; never a provider call or secret. |
| GET | `/me` | Supabase bearer token | Verified account ID and nullable email across all three Worker entries. |
| GET, POST, PATCH, DELETE | [Conversation routes](#conversation-history) | Supabase bearer token | List, open, continue, rename and delete owned chats across all three Worker entries. |
| POST | `/demo/chat` | Demo enabled | Scripted response, no persistence or model call. |
| POST | `/trial/chat` | Hosted visitor, approved origin, no bearer token | Temporary Workers AI response after an atomic quota check. |
| POST | `/local/chat` | Separate local entry only | Bounded transient context sent to Gemini; no authentication or persistence. Absent from the default Worker. |

The health payload is:

```json
{
  "service": "adaptiveai-api",
  "status": "ok",
  "stage": "chat-shell",
  "mode": "mock",
  "dependencies": { "gemini": "not-configured", "supabase": "not-configured" }
}
```

HEAD returns the same status/headers without a body. A successful health check means the Worker can answer HTTP requests; it does not mean AI, authentication, or the database is ready. CORS supports the configured frontend origin.

The local entry reports `stage: "local-gemini"`, `mode: "gemini"`, and a Gemini dependency of `configured` or `not-configured`. This describes local configuration only; it does not validate the key with Google.

## Account verification

Send `GET /api/v1/me` with `Authorization: Bearer <access-token>`. The Worker calls the configured Supabase project's `/auth/v1/user` endpoint with the publishable key and caller's token. It requires a non-anonymous authenticated user. A successful response contains only the verified account fields.

```json
{ "user": { "id": "fd7317a4-d6e5-4db4-b69d-fb6756947780", "email": "user@example.test" } }
```

A missing email is represented by `null`. The response has `Cache-Control: no-store`. The account and conversation routes permit the `Authorization` request header in CORS preflight. It uses the same exact browser origin allowlist as chat. A health status of `supabase: configured` only indicates that the URL and publishable key have the expected format.

| Status | Error | Meaning |
| --- | --- | --- |
| 401 | `AUTH_REQUIRED` | Missing, invalid or rejected token. Includes a Bearer challenge. |
| 403 | `ACCOUNT_RESTRICTED` | The verified account is outside the owner-only deployment. |
| 503 | `AUTH_NOT_CONFIGURED` | Missing or invalid Worker project settings. |
| 503 | `AUTH_UNAVAILABLE` | Supabase unavailable, response invalid or verification exceeded five seconds. |
| 408 | `REQUEST_CANCELLED` | Client cancelled the request. |

## Conversation history

All account endpoints require a verified Supabase bearer token. The hosted entry also requires the configured owner ID. Responses use `Cache-Control: no-store`.

| Method | Path | Successful result |
| --- | --- | --- |
| GET | `/conversations` | `200` with `conversations` (up to 25 summaries, newest first) and nullable `nextCursor`. For the next page, send both `beforeTime` and `beforeId` using the cursor’s exact `updatedAt` and `id`. |
| GET | `/conversations/:id/messages` | `200` with `conversation`, up to 20 complete `turns` in chronological order and nullable `nextBefore`. Send `?before=<nextBefore>` for older pairs. |
| POST | `/conversations/:id/messages` | `200` with the committed turn, including on replay. The first successful turn creates the chat. |
| PATCH | `/conversations/:id` | Send `{"title":"Project notes"}` (1–120 characters). Returns `200` and the updated summary. |
| DELETE | `/conversations/:id` | `204` with no body. Deletes all messages in the conversation. |

A summary contains `id`, `title` and `updatedAt`. The client generates a fresh UUID for each conversation and a separate UUID for each prompt. The first prompt sets `create` to true. Later prompts set it to false. Retry the same request with the same IDs and content.

```json
{
  "clientRequestId": "e9c9b8cb-0959-4c05-b025-60dead90dd91",
  "content": "What does this project do?",
  "create": true
}
```

A committed turn has `id` (the request ID), `sequence` (user message position), `content`, `response` and `truncated`. The Worker loads recent history and generates the assistant text. Extra fields, including user IDs, supplied history, roles or responses, return `400`. The request limit is 16 KiB and the prompt limit is 4,000 characters.

A missing or invalid session returns `401`. Foreign and unknown conversations both return `404`. Reusing a committed request ID with different content or appending against stale context returns `409 HISTORY_CONFLICT`. A missing write key or unavailable database returns `503 HISTORY_UNAVAILABLE`. A disabled provider returns `503 CHAT_UNAVAILABLE` for new generation. A failed or interrupted request may be retried with the same ID. Concurrent generation is possible before either attempt commits.

## Runtime discovery

The frontend reads `GET /api/v1/runtime` before enabling send actions. A hosted response in a region using Workers AI looks like this.

```json
{
  "mode": "mock", "model": "adaptiveai-mock-v1", "available": true, "trial": true,
  "account": { "mode": "workers-ai", "model": "@cf/openai/gpt-oss-20b", "available": true }
}
```

The top-level mode describes the original guest endpoint. When `trial` is true the interface opens the live visitor workspace first. The separate `account` field identifies the server-selected provider for signed-in conversations. For Gemini it contains `mode: "gemini"` and `model: "gemini-3.5-flash-lite"`. Readiness checks configuration only.

## Hosted requests

- `POST /trial/chat` uses the same JSON input as the local chat example below. It accepts a UUID, prompt and bounded completed history. The reply uses `mode: "workers-ai"`, `model: "@cf/openai/gpt-oss-20b"`, a request ID, a client request ID, an assistant message and finish reason. No transcript is written.
- Hosted account sends extend the earlier saved message example with exactly one provider confirmation, `"acceptGemini": true` or `"acceptWorkersAI": true`. A missing confirmation, wrong provider or unverified email returns 403.
- The Worker returns 429 for per-user, project or burst limits and 503 if it cannot verify quota. Repeating a spent request without a committed response returns 409. [Hosted chat](hosted-chat.md) documents the two independent budgets.

## Implemented mock chat exchange

```http
POST /api/v1/demo/chat
Content-Type: application/json

{
  "clientRequestId": "00000000-0000-4000-8000-000000000001",
  "content": "How does memory work?",
  "scenario": "reply"
}
```

```json
{
  "requestId": "00000000-0000-4000-8000-000000000002",
  "clientRequestId": "00000000-0000-4000-8000-000000000001",
  "mode": "mock",
  "model": "adaptiveai-mock-v1",
  "message": {
    "id": "mock-00000000-0000-4000-8000-000000000001",
    "role": "assistant",
    "content": "An illustrative scripted response."
  }
}
```

The response example illustrates the envelope, not an AI-generated or evaluated answer. Successful calls return `200`. The server-generated `requestId` identifies this HTTP attempt; `clientRequestId` identifies the user action and is reused on retry. Stable mock output does not provide durable server-side idempotency or storage.

The request must be a JSON object containing only `clientRequestId`, `content`, and optional `scenario`. A client request ID must be a UUID. Content is trimmed and must be 1–4,000 characters, measured as JavaScript UTF-16 code units. The Worker reads at most 16 KiB of request bytes, including requests without a `Content-Length` header. Malformed JSON, unsupported fields, invalid scenarios, and wrong value types are rejected at runtime. TypeScript types alone cannot establish that a network request is valid.

`scenario` defaults to `reply`, and the interface always uses that normal response path. `reply` produces a short delayed deterministic response; `slow` waits longer so cancellation can be exercised; `error` returns `503` with code `DEMO_FAILURE`. The browser tests override the outgoing scenario when they need failure or delay coverage; these development controls are not visible in the interface. They belong only to the mock endpoint and must not become parameters that clients can use to control real provider behavior.

The endpoint does not authenticate a bearer identity or accept conversation ownership assertions, model selection, system prompts, or transcripts. The browser retains its own session conversation display, while the Worker sees only this one message. Unknown body fields are rejected. The route is enabled only by the literal configuration value `DEMO_ENABLED="true"`; the committed default is disabled and the local development script opts in explicitly. Copying future provider keys into an environment does not turn the mock provider into Gemini.

Implemented demo failures use the shared `{ "error": { "code", "message", "requestId" } }` envelope:

| Status | Code | Meaning |
| --- | --- | --- |
| `400` | `INVALID_REQUEST` / `INVALID_JSON` | Invalid body shape, values, JSON, or UTF-8. |
| `403` | `ORIGIN_NOT_ALLOWED` | Browser origin is not in the exact allowlist. |
| `408` | `REQUEST_CANCELLED` | The Worker observed an aborted request; browser cancellation usually rejects fetch locally first. |
| `413` | `BODY_TOO_LARGE` | Body exceeds 16 KiB. |
| `415` | `UNSUPPORTED_MEDIA_TYPE` | Content type or declared charset is unsupported. |
| `503` | `DEMO_DISABLED` / `DEMO_FAILURE` | Demo is disabled or the simulated error scenario was selected. |

For allowed browser origins, CORS permits POST and the `Content-Type` request header on this route. Health supports GET/HEAD. Both provide OPTIONS preflight handling for their own supported methods. Responses are uncached. A cancelled fetch is shown as cancelled in the interface, not as a completed empty answer. The browser guards against late responses and leaves an explicit retry action.

## Implemented local Gemini exchange

This endpoint exists only in `apps/api/src/local.ts`, selected by the local development command. The normal deployment entry returns `404` for it. The local handler rejects a non-loopback request host, rejects non-loopback browser origins, and then applies the exact configured origin allowlist. These checks limit a development interface; they do not establish user identity.

```http
POST /api/v1/local/chat
Content-Type: application/json

{
  "clientRequestId": "00000000-0000-4000-8000-000000000001",
  "content": "Which frontend did I choose?",
  "history": [
    { "role": "user", "content": "I chose React." },
    { "role": "assistant", "content": "We can use React for the frontend." }
  ]
}
```

```json
{
  "requestId": "00000000-0000-4000-8000-000000000002",
  "clientRequestId": "00000000-0000-4000-8000-000000000001",
  "mode": "gemini",
  "model": "gemini-3.5-flash-lite",
  "message": {
    "id": "gemini-00000000-0000-4000-8000-000000000001",
    "role": "assistant",
    "content": "An illustrative answer using the supplied context."
  },
  "finishReason": "stop"
}
```

The example is illustrative, not a recorded live result. `history` is required, with an empty array for the first turn. Only `clientRequestId`, `content`, and `history` are accepted. The current message is trimmed and bounded to 4,000 UTF-16 code units. History contains at most 12 messages in complete alternating user/assistant pairs, with at most 24,000 code units total; user messages are capped at 4,000 and assistant messages at 8,000. The independent wire-body limit is 128 KiB. System roles, model overrides, unknown fields, and malformed JSON are rejected.

History is untrusted browser context. It is not proof that an assistant generated a past message, a stored conversation, or approved memory. The frontend selects only completed pairs preceding the requested turn and never adds another conversation's messages. Failed, cancelled, pending, and later turns are excluded. The authenticated conversation API loads canonical history from PostgreSQL.

The adapter sends one request to the fixed Gemini endpoint, with a server-owned system instruction, a 1,024-token output cap, and a 20-second deadline. It accepts exactly one response candidate, bounds upstream JSON to 64 KiB, and caps accepted answer text at 8,000 code units. A normal completion returns `finishReason: "stop"`; an accepted token-limited partial answer returns `"length"`, which the interface labels. Blocked, empty, malformed, or oversized results return errors instead of invented successful answers.

The local limiter permits one active call, six starts in a rolling minute, and thirty starts in a rolling hour per Worker process. Accepted starts remain counted after failure/cancellation. Restarting the process clears these limits. They are development safeguards, not durable project-wide quotas or a claim about Google's allowance. The adapter performs no automatic retries. Reusing `clientRequestId` on an explicit retry correlates the turn but can create a new provider call and a different answer; no durable idempotency is implemented.

Local errors use the same safe error envelope:

| Status | Code | Meaning |
| --- | --- | --- |
| `403` | `LOCAL_ONLY` | Host or browser origin is outside loopback. |
| `429` | `LOCAL_BUSY` / `LOCAL_RATE_LIMITED` | Process-local concurrency or start limit reached. |
| `429` | `PROVIDER_RATE_LIMITED` | Google rejected the request for quota/rate limits. |
| `503` | `GEMINI_NOT_CONFIGURED` / `PROVIDER_AUTH_ERROR` | Local configuration is missing/invalid or Google rejected authentication. |
| `503` | `PROVIDER_UNAVAILABLE` | Provider/network failure. |
| `504` | `PROVIDER_TIMEOUT` | Provider deadline elapsed. |
| `422` | `PROVIDER_BLOCKED` | Provider declined the request or response. |
| `502` | `PROVIDER_EMPTY` / `PROVIDER_INVALID_RESPONSE` / `PROVIDER_RESPONSE_TOO_LARGE` | No usable, valid, bounded text response. |

The existing request-validation, body-size, content-type, CORS, method, and cancellation errors also apply. Provider error bodies are not forwarded to the browser. Neither the server nor client silently falls back to a scripted answer.

## Planned endpoint inventory

All routes below require a verified Supabase bearer token except the public synthetic evaluation summary, if explicitly enabled later. IDs are UUIDs. An object outside the caller's scope returns `404` to avoid revealing its existence.

| Method | Path | Purpose / successful response |
| --- | --- | --- |
| PATCH | `/me/settings` | `200` update memory opt-in and other allowlisted preferences. |
| GET | `/me/export` | `200` bounded export of the caller's records, with cursor for larger exports. |
| DELETE | `/me` | `202` start idempotent account/data deletion; invalidate access and remove derived data. |
| GET | `/requests/:id` | `200` inspect an owned generation request after timeout/disconnection. |
| POST | `/messages/:id/feedback` | `201` submit rating and optional correction for an owned assistant message. |
| GET | `/feedback` | `200` list the caller's submissions and review decisions. |
| POST | `/feedback/:id/confirm-preference` | `200` confirm a personal preference; never factual approval. |
| DELETE | `/feedback/:id` | `204` withdraw feedback and revoke its derived memory. |
| GET | `/memories` | `200` inspect own active/pending memory metadata, text, and provenance. |
| POST | `/memories/search` | `200` retrieve own active memories for bounded query text. |
| DELETE | `/memories/:id` | `204` forget a memory and its embedding. |
| GET | `/evaluations/runs` | `200` list visible evaluation run metadata. |
| GET | `/evaluations/runs/:id` | `200` permitted aggregate results and publishable case details. |
| POST | `/admin/feedback/:id/review` | `200` operator-only factual review; reason/evidence and audit record required. |
| POST | `/admin/evaluations/runs` | `202` operator-only bounded evaluation job; budgeted and idempotent. |

The dashboard does not grant access to other users' conversations. Public evaluation results, if added, are an explicit projection of synthetic/publishable data. Evaluation jobs are initiated by an authenticated operator or controlled CI identity, not any signed-in visitor.

## Proposed conventions for future endpoints

The [current history API](#conversation-history) uses explicit page cursors and a request UUID in the body. The conventions below apply to the proposed production design.

Send `Authorization: Bearer <access-token>` and `Content-Type: application/json`. Mutating requests that can create work use `Idempotency-Key: <UUID>`. The Worker rejects client-supplied `user_id`, assistant roles, validation status, model overrides, and other unexpected privileged fields. It derives ownership from verified claims.

Initial limits, to be validated against provider quotas before launch:

- JSON body: at most 16 KiB, enforced while reading, not just from `Content-Length`.
- User message: 1–4,000 characters after trimming; correction: at most 4,000; title: 1–120.
- Pagination: `limit` defaults to 20 and has a maximum of 100. Opaque cursor encodes an endpoint's sort boundary: `(updated_at, id)` for conversations, `(created_at, id)` for feedback, and `sequence` for messages. A cursor never grants tenant authority. Concurrent conversation updates may move a summary to the first page; clients de-duplicate by ID.
- Memory retrieval: at most 5 matches; server owns similarity threshold, embedding configuration, and context budget. Return no raw vectors.
- Generation: one active request per conversation initially; output capped and context bounded server-side. Start with a 25-second provider deadline and tune using measured latency.
- Quotas: deployment configuration sets per-user and shared project request/token budgets after checking AI Studio. Do not invent a universal free-tier allowance.

Collection response:

```json
{
  "data": [{ "id": "00000000-0000-4000-8000-000000000001", "title": "Project ideas" }],
  "nextCursor": null
}
```

## Planned chat exchange

```http
POST /api/v1/conversations/:id/messages
Authorization: Bearer <access-token>
Idempotency-Key: <new UUID for this user action>
Content-Type: application/json

{"content":"Which frontend stack did I choose?"}
```

```json
{
  "requestId": "00000000-0000-4000-8000-000000000002",
  "status": "completed",
  "userMessage": { "id": "00000000-0000-4000-8000-000000000003", "role": "user", "content": "Which frontend stack did I choose?" },
  "assistantMessage": { "id": "00000000-0000-4000-8000-000000000004", "role": "assistant", "content": "You chose React, TypeScript, and Tailwind CSS." },
  "memorySources": [{ "id": "00000000-0000-4000-8000-000000000005", "revision": 1 }]
}
```

This is an illustrative contract, not a measured or generated answer. `memorySources` refers only to records the caller may inspect. The browser does not submit an arbitrary full transcript or system prompt; the Worker loads canonical history.

The server scopes idempotency by owner, operation, and key and stores a request payload hash. A completed retry returns the stored result with `200`; a request still running returns `202` with its request ID and `Location` status URL. A changed payload under the same key returns `409`. Initial synchronous completion returns `201`.

The status resource distinguishes `pending`, `completed`, `failed`, and `unknown` provider outcome. Internal jobs in `reserved` or `running` map to public `pending`; terminal states keep their names. A client that loses a response checks status before sending a new generation. A second concurrent action in the same conversation returns `409`. The server must reconcile abandoned reservations; no automatic retry is allowed to create duplicate visible messages or unbounded upstream calls. See [database.md](database.md) for transaction boundaries and request-state storage.

## Planned feedback exchange

```json
{
  "rating": "down",
  "correction": "Cloudflare Pages can serve a static frontend.",
  "kind": "factual",
  "evidence": "https://developers.cloudflare.com/pages/"
}
```

`rating` is `up` or `down`, mapped to database values `1` or `-1`; `kind` is `preference` or `factual` when a correction is supplied. A correction-only submission may omit `rating`. API fields `correction`, `kind`, and `evidence` map to database fields `correction_text`, `correction_kind`, and `source_url`. The response contains a submission ID and review state (`submitted`, `needs_review`, `approved`, `rejected`, `withdrawn`, or `revoked`), never automatic factual approval. Evidence URLs are treated as untrusted text; accepting one does not authorize the Worker to fetch arbitrary internal or private URLs. A factual review checks that the evidence supports the specific claim. A preference confirmation can only confirm the caller's own preference submission.

Embedding happens after approval. Failure to embed leaves the approved revision unavailable for retrieval until a bounded retry succeeds. Editing a correction creates a new submission/revision rather than mutating an active memory in place.

## Errors and transport

Planned error envelope:

```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "The request allowance has been reached.",
    "requestId": "00000000-0000-4000-8000-000000000002"
  }
}
```

Use `400` for invalid input, `401` for missing/invalid identity, `403` for a denied operator action, `404` for absent/inaccessible resources, `405` for unsupported methods, `409` for idempotency/state conflict, `413` for oversized bodies, `415` for unsupported content type, `429` for quota exhaustion, `502` for upstream failure, `503` for an unavailable dependency, and `504` for an upstream deadline. Rate-limit responses include `Retry-After` when a reset time is known. Do not expose SQL, provider response bodies, stack traces, or credentials.

Private responses use `Cache-Control: no-store`. CORS matches exact configured origins and permits only needed methods/headers; arbitrary preview subdomains are not implicitly trusted. Bearer tokens, not browser origin checks, authorize requests. HTTPS is mandatory outside local development. Provider failures and blocked responses have explicit user-visible states; the API never manufactures a successful answer.
