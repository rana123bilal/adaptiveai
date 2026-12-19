import type { ChatRuntimeResponse, SaveMessageRequest } from '@adaptiveai/shared';
import { expect, type Page, test } from '@playwright/test';
import { accessToken, account, followLink, mockAccount } from './account';
import { assistantMessages, sendMessage, userMessages } from './chat';

const hosted: ChatRuntimeResponse = {
  mode: 'mock',
  model: 'adaptiveai-mock-v1',
  available: true,
  account: { mode: 'gemini', model: 'gemini-3.5-flash-lite', available: true },
};
const messages = '**/api/v1/conversations/*/messages';
const consent = (page: Page) => page.getByRole('dialog', { name: 'Before you use Gemini' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function approve(page: Page) {
  const confirm = button(page, 'Agree and send');
  await expect(confirm).toBeDisabled();
  await consent(page)
    .getByRole('checkbox', { name: /at least 18.*professional/ })
    .check();
  await expect(confirm).toBeDisabled();
  await consent(page)
    .getByRole('checkbox', { name: /personal, sensitive and confidential/ })
    .check();
  await confirm.click();
}

test.beforeEach(async ({ context, baseURL }) => {
  await mockAccount(context, baseURL);
  await context.route('**/api/v1/runtime', (route) => route.fulfill({ json: hosted }));
  await context.route('**/api/v1/conversations', (route) =>
    route.fulfill({ json: { conversations: [], nextCursor: null } }),
  );
});

test('hosted guests use the scripted route without Gemini consent or account credentials', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByText('Demo replies · Chats clear on refresh.')).toBeVisible();
  const request = page.waitForRequest('**/api/v1/demo/chat');
  await sendMessage(page, 'Hello');
  const demo = await request;
  expect(demo.headers().authorization).toBeUndefined();
  expect(demo.postDataJSON()).toEqual({ content: 'Hello', clientRequestId: expect.any(String) });
  await expect(assistantMessages(page)).toHaveCount(1);
  await expect(consent(page)).toHaveCount(0);
});

