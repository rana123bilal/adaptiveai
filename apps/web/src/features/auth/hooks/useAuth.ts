import type { MeResponse } from '@adaptiveai/shared';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getBrowserAuth, requestAccountData, requestSignInLink, verifySession } from '../api/authClient';

export type AuthState = { chatKey: string } & (
  | { status: 'signedIn'; user: MeResponse['user']; message: null }
  | {
      status: 'disabled' | 'loading' | 'signedOut' | 'signingIn' | 'emailSent' | 'signingOut' | 'error';
      user: null;
      message: string | null;
    }
);

const initial: AuthState = { status: 'loading', user: null, message: null, chatKey: 'guest' };
const invalidLink = 'This sign-in link is invalid or expired. Request a new link.';
const failedRequest = 'Could not send a sign-in link. Try again.';
const emailSent = 'Open the link in this browser profile. If it opens a new tab, this tab will sign in too.';
const unavailable = 'Could not verify your account. Try again.';
const expired = 'Your session expired. Sign in again.';

export function connectAuth(update: (state: AuthState) => void) {
  let auth: SupabaseClient['auth'] | undefined;
  let subscription: { unsubscribe(): void } | undefined;
  let status: AuthState['status'] = 'loading';
  let pending = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let token: string | null = null;
  let chatKey = initial.chatKey;
  let signOutMessage: string | null = null;

  // New sessions and sign-out invalidate both the request and its eventual
  // result, even if the request has already received a response.
  function transition(next: Exclude<AuthState['status'], 'signedIn'>, message: string | null = null) {
    pending.abort();
    clearTimeout(deadline);
    pending = new AbortController();
    token = null;
    status = next;
    if (next !== 'loading') chatKey = initial.chatKey;
    update({ status, user: null, message, chatKey });
    return pending.signal;
  }

  async function signOut(message: string | null = null) {
    if (!auth || status === 'signingOut') return;
    signOutMessage = message;
    const signal = transition('signingOut');
    try {
      const { error } = await auth.signOut({ scope: 'local' });
      // The SDK normally emits SIGNED_OUT before the revocation request finishes.
      if (signal.aborted) return;
      if (!error) {
        transition('signedOut', message);
        return;
      }
    } catch {
      // Only report a failure if local sign-out has not already happened.
    }
    if (!signal.aborted) transition('error', 'Could not sign out. Try again.');
  }

  function acceptSession(session: Session | null) {
    if (!session) {
      transition('signedOut', signOutMessage);
      signOutMessage = null;
      return;
    }
    if (status === 'signingOut') return;
    // The SDK restores this value from browser storage. An empty token must
    // not look like a duplicate or trigger repeated rejected requests.
    if (typeof session.access_token !== 'string' || !session.access_token.trim()) {
      transition('error', unavailable);
      return;
    }
    if (session.access_token === token) return;
    signOutMessage = null;
    const signal = transition('loading');
    token = session.access_token;
    if (session.expires_at !== undefined) {
      const remaining = session.expires_at * 1000 - Date.now();
      if (!Number.isFinite(remaining) || remaining <= 0) {
        transition('error', unavailable);
        return;
      }
      // A background refresh can fail while offline. Never keep displaying
      // an account beyond the lifetime of the last verified access token.
      deadline = setTimeout(() => void restore(), Math.min(remaining, 2_147_483_647));
    }
    void verifySession(token, signal).then((result) => {
      if (signal.aborted) return;
      // Another tab may have replaced the rejected token before its event
      // reached this tab. Re-read the current session before removing it.
      if (result === 'rejected') return void restore(session.access_token);
      if (result === 'unavailable') {
        transition('error', unavailable);
        return;
      }
      status = 'signedIn';
      chatKey = result.user.id;
      update({ status, user: result.user, message: null, chatKey });
    });
  }

  async function restore(rejectedToken?: string) {
    // Keep the dialog mounted when the user asks to enter a different email.
    const signal = status === 'emailSent' ? pending.signal : transition('loading');
    try {
      if (!auth) {
        const browser = await getBrowserAuth();
        if (signal.aborted) return;
        if (!browser) {
          transition('disabled');
          return;
        }
        auth = browser.auth;
        signOutMessage = browser.callbackFailed ? invalidLink : null;
        subscription = auth.onAuthStateChange((event, session) => {
          // getSession below handles initial state including recoverable errors.
          if (event === 'INITIAL_SESSION' || pending.signal.aborted) return;
          // A new sign-in must not display the previous user's chat while
          // verification is pending. A routine token refresh keeps it mounted.
          if (event === 'SIGNED_IN' && session?.access_token !== token) chatKey = initial.chatKey;
          acceptSession(session);
        }).data.subscription;
      }
      const { data, error } = await auth.getSession();
      if (signal.aborted) return;
      if (error) transition('error', unavailable);
      else if (rejectedToken && rejectedToken === data.session?.access_token) void signOut(expired);
      else acceptSession(data.session);
    } catch {
      if (!signal.aborted) transition('error', unavailable);
    }
  }

  async function signIn(email: string) {
    if (!auth || status !== 'signedOut' || !email.trim()) return;
    const signal = transition('signingIn');
    try {
      const { error } = await requestSignInLink(auth, email);
      if (signal.aborted) return;
      if (!error) {
        transition('emailSent', emailSent);
        return;
      }
    } catch {
      // Do not expose provider diagnostics or account existence.
    }
    if (!signal.aborted) transition('signedOut', failedRequest);
  }

  void restore();
  return {
    async request(owner: string, path: string, init: RequestInit) {
      // Stale React callbacks must never operate with another account's credentials.
      if (status !== 'signedIn' || owner !== chatKey || !token || pending.signal.aborted) {
        throw new Error('Account changed.');
      }
      const current = token;
      const response = await requestAccountData(current, path, init);
      if (response.status === 401 && current === token && !pending.signal.aborted) void restore(current);
      return response;
    },
    signIn: (email: string) => void signIn(email),
    signOut: () => void signOut(),
    retry: () => void restore(),
    unsubscribe() {
      pending.abort();
      clearTimeout(deadline);
      subscription?.unsubscribe();
    },
  };
}

export function useAuth() {
  const [state, setState] = useState(initial);
  const connection = useRef<ReturnType<typeof connectAuth> | null>(null);
  const request = useCallback(async (owner: string, path: string, init: RequestInit) => {
    if (!connection.current) throw new Error('Session closed.');
    return connection.current.request(owner, path, init);
  }, []);
  useEffect(() => {
    connection.current = connectAuth(setState);
    return () => {
      connection.current?.unsubscribe();
      connection.current = null;
    };
  }, []);
  return {
    ...state,
    request,
    signIn: (email: string) => connection.current?.signIn(email),
    signOut: () => connection.current?.signOut(),
    retry: () => connection.current?.retry(),
  };
}

export type AuthController = ReturnType<typeof useAuth>;
