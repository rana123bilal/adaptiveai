import { isHistoryTimestamp, isMeResponse, type MeResponse, type SupabaseConfig } from '@adaptiveai/shared';
import { type HttpContext, RequestError } from './http';
import { SupabaseHttpError, type SupabaseSession, supabaseJson } from './supabase';

const MAX_USER_BYTES = 64 * 1_024;
const MAX_TOKEN_LENGTH = 8 * 1_024;

const unauthorized = () => new RequestError(401, 'AUTH_REQUIRED', 'A valid sign-in is required.');
const unavailable = () => new RequestError(503, 'AUTH_UNAVAILABLE', 'Sign-in verification is unavailable.');

function bearerToken(request: Request): string {
  const header = request.headers.get('Authorization');
  if (!header || header.length > MAX_TOKEN_LENGTH + 'Bearer '.length) throw unauthorized();
  // Filter malformed or combined headers. Only Supabase Auth can establish the caller's identity.
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(header)?.[1];
  if (!token) throw unauthorized();
  return token;
}

function verifiedUser(value: unknown) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw unavailable();
  const { id, email, aud, role, is_anonymous, email_confirmed_at } = value as Record<string, unknown>;
  if (typeof aud !== 'string' || typeof role !== 'string' || typeof is_anonymous !== 'boolean')
    throw unavailable();
  if (aud !== 'authenticated' || role !== 'authenticated' || is_anonymous !== false) throw unauthorized();
  const result = { user: { id, email: email === '' ? null : (email ?? null) } };
  if (!isMeResponse(result)) throw unavailable();
  return {
    user: result.user,
    emailConfirmed: result.user.email !== null && isHistoryTimestamp(email_confirmed_at),
  };
}

export interface VerifiedAccount {
  user: MeResponse['user'];
  emailConfirmed: boolean;
  session: SupabaseSession;
}

/** Verify each request with the configured project. Never trust a decoded token or caller-supplied ID. */
export async function requireUser(
  request: Request,
  config: SupabaseConfig | undefined,
): Promise<VerifiedAccount> {
  const { signal } = request;
  signal.throwIfAborted();
  const token = bearerToken(request);
  if (!config) throw new RequestError(503, 'AUTH_NOT_CONFIGURED', 'Sign-in is not configured.');

  const session = { project: config, token, signal };
  try {
    const identity = verifiedUser(await supabaseJson(session, MAX_USER_BYTES));
    return { ...identity, session };
  } catch (error) {
    if (signal.aborted || (error instanceof RequestError && error.status === 401)) throw error;
    if (error instanceof SupabaseHttpError && [400, 401, 403].includes(error.status)) throw unauthorized();
    // Hide upstream transport, timeout and body parsing details.
    throw unavailable();
  }
}

export function meResponse({ user }: VerifiedAccount, http: HttpContext): Response {
  const body: MeResponse = { user };
  return http.json(body);
}
