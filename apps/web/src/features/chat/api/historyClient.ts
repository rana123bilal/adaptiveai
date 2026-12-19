import {
  type ConversationCursor,
  type ConversationPage,
  type ConversationSummary,
  isConversationPage,
  isConversationSummary,
  isMessagePage,
  isSavedTurn,
  isUuid,
  type MessagePage,
  type SavedTurn,
  type SaveMessageRequest,
} from '@adaptiveai/shared';
import { type ChatTransport, invalidResponse, requestJson } from './transport';

export interface HistoryClient {
  list(cursor: ConversationCursor | null, signal: AbortSignal): Promise<ConversationPage>;
  messages(id: string, before: number | null, signal: AbortSignal): Promise<MessagePage>;
  send(id: string, input: SaveMessageRequest, signal: AbortSignal): Promise<SavedTurn>;
  rename(id: string, title: string, signal: AbortSignal): Promise<ConversationSummary>;
  remove(id: string, signal: AbortSignal): Promise<void>;
}

function path(id: string) {
  if (!isUuid(id)) throw invalidResponse();
  return `/conversations/${id}`;
}

/** The account layer binds requests to one verified owner. No tokens or user IDs enter chat state. */
export function createHistoryClient(request: ChatTransport): HistoryClient {
  function call(method: string, resource: string, signal: AbortSignal, data?: object) {
    return requestJson(
      resource,
      {
        method,
        headers: { Accept: 'application/json', ...(data ? { 'Content-Type': 'application/json' } : {}) },
        ...(data && { body: JSON.stringify(data) }),
      },
      signal,
      method === 'POST' ? 45_000 : 16_000,
      request,
    );
  }

  return {
    async list(cursor, signal) {
      const query = cursor
        ? new URLSearchParams({ beforeTime: cursor.updatedAt, beforeId: cursor.id })
        : null;
      const body = await call('GET', query ? `/conversations?${query}` : '/conversations', signal);
      if (!isConversationPage(body)) throw invalidResponse();
      return body;
    },
    async messages(id, before, signal) {
      const query = before === null ? '' : `?before=${before}`;
      const body = await call('GET', `${path(id)}/messages${query}`, signal);
      if (
        !isMessagePage(body) ||
        body.conversation.id !== id ||
        (before !== null && body.turns.some((turn) => turn.sequence >= before))
      )
        throw invalidResponse();
      return body;
    },
    async send(id, input, signal) {
      const { clientRequestId, content, create } = input;
      const body = await call('POST', `${path(id)}/messages`, signal, {
        clientRequestId,
        content,
        create,
        ...(input.acceptGemini === true && { acceptGemini: true }),
        ...(input.acceptWorkersAI === true && { acceptWorkersAI: true }),
      });
      if (!isSavedTurn(body) || body.id !== clientRequestId || body.content !== content)
        throw invalidResponse();
      return body;
    },
    async rename(id, title, signal) {
      const body = await call('PATCH', path(id), signal, { title });
      if (!isConversationSummary(body) || body.id !== id) throw invalidResponse();
      return body;
    },
    async remove(id, signal) {
      const body = await call('DELETE', path(id), signal);
      if (body !== undefined) throw invalidResponse();
    },
  };
}