test('signed-in sends require explicit approval once per workspace and preserve cancelled drafts', async ({
  page,
}, info) => {
  const requests: SaveMessageRequest[] = [];
  await page.route('**/api/v1/runtime', (route) => route.fulfill({ json: { ...hosted, available: false } }));
  await page.route(messages, (route) => {
    expect(route.request().headers().authorization).toBe(`Bearer ${accessToken}`);
    const input: SaveMessageRequest = route.request().postDataJSON();
    requests.push(input);
    return route.fulfill({
      json: {
        id: input.clientRequestId,
        sequence: requests.length * 2 - 1,
        content: input.content,
        response: 'Synthetic account reply',
        truncated: false,
      },
    });
  });
  await followLink(page);
  await expect(account(page)).toBeVisible();
  await expect(page.getByText(/Gemini · 5 sends per day/)).toBeVisible();
  const composer = page.getByRole('textbox', { name: 'Message AdaptiveAI' });
  await composer.fill('Draft a project plan');
  await composer.press('Enter');
  await expect(consent(page)).toContainText('Human reviewers');
  await expect(consent(page)).toContainText('Failed attempts count');
  await page.screenshot({ path: info.outputPath('gemini-consent.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(composer).toHaveValue('Draft a project plan');
  await expect(userMessages(page)).toHaveCount(0);
  expect(requests).toHaveLength(0);

  await button(page, 'Send message').click();
  await approve(page);
  await expect(assistantMessages(page)).toHaveCount(1);
  await sendMessage(page, 'Summarize it');
  await expect(assistantMessages(page)).toHaveCount(2);
  expect(requests).toEqual([
    {
      clientRequestId: expect.any(String),
      content: 'Draft a project plan',
      create: true,
      acceptGemini: true,
    },
    { clientRequestId: expect.any(String), content: 'Summarize it', create: false, acceptGemini: true },
  ]);
  await page.reload();
  await expect(account(page)).toBeVisible();
  await button(page, 'Memory').click();
  await expect(consent(page)).toBeVisible();
  await button(page, 'Cancel').click();
  expect(requests).toHaveLength(2);
});

test('a consent challenge reopens the dialog on retry, and spent attempts cannot loop', async ({ page }) => {
  const attempts: SaveMessageRequest[] = [];
  await page.route(messages, (route) => {
    attempts.push(route.request().postDataJSON());
    const code = attempts.length === 1 ? 'GEMINI_CONSENT_REQUIRED' : 'GENERATION_ALREADY_ATTEMPTED';
    return route.fulfill({
      status: attempts.length === 1 ? 403 : 409,
      json: { error: { code, message: 'private detail' } },
    });
  });
  await followLink(page);
  await expect(account(page)).toBeVisible();
  await button(page, 'Architecture').click();
  await approve(page);
  await expect(page.getByRole('alert')).toContainText('Review the Gemini disclosure');
  await button(page, 'Retry response').click();
  await expect(consent(page)).toBeVisible();
  expect(attempts).toHaveLength(1);
  await approve(page);
  await expect(page.getByRole('alert')).toContainText('Start a new chat');
  await expect(button(page, 'Retry response')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('private detail');
  await expect(userMessages(page)).toHaveCount(1);
  expect(attempts[1]).toEqual(attempts[0]);
});

for (const reason of ['region', 'configuration'] as const) {
  test(`unavailable account Gemini (${reason}) never falls back to the guest demo`, async ({ page }) => {
    let sends = 0;
    await page.route('**/api/v1/runtime', (route) =>
      route.fulfill({ json: { ...hosted, account: { ...hosted.account, available: false, reason } } }),
    );
    page.on('request', (request) => {
      if (/\/(chat|messages)$/.test(request.url()) && request.method() === 'POST') sends++;
    });
    await followLink(page);
    await expect(account(page)).toBeVisible();
    await expect(
      page.getByText(
        reason === 'region' ? /unavailable in your region/ : /unavailable for signed-in accounts/,
      ),
    ).toBeVisible();
    const composer = page.getByRole('textbox', { name: 'Message AdaptiveAI' });
    await composer.fill('Stay in the editor');
    await composer.press('Enter');
    await expect(button(page, 'Send message')).toBeDisabled();
    await expect(button(page, 'Memory')).toBeDisabled();
    await expect(button(page, 'Retry connection')).toBeVisible();
    await expect(userMessages(page)).toHaveCount(0);
    expect(sends).toBe(0);
  });
}

test('owner Workers AI uses Cloudflare consent and saved chat without guest or Google routing', async ({
  page,
}) => {
  await page.route('**/api/v1/runtime', (route) =>
    route.fulfill({
      json: {
        ...hosted,
        trial: true,
        account: { mode: 'workers-ai', model: '@cf/openai/gpt-oss-20b', available: true },
      },
    }),
  );
  const attempts: SaveMessageRequest[] = [];
  await page.route(messages, (route) => {
    expect(route.request().headers().authorization).toBe(`Bearer ${accessToken}`);
    const input: SaveMessageRequest = route.request().postDataJSON();
    attempts.push(input);
    return route.fulfill({
      json: {
        id: input.clientRequestId,
        sequence: 1,
        content: input.content,
        response: 'Owner reply',
        truncated: false,
      },
    });
  });
  await followLink(page);
  await expect(account(page)).toBeVisible();
  await expect(button(page, 'Live AI')).toHaveCount(0);
  await expect(page.getByText('Cloudflare Workers AI · 5 sends per day', { exact: false })).toBeVisible();
  await sendMessage(page, 'Owner question');
  const dialog = page.getByRole('dialog', { name: 'Before you use Cloudflare Workers AI' });
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toContainText(/Google|Gemini/);
  await expect(button(page, 'Agree and send')).toBeDisabled();
  expect(attempts).toHaveLength(0);
  await dialog.getByRole('checkbox', { name: /Cloudflare Workers AI/ }).check();
  await button(page, 'Agree and send').click();
  await expect(assistantMessages(page)).toContainText('Owner reply');
  expect(attempts).toEqual([
    { clientRequestId: expect.any(String), content: 'Owner question', create: true, acceptWorkersAI: true },
  ]);
});
