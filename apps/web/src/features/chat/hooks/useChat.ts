import { MAX_MESSAGE_LENGTH } from '@adaptiveai/shared';
import { useEffect, useRef, useState } from 'react';
import { ChatRequestError, requestChatReply } from '../api/chatClient';
import { describeChatError } from '../api/chatErrors';
import type { HistoryClient } from '../api/historyClient';
import { appendTurn, setTurnState, type Turn, type TurnState } from '../model/conversation';
import { selectChatHistory } from '../model/history';
import { confirmTurn } from '../model/savedConversations';
import type { ChatRuntime } from './useChatRuntime';
import { useConversations } from './useConversations';

interface ActiveRequest {
  controller: AbortController;
  conversationId: string;
  turnId: string;
}

type Provider = 'workers-ai' | 'gemini';

interface PendingConsent {
  provider: Provider;
  conversationId: string;
  content: string;
  retryId: string | undefined;
}

export function useChat(runtime: ChatRuntime | null, history?: HistoryClient) {
  const chats = useConversations(history);
  const { active, updateConversation } = chats;
  const [announcement, setAnnouncement] = useState('');
  const activeRequest = useRef<ActiveRequest | null>(null);
  // This ref dies with the owner-keyed workspace, including on sign-out or page reload.
  const approved = useRef<Provider | null>(null);
  const [pendingConsent, setPendingConsent] = useState<PendingConsent | null>(null);
  // A lost response may have created the chat. Resolve it with the original ID before sending more.
  const unconfirmed = Boolean(history && !active.saved && active.turns.length);

  useEffect(
    () => () => {
      activeRequest.current?.controller.abort();
      activeRequest.current = null;
    },
    [],
  );

  function updateTurn(request: ActiveRequest, state: TurnState) {
    updateConversation(request.conversationId, (item) => setTurnState(item, request.turnId, state));
  }

  function stop() {
    const pending = activeRequest.current;
    if (!pending) return;
    activeRequest.current = null;
    pending.controller.abort();
    updateTurn(pending, { status: 'cancelled' });
  }

  async function generate(content: string, retryId?: string) {
    if (!runtime?.available || activeRequest.current || chats.openingList || chats.openingChat) return;
    if (unconfirmed && !retryId) return;
    if (runtime.hosted && (!history || runtime.mode === 'mock')) return;
    if (runtime.hosted && runtime.mode !== 'mock' && approved.current !== runtime.mode) {
      setPendingConsent({ provider: runtime.mode, conversationId: active.id, content, retryId });
      return;
    }
    const turnId = retryId ?? crypto.randomUUID();
    const operation = { controller: new AbortController(), conversationId: active.id, turnId };
    activeRequest.current = operation;
    setAnnouncement('');
    if (retryId === undefined) {
      updateConversation(active.id, (item) => appendTurn(item, turnId, content));
    } else {
      updateTurn(operation, { status: 'sending' });
    }

    try {
      const input = { clientRequestId: turnId, content };
      const { signal } = operation.controller;
      const result = history
        ? await history.send(
            active.id,
            {
              ...input,
              create: !active.saved,
              ...(runtime.hosted && approved.current === 'gemini' && { acceptGemini: true }),
              ...(runtime.hosted && approved.current === 'workers-ai' && { acceptWorkersAI: true }),
            },
            signal,
          )
        : await requestChatReply(
            runtime,
            { ...input, history: selectChatHistory(active.turns, retryId) },
            signal,
          );
      // A stopped, switched, or superseded request must never insert a late reply.
      if (activeRequest.current !== operation) return;
      const response = 'sequence' in result ? result.response : result.message.content;
      const truncated =
        'sequence' in result ? result.truncated : result.mode !== 'mock' && result.finishReason === 'length';
      if ('sequence' in result) {
        updateConversation(active.id, (item) => confirmTurn(item, result), true);
      } else {
        updateTurn(operation, { status: 'completed', response, truncated });
      }
      setAnnouncement(
        `AdaptiveAI replied. ${response}${truncated ? ' Response reached the output limit.' : ''}`,
      );
    } catch (error) {
      if (activeRequest.current !== operation) return;
      const code = error instanceof ChatRequestError ? error.code : 'REQUEST_FAILED';
      if (code === 'GEMINI_CONSENT_REQUIRED' || code === 'WORKERS_AI_CONSENT_REQUIRED')
        approved.current = null;
      const attempted = code === 'GENERATION_ALREADY_ATTEMPTED';
      let message = describeChatError(error, runtime);
      if (attempted) {
        message +=
          !history || active.saved ? ' Send a new message to try again.' : ' Start a new chat to try again.';
      } else if (
        history &&
        ['NETWORK_ERROR', 'TIMEOUT', 'INVALID_RESPONSE', 'REQUEST_FAILED', 'HISTORY_UNAVAILABLE'].includes(
          code,
        )
      ) {
        message += ' We couldn’t confirm whether this exchange was saved.';
      }
      updateTurn(operation, { status: 'failed', error: message, retryable: !attempted });
    } finally {
      if (activeRequest.current === operation) activeRequest.current = null;
    }
  }

  function resolveConsent(accept: boolean) {
    setPendingConsent(null);
    if (!accept || !runtime?.hosted || !history || pendingConsent?.conversationId !== active.id) return;
    if (runtime.mode !== pendingConsent.provider) return;
    approved.current = pendingConsent.provider;
    void generate(pendingConsent.content, pendingConsent.retryId);
  }

  function setDraft(draft: string) {
    updateConversation(active.id, (item) => ({ ...item, draft }));
  }

  function send(text = active.draft) {
    const content = text.trim();
    if (!content || content.length > MAX_MESSAGE_LENGTH) return;
    void generate(content);
  }

  function retry(turn: Turn) {
    if (turn.status !== 'cancelled' && (turn.status !== 'failed' || turn.retryable === false)) return;
    void generate(turn.content, turn.id);
  }

  function newConversation() {
    stop();
    setAnnouncement('');
    chats.newConversation();
  }

  function selectConversation(id: string) {
    if (id === active.id) return;
    stop();
    setAnnouncement('');
    chats.selectConversation(id);
  }

  const actions = chats.actions;
  async function remove(id: string, signal: AbortSignal) {
    await actions?.remove(id, signal);
    if (!signal.aborted && id === active.id) setAnnouncement('');
  }

  return {
    ...chats,
    actions: actions && { rename: actions.rename, remove },
    announcement,
    consentProvider: pendingConsent?.provider,
    resolveConsent,
    setDraft,
    send,
    retry,
    stop,
    newConversation,
    selectConversation,
    unconfirmed,
    sending: active.turns.some((turn) => turn.status === 'sending'),
  };
}
