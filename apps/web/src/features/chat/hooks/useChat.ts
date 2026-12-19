import { MAX_MESSAGE_LENGTH } from '@adaptiveai/shared';
import { useEffect, useRef, useState } from 'react';
import { ChatRequestError, requestChatReply } from '../api/chatClient';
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

interface PendingConsent {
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
  const approved = useRef(false);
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
    if (runtime.hosted && !history) return;
    if (runtime.hosted && !approved.current) {
      setPendingConsent({ conversationId: active.id, content, retryId });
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
              ...(runtime.hosted && approved.current && { acceptGemini: true }),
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
        'sequence' in result
          ? result.truncated
          : result.mode === 'gemini' && result.finishReason === 'length';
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
      if (code === 'GEMINI_CONSENT_REQUIRED') approved.current = false;
      const attempted = code === 'GENERATION_ALREADY_ATTEMPTED';
      let message =
        error instanceof ChatRequestError ? error.message : 'Something went wrong. Please try again.';
      if (attempted) {
        message += active.saved ? ' Send a new message to try again.' : ' Start a new chat to try again.';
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
    approved.current = true;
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
    needsConsent: Boolean(pendingConsent),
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
