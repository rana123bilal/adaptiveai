# Step 4 — Email sign-in

Supabase Auth handles identity. The browser requests a one-time email link, and the Worker decides whether a session can access the account endpoint. Guest chat stays available without an account. Set up [private history](history.md) to use signed-in chat.

## Follow one sign-in

1. The existing owner opens **Sign in**, enters their email and selects **Send sign-in link**. The app calls [signInWithOtp](https://supabase.com/docs/reference/javascript/auth-signinwithotp) with `shouldCreateUser: false`. Visitors use [Live AI](hosted-chat.md) without an account.
2. Open that link in the **same browser profile** that requested it. Another tab is fine. Supabase verifies the link and redirects to `/auth/callback`. The app clears the return URL and exchanges its one-time code with the browser's locally stored verifier. This is the [PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow). A copied code alone cannot complete it in another browser.
3. The SDK manages session storage and renewal. The app asks the Worker for [GET /api/v1/me](api.md#account-verification) with the access token. The Worker checks it against the configured project's Auth service. Only the verified ID and email reach the account menu.
4. The app restores and rechecks the session on reload. It preserves the chat during a successful token refresh for the same account. Changing users or signing out clears the local workspace, drafts and pending requests. Committed conversations stay in PostgreSQL. **Sign out** ends this browser's session, including other tabs sharing its storage. Other devices keep their own sessions.

## Configure a hosted Supabase project

- Under **Authentication → Sign In / Providers**, enable email and email confirmation. Provision one verified owner before closing new registrations. Leave anonymous sign-ins disabled. The hosted Worker also enforces the owner UUID.
- Under **URL Configuration**, set the Site URL to the production Pages origin. Allow the exact return URLs below, replacing the example production domain for your deployment. Avoid wildcard preview URLs.
- Under **Project Settings → API Keys**, find the publishable key. Use the same project URL and publishable key in both workspaces. No secret key, service role, database password or OAuth client is needed.
- The [built-in mail service](https://supabase.com/docs/guides/auth/auth-smtp) delivers only to project team members and has a low sending limit. Use a team address for development. Configure custom SMTP and verify delivery to a non-team test account before opening registration to visitors. Keep SMTP credentials in Supabase.

```text
https://adaptiveai.pages.dev/auth/callback
http://localhost:5173/auth/callback
http://127.0.0.1:5173/auth/callback
```

Add the following to the ignored local files, preserving any existing Gemini configuration. Replace both placeholders. Restart the dev servers after changes.

```dotenv
# apps/web/.env.local
VITE_SUPABASE_URL=https://yourproject.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_yourkey

# apps/api/.dev.vars
SUPABASE_URL=https://yourproject.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_yourkey
```

Run `npm run dev` for scripted chat or `npm run dev:gemini` with a local Gemini key. With no Supabase settings, guest chat still works and the sign-in button stays hidden. See [deployment settings](setup.md#publishing-hosted-chat) for Pages and Workers.

## Verify the boundary

- Open the app signed out and request `/api/v1/me`. Expect `401 AUTH_REQUIRED`. The health endpoint only reports configuration status.
- Sign in using a team address. Check the email in the account menu, reload and reopen the menu. Start a test chat, open a second tab and sign out there. Confirm both tabs return to guest mode and the first chat disappears.
- A rejected session clears locally. A verification outage shows **Retry** and **Sign out**. The UI never trusts a cached email as proof of identity. Never share links, authorization headers or session data in logs or bug reports.
- `npm run check` exercises the Worker and browser session logic with synthetic responses. `npm run test:e2e` exercises the real browser SDK on isolated servers with intercepted email and verification requests. These tests send no email.

Sign-in needs no application tables. The signed-in chat workspace requires the [history migration and Worker key](history.md).
