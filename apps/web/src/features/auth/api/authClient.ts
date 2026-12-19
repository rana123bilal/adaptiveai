import { API_PREFIX, isMeResponse, type MeResponse, readSupabaseConfig } from '@adaptiveai/shared';
import type { SupabaseClient } from '@supabase/supabase-js';

const callbackPath = '/auth/callback';

export function requestSignInLink(auth: SupabaseClient['auth'], email: string) {
  // Don't fall back to a plain PKCE challenge on an insecure origin.
  if (!globalThis.crypto?.subtle) throw new Error('Secure sign-in is unavailable.');
  return auth.signInWithOtp({
    email: email.trim(),
    options: { emailRedirectTo: `${window.location.origin}${callbackPath}`, shouldCreateUser: false },
  });
}

// Clear the dedicated return URL before loading the SDK, even for expired
// links and unconfigured builds. Leave other routes and anchors alone.
function takeCallback() {
  const { pathname, search, hash } = window.location;
  if (pathname !== callbackPath && pathname !== `${callbackPath}/`) return null;
  window.history.replaceState(window.history.state, '', '/');

  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.slice(1));
  const failed = ['error', 'error_code', 'error_description', 'access_token', 'refresh_token'].some(
    (key) => query.has(key) || fragment.has(key),
  );
  const codes = query.getAll('code');
  return { code: !failed && codes.length === 1 ? codes[0]?.trim() : undefined };
}

const authFetch: typeof fetch = (input, init) => {
  const timeout = AbortSignal.timeout(15_000);
  return fetch(input, {
    ...init,
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    credentials: 'omit',
    signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
  });
};

async function initialize() {
  const callback = takeCallback();
  const config = readSupabaseConfig(
    import.meta.env.VITE_SUPABASE_URL,
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  );
  if (!config) return null;

  const { createClient } = await import('@supabase/supabase-js');
  const { auth } = createClient(config.url, config.publishableKey, {
    auth: { flowType: 'pkce', detectSessionInUrl: false, persistSession: true, autoRefreshToken: true },
    global: { fetch: authFetch },
  });
  let callbackFailed = false;
  if (callback) {
    try {
      callbackFailed = !callback.code || !!(await auth.exchangeCodeForSession(callback.code)).error;
    } catch {
      callbackFailed = true;
    }
  }
  return { auth, callbackFailed };
}

// A PKCE code can be used once. React StrictMode can restart the subscriber
// while an exchange is in flight, so share only the SDK and the outcome.
let startup: ReturnType<typeof initialize> | undefined;
export function getBrowserAuth() {
  startup ??= initialize().catch(() => {
    startup = undefined;
    throw new Error('Could not start authentication.');
  });
  return startup;
}

function apiOrigin() {
  const base = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/$/, '');
  if (!base) return '';
  const url = new URL(base);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.origin !== base || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('Invalid API origin.');
  }
  return url.origin;
}

export type Verification = MeResponse | 'rejected' | 'unavailable';

export function requestAccountData(token: string, path: string, init: RequestInit) {
  if (!/^\/conversations(?:\/[a-f0-9-]+(?:\/messages)?)?(?:\?[^#]*)?$/i.test(path)) {
    throw new Error('Unsupported account route.');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return fetch(`${apiOrigin()}${API_PREFIX}${path}`, {
    ...init,
    headers,
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    credentials: 'omit',
    cache: 'no-store',
  });
}

export async function verifySession(token: string, signal: AbortSignal): Promise<Verification> {
  try {
    const response = await fetch(`${apiOrigin()}${API_PREFIX}/me`, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    if (response.status === 401) return 'rejected';
    if (!response.ok) return 'unavailable';
    const body: unknown = await response.json();
    return isMeResponse(body) ? body : 'unavailable';
  } catch {
    return 'unavailable';
  }
}
