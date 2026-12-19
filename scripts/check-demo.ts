import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

function required(name: string): string {
  const value = process.env[name];
  assert(value, `Missing ${name}.`);
  return value;
}

const project = required('PAGES_PROJECT');
const pages = required('PAGES_ORIGIN');
const worker = required('WORKER_ORIGIN');
assert(/^[a-z0-9][a-z0-9-]{0,62}$/.test(project), 'Set the Pages project name.');
assert(
  /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.pages\.dev$/.test(pages),
  'Set the exact production Pages origin.',
);
assert(
  /^https:\/\/adaptiveai-api\.[a-z0-9][a-z0-9-]{0,62}\.workers\.dev$/.test(worker),
  'Set the exact adaptiveai-api Worker origin.',
);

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
  const model = 'adaptiveai-mock-v1';
  assert.deepEqual(await (await api('runtime')).json(), { mode: 'mock', model, available: true });
  await api('runtime', 403, { headers: { Origin: 'https://untrusted.invalid' } });
  await api('local/chat', 404, { method: 'POST' });
  const options = await api('demo/chat', 204, {
    method: 'OPTIONS',
    headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
  });
  assert.match(options.headers.get('access-control-allow-methods') ?? '', /\bPOST\b/);
  assert.match(options.headers.get('access-control-allow-headers') ?? '', /\bcontent-type\b/i);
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
