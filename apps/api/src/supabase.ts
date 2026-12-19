import type { SupabaseConfig } from '@adaptiveai/shared';
import { readJson } from './http';

const SUPABASE_DEADLINE_MS = 5_000;

export interface SupabaseSession {
  project: SupabaseConfig;
  token: string;
  signal: AbortSignal;
}

export class SupabaseHttpError extends Error {
  constructor(readonly status: number) {
    super('Supabase request failed.');
  }
}

export type RpcRequest = {
  params: Record<string, string | number | boolean | null>;
} & (
  | { name: 'history_list' | 'history_messages' | 'history_rename' | 'history_delete'; writeKey?: never }
  | { name: 'history_prepare' | 'history_append' | 'gemini_reserve'; writeKey: string }
);

type AnonymousSession = Pick<SupabaseSession, 'project' | 'signal'> & { token?: never };
interface VisitorReservation {
  name: 'visitor_reserve';
  params: { p_visitor: string; p_request_id: string };
  writeKey: string;
}

export function supabaseJson(session: SupabaseSession, maxBytes: number, rpc?: RpcRequest): Promise<unknown>;
export function supabaseJson(
  session: AnonymousSession,
  maxBytes: number,
  rpc: VisitorReservation,
): Promise<unknown>;

/** Bound both the response headers and body. Never follow redirects with credentials. */
export async function supabaseJson(
  { project, token, signal }: SupabaseSession | AnonymousSession,
  maxBytes: number,
  rpc?: RpcRequest | VisitorReservation,
): Promise<unknown> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, SUPABASE_DEADLINE_MS);
  let response: Response | undefined;
  try {
    const path = rpc ? `/rest/v1/rpc/${rpc.name}` : '/auth/v1/user';
    response = await fetch(`${project.url}${path}`, {
      method: rpc ? 'POST' : 'GET',
      headers: {
        apikey: project.publishableKey,
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(rpc && { 'Content-Type': 'application/json' }),
        ...(rpc?.writeKey && { 'x-history-key': rpc.writeKey }),
      },
      ...(rpc && { body: JSON.stringify(rpc.params) }),
      redirect: 'manual',
      cache: 'no-store',
      signal: controller.signal,
    });
    controller.signal.throwIfAborted();
    if (response.status !== 200) throw new SupabaseHttpError(response.status);
    const { headers, body } = response;
    const value = await readJson({ headers, body, signal: controller.signal }, maxBytes);
    controller.signal.throwIfAborted();
    return value;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    if (response && !response.bodyUsed) void response.body?.cancel().catch(() => undefined);
  }
}
