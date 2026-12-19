import type { Page } from '@playwright/test';

export const userMessages = (page: Page) => page.getByRole('article', { name: 'Your message', exact: true });
export const assistantMessages = (page: Page) =>
  page.getByRole('article', { name: 'AdaptiveAI response', exact: true });

export async function sendMessage(page: Page, content: string) {
  await page.getByRole('textbox', { name: 'Message AdaptiveAI' }).fill(content);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
}
