import { expect, test } from '@playwright/test';
import {
  accessToken,
  account,
  cachedEmail,
  followLink,
  mockAccount,
  requestLink,
  signIn,
  user,
} from './account';
import { assistantMessages, sendMessage, userMessages } from './chat';
import { mockHistory } from './history';

test.beforeEach(async ({ context, baseURL }) => {
  await mockAccount(context, baseURL);
  await mockHistory(context);
});

test('email sign-in restores a verified account and sign-out clears the chat', async ({ page }) => {
  await followLink(page);
  await expect(account(page)).toBeVisible();
  await expect(page).toHaveURL('/');

  const verification = page.waitForRequest('/api/v1/me');
  await page.reload();
  await verification;
  await expect(account(page)).toBeVisible();

  const chat = page.waitForRequest('**/api/v1/conversations/*/messages');
  await sendMessage(page, 'Account conversation');
  expect((await chat).headers().authorization).toBe(`Bearer ${accessToken}`);
  await expect(assistantMessages(page)).toHaveCount(1);

  await account(page).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(user.email);
  const logout = page.waitForRequest('**/auth/v1/logout?scope=local');
  await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();
  expect((await logout).method()).toBe('POST');
  await expect(signIn(page)).toBeVisible();
  await expect(userMessages(page)).toHaveCount(0);
  await expect(assistantMessages(page)).toHaveCount(0);
  await page.reload();
  await expect(signIn(page)).toBeVisible();
});

test('signing in from another tab clears guest history and the unsent draft', async ({ page, context }) => {
  await page.goto('/');
  await sendMessage(page, 'Guest conversation');
  await expect(assistantMessages(page)).toHaveCount(1);
  const composer = page.getByRole('textbox', { name: 'Message AdaptiveAI' });
  await composer.fill('Private draft');

  const otherTab = await context.newPage();
  await followLink(otherTab);
  await expect(account(page)).toBeVisible();
  await expect(userMessages(page)).toHaveCount(0);
  await expect(composer).toHaveValue('');
  await page.getByRole('button', { name: 'Open sidebar' }).click();
  await expect(page.getByRole('dialog')).not.toContainText('Guest conversation');
});

test('opening the email link in a new tab signs in both tabs and shares sign-out', async ({
  page,
  context,
}) => {
  await requestLink(page);
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  const callback = await context.newPage();
  await callback.goto('/auth/callback?code=synthetic-code');
  await expect(account(callback)).toBeVisible();
  await expect(account(page)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await sendMessage(page, 'Account conversation');
  await expect(assistantMessages(page)).toHaveCount(1);
  await account(callback).click();
  await callback.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(signIn(callback)).toBeVisible();
  await expect(signIn(page)).toBeVisible();
  await expect(userMessages(page)).toHaveCount(0);
  await expect(assistantMessages(page)).toHaveCount(0);
});

test('requesting another link returns focus to a clean email field', async ({ page }) => {
  await requestLink(page);
  await page.getByRole('button', { name: 'Use another email' }).click();
  const email = page.getByLabel('Email address');
  await expect(email).toBeFocused();
  await expect(email).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(signIn(page)).toBeFocused();
});

test('a rejected session clears locally and leaves guest chat available', async ({ page }) => {
  await page.route('/api/v1/me', (route) =>
    route.fulfill({ status: 401, json: { error: { code: 'AUTH_REQUIRED', message: 'Sensitive detail' } } }),
  );
  await followLink(page);
  await expect(page.getByRole('alert')).toHaveText('Your session expired. Sign in again.');
  await expect(page.locator('body')).not.toContainText('Sensitive detail');
  await expect(account(page)).toHaveCount(0);
  await expect(signIn(page)).toBeEnabled();

  await page.unroute('/api/v1/me');
  await page.reload();
  await expect(signIn(page)).toBeVisible();
  await sendMessage(page, 'Continue as guest');
  await expect(assistantMessages(page)).toHaveCount(1);
});

test('verification can be retried without trusting the cached profile', async ({ page }) => {
  await page.route('/api/v1/me', (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: 'AUTH_UNAVAILABLE', message: 'Sensitive detail' } },
    }),
  );
  await followLink(page);
  await expect(page.getByRole('alert')).toHaveText('Could not verify your account. Try again.');
  await expect(page.locator('body')).not.toContainText(cachedEmail);
  await expect(page.locator('body')).not.toContainText('Sensitive detail');
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  await page.unroute('/api/v1/me');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await account(page).click();
  await expect(page.getByRole('dialog')).toContainText(user.email);
});

test('an expired link removes provider data from the address bar and UI', async ({ page }) => {
  await page.goto('/auth/callback?error_code=otp_expired&error_description=Sensitive+detail');
  await expect(page.getByRole('alert')).toHaveText(
    'This sign-in link is invalid or expired. Request a new link.',
  );
  await expect(page).toHaveURL('/');
  await expect(page.locator('body')).not.toContainText('Sensitive detail');
  await expect(signIn(page)).toBeEnabled();
});

test('a failed email request leaves the form available with a safe error', async ({ page }) => {
  await page.route('**/auth/v1/otp?**', (route) =>
    route.fulfill({ status: 429, json: { message: 'Sensitive detail' } }),
  );
  await requestLink(page);
  await expect(page.getByRole('alert')).toHaveText('Could not send a sign-in link. Try again.');
  await expect(page.locator('body')).not.toContainText('Sensitive detail');
  await expect(page.getByRole('button', { name: 'Send sign-in link' })).toBeEnabled();
});
