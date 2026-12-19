import {
  type ChatContextMessage,
  isConversationPage,
  isConversationSummary,
  isHistoryTimestamp,
  isMessagePage,
  isPreparedTurn,
  isSavedTurn,
  isUuid,
  MAX_HISTORY_CHARACTERS,
  MAX_HISTORY_MESSAGES,
  MAX_RESPONSE_LENGTH,
  parseRenameConversation,
  parseSaveMessageRequest,
  type SavedTurn,
  type SaveMessageRequest,
} from '@adaptiveai/shared';
import type { VerifiedAccount } from './auth';
import { type HttpContext, RequestError, readJson } from './http';
import type { ChatGenerationInput } from './providers/provider';
import { type RpcRequest, SupabaseHttpError, type SupabaseSession, supabaseJson } from './supabase';

const MAX_BODY_BYTES = 16 * 1_024;
// A page has up to 20 pairs. Allow for JSON escaping of 12,000 code units per pair.
const MAX_PAGE_BYTES = 2 * 1_024 * 1_024;

/** Entry points authorize a new message before storage or generation. */
export interface AuthenticatedMessage {
  session: SupabaseSession;
  emailConfirmed: boolean;
  message: SaveMessageRequest;
}

export type GenerateReply = (
  input: ChatGenerationInput,
) => Promise<{ model: string; content: string; finishReason: 'stop' | 'length' }>;

const unavailable = () => new RequestError(503, 'HISTORY_UNAVAILABLE', 'Saved chats are unavailable.');
const invalid = (message = 'Check the conversation request.') =>
  new RequestError(400, 'INVALID_REQUEST', message);

async function callHistory(session: SupabaseSession, rpc: RpcRequest): Promise<unknown> {
  let result: unknown;
  try {
    result = await supabaseJson(session, MAX_PAGE_BYTES, rpc);
  } catch (error) {
    if (session.signal.aborted) throw error;
    if (error instanceof SupabaseHttpError && error.status === 401)
      throw new RequestError(401, 'AUTH_REQUIRED', 'A valid sign-in is required.');
    throw unavailable();
  }
  if (typeof result === 'object' && result !== null && 'error' in result) {
    switch (result.error) {
      case 'not_found':
        throw new RequestError(404, 'NOT_FOUND', 'Conversation not found.');
      case 'conflict':
        throw new RequestError(409, 'HISTORY_CONFLICT', 'Reload the conversation before sending again.');
      case 'invalid':
        throw invalid();
      default:
        throw unavailable();
    }
  }
  return result;
}

async function listConversations(session: SupabaseSession, query: URLSearchParams) {
  const time = query.get('beforeTime');
  const id = query.get('beforeId');
  if (query.size && (query.size !== 2 || !isHistoryTimestamp(time) || !isUuid(id))) throw invalid();
  const page = await callHistory(session, {
    name: 'history_list',
    params: { p_before_time: time, p_before_id: id },
  });
  if (!isConversationPage(page)) throw unavailable();
  return page;
}

async function readMessages(session: SupabaseSession, id: string, query: URLSearchParams) {
  const before = query.get('before');
  if (
    query.size &&
    (query.size !== 1 || !before || !/^[1-9]\d{0,9}$/.test(before) || Number(before) > 2_147_483_647)
  )
    throw invalid();
  const page = await callHistory(session, {
    name: 'history_messages',
    params: { p_id: id, p_before: before === null ? null : Number(before) },
  });
  if (!isMessagePage(page) || page.conversation.id !== id) throw unavailable();
  return page;
}

/** Select a contiguous suffix of complete turns and omit IDs, timestamps and other metadata. */
function recentContext(turns: SavedTurn[]): ChatContextMessage[] {
  const history: ChatContextMessage[] = [];
  let remaining = MAX_HISTORY_CHARACTERS;
  for (let i = turns.length - 1; i >= 0 && history.length + 2 <= MAX_HISTORY_MESSAGES; i--) {
    const turn = turns[i];
    if (!turn) break;
    remaining -= turn.content.length + turn.response.length;
    if (remaining < 0) break;
    history.unshift({ role: 'user', content: turn.content }, { role: 'assistant', content: turn.response });
  }
  return history;
}

async function saveMessage(
  session: SupabaseSession,
  id: string,
  input: SaveMessageRequest,
  writeKey: string | undefined,
  generate: GenerateReply | undefined,
): Promise<SavedTurn> {
  if (!writeKey) throw unavailable();
  const params = {
    p_id: id,
    p_request_id: input.clientRequestId.toLowerCase(),
    p_content: input.content,
    p_create: input.create,
  };
  const prepared = await callHistory(session, { name: 'history_prepare', params, writeKey });
  if (!isPreparedTurn(prepared)) throw unavailable();
  let turn: unknown = prepared.turn;
  if (turn === null) {
    if (!generate)
      throw new RequestError(503, 'CHAT_UNAVAILABLE', 'Chat is unavailable in this environment.');
    const reply = await generate({
      content: input.content,
      history: recentContext(prepared.history),
      signal: session.signal,
    });
    session.signal.throwIfAborted();
    if (
      !reply.content.trim() ||
      reply.content.length > MAX_RESPONSE_LENGTH ||
      /[\0\p{Cs}]/u.test(reply.content)
    )
      throw new RequestError(502, 'PROVIDER_INVALID_RESPONSE', 'The reply could not be saved.');
    turn = await callHistory(session, {
      name: 'history_append',
      writeKey,
      params: {
        ...params,
        p_response: reply.content,
        p_model: reply.model,
        p_truncated: reply.finishReason === 'length',
        // The atomic append checks that generation still refers to the latest history.
        p_sequence: prepared.history.at(-1)?.sequence ?? 0,
      },
    });
  }
  // An overlapping retry can legitimately return the first committed reply.
  if (!isSavedTurn(turn) || turn.id !== params.p_request_id || turn.content !== params.p_content)
    throw unavailable();
  return turn;
}

export async function conversationsResponse(
  request: Request,
  { session, emailConfirmed }: VerifiedAccount,
  writeKey: string | undefined,
  http: HttpContext,
  authorize: (context: AuthenticatedMessage) => GenerateReply | undefined,
  id?: string,
): Promise<Response> {
  const query = new URL(request.url).searchParams;
  if (!id) return http.json(await listConversations(session, query));
  if (request.method === 'GET') return http.json(await readMessages(session, id, query));
  if (query.size) throw invalid();
  if (request.method === 'DELETE') {
    if (request.body) throw invalid();
    const deleted = await callHistory(session, { name: 'history_delete', params: { p_id: id } });
    if (deleted !== true) throw unavailable();
    return new Response(null, { status: 204, headers: http.headers });
  }
  const body = await readJson(request, MAX_BODY_BYTES);
  if (request.method === 'PATCH') {
    const input = parseRenameConversation(body);
    if (!input.success) throw invalid(input.message);
    const summary = await callHistory(session, {
      name: 'history_rename',
      params: { p_id: id, p_title: input.data.title },
    });
    if (!isConversationSummary(summary) || summary.id !== id) throw unavailable();
    return http.json(summary);
  }
  const input = parseSaveMessageRequest(body);
  if (!input.success) throw invalid(input.message);
  const generate = authorize({ session, emailConfirmed, message: input.data });
  return http.json(await saveMessage(session, id, input.data, writeKey, generate));
}
