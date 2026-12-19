import { expect, type Page, test } from '@playwright/test';
import { account, followLink, mockAccount } from './account';
import { assistantMessages, sendMessage, userMessages } from './chat';
import { mockHistory } from './history';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test.beforeEach(async ({ context, baseURL }) => {
  await mockAccount(context, baseURL);
});

test('restore, continue, switch, rename and delete account conversations', async ({
  page,
  context,
}, info) => {
  const saved = await mockHistory(context);
  await followLink(page);
  await expect(account(page)).toBeVisible();
  await sendMessage(page, 'First topic');
  await expect(assistantMessages(page)).toContainText('Reply to First topic');
  await page.reload();
  await expect(userMessages(page).locator('.user-bubble')).toHaveText(['First topic']);
  await sendMessage(page, 'A follow-up');
  await expect(assistantMessages(page)).toHaveCount(2);
  expect(saved.size).toBe(1);

  await button(page, 'New chat').click();
  await sendMessage(page, 'Second topic');
  await expect(assistantMessages(page)).toHaveCount(1);
  await page.reload();
  await expect(userMessages(page).locator('.user-bubble')).toHaveText(['Second topic']);
  await button(page, 'Open sidebar').click();
  await button(page, 'Rename conversation: First topic').click();
  await page.getByLabel('Conversation title').fill('Revised title');
  await button(page, 'Save title').click();
  await expect(button(page, 'Open conversation: Revised title')).toBeVisible();
  await page.screenshot({ path: info.outputPath('history.png'), animations: 'disabled' });
  await button(page, 'Open conversation: Revised title').click();
  await expect(userMessages(page).locator('.user-bubble')).toHaveText(['First topic', 'A follow-up']);
  await page.reload();
  await expect(assistantMessages(page).locator('.assistant-copy')).toHaveText([
    'Reply to First topic',
    'Reply to A follow-up',
  ]);

  await button(page, 'Open sidebar').click();
  await button(page, 'Delete conversation: Revised title').click();
  expect(saved.size).toBe(2);
  await button(page, 'Delete conversation').click();
  await expect.poll(() => saved.size).toBe(1);
  await page.reload();
  await expect(userMessages(page).locator('.user-bubble')).toHaveText(['Second topic']);
  await button(page, 'Open sidebar').click();
  await expect(button(page, 'Open conversation: Revised title')).toHaveCount(0);
});

test('a failed list request offers retry without sending a guest request', async ({ page, context }) => {
  await mockHistory(context);
  await page.route('**/api/v1/conversations', (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: 'HISTORY_UNAVAILABLE', message: 'private error' } },
    }),
  );
  await followLink(page);
  await expect(button(page, 'Retry loading conversations')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('private error');
  await page.unroute('**/api/v1/conversations');
  await button(page, 'Retry loading conversations').click();
  await sendMessage(page, 'After retry');
  await expect(assistantMessages(page)).toContainText('Reply to After retry');
});

test('a lost confirmation retries the original request without duplicating a turn', async ({
  page,
  context,
}) => {
  const saved = await mockHistory(context);
  let first = '';
  await page.route('**/api/v1/conversations/*/messages', async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    const id = req.postDataJSON().clientRequestId;
    if (first) {
      expect(id).toBe(first);
      return route.fallback();
    }
    first = id;
    return route.abort();
  });
  await followLink(page);
  await expect(account(page)).toBeVisible();
  await sendMessage(page, 'Retry me');
  await button(page, 'Retry response').click();
  await expect(assistantMessages(page)).toHaveCount(1);
  await expect(userMessages(page)).toHaveCount(1);
  expect(saved.size).toBe(1);
});

test('older conversations and messages load in order without losing the draft', async ({ page, context }) => {
  const saved = await mockHistory(context);
  for (let topic = 1; topic <= 26; topic++) {
    const id = crypto.randomUUID();
    const updatedAt = new Date(Date.UTC(2026, 2, topic)).toISOString();
    saved.set(id, {
      conversation: { id, title: `Topic ${topic}`, updatedAt },
      turns: Array.from({ length: topic === 1 ? 21 : 1 }, (_, index) => ({
        id: crypto.randomUUID(),
        sequence: index * 2 + 1,
        content: `Topic ${topic} question ${index + 1}`,
        response: `Answer ${index + 1}`,
        truncated: false,
      })),
    });
  }

  await followLink(page);
  const prompts = userMessages(page).locator('.user-bubble');
  await expect(prompts).toHaveText(['Topic 26 question 1']);
  await button(page, 'Open sidebar').click();
  const oldest = button(page, 'Open conversation: Topic 1');
  await expect(oldest).toHaveCount(0);
  await button(page, 'Load older conversations').click();
  await oldest.click();
  await expect(prompts).toHaveCount(20);
  await expect(prompts.first()).toHaveText('Topic 1 question 2');
  const composer = page.getByRole('textbox', { name: 'Message AdaptiveAI' });
  await composer.fill('Still drafting');
  await button(page, 'Load older messages').click();
  await expect(prompts).toHaveText(Array.from({ length: 21 }, (_, index) => `Topic 1 question ${index + 1}`));
  await expect(button(page, 'Load older messages')).toHaveCount(0);
  await expect(composer).toHaveValue('Still drafting');
});
