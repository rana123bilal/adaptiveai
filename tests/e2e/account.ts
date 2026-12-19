import { type BrowserContext, expect, type Page } from '@playwright/test';

export const user = { id: 'bc9924fb-16f3-445d-b27c-0eedf2318e40', email: 'verified@example.test' };
export const cachedEmail = 'cached@example.test';
export const accessToken = 'synthetic.test.session';
export const signIn = (page: Page) => page.getByRole('button', { name: 'Sign in', exact: true });
export const account = (page: Page) => page.getByRole('button', { name: 'Account menu', exact: true });

export async function requestLink(page: Page) {
  await page.goto('/');
  await signIn(page).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Email address').fill(user.email);
  await dialog.getByRole('button', { name: 'Send sign-in link' }).click();
}

export async function followLink(page: Page) {
  await requestLink(page);
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  // Open the synthetic callback in the browser that requested the link.
  await page.goto('/auth/callback?code=synthetic-code');
}

export async function mockAccount(context: BrowserContext, baseURL: string | undefined) {
  // Exercise the SDK's PKCE exchange and session storage without delivering any email.
  await context.route('**/auth/v1/otp?**', (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(new URL(request.url()).searchParams.get('redirect_to')).toBe(`${baseURL}/auth/callback`);
    expect(request.postDataJSON()).toMatchObject({
      email: user.email,
      create_user: false,
      code_challenge_method: 's256',
      code_challenge: expect.stringMatching(/.+/),
    });
    return route.fulfill({ json: {} });
  });
  await context.route('**/auth/v1/token?grant_type=pkce', (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toMatchObject({
      auth_code: 'synthetic-code',
      code_verifier: expect.stringMatching(/.+/),
    });
    return route.fulfill({
      json: {
        user: { ...user, email: cachedEmail },
        access_token: accessToken,
        refresh_token: 'synthetic-refresh',
        expires_in: 3600,
        token_type: 'bearer',
      },
    });
  });
  await context.route('**/auth/v1/logout?scope=local', (route) => route.fulfill({ status: 204 }));
  await context.route('/api/v1/me', (route) => {
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe(`Bearer ${accessToken}`);
    return route.fulfill({ json: { user } });
  });
}
