import { RequestError } from '../http';
import { type SupabaseSession, supabaseJson } from '../supabase';

const unavailable = () => new RequestError(503, 'QUOTA_UNAVAILABLE', 'Chat limits could not be verified.');

type Visitor = Pick<SupabaseSession, 'project' | 'signal'> & { visitor: string };

/** Each reservation authorizes one attempt, including failed or cancelled calls. */
export async function reserveGeneration(
  session: SupabaseSession | Visitor,
  writeKey: string,
  requestId: string,
) {
  let result: unknown;
  try {
    const params = { p_request_id: requestId.toLowerCase() };
    result =
      'visitor' in session
        ? await supabaseJson({ project: session.project, signal: session.signal }, 1_024, {
            name: 'visitor_reserve',
            writeKey,
            params: { ...params, p_visitor: session.visitor },
          })
        : await supabaseJson(session, 1_024, { name: 'gemini_reserve', writeKey, params });
  } catch (error) {
    if (session.signal.aborted) throw error;
    throw unavailable();
  }
  if (!result || typeof result !== 'object' || !('status' in result) || Object.keys(result).length !== 1)
    throw unavailable();

  switch (result.status) {
    case 'reserved':
      return;
    case 'duplicate':
      throw new RequestError(409, 'GENERATION_ALREADY_ATTEMPTED', 'This message has already been attempted.');
    case 'user_limit':
      throw new RequestError(429, 'USER_DAILY_LIMIT', 'You have reached your daily message limit.');
    case 'project_limit':
      throw new RequestError(429, 'PROJECT_DAILY_LIMIT', 'The daily project limit has been reached.');
    case 'busy':
      throw new RequestError(429, 'PROJECT_BUSY', 'The chat service is busy. Please try again later.');
    default:
      throw unavailable();
  }
}
