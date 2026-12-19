import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type AuthState, connectAuth } from './useAuth';

const api = vi.hoisted(() => ({
  getBrowserAuth: vi.fn(),
  verifySession: vi.fn(),
  requestAccountData: vi.fn(),
  requestSignInLink: vi.fn(),
}));
vi.mock('../api/authClient', () => api);

const account = { id: '00000000-0000-4000-8000-000000000001', email: 'account@example.test' };
const cached = { access_token: 'cached', user: { email: 'unverified@example.test' } };
type Listener = (event: string, session: typeof cached | null) => void;

let notify: Listener;
let state: AuthState;
let connection: ReturnType<typeof connectAuth>;
const unsubscribe = vi.fn();
const auth = {
  onAuthStateChange: vi.fn((listener: Listener) => {
    notify = listener;
    return { data: { subscription: { unsubscribe } } };
  }),
  getSession: vi.fn(),
  signOut: vi.fn(),
};

const flush = () => vi.advanceTimersByTimeAsync(0);

it('binds account requests to the verified owner and switches credentials only after re-verification', async () => {
  api.requestAccountData.mockResolvedValue(new Response());
  await mount();
  const load = () => connection.request(account.id, '/conversations', {});
  await load();
  expect(api.requestAccountData).toHaveBeenCalledWith('cached', '/conversations', {});
  notify('TOKEN_REFRESHED', { ...cached, access_token: 'fresh' });
  await expect(load()).rejects.toThrow();
  await flush();
  await load();
  expect(api.requestAccountData).toHaveBeenCalledWith('fresh', '/conversations', {});
  api.verifySession.mockResolvedValueOnce({ user: { ...account, id: 'another' } });
  notify('SIGNED_IN', { ...cached, access_token: 'another-user' });
  await flush();
  await expect(load()).rejects.toThrow();
  expect(api.requestAccountData).toHaveBeenCalledTimes(2);
});

function mount() {
  connection = connectAuth((next) => {
    state = next;
  });
  return flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  api.getBrowserAuth.mockResolvedValue({ auth, callbackFailed: false });
  api.verifySession.mockResolvedValue({ user: account });
  auth.getSession.mockResolvedValue({ data: { session: cached }, error: null });
  auth.signOut.mockResolvedValue({ error: null });
});

