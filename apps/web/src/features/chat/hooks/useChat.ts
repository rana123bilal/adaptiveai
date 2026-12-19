import { type ChatRuntimeResponse, MAX_MESSAGE_LENGTH } from '@adaptiveai/shared';
import { useEffect, useRef, useState } from 'react';
import { ChatRequestError, requestChatReply } from '../api/chatClient';
import {
  appendTurn,
  type Conversation,
  createConversation,
  setTurnState,
  type Turn,
  type TurnState,
} from '../model/conversation';
import { selectChatHistory } from '../model/history';

interface ActiveRequest {
  controller: AbortController;
  conversationId: string;
  turnId: string;
}

export function useChat(runtime: ChatRuntimeResponse | null) {
  const [conversations, setConversations] = useState<Conversation[]>(() => [createConversation()]);
  const first = conversations[0];
  const [activeId, setActiveId] = useState(first?.id);
  const [announcement, setAnnouncement] = useState('');
  const activeRequest = useRef<ActiveRequest | null>(null);

  useEffect(
    () => () => {
      activeRequest.current?.controller.abort();
      activeRequest.current = null;
    },
    [],
  );

  if (!first) throw new Error('A chat session must contain at least one conversation.');
  const active = conversations.find((item) => item.id === activeId) ?? first;

  function updateConversation(id: string, update: (item: Conversation) => Conversation) {
    setConversations((items) => items.map((item) => (item.id === id ? update(item) : item)));
  }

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
    if (!runtime?.available || activeRequest.current) return;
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
      const result = await requestChatReply(
        runtime,
        {
          clientRequestId: turnId,
          content,
          history: selectChatHistory(active.turns, retryId),
        },
        operation.controller.signal,
      );
      // A stopped, switched, or superseded request must never insert a late reply.
      if (activeRequest.current !== operation) return;
      const truncated = result.mode === 'gemini' && result.finishReason === 'length';
      updateTurn(operation, { status: 'completed', response: result.message.content, truncated });
      setAnnouncement(
        `AdaptiveAI replied. ${result.message.content}${truncated ? ' Response reached the output limit.' : ''}`,
      );
    } catch (error) {
      if (activeRequest.current !== operation) return;
      updateTurn(operation, {
        status: 'failed',
        error: error instanceof ChatRequestError ? error.message : 'Something went wrong. Please try again.',
      });
    } finally {
      if (activeRequest.current === operation) activeRequest.current = null;
    }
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
    if (turn.status !== 'failed' && turn.status !== 'cancelled') return;
    void generate(turn.content, turn.id);
  }

  function newConversation() {
    stop();
    setAnnouncement('');
    const existingEmpty = conversations.find((item) => item.turns.length === 0 && !item.draft);
    if (existingEmpty) {
      setActiveId(existingEmpty.id);
      return;
    }
    const created = createConversation();
    setConversations((items) => [created, ...items]);
    setActiveId(created.id);
  }

  function selectConversation(id: string) {
    if (id === active.id) return;
    stop();
    setAnnouncement('');
    setActiveId(id);
  }

  return {
    conversations,
    active,
    announcement,
    setDraft,
    send,
    retry,
    stop,
    newConversation,
    selectConversation,
    sending: active.turns.some((turn) => turn.status === 'sending'),
  };
}
