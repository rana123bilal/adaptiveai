import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
// Release preflight runs before npm ci, so import the dependency-free validator directly.
import { readSupabaseConfig } from '../packages/shared/src/supabase.ts';

function required(name: string): string {
  const value = process.env[name];
  assert(value, `Missing ${name}.`);
  return value;
}

const project = required('PAGES_PROJECT');
const pages = required('PAGES_ORIGIN');
const worker = required('WORKER_ORIGIN');
const supabase = required('SUPABASE_URL');
const publishableKey = required('SUPABASE_PUBLISHABLE_KEY');
assert(/^[a-z0-9][a-z0-9-]{0,62}$/.test(project), 'Set the Pages project name.');
assert(
  /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.pages\.dev$/.test(pages),
  'Set the exact production Pages origin.',
);
assert(
  /^https:\/\/adaptiveai-api\.[a-z0-9][a-z0-9-]{0,62}\.workers\.dev$/.test(worker),
  'Set the exact adaptiveai-api Worker origin.',
);
assert(readSupabaseConfig(supabase, publishableKey), 'Set the Supabase project origin and publishable key.');

interface RequestOptions {
  method?: 'GET' | 'POST' | 'OPTIONS';
  headers?: Record<string, string>;
  body?: string;
}

async function request(url: string, status = 200, options: RequestOptions = {}) {
  const { method = 'GET', headers } = options;
  const response = await fetch(url, {
    ...options,
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: { 'User-Agent': 'AdaptiveAI-deployment-check/1.0', ...headers },
  });
  assert.equal(
    response.status,
    status,
    `${method} ${new URL(url).hostname} returned HTTP ${response.status}, expected ${status}.`,
  );
  return response;
}

// Cloudflare can assign a Pages hostname different from the chosen project name.
async function preflight() {
  const {
    CLOUDFLARE_ACCOUNT_ID: id,
    CLOUDFLARE_WORKERS_API_TOKEN: workersToken,
    CLOUDFLARE_PAGES_API_TOKEN: pagesToken,
  } = process.env;
  assert(
    /^[a-f0-9]{32}$/i.test(id ?? '') && workersToken && pagesToken,
    'Set all three production Cloudflare secrets.',
  );
  async function lookup(path: string, token: string) {
    const response = await request(`https://api.cloudflare.com/client/v4/accounts/${id}/${path}`, 200, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const { success, result } = await response.json();
    assert(success && result?.subdomain, 'Cloudflare could not confirm the deployment target.');
    return result;
  }
  const account = await lookup('workers/subdomain', workersToken);
  assert.equal(worker, `https://adaptiveai-api.${account.subdomain}.workers.dev`);
  const site = await lookup(`pages/projects/${project}`, pagesToken);
  assert.equal(site.production_branch, 'main');
  assert.equal(pages, `https://${site.subdomain}`);
}

async function checkWorker() {
  async function api(path: string, status = 200, options: RequestOptions = {}) {
    const response = await request(`${worker}/api/v1/${path}`, status, {
      ...options,
      headers: { Origin: pages, ...options.headers },
    });
    assert.equal(response.headers.get('access-control-allow-origin'), status === 403 ? null : pages);
    return response;
  }
  const health = await (await api('health')).json();
  assert(health.status === 'ok' && health.service === 'adaptiveai-api' && health.mode === 'mock');
  assert.equal(health.stage, 'hosted-gemini');
  assert.equal(health.dependencies?.gemini, 'configured');
  assert.equal(health.dependencies?.supabase, 'configured');
  const signedOut = await api('me', 401);
  assert.equal(signedOut.headers.get('cache-control'), 'no-store');
  assert.equal(signedOut.headers.get('www-authenticate'), 'Bearer');
  assert.equal((await signedOut.json()).error?.code, 'AUTH_REQUIRED');
  const history = await api('conversations', 401);
  assert.equal(history.headers.get('cache-control'), 'no-store');
  assert.equal((await history.json()).error?.code, 'AUTH_REQUIRED');
  const mutation = await api('conversations/00000000-0000-4000-8000-000000000001/messages', 204, {
    method: 'OPTIONS',
    headers: {
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });
  assert.equal(mutation.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  const authOptions = await api('me', 204, {
    method: 'OPTIONS',
    headers: { 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' },
  });
  assert.equal(authOptions.headers.get('access-control-allow-methods'), 'GET, OPTIONS');
  assert.equal(authOptions.headers.get('access-control-allow-headers')?.toLowerCase(), 'authorization');
  await api('me', 403, { headers: { Origin: 'https://untrusted.invalid' } });
  const model = 'adaptiveai-mock-v1';
  const { account, trial, ...guest } = await (await api('runtime')).json();
  assert.deepEqual(guest, { mode: 'mock', model, available: true });
  assert.equal(trial, true);
  assert.equal(account.available, true);
  assert(
    (account.mode === 'gemini' && account.model === 'gemini-3.5-flash-lite') ||
      (account.mode === 'workers-ai' && account.model === '@cf/openai/gpt-oss-20b'),
  );
  // Exercise trial routing without spending a live request on every deployment.
  await api('trial/chat', 403, { method: 'POST', headers: { Origin: 'https://untrusted.invalid' } });
  await api('trial/chat', 400, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const privateRoute = await api('conversations/00000000-0000-4000-8000-000000000001/messages', 401, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientRequestId: crypto.randomUUID(), content: 'Test', create: true }),
  });
  assert.equal((await privateRoute.json()).error?.code, 'AUTH_REQUIRED');
  await api('runtime', 403, { headers: { Origin: 'https://untrusted.invalid' } });
  await api('local/chat', 404, { method: 'POST' });
  const options = await api('demo/chat', 204, {
    method: 'OPTIONS',
    headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
  });
  assert.match(options.headers.get('access-control-allow-methods') ?? '', /\bPOST\b/);
  assert.equal(options.headers.get('access-control-allow-headers')?.toLowerCase(), 'content-type');
  const clientRequestId = crypto.randomUUID();
  const response = await api('demo/chat', 200, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientRequestId, content: 'How does memory work?' }),
  });
  const reply = await response.json();
  assert(reply.mode === 'mock' && reply.model === model && reply.clientRequestId === clientRequestId);
  assert(reply.message?.role === 'assistant' && reply.message.content?.trim());
}

async function checkPages() {
  const html = await readFile('apps/web/dist/index.html', 'utf8');
  const entry = html.match(/src="(\/assets\/[\w.-]+\.js)"/)?.[1];
  assert(
    entry && (await (await request(pages)).text()).includes(entry),
    'Pages has not served this build yet.',
  );
  const script = await (await request(pages + entry)).text();
  assert(script.includes(worker), 'The published bundle is missing the configured Worker origin.');
  assert(
    script.includes(supabase) && script.includes(publishableKey),
    'The published app lacks its public Auth configuration.',
  );
}

const stage = process.argv[2];
if (stage === 'preflight') {
  await preflight();
} else {
  assert(stage === 'worker' || stage === 'pages', 'Choose preflight, worker or pages.');
  // Allow a short propagation window for new workers.dev and pages.dev deployments.
  for (let attempt = 1; ; attempt++) {
    try {
      await (stage === 'worker' ? checkWorker() : checkPages());
      break;
    } catch (error) {
      if (attempt === 5) throw error;
      await wait(4_000);
    }
  }
}
