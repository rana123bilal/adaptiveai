import type { ChatRuntimeResponse, GeminiChatRequest, TrialChatResponse } from '@adaptiveai/shared';
import { expect, type Page, test } from '@playwright/test';
import { assistantMessages, sendMessage, userMessages } from './chat';

const runtime: ChatRuntimeResponse = {
  mode: 'mock',
  model: 'adaptiveai-mock-v1',
  available: true,
  trial: true,
  account: { mode: 'workers-ai', model: '@cf/openai/gpt-oss-20b', available: true },
};
const trial = '**/api/v1/trial/chat';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

function reply(input: GeminiChatRequest, index: number): TrialChatResponse {
  return {
    requestId: crypto.randomUUID(),
    clientRequestId: input.clientRequestId,
    mode: 'workers-ai',
    model: '@cf/openai/gpt-oss-20b',
    message: {
      id: `workers-ai-${input.clientRequestId}`,
      role: 'assistant',
      content: `Live answer ${index}`,
    },
    finishReason: index === 2 ? 'length' : 'stop',
  };
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/runtime', (route) => route.fulfill({ json: runtime }));
});

test('visitors start in Live AI and switch modes without sharing drafts, replies or context', async ({
  page,
}, info) => {
  const requests: GeminiChatRequest[] = [];
  await page.route(trial, (route) => {
    const input: GeminiChatRequest = route.request().postDataJSON();
    expect(route.request().headers().authorization).toBeUndefined();
    requests.push(input);
    return route.fulfill({ json: reply(input, requests.length) });
  });
  await page.goto('/');
  await expect(button(page, 'Live AI')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(/No sign-up needed/)).toBeVisible();
  await expect(page.getByText(/5 sends per network/)).toBeVisible();
  await expect(page.getByText(/Cloudflare Workers AI processes/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('trial-welcome.png'), animations: 'disabled', scale: 'css' });
  await sendMessage(page, 'Explain closures');
  await expect(assistantMessages(page)).toContainText('Live answer 1');
  expect(requests[0]).toEqual({
    clientRequestId: expect.any(String),
    content: 'Explain closures',
    history: [],
  });

  const composer = page.getByRole('textbox', { name: 'Message AdaptiveAI' });
  await composer.fill('Give an example');
  await button(page, 'Demo').click();
  await expect(button(page, 'Demo')).toHaveAttribute('aria-pressed', 'true');
  await expect(userMessages(page)).toHaveCount(0);
  await expect(composer).toHaveValue('');
  await expect(page.getByText(/Scripted demo/)).toBeVisible();
  await button(page, 'Architecture').click();
  await expect(assistantMessages(page)).toHaveCount(1);
  expect(requests).toHaveLength(1);
  await composer.fill('Demo draft');

  await button(page, 'Live AI').click();
  await expect(composer).toHaveValue('Give an example');
  await expect(userMessages(page)).toHaveCount(1);
  await composer.press('Enter');
  await expect(assistantMessages(page)).toHaveCount(2);
  expect(requests[1]?.history).toEqual([
    { role: 'user', content: 'Explain closures' },
    { role: 'assistant', content: 'Live answer 1' },
  ]);
  await expect(page.getByText('Response reached the output limit.', { exact: true })).toBeVisible();
  await button(page, 'Demo').click();
  await expect(composer).toHaveValue('Demo draft');
  await page.reload();
  await expect(button(page, 'Live AI')).toHaveAttribute('aria-pressed', 'true');
  await expect(userMessages(page)).toHaveCount(0);
  await expect(composer).toHaveValue('');
});

test('trial limits leave the scripted demo available without silently switching', async ({ page }) => {
  let demos = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/api/v1/demo/chat')) demos++;
  });
  await page.route(trial, (route) =>
    route.fulfill({
      status: 429,
      json: { error: { code: 'USER_DAILY_LIMIT', message: 'private detail' } },
    }),
  );
  await page.goto('/');
  await button(page, 'Explain code').click();
  await expect(page.getByRole('alert')).toContainText('This network has used all 5 live sends');
  await expect(page.locator('body')).not.toContainText(/Gemini|private detail/);
  await expect(button(page, 'Live AI')).toHaveAttribute('aria-pressed', 'true');
  expect(demos).toBe(0);
  await button(page, 'Demo').click();
  await button(page, 'Memory').click();
  await expect(assistantMessages(page)).toHaveCount(1);
  expect(demos).toBe(1);
});
