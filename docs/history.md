# Step 4 — Private conversation history

Sign in and send a message. The first successful reply creates a conversation. Reloading opens the most recently updated conversation. Use the sidebar to switch, rename, load older conversations or delete one. Deleting a conversation requires confirmation. Guest messages, unsent drafts, failed requests and cancelled attempts are never intentionally saved. A server commit can finish before a cancellation reaches the Worker.

## Install on a new Supabase project

1. Configure [email authentication](step-4.md) on PostgreSQL 15 or newer. Keep the Supabase Data API enabled for `public` only among the application schemas. Leave `private` and `history_internal` unexposed.
2. Run `npm run history:setup` from the repository root. This local command adds a random `HISTORY_WRITE_KEY` to the ignored `apps/api/.dev.vars` if missing. It reuses an existing key and writes `supabase/.temp/history-setup.sql`. It never connects to a database.
3. Review the generated SQL and run it **once** in the target project's SQL Editor. It wraps the [migration](../supabase/migrations/20261219000000_conversation_history.sql) and the key digest in a single transaction. Do not separately apply the same migration. If you already applied the raw migration via CLI, apply only the generated configuration insert and schema reload, after checking that the configuration table is empty.
4. Restart `npm run dev` for scripted chat or `npm run dev:gemini` for local Gemini chat. A missing migration or invalid write key produces a visible error. The app does not silently send an account conversation to a guest endpoint.
5. For a hosted release, provision the matching `HISTORY_WRITE_KEY` through the Cloudflare Worker secret store before deploying. Only a SHA-256 digest of the random key belongs in SQL. Never put the key in Pages, a `VITE_` variable, the repository or a workflow log. Keep development and production databases and keys separate when opening access to other users.

The same account can use different browsers. Sign-out clears local state, including the active draft, while committed conversations remain in the database. Reload to see edits from a different browser. There is no live synchronization of message contents.

## Follow one message

1. The browser sends the prompt, a stable request UUID and the creation flag to the [conversation endpoint](api.md#conversation-history). It sends neither a user ID nor an assistant transcript.
2. The Worker verifies the bearer token through Supabase Auth. It passes the same user token to PostgreSQL via PostgREST. Owner-only policies use `auth.uid()`. Anonymous users and direct table writes are denied.
3. `history_prepare` checks the owner, the Worker key and request identity. A committed retry returns the saved pair. For a new prompt, the Worker selects at most six recent pairs and 24,000 characters from this conversation. The default Worker uses a scripted reply. Local Gemini sends bounded context to Google. The [hosted entry](hosted-chat.md) checks consent and reserves budget before using its region-selected provider.
4. `history_append` checks ownership and the previous sequence again, then saves both messages atomically. A stale answer fails with a conflict. The browser only marks a turn complete after the database confirms it.
5. A lost confirmation can be retried with the same request ID. In local development concurrent attempts can both reach the provider. The hosted quota function permits one generation attempt per account request ID. This does not provide exactly-once billing or durable request scheduling.

The database exposes owner-scoped reads and narrowly defined operations. The two generation operations also require a Worker-only capability via [PostgREST request headers](https://docs.postgrest.org/en/stable/references/transactions.html#request-headers-cookies-and-jwt-claims). This key cannot select another account or act as a Supabase administrator. Public functions use invoker privileges. Privileged implementations use an empty search path and explicit ownership checks in an unexposed schema. See [Supabase row security](https://supabase.com/docs/guides/database/postgres/row-level-security).

## Deletion and verification

Deleting a conversation removes its messages. Only the owner and deleted conversation UUIDs remain in a private table until account deletion, so a delayed retry cannot recreate the chat. The marker contains no text, model output or title. Live row deletion is separate from database backup and provider retention.

- `npm run check` runs the real migration on disposable PostgreSQL via PGlite. Tests use two simulated Supabase users to check grants, RLS, retries, conflicts, pagination and cascade deletion. The integration test connects the browser client and Worker to those SQL functions with a simulated HTTP gateway.
- `npm run test:e2e` exercises the browser UI with synthetic email and history responses. No real user credentials are needed.
- For a hosted smoke test, create a synthetic chat, reload, continue it and check the sidebar. Verify another account sees only its own chats. Use a disposable project for destructive tests.
