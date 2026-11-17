import { expect, test, type Page } from '@playwright/test';
import type { GeminiChatRequest, GeminiChatResponse } from '@adaptiveai/shared';

const model = 'gemini-3.5-flash-lite';
const runtimeRoute = '**/api/v1/runtime';
const chatRoute = '**/api/v1/local/chat';
const userMessages = (page: Page) => page.getByRole('article', { name: 'Your message', exact: true });
const assistantMessages = (page: Page) => page.getByRole('article', { name: 'AdaptiveAI response', exact: true });

async function availableGemini(page: Page) {
  await page.route(runtimeRoute, (route) => route.fulfill({
    json: { mode: 'gemini', available: true, model },
  }));
}

function reply(input: GeminiChatRequest, content: string, finishReason: 'stop' | 'length' = 'stop'): GeminiChatResponse {
  return {
    requestId: crypto.randomUUID(), clientRequestId: input.clientRequestId,
    mode: 'gemini', model,
    message: { id: `gemini-${input.clientRequestId}`, role: 'assistant', content },
    finishReason,
  };
}

async function sendMessage(page: Page, content: string) {
  await page.getByRole('textbox', { name: 'Message AdaptiveAI' }).fill(content);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
}

test('Gemini mode discloses the provider and sends only this conversation context', async ({ page }) => {
  // Browser fixtures exercise the live-mode interface without contacting Google.
  await availableGemini(page);
  const requests: GeminiChatRequest[] = [];
  await page.route(chatRoute, async (route) => {
    const input = route.request().postDataJSON() as GeminiChatRequest;
    requests.push(input);
    await route.fulfill({ json: reply(input, `Synthetic answer ${requests.length}.`, requests.length === 2 ? 'length' : 'stop') });
  });
  await page.goto('/');
  await expect(page.getByText('Gemini · Chats clear on refresh.', { exact: true })).toBeVisible();
  await expect(page.getByText('Messages and recent replies are sent to Google.', { exact: true })).toBeVisible();
  await expect(page.getByText('Demo replies · Chats clear on refresh.', { exact: true })).toHaveCount(0);

  await sendMessage(page, 'I chose React.');
  await expect(assistantMessages(page)).toHaveCount(1);
  expect(requests[0]?.history).toEqual([]);
  await sendMessage(page, 'What did I choose?');
  await expect(assistantMessages(page)).toHaveCount(2);
  expect(requests[1]?.content).toBe('What did I choose?');
  expect(requests[1]?.history).toEqual([
    { role: 'user', content: 'I chose React.' },
    { role: 'assistant', content: 'Synthetic answer 1.' },
  ]);
  await expect(page.getByText('Response reached the output limit.', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
  await sendMessage(page, 'A separate conversation.');
  await expect(assistantMessages(page)).toHaveCount(1);
  expect(requests[2]?.history).toEqual([]);
});

test('Gemini failures remain explicit and retries exclude failed and later turns from context', async ({ page }) => {
  await availableGemini(page);
  const requests: GeminiChatRequest[] = [];
  let demoRequests = 0;
  await page.route('**/api/v1/demo/chat', async (route) => {
    demoRequests += 1;
    await route.abort();
  });
  await page.route(chatRoute, async (route) => {
    const input = route.request().postDataJSON() as GeminiChatRequest;
    requests.push(input);
    if (requests.length === 1) {
      await route.fulfill({ status: 429, json: {
        error: { code: 'PROVIDER_RATE_LIMITED', message: 'Internal provider detail must stay hidden.', requestId: crypto.randomUUID() },
      } });
    } else {
      await route.fulfill({ json: reply(input, 'Synthetic recovered answer.') });
    }
  });
  await page.goto('/');
  await sendMessage(page, 'First question.');
  await expect(page.getByRole('button', { name: 'Retry response', exact: true })).toBeVisible();
  await expect(page.getByText('Gemini has reached its request limit. Please try again later.', { exact: true })).toBeVisible();
  await expect(page.getByText('Internal provider detail must stay hidden.', { exact: true })).toHaveCount(0);
  await expect(assistantMessages(page)).toHaveCount(0);

  await sendMessage(page, 'A later question.');
  await expect(assistantMessages(page)).toHaveCount(1);
  expect(requests[1]?.history).toEqual([]);
  await page.getByRole('button', { name: 'Retry response', exact: true }).click();
  await expect(assistantMessages(page)).toHaveCount(2);
  await expect(userMessages(page)).toHaveCount(2);
  expect(requests[2]?.clientRequestId).toBe(requests[0]?.clientRequestId);
  expect(requests[2]?.content).toBe('First question.');
  expect(requests[2]?.history).toEqual([]);
  expect(demoRequests).toBe(0);
});

for (const condition of ['unavailable', 'invalid response'] as const) {
  test(`an ${condition} runtime blocks sends until an explicit connection retry succeeds`, async ({ page }) => {
    let ready = false;
    let chatRequests = 0;
    await page.route(runtimeRoute, async (route) => {
      const json = ready
        ? { mode: 'gemini', available: true, model }
        : condition === 'unavailable'
          ? { mode: 'gemini', available: false, model }
          : { mode: 'gemini', available: 'yes', model };
      await route.fulfill({ json });
    });
    await page.route(chatRoute, async (route) => {
      chatRequests += 1;
      await route.fulfill({ json: reply(route.request().postDataJSON() as GeminiChatRequest, 'Synthetic ready answer.') });
    });
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message AdaptiveAI' });
    await composer.fill('Keep this draft while connecting.');
    await expect(page.getByRole('button', { name: 'Retry connection', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Memory', exact: true })).toBeDisabled();
    await composer.press('Enter');
    await expect(userMessages(page)).toHaveCount(0);
    expect(chatRequests).toBe(0);

    ready = true;
    await page.getByRole('button', { name: 'Retry connection', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled();
    await expect(composer).toHaveValue('Keep this draft while connecting.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(assistantMessages(page)).toHaveCount(1);
    expect(chatRequests).toBe(1);
  });
}
