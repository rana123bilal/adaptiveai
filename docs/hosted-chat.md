# Hosted chat

[Try AdaptiveAI](https://adaptiveai.pages.dev/) in a private browser window. Choose **Live AI** and ask “Why does a database index speed up reads?” Then ask “What does it cost on writes?” The second answer can use the first exchange. No email, API key or installation is required. **Demo** is available for exploring the interface without using model quota.

## Which path runs?

| Who | Provider | History | Limits |
| --- | --- | --- | --- |
| Live visitor | [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/models/gpt-oss-20b/) running GPT-OSS-20B | Temporary browser state | 5 attempts per IP per UTC day, 50 across all visitors per UTC day, 3 starts per rolling minute across visitors |
| Demo visitor | Scripted response | Temporary browser state | Uses no model quota |
| Verified owner | Gemini in eligible countries, Workers AI elsewhere | Supabase PostgreSQL | 5 attempts a day, shared account pool of 50 per day, 3 starts per rolling minute. Account days follow Pacific time. |

The browser asks for the runtime before sending anything. The Worker selects the account provider from Cloudflare country metadata, the configured country list and the provider settings. It checks every request. It will never forward a failed prompt to another provider. A changed provider needs new consent. Account quotas and public trial quotas are independent. Standard hosting limits and the AI providers’ own limits still apply.

## Visitor privacy and abuse controls

The trial requires a permitted browser origin and rejects bearer credentials. The Worker uses the connection IP to compute a daily HMAC tag. Supabase receives this tag and a request UUID through a narrowly scoped reservation function. It never receives visitor chat text or a raw IP from the application. The first valid reservation of a new UTC day removes the previous day’s tags. Only the last three start times are needed across midnight. A shared IP can share one limit. Changing networks can change the tag, so a separate total budget protects the deployment.

The Worker sends the current prompt and at most 4,000 characters of recent paired messages to Workers AI. Output is capped at 768 model tokens, including reasoning. Only the final answer is returned. The trial has no account, saved transcript or recovery of an interrupted response. Reloading clears guest chats. Avoid sharing sensitive data. Infrastructure traffic metadata is subject to the provider’s [data practices](https://developers.cloudflare.com/workers-ai/platform/data-usage/).

## Account privacy

Registration is closed. Email links sign in the existing owner through Supabase Auth. The hosted Worker checks the verified subject against one private UUID on every account route. A confirmed email and consent to the selected provider are required to generate. The browser sends the prompt and a request UUID. The Worker obtains prior messages from the owner’s conversation and saves the completed exchange. See [history](history.md).

The history lookup precedes charging. A saved answer can be recovered without a second model call. Quota reservations are serialized in short database transactions and commit before external inference. Once reserved, the request ID remains spent even after a timeout, cancellation or upstream error. A new attempt needs a new request ID. Account reservation records contain a user ID, request ID and day until account deletion. Anonymous project totals survive account deletion.

## Operating the free deployment

- Review [Gemini availability](https://ai.google.dev/gemini-api/docs/available-regions), [terms](https://ai.google.dev/gemini-api/terms) and [pricing](https://ai.google.dev/gemini-api/docs/pricing) before changing the country list. The free Gemini path excludes the EEA, UK and Switzerland. It is only for eligible adult professional use. Unpaid prompts and responses can be used to improve Google products and reviewed by people. Never submit personal, confidential or sensitive content.
- The [Workers AI free allocation](https://developers.cloudflare.com/workers-ai/platform/pricing/) is shared across the account. A message count cannot guarantee a particular token cost. Keep the account on the free plan for a hard provider ceiling. If inference becomes unavailable, visitors can still select the scripted demo.
- [Deployment setup](setup.md#publishing-hosted-chat) covers database migrations, the Worker binding and secret storage. Never put keys in the browser or a CI log. Keep the owner UUID out of client code and public configuration.
- To disable the public trial, set `TRIAL_ENABLED` to `false`. To stop all hosted inference, also set `HOSTED_GEMINI_ENABLED` to `false` and remove the AI binding. Keep `DEMO_ENABLED` on for scripted chat.
- The app uses quota and identity checks. Watch the shared budget and add bot screening if availability suffers. No cross-chat retrieval, feedback learning or model training runs in this release.
