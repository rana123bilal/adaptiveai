import { isMeResponse, type MeResponse, type SupabaseConfig } from '@adaptiveai/shared';
import { type HttpContext, RequestError, readJson } from './http';

const AUTH_DEADLINE_MS = 5_000;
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

function verifiedUser(value: unknown): MeResponse['user'] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw unavailable();
  const { id, email, aud, role, is_anonymous } = value as Record<string, unknown>;
  if (typeof aud !== 'string' || typeof role !== 'string' || typeof is_anonymous !== 'boolean')
    throw unavailable();
  if (aud !== 'authenticated' || role !== 'authenticated' || is_anonymous !== false) throw unauthorized();
  const result = { user: { id, email: email === '' ? null : (email ?? null) } };
  if (!isMeResponse(result)) throw unavailable();
  return result.user;
}

/** Verify each request with the configured project. Never trust a decoded token or caller-supplied ID. */
export async function requireUser(
  request: Request,
  config: SupabaseConfig | undefined,
): Promise<MeResponse['user']> {
  const { signal } = request;
  signal.throwIfAborted();
  const token = bearerToken(request);
  if (!config) throw new RequestError(503, 'AUTH_NOT_CONFIGURED', 'Sign-in is not configured.');

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, AUTH_DEADLINE_MS);
  let response: Response | undefined;
  try {
    response = await fetch(`${config.url}/auth/v1/user`, {
      method: 'GET',
      headers: { apikey: config.publishableKey, Authorization: `Bearer ${token}` },
      redirect: 'manual',
      cache: 'no-store',
      signal: controller.signal,
    });
    controller.signal.throwIfAborted();
    if ([400, 401, 403].includes(response.status)) throw unauthorized();
    if (response.status !== 200) throw unavailable();
    const { headers, body } = response;
    const value = await readJson({ headers, body, signal: controller.signal }, MAX_USER_BYTES);
    controller.signal.throwIfAborted();
    return verifiedUser(value);
  } catch (error) {
    if (signal.aborted || (error instanceof RequestError && error.status === 401)) throw error;
    // Hide upstream transport, timeout and body parsing details.
    throw unavailable();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    if (response && !response.bodyUsed) void response.body?.cancel().catch(() => undefined);
  }
}

export async function meResponse(
  request: Request,
  config: SupabaseConfig | undefined,
  http: HttpContext,
): Promise<Response> {
  const body: MeResponse = { user: await requireUser(request, config) };
  return http.json(body);
}