afterEach(() => {
  connection.unsubscribe();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('restores a session, exposes only the verified account, and skips duplicate SDK notifications', async () => {
  await mount();
  notify('INITIAL_SESSION', cached);
  notify('SIGNED_IN', cached);
  await flush();
  expect(api.verifySession).toHaveBeenCalledExactlyOnceWith('cached', expect.any(AbortSignal));
  expect(state).toEqual({ status: 'signedIn', user: account, message: null, chatKey: account.id });
});

it.each([{ access_token: '' }, { access_token: null }, { expires_at: 'invalid' }])(
  'does not verify a corrupted local session (%j)',
  async (invalid) => {
    auth.getSession.mockResolvedValue({ data: { session: { ...cached, ...invalid } }, error: null });
    await mount();
    expect(api.verifySession).not.toHaveBeenCalled();
    expect(state.status).toBe('error');
    expect(state.user).toBeNull();
  },
);

it('preserves chat on token renewal and drops it immediately when a different account signs in', async () => {
  await mount();
  notify('TOKEN_REFRESHED', { ...cached, access_token: 'renewed' });
  expect(state.chatKey).toBe(account.id);
  await flush();
  expect(state.chatKey).toBe(account.id);
  const other = { id: '00000000-0000-4000-8000-000000000002', email: null };
  api.verifySession.mockResolvedValueOnce({ user: other });
  notify('SIGNED_IN', { ...cached, access_token: 'changed' });
  expect(state.chatKey).toBe('guest');
  await flush();
  expect(state.chatKey).toBe(other.id);
});

it('ignores a late response from an old token after a refresh and then a cross-tab sign-out', async () => {
  let finish!: (result: string) => void;
  api.verifySession.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await mount();
  expect(state.status).toBe('loading');
  notify('TOKEN_REFRESHED', { ...cached, access_token: 'replacement' });
  await flush();
  expect(state.status).toBe('signedIn');
  expect(api.verifySession.mock.calls[0]?.[1].aborted).toBe(true);
  finish('rejected');
  await flush();
  expect(auth.signOut).not.toHaveBeenCalled();
  expect(state.status).toBe('signedIn');
  notify('SIGNED_OUT', null);
  expect(state).toEqual({ status: 'signedOut', user: null, message: null, chatKey: 'guest' });
});

it('never restores an account after sign-out while verification is pending', async () => {
  let finish!: (result: unknown) => void;
  api.verifySession.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await mount();
  connection.signOut();
  notify('SIGNED_OUT', null);
  finish({ user: account });
  await flush();
  expect(state.status).toBe('signedOut');
  expect(auth.signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' });
});

it('invalidates an in-flight initial read and a late logout result when another tab signs in', async () => {
  let finish!: (result: unknown) => void;
  auth.getSession.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await mount();
  notify('SIGNED_IN', cached);
  finish({ data: { session: null }, error: null });
  await flush();
  expect(state.status).toBe('signedIn');
  auth.signOut.mockRejectedValueOnce(new Error('offline'));
  connection.signOut();
  notify('SIGNED_OUT', null);
  notify('SIGNED_IN', { ...cached, access_token: 'new' });
  await flush();
  expect(state.status).toBe('signedIn');
  expect(api.verifySession).toHaveBeenLastCalledWith('new', expect.any(AbortSignal));
});

it('stays signed out after local removal even if remote revocation fails', async () => {
  api.verifySession.mockResolvedValueOnce('rejected');
  auth.signOut.mockImplementationOnce(async () => {
    notify('SIGNED_OUT', null);
    return { error: new Error('private') };
  });
  await mount();
  expect(auth.signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' });
  expect(state).toEqual({
    status: 'signedOut',
    user: null,
    message: 'Your session expired. Sign in again.',
    chatKey: 'guest',
  });
});

it('rechecks the active token before clearing a rejected session from another tab', async () => {
  auth.getSession
    .mockResolvedValueOnce({ data: { session: cached }, error: null })
    .mockResolvedValueOnce({ data: { session: { ...cached, access_token: 'new' } }, error: null });
  api.verifySession.mockResolvedValueOnce('rejected');
  await mount();
  expect(auth.signOut).not.toHaveBeenCalled();
  expect(api.verifySession).toHaveBeenLastCalledWith('new', expect.any(AbortSignal));
  expect(state.status).toBe('signedIn');
});

it('retains the SDK session during a temporary outage and rechecks on retry', async () => {
  api.verifySession.mockResolvedValueOnce('unavailable');
  await mount();
  expect(state).toEqual({
    status: 'error',
    chatKey: 'guest',
    user: null,
    message: 'Could not verify your account. Try again.',
  });
  expect(auth.signOut).not.toHaveBeenCalled();
  connection.retry();
  await flush();
  expect(state.status).toBe('signedIn');
  expect(api.verifySession).toHaveBeenCalledTimes(2);
});

it('stops showing an expired account while the SDK cannot refresh', async () => {
  const expiring = { ...cached, expires_at: (Date.now() + 2000) / 1000 };
  auth.getSession
    .mockResolvedValueOnce({ data: { session: expiring }, error: null })
    .mockRejectedValueOnce(new Error('offline'));
  await mount();
  expect(state.status).toBe('signedIn');
  await vi.advanceTimersByTimeAsync(2000);
  expect(state.status).toBe('error');
  expect(state.user).toBeNull();
  notify('TOKEN_REFRESHED', { ...cached, access_token: 'new' });
  await flush();
  expect(state.status).toBe('signedIn');
});

it('waits for submission, sends one email at a time, and permits returning to the form', async () => {
  auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
  api.requestSignInLink.mockResolvedValue({ error: null });
  await mount();
  connection.signIn('  ');
  expect(api.requestSignInLink).not.toHaveBeenCalled();
  connection.signIn(account.email);
  connection.signIn(account.email);
  expect(state.status).toBe('signingIn');
  await flush();
  expect(state.status).toBe('emailSent');
  expect(state.message).toContain('Open the link in this browser profile.');
  connection.retry();
  expect(state.status).toBe('emailSent');
  await flush();
  expect(state.status).toBe('signedOut');
  expect(api.requestSignInLink).toHaveBeenCalledExactlyOnceWith(auth, account.email);
});

it('does not replace a verified cross-tab sign-in with a late email delivery response', async () => {
  auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
  api.requestSignInLink.mockResolvedValue({ error: null });
  await mount();
  connection.signIn(account.email);
  notify('SIGNED_IN', cached);
  await flush();
  expect(state.status).toBe('signedIn');
  expect(state.user).toEqual(account);
});

it('reports an invalid link or failed email delivery without exposing diagnostics', async () => {
  api.getBrowserAuth.mockResolvedValue({ auth, callbackFailed: true });
  auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
  api.requestSignInLink.mockRejectedValueOnce(new Error('private'));
  await mount();
  expect(state.message).toBe('This sign-in link is invalid or expired. Request a new link.');
  connection.signIn(account.email);
  await flush();
  expect(state).toEqual({
    status: 'signedOut',
    chatKey: 'guest',
    user: null,
    message: 'Could not send a sign-in link. Try again.',
  });
});

it('disposes of a StrictMode subscription without starting work after unmount', async () => {
  const update = vi.fn();
  const first = connectAuth(update);
  first.unsubscribe();
  await mount();
  expect(auth.onAuthStateChange).toHaveBeenCalledOnce();
  expect(api.verifySession).toHaveBeenCalledOnce();
  connection.unsubscribe();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(api.verifySession.mock.calls[0]?.[1].aborted).toBe(true);
});
