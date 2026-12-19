import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test('the frontend dev server cannot serve files from the Worker workspace', async ({ request }) => {
  // Use checked-in fixtures so a regression can never put a real secret into a test trace.
  for (const name of ['.dev.vars.example', 'wrangler.jsonc']) {
    const path = resolve('apps/api', name).replaceAll('\\', '/');
    const response = await request.get(`/@fs/${encodeURI(path)}`);
    expect(response.status()).toBe(403);
  }
});
